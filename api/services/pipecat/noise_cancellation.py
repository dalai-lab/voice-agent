"""Real-time incoming noise cancellation using FastDPDFNet (ONNX).

Provides a Pipecat ``BaseAudioFilter`` that cleans incoming caller audio
(8 kHz or 16 kHz mono PCM16) before VAD, turn detection, loopback detection,
recording, and STT. Self-contained using only ``numpy`` and ``onnxruntime``
with zero event-loop blocking and fail-open latency safeguards.
"""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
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

DEFAULT_MODEL_PATH = str(
    APP_ROOT_DIR / "native" / "dpdfnet" / "fast_dpdfnet_16k_int8.onnx"
)
CHUNK_MS = 40
LATENCY_BUDGET_MS = 25.0
CIRCUIT_OPEN_CONSECUTIVE_SLOW = 3
CIRCUIT_COOLDOWN_SECS = 5.0
SILENCE_RMS_THRESHOLD = 1e-5

_MODE_WET_MIX = {
    "balanced": 0.50,
    "aggressive": 1.0,
}

_DRY_ALIGN_LAG_SAMPLES = {
    8000: 96,   # 10ms STFT hop (80) + 2ms HalfBand2xResampler group delay (16)
    16000: 160, # 10ms STFT hop (160)
}

_model_lock = threading.Lock()
_model_instance: _DPDFNetRuntime | None = None
_model_load_failed = False
_executor_lock = threading.Lock()
_executor: ThreadPoolExecutor | None = None


def _make_vorbis_window(n_fft: int = 320) -> np.ndarray:
    idx = np.arange(n_fft, dtype=np.float32)
    return np.sin(
        0.5 * np.pi * (np.sin(np.pi * (idx + 0.5) / float(n_fft)) ** 2)
    ).astype(np.float32)


def _design_halfband_taps(num_side_lobes: int = 8) -> np.ndarray:
    n = np.arange(-2 * num_side_lobes + 1, 2 * num_side_lobes, dtype=np.float64)
    sinc = np.sinc(0.5 * n) * 0.5
    win = np.kaiser(len(n), beta=7.85)
    h = (sinc * win).astype(np.float32)
    h /= np.sum(h)
    return h


_HALFBAND_31 = _design_halfband_taps(8)
_UPSAMPLE_ODD_TAPS = (_HALFBAND_31[0::2] * 2.0).astype(np.float32)


class _HalfBand2xResampler:
    """Stateful streaming 8 kHz <-> 16 kHz half-band FIR resampler."""

    def __init__(self) -> None:
        self.up_hist = np.zeros((1, 15), dtype=np.float32)
        self.dn_hist = np.zeros((1, 30), dtype=np.float32)

    def upsample_8k_to_16k(self, x8k: np.ndarray) -> np.ndarray:
        x = x8k[None, :]
        n = x.shape[1]
        padded = np.concatenate([self.up_hist, x], axis=1)
        self.up_hist = padded[:, -15:].copy()
        even = padded[:, 7 : 7 + n]
        strides = (padded.strides[0], padded.strides[1], padded.strides[1])
        windows = np.lib.stride_tricks.as_strided(
            padded, shape=(1, n, 16), strides=strides
        )
        odd = windows @ _UPSAMPLE_ODD_TAPS
        out = np.empty((1, 2 * n), dtype=np.float32)
        out[:, 0::2] = even
        out[:, 1::2] = odd
        return out[0]

    def downsample_16k_to_8k(self, x16k: np.ndarray) -> np.ndarray:
        x = x16k[None, :]
        n = x.shape[1] // 2
        padded = np.concatenate([self.dn_hist, x], axis=1)
        self.dn_hist = padded[:, -30:].copy()
        strides = (padded.strides[0], 2 * padded.strides[1], padded.strides[1])
        windows = np.lib.stride_tricks.as_strided(
            padded, shape=(1, n, 31), strides=strides
        )
        return (windows @ _HALFBAND_31).astype(np.float32)[0]


@dataclass
class _DPDFStreamState:
    state: np.ndarray
    stft_tail: np.ndarray
    ola_tail: np.ndarray
    resampler: _HalfBand2xResampler


