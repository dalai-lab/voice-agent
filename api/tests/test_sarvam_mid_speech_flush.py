"""Tests for Sarvam non-realtime STT mid-speech flush and cumulative barge-in buffering."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    CancelFrame,
    InterruptionFrame,
    TranscriptionFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.processors.frame_processor import FrameDirection
from pipecat.services.sarvam.stt import SarvamSTTService


def _make_service(model: str = "saaras:v4-legacy", interval: float = 0.05, min_words: int = 2):
    svc = SarvamSTTService(
        api_key="test-key",
        model=model,
        mid_speech_flush_interval_secs=interval,
        mid_speech_flush_min_words=min_words,
        max_mid_speech_flushes=2,
    )
    svc._socket_client = SimpleNamespace(flush=AsyncMock(), send_realtime_flush=AsyncMock())
    svc._is_realtime_active = model in ("saaras:v4", "saaras:v4-realtime", "saaras:v3-realtime")
    svc._has_audio_since_flush = True
    pushed: list = []
    svc.push_frame = AsyncMock(side_effect=lambda frame, direction=FrameDirection.DOWNSTREAM: pushed.append(frame))
    return svc, pushed


@pytest.mark.asyncio
async def test_mid_speech_flush_fires_only_when_bot_and_user_speaking():
    import asyncio

    svc, _ = _make_service("saaras:v4-legacy", interval=0.05)

    # Bot silent -> user speaks -> should NOT flush mid-speech
    await svc.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
    await asyncio.sleep(0.08)
    assert svc._socket_client.flush.await_count == 0

    # Bot starts speaking while user still speaking -> should flush mid-speech
    await svc.process_frame(BotStartedSpeakingFrame(), FrameDirection.UPSTREAM)
    await asyncio.sleep(0.08)
    assert svc._socket_client.flush.await_count >= 1

    await svc.process_frame(CancelFrame(), FrameDirection.DOWNSTREAM)


@pytest.mark.asyncio
async def test_mid_speech_flush_disabled_for_realtime_model():
    import asyncio

    svc, _ = _make_service("saaras:v4", interval=0.05)
    await svc.process_frame(BotStartedSpeakingFrame(), FrameDirection.UPSTREAM)
    await svc.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
    await asyncio.sleep(0.08)
    assert svc._socket_client.flush.await_count == 0
    await svc.process_frame(CancelFrame(), FrameDirection.DOWNSTREAM)


@pytest.mark.asyncio
async def test_cumulative_barge_in_buffer_combines_slow_words():
    svc, pushed = _make_service("saaras:v4-legacy", interval=0.5, min_words=2)
    svc._bot_speaking = True
    svc._user_speaking = True

    msg1 = SimpleNamespace(type="data", data=SimpleNamespace(transcript="Wait", language_code="en-IN"))
    await svc._handle_message(msg1)
    assert not any(isinstance(f, TranscriptionFrame) for f in pushed)
    assert svc._barge_in_pending_text == "Wait"

    msg2 = SimpleNamespace(type="data", data=SimpleNamespace(transcript="stop", language_code="en-IN"))
    await svc._handle_message(msg2)
    t_frames = [f for f in pushed if isinstance(f, TranscriptionFrame)]
    assert len(t_frames) == 1
    assert t_frames[0].text == "Wait stop"
    assert svc._barge_in_pending_text == ""


@pytest.mark.asyncio
async def test_pending_barge_in_flushes_on_bot_stop():
    svc, pushed = _make_service("saaras:v4-legacy", interval=0.5, min_words=2)
    svc._bot_speaking = True
    svc._user_speaking = True

    msg1 = SimpleNamespace(type="data", data=SimpleNamespace(transcript="Hello", language_code="en-IN"))
    await svc._handle_message(msg1)
    assert svc._barge_in_pending_text == "Hello"

    await svc.process_frame(VADUserStoppedSpeakingFrame(), FrameDirection.DOWNSTREAM)
    await svc.process_frame(BotStoppedSpeakingFrame(), FrameDirection.UPSTREAM)

    t_frames = [f for f in pushed if isinstance(f, TranscriptionFrame)]
    assert len(t_frames) == 1
    assert t_frames[0].text == "Hello"


@pytest.mark.asyncio
async def test_interruption_cancels_mid_speech_flush_task():
    svc, _ = _make_service("saaras:v4-legacy", interval=0.5)
    await svc.process_frame(BotStartedSpeakingFrame(), FrameDirection.UPSTREAM)
    await svc.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
    assert svc._mid_speech_flush_task is not None

    await svc.process_frame(InterruptionFrame(), FrameDirection.DOWNSTREAM)
    assert svc._mid_speech_flush_task is None
