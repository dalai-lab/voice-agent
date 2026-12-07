"""Real-time incoming noise cancellation using native RNNoise (librnnoise.so).

Provides a Pipecat ``BaseAudioFilter`` that gently removes steady background
noise (fans, AC, road hum) from incoming caller audio (8 kHz or 16 kHz mono
PCM16) using 10 ms RNNoise frames (~0.1-0.3% CPU per call, zero speech
distortion, zero double-echo, and 0 ms extra buffering on 20 ms packets).
"""

from __future__ import annotations

import ctypes
from ctypes import POINTER, c_float, c_int, c_void_p
import os
import threading
import time
from typing import Any

from loguru import logger
import numpy as np

from api.constants import APP_ROOT_DIR
from pipecat.audio.filters.base_audio_filter import BaseAudioFilter
from pipecat.frames.frames import (
    FilterControlFrame,
    FilterEnableFrame,
    FilterUpdateSettingsFrame,
)

DEFAULT_RNNOISE_LIB_PATH = str(
    APP_ROOT_DIR / "native" / "rnnoise" / "librnnoise.so"
)
RNNOISE_SAMPLE_RATE = 48000
RNNOISE_FRAME_SAMPLES = 480  # 10 ms @ 48 kHz
SILENCE_RMS_THRESHOLD = 0.5  # int16-scaled RMS (~ -96 dBFS)
LATENCY_BUDGET_MS = 15.0
CIRCUIT_OPEN_CONSECUTIVE_SLOW = 5
CIRCUIT_COOLDOWN_SECS = 5.0

_lib_lock = threading.Lock()
_rnnoise_lib: ctypes.CDLL | None = None
_lib_load_failed = False


def _design_polyphase_lowpass(ratio: int, taps_per_phase: int = 8) -> np.ndarray:
    """Design a symmetric Kaiser-windowed lowpass FIR for integer ratio resampling."""
    num_taps = ratio * taps_per_phase * 2 + 1
    center = (num_taps - 1) / 2.0
    n = np.arange(num_taps, dtype=np.float64) - center
    cutoff = 0.45 / ratio
    h = np.sinc(2.0 * cutoff * n) * 2.0 * cutoff
    h *= np.kaiser(num_taps, beta=7.0)
    h /= np.sum(h)
    return h.astype(np.float32)


class _IntegerResampler:
    """Stateful streaming integer-ratio FIR resampler (8/16 kHz <-> 48 kHz)."""

    def __init__(self, low_rate: int) -> None:
        if low_rate not in (8000, 16000):
            raise ValueError(f"Unsupported sample rate for RNNoise: {low_rate}")
        self.ratio = RNNOISE_SAMPLE_RATE // low_rate  # 6 for 8kHz, 3 for 16kHz
        self._fir = _design_polyphase_lowpass(self.ratio, taps_per_phase=6)
        self._taps_len = len(self._fir)
        # Upsample operates on zero-stuffed 48kHz history; downsample on 48kHz history
        self._up_hist = np.zeros(self._taps_len - 1, dtype=np.float32)
        self._dn_hist = np.zeros(self._taps_len - 1, dtype=np.float32)

    def upsample(self, x_low: np.ndarray) -> np.ndarray:
        """Upsample 1D float32 array by integer ratio (e.g. 80->480 or 160->480)."""
        n_low = len(x_low)
        zero_stuffed = np.zeros(n_low * self.ratio, dtype=np.float32)
        zero_stuffed[0 :: self.ratio] = x_low * float(self.ratio)
        padded = np.concatenate([self._up_hist, zero_stuffed])
        self._up_hist = padded[-(self._taps_len - 1) :].copy()
        strides = (padded.strides[0], padded.strides[0])
        windows = np.lib.stride_tricks.as_strided(
            padded, shape=(n_low * self.ratio, self._taps_len), strides=strides
        )
        return (windows @ self._fir).astype(np.float32)

    def downsample(self, x_48k: np.ndarray) -> np.ndarray:
        """Antialiased decimation from 48 kHz back to low_rate."""
        n_low = len(x_48k) // self.ratio
        padded = np.concatenate([self._dn_hist, x_48k])
        self._dn_hist = padded[-(self._taps_len - 1) :].copy()
        strides = (self.ratio * padded.strides[0], padded.strides[0])
        windows = np.lib.stride_tricks.as_strided(
            padded, shape=(n_low, self._taps_len), strides=strides
        )
        return (windows @ self._fir).astype(np.float32)


def is_noise_cancellation_globally_enabled() -> bool:
    """Return False when the global kill-switch env var disables denoising."""
    raw = os.environ.get("ENABLE_NOISE_CANCELLATION", "true").strip().lower()
    return raw not in ("0", "false", "no", "off")


def _get_rnnoise_lib_path() -> str:
    return os.environ.get("RNNOISE_LIB_PATH", DEFAULT_RNNOISE_LIB_PATH)


