"""Unit tests for native RNNoise noise cancellation filter and schema compatibility."""

from __future__ import annotations

import asyncio
import numpy as np

from api.schemas.workflow_configurations import WorkflowConfigurationDefaults
from api.services.pipecat.noise_cancellation import (
    RNNOISE_FRAME_SAMPLES,
    RNNoiseAudioFilter,
    build_audio_in_filter,
)
from pipecat.frames.frames import FilterEnableFrame, FilterUpdateSettingsFrame


class _DummyRNNoiseLib:
    def __init__(self, raise_on_process: bool = False):
        self.raise_on_process = raise_on_process
        self.created = 0
        self.destroyed = 0
        self.calls = 0

    def rnnoise_create(self, _model):
        self.created += 1
        return 100 + self.created

    def rnnoise_destroy(self, _state):
        self.destroyed += 1

    def rnnoise_process_frame(self, _state, out_ptr, in_ptr):
        self.calls += 1
        if self.raise_on_process:
            raise RuntimeError("boom")
        for i in range(RNNOISE_FRAME_SAMPLES):
            out_ptr[i] = in_ptr[i] * 0.9
        return 0.95


def test_build_audio_in_filter_disabled_or_killed(monkeypatch):
    assert build_audio_in_filter(None) is None
    assert build_audio_in_filter({"enabled": False}) is None

    monkeypatch.setenv("ENABLE_NOISE_CANCELLATION", "false")
    assert build_audio_in_filter({"enabled": True}) is None


def test_rnnoise_dynamic_sample_rates_zero_lag_on_20ms():
    async def _run():
        for sr, frame_20ms_bytes in [(8000, 320), (16000, 640)]:
            lib = _DummyRNNoiseLib()
            flt = RNNoiseAudioFilter(mode="balanced", lib=lib)
            await flt.start(sr)
            assert lib.created == 1

            # 20ms telephony packet = 2 x 10ms RNNoise frames -> emitted immediately
            samples = np.full(frame_20ms_bytes // 2, 1000, dtype=np.int16).tobytes()
            out = await flt.filter(samples)
            assert len(out) == frame_20ms_bytes
            assert lib.calls == 2

            # Idempotent stop destroys C state exactly once
            await flt.stop()
            await flt.stop()
            assert lib.destroyed == 1

    asyncio.run(_run())


def test_rnnoise_fail_open_on_error_and_unsupported_rate():
    async def _run():
        lib = _DummyRNNoiseLib(raise_on_process=True)
        flt = RNNoiseAudioFilter(mode="balanced", lib=lib)
        await flt.start(16000)

        chunk = np.full(160, 1000, dtype=np.int16).tobytes()
        out = await flt.filter(chunk)
        assert out == chunk

        flt2 = RNNoiseAudioFilter(mode="balanced", lib=_DummyRNNoiseLib())
        await flt2.start(48000)
        assert await flt2.filter(chunk) == chunk

    asyncio.run(_run())


def test_rnnoise_runtime_enable_and_mode_frames():
    async def _run():
        lib = _DummyRNNoiseLib()
        flt = RNNoiseAudioFilter(mode="balanced", lib=lib)
        await flt.start(16000)

        chunk = np.full(160, 1000, dtype=np.int16).tobytes()
        await flt.process_frame(FilterEnableFrame(enable=False))
        assert await flt.filter(chunk) == chunk
        assert lib.calls == 0

        await flt.process_frame(
            FilterUpdateSettingsFrame(settings={"enabled": True, "mode": "balanced"})
        )
        out = await flt.filter(chunk)
        assert len(out) == len(chunk)
        assert lib.calls == 1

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
