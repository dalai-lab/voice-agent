"""Unit tests for FastDPDFNet noise cancellation filter and schema compatibility."""

from __future__ import annotations

import asyncio
import numpy as np
import pytest

from api.schemas.workflow_configurations import WorkflowConfigurationDefaults
from api.services.pipecat.noise_cancellation import (
    FastDPDFNetAudioFilter,
    build_audio_in_filter,
)
from pipecat.frames.frames import FilterEnableFrame, FilterUpdateSettingsFrame


class _DummyStreamState:
    pass


class _DummyModel:
    fixed_t = 4  # 40ms chunks

    def __init__(self, raise_on_process: bool = False):
        self.raise_on_process = raise_on_process
        self.calls = 0

    def create_stream(self):
        return _DummyStreamState()

    def process_chunk(self, dry: np.ndarray, state, sample_rate: int = 16000):
        self.calls += 1
        if self.raise_on_process:
            raise RuntimeError("boom")
        return dry * 0.5


def test_build_audio_in_filter_disabled_or_killed(monkeypatch):
    assert build_audio_in_filter(None) is None
    assert build_audio_in_filter({"enabled": False}) is None

    monkeypatch.setenv("ENABLE_NOISE_CANCELLATION", "false")
    assert build_audio_in_filter({"enabled": True}) is None


def test_filter_dynamic_sample_rates_and_buffering():
    async def _run():
        for sr, frame_20ms_bytes in [(8000, 320), (16000, 640)]:
            model = _DummyModel()
            flt = FastDPDFNetAudioFilter(mode="balanced", model=model)
            await flt.start(sr)

            # Non-zero speech-like signal (20ms + 20ms -> 40ms chunk)
            samples = np.full(frame_20ms_bytes // 2, 1000, dtype=np.int16).tobytes()
            out1 = await flt.filter(samples)
            assert out1 == b""  # buffered first 20ms

            out2 = await flt.filter(samples)
            assert len(out2) == frame_20ms_bytes * 2  # emitted 40ms chunk
            assert model.calls == 1

            # Idempotent stop
            await flt.stop()
            await flt.stop()

    asyncio.run(_run())


def test_filter_fail_open_on_error_and_unsupported_rate():
    async def _run():
        model = _DummyModel(raise_on_process=True)
        flt = FastDPDFNetAudioFilter(mode="balanced", model=model)
        await flt.start(16000)

        chunk = np.full(640, 1000, dtype=np.int16).tobytes()
        out = await flt.filter(chunk)
        assert out == chunk  # fails open to raw audio

        # Unsupported sample rate fails open cleanly
        flt2 = FastDPDFNetAudioFilter(mode="balanced", model=_DummyModel())
        await flt2.start(48000)
        assert await flt2.filter(chunk) == chunk

    asyncio.run(_run())


def test_filter_runtime_enable_and_mode_frames():
    async def _run():
        model = _DummyModel()
        flt = FastDPDFNetAudioFilter(mode="balanced", model=model)
        await flt.start(16000)

        chunk = np.full(640, 1000, dtype=np.int16).tobytes()
        await flt.process_frame(FilterEnableFrame(enable=False))
        assert await flt.filter(chunk) == chunk
        assert model.calls == 0

        await flt.process_frame(
            FilterUpdateSettingsFrame(settings={"enabled": True, "mode": "aggressive"})
        )
        out = await flt.filter(chunk)
        assert len(out) == len(chunk)
        assert model.calls == 1

    asyncio.run(_run())


def test_workflow_configuration_backwards_and_forward_compat():
    # Old DB row without noise_cancellation_configuration
    old = WorkflowConfigurationDefaults.model_validate({})
    assert old.noise_cancellation_configuration.enabled is False
    assert old.noise_cancellation_configuration.mode == "balanced"

    # Explicit null in older row falls back to defaults
    null_row = WorkflowConfigurationDefaults.model_validate(
        {"noise_cancellation_configuration": None}
    )
    assert null_row.noise_cancellation_configuration.enabled is False

    # Future/extra keys preserved without failing validation
    future = WorkflowConfigurationDefaults.model_validate(
        {
            "noise_cancellation_configuration": {
                "enabled": True,
                "mode": "aggressive",
                "future_field": 123,
            }
        }
    )
    assert future.noise_cancellation_configuration.enabled is True
    assert future.noise_cancellation_configuration.mode == "aggressive"