class _DPDFNetRuntime:
    """Self-contained ONNX Runtime streaming wrapper for quantized DPDFNet."""

    def __init__(self, model_path: str, intra_op_threads: int = 1) -> None:
        import onnxruntime as ort

        so = ort.SessionOptions()
        so.intra_op_num_threads = intra_op_threads
        so.inter_op_num_threads = 1
        so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        self.sess = ort.InferenceSession(
            model_path, so, providers=["CPUExecutionProvider"]
        )
        meta = self.sess.get_modelmeta().custom_metadata_map
        self.state_size = int(meta["state_size"])
        self.erb_init = np.array(
            [float(x) for x in meta["erb_norm_init"].split(",")], dtype=np.float32
        )
        self.spec_init = np.array(
            [float(x) for x in meta["spec_norm_init"].split(",")], dtype=np.float32
        )
        self.win = _make_vorbis_window(320)
        self.fixed_t = CHUNK_MS // 10

    def create_stream(self) -> _DPDFStreamState:
        state = np.zeros((self.state_size,), dtype=np.float32)
        state[: len(self.erb_init)] = self.erb_init
        state[len(self.erb_init) : len(self.erb_init) + len(self.spec_init)] = (
            self.spec_init
        )
        return _DPDFStreamState(
            state=state,
            stft_tail=np.zeros((160,), dtype=np.float32),
            ola_tail=np.zeros((160,), dtype=np.float32),
            resampler=_HalfBand2xResampler(),
        )

    def process_chunk(
        self, chunk: np.ndarray, stream: _DPDFStreamState, sample_rate: int = 16000
    ) -> np.ndarray:
        if sample_rate == 8000:
            pcm16k = stream.resampler.upsample_8k_to_16k(chunk)
        elif sample_rate == 16000:
            pcm16k = chunk
        else:
            raise ValueError(f"Unsupported sample_rate={sample_rate}")

        n_frames = len(pcm16k) // 160
        buf = np.concatenate([stream.stft_tail, pcm16k])
        stream.stft_tail = pcm16k[-160:].copy()

        ola = np.zeros(((n_frames + 1) * 160,), dtype=np.float32)
        ola[:160] = stream.ola_tail

        state = stream.state
        for idx in range(n_frames):
            frame = buf[idx * 160 : idx * 160 + 320] * self.win
            c = np.fft.rfft(frame, n=320)
            spec = np.stack(
                [c.real.astype(np.float32), c.imag.astype(np.float32)], axis=-1
            )[None, None, :, :]
            spec_e, state = self.sess.run(None, {"spec": spec, "state_in": state})
            ce = spec_e[0, 0, :, 0] + 1j * spec_e[0, 0, :, 1]
            td = np.fft.irfft(ce, n=320).astype(np.float32) * self.win
            ola[idx * 160 : idx * 160 + 320] += td

        stream.state = state
        stream.ola_tail = ola[n_frames * 160 : (n_frames + 1) * 160].copy()
        out16k = ola[: n_frames * 160]

        if sample_rate == 8000:
            return stream.resampler.downsample_16k_to_8k(out16k)
        return out16k


def is_noise_cancellation_globally_enabled() -> bool:
    """Return False when the global kill-switch env var disables denoising."""
    raw = os.environ.get("ENABLE_NOISE_CANCELLATION", "true").strip().lower()
    return raw not in ("0", "false", "no", "off")


def _get_model_path() -> str:
    return os.environ.get("FAST_DPDFNET_MODEL_PATH", DEFAULT_MODEL_PATH)


def _get_executor() -> ThreadPoolExecutor:
    global _executor
    if _executor is None:
        with _executor_lock:
            if _executor is None:
                workers = min(4, os.cpu_count() or 2)
                _executor = ThreadPoolExecutor(
                    max_workers=workers, thread_name_prefix="dpdfnet"
                )
    return _executor


def _get_model() -> _DPDFNetRuntime | None:
    """Lazily load the singleton DPDFNet ONNX session (thread-safe)."""
    global _model_instance, _model_load_failed
    if _model_instance is not None:
        return _model_instance
    if _model_load_failed:
        return None

    with _model_lock:
        if _model_instance is not None:
            return _model_instance
        if _model_load_failed:
            return None

        model_path = _get_model_path()
        if not os.path.isfile(model_path):
            logger.warning(
                f"FastDPDFNet model not found at {model_path}; "
                "noise cancellation will fail open"
            )
            _model_load_failed = True
            return None

        try:
            _model_instance = _DPDFNetRuntime(model_path, intra_op_threads=1)
            logger.info(f"Loaded FastDPDFNet model from {model_path}")
            return _model_instance
        except Exception as exc:
            logger.error(f"Failed to load FastDPDFNet model ({model_path}): {exc}")
            _model_load_failed = True
            return None


def prewarm_noise_cancellation() -> bool:
    """Preload the ONNX session after worker fork (safe in FastAPI lifespan)."""
    if not is_noise_cancellation_globally_enabled():
        return False
    return _get_model() is not None


