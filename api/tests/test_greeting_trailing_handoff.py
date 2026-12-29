"""Unit tests for trailing-edge greeting buffering and late-STT handoff in LLMUserAggregator."""

import asyncio
import time

import pytest

from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    CancelFrame,
    EndFrame,
    Frame,
    LLMContextFrame,
    StartFrame,
    TranscriptionFrame,
    UserStartedSpeakingFrame,
    VADUserStartedSpeakingFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.task import PipelineParams, PipelineTask
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.turns.user_mute import (
    CallbackUserMuteStrategy,
    MuteUntilFirstBotCompleteUserMuteStrategy,
)
from pipecat.turns.user_start import MinWordsUserTurnStartStrategy
from pipecat.turns.user_stop import SpeechTimeoutUserTurnStopStrategy
from pipecat.turns.user_turn_strategies import UserTurnStrategies


class FrameCollector(FrameProcessor):
    def __init__(self):
        super().__init__()
        self.frames: list[Frame] = []

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        self.frames.append(frame)
        await self.push_frame(frame, direction)


def _build_aggregator(
    *,
    allow_interrupt: bool = False,
    mute_pipeline_ref: list[bool] | None = None,
):
    context = LLMContext([{"role": "system", "content": "sys"}])
    bot_speaking_ref = [False]
    mute_pipeline_ref = mute_pipeline_ref or [False]

    async def should_mute(frame: Frame) -> bool:
        if isinstance(frame, BotStartedSpeakingFrame):
            bot_speaking_ref[0] = True
        elif isinstance(frame, BotStoppedSpeakingFrame):
            bot_speaking_ref[0] = False
        if mute_pipeline_ref[0]:
            return True
        return bot_speaking_ref[0] and not allow_interrupt

    pair = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(
            user_turn_strategies=UserTurnStrategies(
                start=[MinWordsUserTurnStartStrategy(min_words=2)],
                stop=[SpeechTimeoutUserTurnStopStrategy(user_speech_timeout=0.05)],
            ),
            user_mute_strategies=[
                MuteUntilFirstBotCompleteUserMuteStrategy(),
                CallbackUserMuteStrategy(should_mute_callback=should_mute),
            ],
            allow_transcription_fallback=False,
        ),
    )
    collector = FrameCollector()
    pipeline = Pipeline([pair.user(), collector])
    task = PipelineTask(pipeline, params=PipelineParams(enable_heartbeats=False))
    return pair, context, collector, task


@pytest.mark.asyncio
async def test_greeting_trailing_transcription_flushes_on_bot_stopped_speaking():
    """Fast 'Yes.' spoken right before BotStoppedSpeakingFrame must flush and trigger LLMContextFrame."""
    pair, context, collector, task = _build_aggregator(allow_interrupt=False)

    async def driver():
        await asyncio.sleep(0.02)
        await task.queue_frame(BotStartedSpeakingFrame())
        await asyncio.sleep(0.02)
        # Caller says "Yes." during trailing greeting window while muted
        await task.queue_frame(VADUserStartedSpeakingFrame())
        await task.queue_frame(TranscriptionFrame(text="Yes.", user_id="user", timestamp=""))
        await asyncio.sleep(0.02)
        # Must not trigger LLMContextFrame while greeting is still speaking
        assert not any(isinstance(f, LLMContextFrame) for f in collector.frames)

        # Greeting finishes -> unmutes and flushes "Yes."
        await task.queue_frame(BotStoppedSpeakingFrame())
        await asyncio.sleep(0.15)
        await task.queue_frame(EndFrame())

    runner = PipelineRunner(handle_sigint=False)
    await asyncio.gather(runner.run(task), driver())

    ctx_frames = [f for f in collector.frames if isinstance(f, LLMContextFrame)]
    assert len(ctx_frames) == 1
    assert any(
        m.get("role") == "user" and "Yes." in str(m.get("content"))
        for m in context.messages
    )


@pytest.mark.asyncio
async def test_greeting_late_stt_grace_window_catches_delayed_transcript():
    """If VAD was muted during greeting and STT arrives 0.1s after BotStoppedSpeakingFrame, still trigger LLM."""
    pair, context, collector, task = _build_aggregator(allow_interrupt=True)

    async def driver():
        await asyncio.sleep(0.02)
        await task.queue_frame(BotStartedSpeakingFrame())
        await asyncio.sleep(0.02)
        # VAD fires right at end of greeting (muted), STT hasn't returned yet
        await task.queue_frame(VADUserStartedSpeakingFrame())
        await asyncio.sleep(0.02)
        await task.queue_frame(BotStoppedSpeakingFrame())
        await asyncio.sleep(0.05)
        # Chunked STT returns "Yes." after BotStoppedSpeakingFrame unmuted
        await task.queue_frame(TranscriptionFrame(text="Yes.", user_id="user", timestamp=""))
        await asyncio.sleep(0.15)
        await task.queue_frame(EndFrame())

    runner = PipelineRunner(handle_sigint=False)
    await asyncio.gather(runner.run(task), driver())

    ctx_frames = [f for f in collector.frames if isinstance(f, LLMContextFrame)]
    assert len(ctx_frames) == 1
    assert any(
        m.get("role") == "user" and "Yes." in str(m.get("content"))
        for m in context.messages
    )


@pytest.mark.asyncio
async def test_greeting_pre_bot_started_or_muted_pipeline_does_not_flush():
    """Pre-greeting speech (before BotStartedSpeakingFrame) and shutdown-muted calls must not flush."""
    mute_pipeline_ref = [True]
    pair, context, collector, task = _build_aggregator(
        allow_interrupt=False,
        mute_pipeline_ref=mute_pipeline_ref,
    )

    async def driver():
        await asyncio.sleep(0.02)
        # Pre-greeting speech during delayed_start -> ignored
        await task.queue_frame(TranscriptionFrame(text="Hello?", user_id="user", timestamp=""))
        await asyncio.sleep(0.02)
        await task.queue_frame(BotStartedSpeakingFrame())
        await asyncio.sleep(0.02)
        await task.queue_frame(TranscriptionFrame(text="Yes.", user_id="user", timestamp=""))
        await asyncio.sleep(0.02)
        # Pipeline is still muted via CallbackUserMuteStrategy (e.g. hangup/voicemail) -> must discard
        await task.queue_frame(BotStoppedSpeakingFrame())
        await asyncio.sleep(0.15)
        await task.queue_frame(CancelFrame())

    runner = PipelineRunner(handle_sigint=False)
    await asyncio.gather(runner.run(task), driver())

    assert not any(isinstance(f, LLMContextFrame) for f in collector.frames)
    assert not any(m.get("role") == "user" for m in context.messages)
