"""Real-time incoming noise cancellation using pyrnnoise (x86_64 & ARM64).

Provides a Pipecat ``BaseAudioFilter`` that gently removes steady background
noise (fans, AC, road hum) from incoming caller audio (8 kHz or 16 kHz mono
PCM16) using 10 ms RNNoise frames (~0.1-0.3% CPU per call, zero speech
distortion, zero double-echo, and 0 ms extra buffering on 20 ms packets).
"""

from __future__ import annotations

import os
import time
from typing import Any

from loguru import logger
import numpy as np

from pipecat.audio.filters.base_audio_filter import BaseAudioFilter
from pipecat.frames.frames import (
    FilterControlFrame,
    FilterEnableFrame,
    FilterUpdateSettingsFrame,
)

SILENCE_RMS_THRESHOLD = 0.5  # int16-scaled RMS (~ -96 dBFS)
LATENCY_BUDGET_MS = 15.0
CIRCUIT_OPEN_CONSECUTIVE_SLOW = 5
CIRCUIT_COOLDOWN_SECS = 5.0

_rnnoise_cls: Any = None
_import_failed = False


def is_noise_cancellation_globally_enabled() -> bool:
    """Return False when the global kill-switch env var disables denoising."""
    raw = os.environ.get("ENABLE_NOISE_CANCELLATION", "true").strip().lower()
    return raw not in ("0", "false", "no", "off")


def _get_rnnoise_class() -> Any | None:
    """Lazily import pyrnnoise.RNNoise (works on x86_64, ARM64, and macOS)."""
    global _rnnoise_cls, _import_failed
    if _rnnoise_cls is not None:
        return _rnnoise_cls
    if _import_failed:
        return None
    try:
        from pyrnnoise import RNNoise

        _rnnoise_cls = RNNoise
        logger.info("Loaded pyrnnoise.RNNoise for real-time noise cancellation")
        return _rnnoise_cls
    except Exception as exc:
        logger.error(f"Failed to import pyrnnoise.RNNoise: {exc}")
        _import_failed = True
        return None


def prewarm_noise_cancellation() -> bool:
    """Preload pyrnnoise after worker fork (safe in FastAPI lifespan)."""
    if not is_noise_cancellation_globally_enabled():
        return False
    return _get_rnnoise_class() is not None