class FastDPDFNetAudioFilter(BaseAudioFilter):
    """Per-call streaming noise cancellation filter wrapping FastDPDFNet."""

    def __init__(self, mode: str = "balanced", model: Any | None = None) -> None:
        self._mode = mode if mode in _MODE_WET_MIX else "balanced"
        self._wet_mix = _MODE_WET_MIX[self._mode]
        self._model = model
        self._enabled = True
        self._sample_rate = 0
        self._chunk_bytes = 0
        self._state: Any = None
        self._in_buf = bytearray()
        self._dry_delay_buf = np.zeros(0, dtype=np.float32)
        self._slow_streak = 0
        self._circuit_open_until = 0.0

    async def start(self, sample_rate: int) -> None:
        """Initialize or reset per-call state for the transport sample rate."""
        self._sample_rate = int(sample_rate)
        self._in_buf.clear()
        self._slow_streak = 0
        self._circuit_open_until = 0.0

        if self._sample_rate not in (8000, 16000):
            logger.warning(
                f"FastDPDFNetAudioFilter received unsupported sample_rate={sample_rate}; "
                "failing open to raw audio"
            )
            self._chunk_bytes = 0
            self._state = None
            return

        if self._model is None:
            self._model = _get_model()

        if self._model is None:
            self._chunk_bytes = 0
            self._state = None
            return

        samples_per_10ms = self._sample_rate // 100
        fixed_t = getattr(self._model, "fixed_t", None)
        step_t = fixed_t if fixed_t else (CHUNK_MS // 10)
        self._chunk_bytes = samples_per_10ms * step_t * 2
        self._state = self._model.create_stream()
        lag = _DRY_ALIGN_LAG_SAMPLES.get(self._sample_rate, 0)
        self._dry_delay_buf = np.zeros(lag, dtype=np.float32)

    async def stop(self) -> None:
        """Idempotently release per-call buffers and stream state."""
        self._in_buf.clear()
        self._dry_delay_buf = np.zeros(0, dtype=np.float32)
        self._state = None
        self._chunk_bytes = 0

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
            if "mode" in settings and settings["mode"] in _MODE_WET_MIX:
                self._mode = settings["mode"]
                self._wet_mix = _MODE_WET_MIX[self._mode]

    def _process_chunk_sync(self, raw_chunk: bytes) -> bytes:
        pcm_i16 = np.frombuffer(raw_chunk, dtype=np.int16)
        dry = pcm_i16.astype(np.float32) / 32768.0

        rms = float(np.sqrt(np.mean(dry * dry))) if dry.size else 0.0
        if rms < SILENCE_RMS_THRESHOLD:
            return raw_chunk

        enhanced = self._model.process_chunk(
            dry, self._state, sample_rate=self._sample_rate
        )
        if self._wet_mix < 1.0:
            lag = len(self._dry_delay_buf)
            if lag > 0:
                padded_dry = np.concatenate([self._dry_delay_buf, dry])
                aligned_dry = padded_dry[: len(dry)]
                self._dry_delay_buf = padded_dry[-lag:].copy()
            else:
                aligned_dry = dry
            mixed = self._wet_mix * enhanced + (1.0 - self._wet_mix) * aligned_dry
        else:
            mixed = enhanced

        clipped = np.clip(mixed * 32768.0, -32768.0, 32767.0).astype(np.int16)
        return clipped.tobytes()

    async def filter(self, audio: bytes) -> bytes:
        """Filter incoming PCM16 mono audio bytes, failing open on errors or lag."""
        if not audio:
            return audio

        if (
            not self._enabled
            or not is_noise_cancellation_globally_enabled()
            or self._model is None
            or self._state is None
            or self._chunk_bytes <= 0
            or self._sample_rate not in (8000, 16000)
        ):
            return audio

        now = time.monotonic()
        if now < self._circuit_open_until:
            self._in_buf.clear()
            return audio

        self._in_buf.extend(audio)
        if len(self._in_buf) < self._chunk_bytes:
            return b""

        out_parts: list[bytes] = []
        loop = asyncio.get_running_loop()
        executor = _get_executor()

        while len(self._in_buf) >= self._chunk_bytes:
            chunk = bytes(self._in_buf[: self._chunk_bytes])
            del self._in_buf[: self._chunk_bytes]

            t0 = time.perf_counter()
            try:
                clean = await loop.run_in_executor(
                    executor, self._process_chunk_sync, chunk
                )
            except Exception as exc:
                logger.warning(f"FastDPDFNet chunk failed, failing open: {exc}")
                self._circuit_open_until = time.monotonic() + CIRCUIT_COOLDOWN_SECS
                self._in_buf.clear()
                out_parts.append(chunk)
                return b"".join(out_parts)

            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            if elapsed_ms > LATENCY_BUDGET_MS:
                self._slow_streak += 1
                if self._slow_streak >= CIRCUIT_OPEN_CONSECUTIVE_SLOW:
                    logger.warning(
                        f"FastDPDFNet exceeded {LATENCY_BUDGET_MS}ms latency "
                        f"({elapsed_ms:.1f}ms); bypassing for {CIRCUIT_COOLDOWN_SECS}s"
                    )
                    self._circuit_open_until = time.monotonic() + CIRCUIT_COOLDOWN_SECS
                    self._slow_streak = 0
            else:
                self._slow_streak = 0

            out_parts.append(clean)

        return b"".join(out_parts)


def build_audio_in_filter(
    noise_cancellation_config: dict | None,
) -> BaseAudioFilter | None:
    """Build a FastDPDFNetAudioFilter when enabled, else return None."""
    if not is_noise_cancellation_globally_enabled():
        return None
    if not noise_cancellation_config or not noise_cancellation_config.get(
        "enabled", False
    ):
        return None

    model = _get_model()
    if model is None:
        return None

    mode = str(noise_cancellation_config.get("mode", "balanced"))
    return FastDPDFNetAudioFilter(mode=mode, model=model)
