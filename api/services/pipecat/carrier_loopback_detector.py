"""Carrier RTP Loopback Detector & Fail-Fast Input Guard.

Detects telecom carrier RTP hairpinning (e.g., premature answer + one-way dead air
where Plivo's outbound 8 kHz G.711 audio is reflected straight back into the
inbound stream at 80–450 ms lag with >= 0.90 waveform correlation).
"""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import numpy as np
from loguru import logger

from pipecat.frames.frames import Frame, InputAudioRawFrame, OutputAudioRawFrame, StartFrame
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor


@dataclass
class CarrierLoopbackConfig:
    enabled: bool = False
    dry_run: bool = False
    internal_sample_rate: int = 8000
    ref_buffer_secs: float = 1.5
    window_ms: int = 250
    lag_min_ms: int = 80
    lag_max_ms: int = 450
    min_rms_threshold: float = 0.015
    correlation_threshold: float = 0.90
    hit_window_size: int = 5
    required_hits_in_window: int = 3
    max_monitor_secs: float = 20.0


def _pcm16_to_8khz_float32(audio_bytes: bytes, sample_rate: int) -> np.ndarray:
    """Decode PCM16 LE bytes to normalized [-1, 1] float32 and downsample to ~8 kHz."""
    if not audio_bytes:
        return np.empty(0, dtype=np.float32)

    samples = np.frombuffer(audio_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    if sample_rate <= 8000:
        return samples

    step = max(1, round(sample_rate / 8000))
    if step > 1:
        return samples[::step]
    return samples


class CarrierLoopbackAnalyzer:
    """Stateful exact 1-sample sliding cross-correlation analyzer for carrier RTP hairpinning."""

    def __init__(self, config: CarrierLoopbackConfig):
        self.config = config
        sr = config.internal_sample_rate
        self._ref_capacity = max(sr, int(round(config.ref_buffer_secs * sr)))
        self._window_samples = max(400, int(round((config.window_ms / 1000.0) * sr)))
        self._lag_min = max(1, int(round((config.lag_min_ms / 1000.0) * sr)))
        self._lag_max = max(self._lag_min + 1, int(round((config.lag_max_ms / 1000.0) * sr)))
        self._max_monitor_samples = int(round(config.max_monitor_secs * sr))

        self._ref_buf = np.empty(0, dtype=np.float32)
        self._in_buf = np.empty(0, dtype=np.float32)
        self._inbound_samples_seen = 0
        self._recent_hits: deque[bool] = deque(maxlen=config.hit_window_size)
        self._tripped = False
        self._disarmed = False

    @property
    def tripped(self) -> bool:
        return self._tripped

    @property
    def disarmed(self) -> bool:
        return self._disarmed

    @property
    def hit_count(self) -> int:
        return sum(1 for h in self._recent_hits if h)

    def push_outbound_pcm(self, audio_bytes: bytes, sample_rate: int) -> None:
        if not self.config.enabled or self._disarmed:
            return
        chunk = _pcm16_to_8khz_float32(audio_bytes, sample_rate)
        if chunk.size == 0:
            return
        combined = np.concatenate((self._ref_buf, chunk)) if self._ref_buf.size else chunk
        if combined.size > self._ref_capacity:
            combined = combined[-self._ref_capacity:]
        self._ref_buf = combined

    def push_inbound_pcm(
        self, audio_bytes: bytes, sample_rate: int
    ) -> tuple[bool, float, float] | None:
        """Analyze inbound PCM chunks.

        Returns:
            ``(True, best_corr, best_lag_ms)`` on the exact window that trips detection,
            or ``None`` otherwise.
        """
        if not self.config.enabled or self._disarmed or self._tripped:
            return None

        chunk = _pcm16_to_8khz_float32(audio_bytes, sample_rate)
        if chunk.size == 0:
            return None

        self._in_buf = np.concatenate((self._in_buf, chunk)) if self._in_buf.size else chunk

        n = self._window_samples
        while self._in_buf.size >= n:
            win = self._in_buf[:n]
            self._in_buf = self._in_buf[n:]
            tail_offset = int(self._in_buf.size)
            self._inbound_samples_seen += n

            if self._inbound_samples_seen > self._max_monitor_samples:
                self._disarmed = True
                return None

            trip = self._evaluate_window(win, tail_offset=tail_offset)
            if trip is not None:
                return trip

        return None

    def _evaluate_window(
        self, win: np.ndarray, *, tail_offset: int = 0
    ) -> tuple[bool, float, float] | None:
        n = self._window_samples
        in_rms = float(np.sqrt(np.mean(win * win)))
        if in_rms < self.config.min_rms_threshold:
            return None

        ref_len = self._ref_buf.size
        if ref_len < n + self._lag_min + tail_offset:
            return None

        win_zm = win - np.mean(win)
        win_norm = float(np.sqrt(np.dot(win_zm, win_zm)))
        if win_norm <= 1e-8:
            return None

        max_available_lag = min(self._lag_max, ref_len - n - tail_offset)
        if max_available_lag < self._lag_min:
            return None

        # Exact 1-sample sliding normalized Pearson correlation across [lag_min, max_available_lag]
        search_start = ref_len - tail_offset - n - max_available_lag
        search_end = ref_len - tail_offset - self._lag_min
        ref_slice = self._ref_buf[search_start:search_end]
        if ref_slice.size < n:
            return None

        cc = np.correlate(ref_slice, win_zm, mode="valid")
        if cc.size == 0:
            return None

        c1 = np.concatenate(([0.0], np.cumsum(ref_slice, dtype=np.float64)))
        c2 = np.concatenate(([0.0], np.cumsum(ref_slice.astype(np.float64) ** 2)))
        idx = np.arange(cc.size)
        sum_y = c1[idx + n] - c1[idx]
        sum_y2 = c2[idx + n] - c2[idx]
        var_y = np.maximum(1e-12, sum_y2 - (sum_y * sum_y) / n)
        corrs = cc / (win_norm * np.sqrt(var_y))

        best_idx = int(np.argmax(corrs))
        best_corr = float(corrs[best_idx])
        best_lag = max_available_lag - best_idx
        best_slice = ref_slice[best_idx : best_idx + n]

        # Spectral tonal guard (E6): skip pure sine/DTMF/ringback tones (>90% energy in top 4 bins)
        if best_slice.size >= 128:
            spec = np.abs(np.fft.rfft(best_slice - np.mean(best_slice))) ** 2
            total_energy = float(np.sum(spec))
            if total_energy > 1e-8:
                top_bins = float(np.sum(np.partition(spec, -4)[-4:]))
                if (top_bins / total_energy) > 0.90:
                    return None

        is_hit = best_corr >= self.config.correlation_threshold
        self._recent_hits.append(is_hit)

        if self.hit_count >= self.config.required_hits_in_window:
            self._tripped = True
            lag_ms = (best_lag / self.config.internal_sample_rate) * 1000.0
            return True, best_corr, lag_ms

        return None


class LoopbackOutputTap(FrameProcessor):
    """Non-blocking outbound audio tap placed immediately after transport.output()."""

    def __init__(self, analyzer: CarrierLoopbackAnalyzer, **kwargs):
        super().__init__(**kwargs)
        self._analyzer = analyzer
        self._sample_rate = 8000

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, StartFrame):
            if getattr(frame, "audio_out_sample_rate", 0):
                self._sample_rate = frame.audio_out_sample_rate
        elif isinstance(frame, OutputAudioRawFrame) and direction == FrameDirection.DOWNSTREAM:
            sr = getattr(frame, "sample_rate", 0) or self._sample_rate
            self._analyzer.push_outbound_pcm(frame.audio, sr)
        await self.push_frame(frame, direction)