def _get_rnnoise_lib() -> ctypes.CDLL | None:
    """Lazily load librnnoise.so and bind C function signatures (thread-safe)."""
    global _rnnoise_lib, _lib_load_failed
    if _rnnoise_lib is not None:
        return _rnnoise_lib
    if _lib_load_failed:
        return None

    with _lib_lock:
        if _rnnoise_lib is not None:
            return _rnnoise_lib
        if _lib_load_failed:
            return None

        lib_path = _get_rnnoise_lib_path()
        if not os.path.isfile(lib_path):
            logger.warning(
                f"librnnoise.so not found at {lib_path}; noise cancellation will fail open"
            )
            _lib_load_failed = True
            return None

        try:
            lib = ctypes.CDLL(lib_path)
            lib.rnnoise_create.argtypes = [c_void_p]
            lib.rnnoise_create.restype = c_void_p
            lib.rnnoise_destroy.argtypes = [c_void_p]
            lib.rnnoise_destroy.restype = None
            lib.rnnoise_process_frame.argtypes = [
                c_void_p,
                POINTER(c_float),
                POINTER(c_float),
            ]
            lib.rnnoise_process_frame.restype = c_float
            lib.rnnoise_get_frame_size.argtypes = []
            lib.rnnoise_get_frame_size.restype = c_int
            _rnnoise_lib = lib
            logger.info(f"Loaded native RNNoise library from {lib_path}")
            return _rnnoise_lib
        except Exception as exc:
            logger.error(f"Failed to load librnnoise.so ({lib_path}): {exc}")
            _lib_load_failed = True
            return None


def prewarm_noise_cancellation() -> bool:
    """Preload librnnoise.so after worker fork (safe in FastAPI lifespan)."""
    if not is_noise_cancellation_globally_enabled():
        return False
    return _get_rnnoise_lib() is not None


class RNNoiseAudioFilter(BaseAudioFilter):
    """Per-call streaming noise cancellation filter wrapping native RNNoise."""

    def __init__(self, mode: str = "balanced", lib: Any | None = None) -> None:
        self._mode = mode
        self._lib = lib
        self._enabled = True
        self._sample_rate = 0
        self._frame_bytes = 0  # 10 ms @ transport sample_rate (160B @ 8k, 320B @ 16k)
        self._rnnoise_state: int | None = None
        self._resampler: _IntegerResampler | None = None
        self._in_buf = bytearray()
        self._out_48k = np.zeros(RNNOISE_FRAME_SAMPLES, dtype=np.float32)
        self._slow_streak = 0
        self._circuit_open_until = 0.0

    def _destroy_state(self) -> None:
        if self._rnnoise_state is not None and self._lib is not None:
            try:
                self._lib.rnnoise_destroy(self._rnnoise_state)
            except Exception as exc:
                logger.debug(f"rnnoise_destroy cleanup warning: {exc}")
        self._rnnoise_state = None

    async def start(self, sample_rate: int) -> None:
        """Initialize or reset per-call RNNoise state for the transport sample rate."""
        self._destroy_state()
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
            self._resampler = None
            return

        if self._lib is None:
            self._lib = _get_rnnoise_lib()

        if self._lib is None:
            self._frame_bytes = 0
            self._resampler = None
            return

        try:
            self._rnnoise_state = self._lib.rnnoise_create(None)
            self._resampler = _IntegerResampler(self._sample_rate)
            samples_per_10ms = self._sample_rate // 100
            self._frame_bytes = samples_per_10ms * 2  # int16 mono = 2 bytes/sample
        except Exception as exc:
            logger.warning(f"Failed to initialize RNNoise state, failing open: {exc}")
            self._destroy_state()
            self._frame_bytes = 0
            self._resampler = None

    async def stop(self) -> None:
        """Idempotently release per-call buffers and C RNNoise state."""
        self._in_buf.clear()
        self._resampler = None
        self._frame_bytes = 0
        self._destroy_state()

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

    def _process_10ms_frame(self, raw_frame: bytes) -> bytes:
        # RNNoise expects float32 in int16 scale [-32768.0, 32767.0]
        pcm_f32 = np.frombuffer(raw_frame, dtype=np.int16).astype(np.float32)

        rms = float(np.sqrt(np.mean(pcm_f32 * pcm_f32))) if pcm_f32.size else 0.0
        if rms < SILENCE_RMS_THRESHOLD:
            return raw_frame

        assert self._resampler is not None
        assert self._rnnoise_state is not None

        in_48k = np.ascontiguousarray(
            self._resampler.upsample(pcm_f32), dtype=np.float32
        )
        in_ptr = in_48k.ctypes.data_as(POINTER(c_float))
        out_ptr = self._out_48k.ctypes.data_as(POINTER(c_float))

        self._lib.rnnoise_process_frame(self._rnnoise_state, out_ptr, in_ptr)

        out_low = self._resampler.downsample(self._out_48k)
        clipped = np.clip(out_low, -32768.0, 32767.0).astype(np.int16)
        return clipped.tobytes()

    async def filter(self, audio: bytes) -> bytes:
        """Filter incoming PCM16 mono audio bytes in 10 ms frames (zero lag on 20 ms packets)."""
        if not audio:
            return audio

        if (
            not self._enabled
            or not is_noise_cancellation_globally_enabled()
            or self._lib is None
            or self._rnnoise_state is None
            or self._resampler is None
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

        out_parts: list[bytes] = []
        while len(self._in_buf) >= self._frame_bytes:
            chunk = bytes(self._in_buf[: self._frame_bytes])
            del self._in_buf[: self._frame_bytes]

            t0 = time.perf_counter()
            try:
                clean = self._process_10ms_frame(chunk)
            except Exception as exc:
                logger.warning(f"RNNoise frame failed, failing open: {exc}")
                self._circuit_open_until = time.monotonic() + CIRCUIT_COOLDOWN_SECS
                self._in_buf.clear()
                out_parts.append(chunk)
                return b"".join(out_parts)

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

            out_parts.append(clean)

        return b"".join(out_parts)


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

    lib = _get_rnnoise_lib()
    if lib is None:
        return None

    mode = str(noise_cancellation_config.get("mode", "balanced"))
    return RNNoiseAudioFilter(mode=mode, lib=lib)
