"""Unit tests for pyrnnoise noise cancellation filter and schema compatibility."""

from __future__ import annotations

import asyncio
import numpy as np

from api.schemas.workflow_configurations import WorkflowConfigurationDefaults
from api.services.pipecat.noise_cancellation import (
    RNNoiseAudioFilter,
    build_audio_in_filter,
)
from pipecat.frames.frames import FilterEnableFrame, FilterUpdateSettingsFrame


class _DummyRNNoise:
    instances: list["_DummyRNNoise"] = []

    def __init__(self, sample_rate: int, raise_on_process: bool = False):
        self.sample_rate = sample_rate
        self.raise_on_process = raise_on_process
        self.reset_calls = 0
        self.chunk_calls = 0
        _DummyRNNoise.instances.append(self)

    def reset(self):
        self.reset_calls += 1

    def denoise_chunk(self, pcm_i16: np.ndarray, partial: bool = False):
        self.chunk_calls += 1
        if self.raise_on_process:
            raise RuntimeError("boom")
        yield np.array([0.95], dtype=np.float32), np.atleast_2d(pcm_i16)


def test_build_audio_in_filter_disabled_or_killed(monkeypatch):
    assert build_audio_in_filter(None) is None
    assert build_audio_in_filter({"enabled": False}) is None

    monkeypatch.setenv("ENABLE_NOISE_CANCELLATION", "false")
    assert build_audio_in_filter({"enabled": True}) is None


def test_rnnoise_dynamic_sample_rates_zero_lag_on_20ms():
    async def _run():
        for sr, frame_20ms_bytes in [(8000, 320), (16000, 640)]:
            _DummyRNNoise.instances.clear()
            flt = RNNoiseAudioFilter(mode="balanced", rnnoise_cls=_DummyRNNoise)
            await flt.start(sr)
            inst = _DummyRNNoise.instances[0]
            assert inst.sample_rate == sr

            samples = np.full(frame_20ms_bytes // 2, 1000, dtype=np.int16).tobytes()
            out = await flt.filter(samples)
            assert len(out) == frame_20ms_bytes
            assert inst.chunk_calls == 1

            # Idempotent stop resets denoiser
            await flt.stop()
            await flt.stop()
            assert inst.reset_calls == 1

    asyncio.run(_run())


def test_rnnoise_fail_open_on_error_and_unsupported_rate():
    async def _run():
        flt = RNNoiseAudioFilter(
            mode="balanced",
            rnnoise_cls=lambda sample_rate: _DummyRNNoise(
                sample_rate, raise_on_process=True
            ),
        )
        await flt.start(16000)

        chunk = np.full(160, 1000, dtype=np.int16).tobytes()
        out = await flt.filter(chunk)
        assert out == chunk

        flt2 = RNNoiseAudioFilter(mode="balanced", rnnoise_cls=_DummyRNNoise)
        await flt2.start(48000)
        assert await flt2.filter(chunk) == chunk

    asyncio.run(_run())


def test_rnnoise_runtime_enable_and_mode_frames():
    async def _run():
        _DummyRNNoise.instances.clear()
        flt = RNNoiseAudioFilter(mode="balanced", rnnoise_cls=_DummyRNNoise)
        await flt.start(16000)
        inst = _DummyRNNoise.instances[0]

        chunk = np.full(160, 1000, dtype=np.int16).tobytes()
        await flt.process_frame(FilterEnableFrame(enable=False))
        assert await flt.filter(chunk) == chunk
        assert inst.chunk_calls == 0

        await flt.process_frame(
            FilterUpdateSettingsFrame(settings={"enabled": True, "mode": "balanced"})
        )
        out = await flt.filter(chunk)
        assert len(out) == len(chunk)
        assert inst.chunk_calls == 1

    asyncio.run(_run())


def test_workflow_configuration_backwards_and_forward_compat():
    old = WorkflowConfigurationDefaults.model_validate({})
    assert old.noise_cancellation_configuration.enabled is False
    assert old.noise_cancellation_configuration.mode == "balanced"

    null_row = WorkflowConfigurationDefaults.model_validate(
        {"noise_cancellation_configuration": None}
    )
    assert null_row.noise_cancellation_configuration.enabled is False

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