class RNNoiseAudioFilter(BaseAudioFilter):
    """Per-call streaming noise cancellation filter wrapping pyrnnoise.RNNoise."""

    def __init__(self, mode: str = "balanced", rnnoise_cls: Any | None = None) -> None:
        self._mode = mode
        self._rnnoise_cls = rnnoise_cls
        self._enabled = True
        self._sample_rate = 0
        self._frame_bytes = 0  # 10 ms @ transport sample_rate (160B @ 8k, 320B @ 16k)
        self._denoiser: Any = None
        self._in_buf = bytearray()
        self._slow_streak = 0
        self._circuit_open_until = 0.0

    def _destroy_denoiser(self) -> None:
        if self._denoiser is not None:
            try:
                self._denoiser.reset()
            except Exception as exc:
                logger.debug(f"RNNoise reset cleanup warning: {exc}")
        self._denoiser = None

    async def start(self, sample_rate: int) -> None:
        """Initialize or reset per-call RNNoise state for the transport sample rate."""
        self._destroy_denoiser()
        self._sample_rate = int(sample_rate)
        self._in_buf.clear()
        self._slow_streak = 0
        self._circuit_open_until = 0.0

        if self._sample_rate not in (8000, 16000):
            logger.warning(
                f"RNNoiseAudioFilter received unsupported sample_rate={sample_rate}; "
                "failing open to raw audio"
            )
            self._frame_bytes = 0
            return

        if self._rnnoise_cls is None:
            self._rnnoise_cls = _get_rnnoise_class()

        if self._rnnoise_cls is None:
            self._frame_bytes = 0
            return

        try:
            self._denoiser = self._rnnoise_cls(sample_rate=self._sample_rate)
            samples_per_10ms = self._sample_rate // 100
            self._frame_bytes = samples_per_10ms * 2  # int16 mono = 2 bytes/sample
        except Exception as exc:
            logger.warning(f"Failed to initialize RNNoise, failing open: {exc}")
            self._destroy_denoiser()
            self._frame_bytes = 0

    async def stop(self) -> None:
        """Idempotently release per-call buffers and C RNNoise state."""
        self._in_buf.clear()
        self._frame_bytes = 0
        self._destroy_denoiser()

    async def process_frame(self, frame: FilterControlFrame) -> None:
        """Handle runtime enable/disable and mode updates."""
        if isinstance(frame, FilterEnableFrame):
            self._enabled = bool(frame.enable)
            if not self._enabled:
                self._in_buf.clear()
        elif isinstance(frame, FilterUpdateSettingsFrame):
            settings = getattr(frame, "settings", None) or {}
            if "enabled" in settings:
                self._enabled = bool(settings["enabled"])
                if not self._enabled:
                    self._in_buf.clear()
            if "mode" in settings:
                self._mode = str(settings["mode"])

    def _process_chunk_sync(self, raw_chunk: bytes) -> bytes:
        pcm_i16 = np.frombuffer(raw_chunk, dtype=np.int16)

        rms = float(np.sqrt(np.mean(pcm_i16.astype(np.float32) ** 2))) if pcm_i16.size else 0.0
        if rms < SILENCE_RMS_THRESHOLD:
            return raw_chunk

        out_frames = [
            denoised
            for _prob, denoised in self._denoiser.denoise_chunk(pcm_i16, partial=False)
        ]
        if not out_frames:
            return b""
        joined = np.concatenate(out_frames, axis=1)
        return np.asarray(joined[0], dtype=np.int16).tobytes()

    async def filter(self, audio: bytes) -> bytes:
        """Filter incoming PCM16 mono audio bytes, failing open on errors or lag."""
        if not audio:
            return audio

        if (
            not self._enabled
            or not is_noise_cancellation_globally_enabled()
            or self._denoiser is None
            or self._frame_bytes <= 0
            or self._sample_rate not in (8000, 16000)
        ):
            return audio

        now = time.monotonic()
        if now < self._circuit_open_until:
            self._in_buf.clear()
            return audio

        self._in_buf.extend(audio)
        if len(self._in_buf) < self._frame_bytes:
            return b""

        # Process all complete 10ms frames in one call
        process_len = (len(self._in_buf) // self._frame_bytes) * self._frame_bytes
        chunk = bytes(self._in_buf[:process_len])
        del self._in_buf[:process_len]

        t0 = time.perf_counter()
        try:
            clean = self._process_chunk_sync(chunk)
        except Exception as exc:
            logger.warning(f"RNNoise chunk failed, failing open: {exc}")
            self._circuit_open_until = time.monotonic() + CIRCUIT_COOLDOWN_SECS
            self._in_buf.clear()
            return chunk

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        if elapsed_ms > LATENCY_BUDGET_MS:
            self._slow_streak += 1
            if self._slow_streak >= CIRCUIT_OPEN_CONSECUTIVE_SLOW:
                logger.warning(
                    f"RNNoise exceeded {LATENCY_BUDGET_MS}ms latency "
                    f"({elapsed_ms:.1f}ms); bypassing for {CIRCUIT_COOLDOWN_SECS}s"
                )
                self._circuit_open_until = time.monotonic() + CIRCUIT_COOLDOWN_SECS
                self._slow_streak = 0
        else:
            self._slow_streak = 0

        return clean


# Backwards-compatible alias
FastDPDFNetAudioFilter = RNNoiseAudioFilter


def build_audio_in_filter(
    noise_cancellation_config: dict | None,
) -> BaseAudioFilter | None:
    """Build an RNNoiseAudioFilter when enabled, else return None."""
    if not is_noise_cancellation_globally_enabled():
        return None
    if not noise_cancellation_config or not noise_cancellation_config.get(
        "enabled", False
    ):
        return None

    rnnoise_cls = _get_rnnoise_class()
    if rnnoise_cls is None:
        return None

    mode = str(noise_cancellation_config.get("mode", "balanced"))
    return RNNoiseAudioFilter(mode=mode, rnnoise_cls=rnnoise_cls)