class LoopbackInputGuard(FrameProcessor):
    """Inbound carrier-loopback detector placed immediately after transport.input()."""

    def __init__(
        self,
        analyzer: CarrierLoopbackAnalyzer,
        on_loopback_detected: Callable[[float, float], Awaitable[None]] | None = None,
        workflow_run_id: int | None = None,
        **kwargs,
    ):
        super().__init__(**kwargs)
        self._analyzer = analyzer
        self._on_loopback_detected = on_loopback_detected
        self._workflow_run_id = workflow_run_id
        self._sample_rate = 8000
        self._callback_fired = False

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)

        if isinstance(frame, StartFrame):
            if getattr(frame, "audio_in_sample_rate", 0):
                self._sample_rate = frame.audio_in_sample_rate
            await self.push_frame(frame, direction)
            return

        if isinstance(frame, InputAudioRawFrame) and direction == FrameDirection.DOWNSTREAM:
            if self._analyzer.tripped and not self._analyzer.config.dry_run:
                # Drop inbound frames during immediate hangup teardown
                return

            sr = getattr(frame, "sample_rate", 0) or self._sample_rate
            result = self._analyzer.push_inbound_pcm(frame.audio, sr)
            if result is not None:
                _, corr, lag_ms = result
                run_tag = f"[run {self._workflow_run_id}] " if self._workflow_run_id else ""
                if self._analyzer.config.dry_run:
                    logger.warning(
                        f"{run_tag}[CarrierLoopbackDetector] DRY-RUN TRIPPED: "
                        f"corr={corr:.4f}, lag={lag_ms:.1f}ms"
                    )
                else:
                    logger.error(
                        f"{run_tag}[CarrierLoopbackDetector] TRIPPED: "
                        f"corr={corr:.4f}, lag={lag_ms:.1f}ms -> aborting broken carrier leg"
                    )
                    if not self._callback_fired and self._on_loopback_detected:
                        self._callback_fired = True
                        asyncio.create_task(self._on_loopback_detected(corr, lag_ms))
                    return

        await self.push_frame(frame, direction)
