import asyncio
from unittest.mock import AsyncMock, MagicMock

import numpy as np
import pytest

from api.schemas.workflow_configurations import WorkflowConfigurationDefaults
from api.services.campaign.campaign_event_protocol import RetryNeededEvent
from api.services.campaign.campaign_orchestrator import CampaignOrchestrator
from api.services.pipecat.carrier_loopback_detector import (
    CarrierLoopbackAnalyzer,
    CarrierLoopbackConfig,
    LoopbackInputGuard,
    LoopbackOutputTap,
)
from pipecat.frames.frames import InputAudioRawFrame, OutputAudioRawFrame, StartFrame
from pipecat.processors.frame_processor import FrameDirection


def _make_speech_like_signal(num_samples: int, seed: int = 42) -> np.ndarray:
    """Create a broadband non-periodic speech-like PCM signal (RMS ~ 0.12)."""
    rng = np.random.default_rng(seed)
    t = np.arange(num_samples, dtype=np.float32) / 8000.0
    # Modulated multi-band noise + frequency sweeps (non-sinusoidal, non-periodic over 20ms)
    carrier = rng.normal(0.0, 0.12, size=num_samples).astype(np.float32)
    envelope = (0.6 + 0.4 * np.sin(2.0 * np.pi * 3.7 * t)).astype(np.float32)
    sig = np.clip(carrier * envelope, -0.95, 0.95)
    return sig


def _float_to_pcm16(arr: np.ndarray) -> bytes:
    return (np.clip(arr, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()


def test_carrier_loopback_detects_192ms_and_jitter_jumps():
    """Exact G.711 loopback at 192.38ms + jitter jumps (132ms -> 212ms) trips within ~1s."""
    cfg = CarrierLoopbackConfig(enabled=True, dry_run=False)
    analyzer = CarrierLoopbackAnalyzer(cfg)

    out_sig = _make_speech_like_signal(24000)  # 3.0s @ 8kHz
    # Feed 200ms outbound chunks paced alongside delayed inbound frames
    chunk = 1600  # 200ms
    lag_1 = 1539  # 192.38ms
    lag_2 = 1699  # 212.38ms (+20ms RTP jump)

    trip_info = None
    for idx in range(0, len(out_sig) - lag_2 - chunk, chunk):
        analyzer.push_outbound_pcm(_float_to_pcm16(out_sig[idx : idx + chunk]), 8000)
        if idx >= lag_2:
            lag = lag_1 if idx < 8000 else lag_2
            in_slice = out_sig[idx - lag : idx - lag + chunk]
            res = analyzer.push_inbound_pcm(_float_to_pcm16(in_slice), 8000)
            if res is not None:
                trip_info = res
                break

    assert trip_info is not None
    tripped, corr, lag_ms = trip_info
    assert tripped is True
    assert corr >= 0.90
    assert 185.0 <= lag_ms <= 220.0
    assert analyzer.tripped is True


def test_speakerphone_echo_and_normal_caller_never_trip():
    """Speakerphone echo (<0.65 corr) and independent human voice must never trigger hangup."""
    cfg = CarrierLoopbackConfig(enabled=True)
    analyzer = CarrierLoopbackAnalyzer(cfg)

    bot_sig = _make_speech_like_signal(24000, seed=1)
    human_sig = _make_speech_like_signal(24000, seed=99)
    chunk = 1600
    lag = 1539

    for idx in range(0, len(bot_sig) - lag - chunk, chunk):
        analyzer.push_outbound_pcm(_float_to_pcm16(bot_sig[idx : idx + chunk]), 8000)
        if idx >= lag:
            # Distorted speakerphone echo (0.35 * echo + 0.65 * independent speech/noise)
            in_slice = 0.35 * bot_sig[idx - lag : idx - lag + chunk] + 0.65 * human_sig[idx : idx + chunk]
            res = analyzer.push_inbound_pcm(_float_to_pcm16(in_slice), 8000)
            assert res is None

    assert analyzer.tripped is False


def test_tonal_dtmf_ringback_ignored():
    """Pure sinusoidal tones (self-correlation > 0.90 at 160 samples) must be skipped."""
    cfg = CarrierLoopbackConfig(enabled=True)
    analyzer = CarrierLoopbackAnalyzer(cfg)

    t = np.arange(20000, dtype=np.float32) / 8000.0
    sine = 0.4 * np.sin(2.0 * np.pi * 440.0 * t).astype(np.float32)
    chunk = 1600
    lag = 1600
    for idx in range(0, len(sine) - lag - chunk, chunk):
        analyzer.push_outbound_pcm(_float_to_pcm16(sine[idx : idx + chunk]), 8000)
        if idx >= lag:
            assert analyzer.push_inbound_pcm(_float_to_pcm16(sine[idx - lag : idx - lag + chunk]), 8000) is None
    assert analyzer.tripped is False


def test_disarms_after_max_monitor_secs():
    """Detector disarms itself cleanly after max_monitor_secs."""
    cfg = CarrierLoopbackConfig(enabled=True, max_monitor_secs=1.0)
    analyzer = CarrierLoopbackAnalyzer(cfg)

    silence = np.zeros(8000, dtype=np.float32)
    analyzer.push_inbound_pcm(_float_to_pcm16(silence), 8000)  # 1.0s
    analyzer.push_inbound_pcm(_float_to_pcm16(silence[:2000]), 8000)  # > 1.0s
    assert analyzer.disarmed is True


def test_16khz_downsampling_supported():
    """16 kHz pipeline audio downsamples cleanly and detects 200ms loopback."""
    cfg = CarrierLoopbackConfig(enabled=True)
    analyzer = CarrierLoopbackAnalyzer(cfg)

    out_16k = _make_speech_like_signal(48000, seed=7)
    chunk = 3200  # 200ms @ 16kHz
    lag = 3200  # 200ms @ 16kHz
    tripped = False
    for idx in range(0, len(out_16k) - lag - chunk, chunk):
        analyzer.push_outbound_pcm(_float_to_pcm16(out_16k[idx : idx + chunk]), 16000)
        if idx >= lag:
            if analyzer.push_inbound_pcm(_float_to_pcm16(out_16k[idx - lag : idx - lag + chunk]), 16000):
                tripped = True
                break
    assert tripped is True


@pytest.mark.asyncio
async def test_loopback_processors_and_single_shot_callback():
    """LoopbackOutputTap + LoopbackInputGuard fire callback once and respect dry_run."""
    analyzer = CarrierLoopbackAnalyzer(CarrierLoopbackConfig(enabled=True, dry_run=False))
    callback = AsyncMock()

    tap = LoopbackOutputTap(analyzer=analyzer)
    guard = LoopbackInputGuard(analyzer=analyzer, on_loopback_detected=callback, workflow_run_id=12491)

    from pipecat.clocks.system_clock import SystemClock
    from pipecat.processors.frame_processor import FrameProcessorSetup
    from pipecat.utils.asyncio.task_manager import TaskManager

    task_manager = TaskManager()
    setup = FrameProcessorSetup(clock=SystemClock(), task_manager=task_manager, pipeline_worker=MagicMock())
    await tap.setup(setup)
    await guard.setup(setup)
    tap.push_frame = AsyncMock()
    guard.push_frame = AsyncMock()

    await tap.process_frame(StartFrame(audio_in_sample_rate=8000, audio_out_sample_rate=8000), FrameDirection.DOWNSTREAM)
    await guard.process_frame(StartFrame(audio_in_sample_rate=8000, audio_out_sample_rate=8000), FrameDirection.DOWNSTREAM)

    sig = _make_speech_like_signal(20000, seed=11)
    chunk = 1600
    lag = 1539
    for idx in range(0, len(sig) - lag - chunk, chunk):
        await tap.process_frame(
            OutputAudioRawFrame(audio=_float_to_pcm16(sig[idx : idx + chunk]), sample_rate=8000, num_channels=1),
            FrameDirection.DOWNSTREAM,
        )
        if idx >= lag:
            await guard.process_frame(
                InputAudioRawFrame(audio=_float_to_pcm16(sig[idx - lag : idx - lag + chunk]), sample_rate=8000, num_channels=1),
                FrameDirection.DOWNSTREAM,
            )

    await asyncio.sleep(0.05)
    assert analyzer.tripped is True
    assert callback.await_count == 1
    await tap.cleanup()
    await guard.cleanup()


def test_schema_defaults_for_carrier_loopback():
    cfg = WorkflowConfigurationDefaults()
    assert cfg.enable_carrier_loopback_detector is True
    assert cfg.carrier_loopback_dry_run is False


@pytest.mark.asyncio
async def test_campaign_orchestrator_fast_retry_on_carrier_loopback(monkeypatch):
    """carrier_loopback retry schedules with <= 30s delay and obeys retry_on_carrier_failure."""
    orchestrator = CampaignOrchestrator(redis_client=MagicMock())
    orchestrator._schedule_retry = AsyncMock()
    orchestrator._mark_final_failure = AsyncMock()

    mock_campaign = MagicMock(
        id=5,
        retry_config={
            "enabled": True,
            "max_retries": 1,
            "retry_delay_seconds": 120,
            "retry_on_carrier_failure": True,
        },
    )
    mock_queued = MagicMock(id=99, campaign_id=5, retry_count=0)

    monkeypatch.setattr(
        "api.services.campaign.campaign_orchestrator.db_client.get_campaign_by_id",
        AsyncMock(return_value=mock_campaign),
    )
    monkeypatch.setattr(
        "api.services.campaign.campaign_orchestrator.db_client.get_queued_run_by_id",
        AsyncMock(return_value=mock_queued),
    )

    event = RetryNeededEvent(campaign_id=5, queued_run_id=99, workflow_run_id=12491, reason="carrier_loopback")
    await orchestrator._handle_retry_event(event)
    orchestrator._schedule_retry.assert_awaited_once_with(mock_queued, "carrier_loopback", 30)
