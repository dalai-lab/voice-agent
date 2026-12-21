"""Regression tests for interruptible EndCall nodes and return-to-previous-node."""

import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest
from pipecat.clocks.system_clock import SystemClock
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    StartFrame,
    TranscriptionFrame,
)
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMUserAggregator,
    LLMUserAggregatorParams,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessorSetup
from pipecat.turns.user_start import MinWordsUserTurnStartStrategy
from pipecat.turns.user_turn_strategies import UserTurnStrategies
from pipecat.utils.asyncio.task_manager import TaskManager, TaskManagerParams
from pipecat.utils.enums import EndTaskReason
from pipecat.utils.time import time_now_iso8601

from api.services.workflow.dto import ReactFlowDTO
from api.services.workflow.node_specs import get_spec
from api.services.workflow.pipecat_engine import PipecatEngine
from api.services.workflow.workflow_graph import WorkflowGraph


def _build_workflow(*, end_allow_interrupt: bool | None = None) -> WorkflowGraph:
    end_data: dict = {
        "name": "End Call",
        "prompt": "Thank the caller and say goodbye.",
        "is_end": True,
    }
    if end_allow_interrupt is not None:
        end_data["allow_interrupt"] = end_allow_interrupt

    dto = ReactFlowDTO.model_validate(
        {
            "nodes": [
                {
                    "id": "start",
                    "type": "startCall",
                    "position": {"x": 0, "y": 0},
                    "data": {
                        "name": "Start Call",
                        "prompt": "Greet the caller.",
                        "is_start": True,
                        "allow_interrupt": True,
                    },
                },
                {
                    "id": "sales",
                    "type": "agentNode",
                    "position": {"x": 200, "y": 0},
                    "data": {
                        "name": "Sales",
                        "prompt": "Ask about sales experience.",
                        "allow_interrupt": True,
                    },
                },
                {
                    "id": "end",
                    "type": "endCall",
                    "position": {"x": 400, "y": 0},
                    "data": end_data,
                },
            ],
            "edges": [
                {
                    "id": "e1",
                    "source": "start",
                    "target": "sales",
                    "data": {"label": "go_sales", "condition": "proceed"},
                },
                {
                    "id": "e2",
                    "source": "sales",
                    "target": "end",
                    "data": {"label": "go_end", "condition": "done"},
                },
            ],
        }
    )
    return WorkflowGraph(dto)


def _make_engine(workflow: WorkflowGraph) -> PipecatEngine:
    llm = MagicMock()
    llm.register_function = MagicMock()
    ctx = LLMContext()
    engine = PipecatEngine(
        llm=llm,
        context=ctx,
        workflow=workflow,
        call_context_vars={},
        workflow_run_id=None,
    )
    engine.task = MagicMock()
    engine.task.queue_frame = AsyncMock()
    engine._update_llm_context = AsyncMock()
    engine.end_call_with_reason = AsyncMock()
    return engine


class TestEndCallSpecAndBackwardsCompatibility:
    def test_end_call_spec_exposes_allow_interrupt_default_false(self):
        spec = get_spec("endCall")
        assert spec is not None
        prop = next((p for p in spec.properties if p.name == "allow_interrupt"), None)
        assert prop is not None
        assert prop.default is False
        assert spec.graph_constraints.max_outgoing == 0

    def test_legacy_end_call_omitting_allow_interrupt_defaults_false(self):
        wf = _build_workflow(end_allow_interrupt=None)
        assert wf.nodes["end"].allow_interrupt is False
        assert wf.nodes["end"].is_end is True

    def test_end_call_with_allow_interrupt_true(self):
        wf = _build_workflow(end_allow_interrupt=True)
        assert wf.nodes["end"].allow_interrupt is True


class TestEndCallInterruptionRuntime:
    @pytest.mark.asyncio
    async def test_default_end_call_mutes_while_speaking(self):
        engine = _make_engine(_build_workflow(end_allow_interrupt=False))
        await engine.set_node("sales")
        await engine.set_node("end")

        muted = await engine.should_mute_user(BotStartedSpeakingFrame())
        assert muted is True

    @pytest.mark.asyncio
    async def test_interruptible_end_call_unmuted_and_hangs_up_after_grace(self):
        engine = _make_engine(_build_workflow(end_allow_interrupt=True))
        engine._END_CALL_POST_TTS_GRACE_SECONDS = 0.05
        engine._END_CALL_SILENCE_FALLBACK_SECONDS = 5.0

        await engine.set_node("sales")
        await engine.set_node("end")
        engine._arm_interruptible_end_call()

        muted = await engine.should_mute_user(BotStartedSpeakingFrame())
        assert muted is False

        await engine.should_mute_user(BotStoppedSpeakingFrame())
        assert engine.end_call_with_reason.await_count == 0

        await asyncio.sleep(0.1)
        engine.end_call_with_reason.assert_awaited_once_with(
            EndTaskReason.USER_QUALIFIED.value
        )

    @pytest.mark.asyncio
    async def test_min_words_batch_transcript_retained_when_fallback_disabled(self):
        ctx = LLMContext()
        agg = LLMUserAggregator(
            ctx,
            params=LLMUserAggregatorParams(
                user_turn_strategies=UserTurnStrategies(
                    start=[
                        MinWordsUserTurnStartStrategy(
                            min_words=2,
                            allow_transcription_fallback=False,
                        )
                    ],
                ),
                allow_transcription_fallback=False,
            ),
        )
        task_manager = TaskManager()
        task_manager.setup(TaskManagerParams(loop=asyncio.get_running_loop()))
        await agg.setup(
            FrameProcessorSetup(
                clock=SystemClock(),
                task_manager=task_manager,
                pipeline_worker=MagicMock(),
            )
        )
        agg.push_frame = AsyncMock()
        await agg.process_frame(StartFrame(), FrameDirection.DOWNSTREAM)
        await agg.process_frame(BotStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)

        await agg.process_frame(
            TranscriptionFrame(
                text="आप क्या कर सकते हैं?",
                user_id="user",
                timestamp=time_now_iso8601(),
            ),
            FrameDirection.DOWNSTREAM,
        )

        assert agg._user_turn_controller.has_active_user_turn is True
        assert "".join(p.text for p in agg._aggregation) == "आप क्या कर सकते हैं?"
        await agg.cleanup()

    @pytest.mark.asyncio
    async def test_transition_speech_finish_does_not_trigger_hangup(self):
        engine = _make_engine(_build_workflow(end_allow_interrupt=True))
        engine._END_CALL_POST_TTS_GRACE_SECONDS = 0.05
        engine._END_CALL_SILENCE_FALLBACK_SECONDS = 5.0

        await engine.set_node("sales")
        engine._queued_speech_mute_state = "waiting"
        await engine.set_node("end")
        engine._arm_interruptible_end_call()

        # Transition speech starts and stops -> must NOT hang up
        assert await engine.should_mute_user(BotStartedSpeakingFrame()) is True
        await engine.should_mute_user(BotStoppedSpeakingFrame())
        await asyncio.sleep(0.1)
        assert engine.end_call_with_reason.await_count == 0

        # EndCall goodbye starts and stops -> MUST hang up
        assert await engine.should_mute_user(BotStartedSpeakingFrame()) is False
        await engine.should_mute_user(BotStoppedSpeakingFrame())
        await asyncio.sleep(0.1)
        engine.end_call_with_reason.assert_awaited_once_with(
            EndTaskReason.USER_QUALIFIED.value
        )

    @pytest.mark.asyncio
    async def test_min_words_batch_transcript_retained_when_fallback_disabled(self):
        ctx = LLMContext()
        agg = LLMUserAggregator(
            ctx,
            params=LLMUserAggregatorParams(
                user_turn_strategies=UserTurnStrategies(
                    start=[
                        MinWordsUserTurnStartStrategy(
                            min_words=2,
                            allow_transcription_fallback=False,
                        )
                    ],
                ),
                allow_transcription_fallback=False,
            ),
        )
        task_manager = TaskManager()
        task_manager.setup(TaskManagerParams(loop=asyncio.get_running_loop()))
        await agg.setup(
            FrameProcessorSetup(
                clock=SystemClock(),
                task_manager=task_manager,
                pipeline_worker=MagicMock(),
            )
        )
        agg.push_frame = AsyncMock()
        await agg.process_frame(StartFrame(), FrameDirection.DOWNSTREAM)
        await agg.process_frame(BotStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)

        await agg.process_frame(
            TranscriptionFrame(
                text="आप क्या कर सकते हैं?",
                user_id="user",
                timestamp=time_now_iso8601(),
            ),
            FrameDirection.DOWNSTREAM,
        )

        assert agg._user_turn_controller.has_active_user_turn is True
        assert "".join(p.text for p in agg._aggregation) == "आप क्या कर सकते हैं?"
        await agg.cleanup()

    @pytest.mark.asyncio
    async def test_multi_sentence_tts_gap_cancels_grace_hangup(self):
        engine = _make_engine(_build_workflow(end_allow_interrupt=True))
        engine._END_CALL_POST_TTS_GRACE_SECONDS = 0.08
        engine._END_CALL_SILENCE_FALLBACK_SECONDS = 5.0

        await engine.set_node("sales")
        await engine.set_node("end")
        engine._arm_interruptible_end_call()

        # Sentence 1 finishes -> arms grace timer
        await engine.should_mute_user(BotStartedSpeakingFrame())
        await engine.should_mute_user(BotStoppedSpeakingFrame())
        await asyncio.sleep(0.02)

        # Sentence 2 starts inside grace window -> cancels grace hangup
        await engine.should_mute_user(BotStartedSpeakingFrame())
        await asyncio.sleep(0.1)
        assert engine.end_call_with_reason.await_count == 0

        # Sentence 2 finishes -> now hangs up
        await engine.should_mute_user(BotStoppedSpeakingFrame())
        await asyncio.sleep(0.12)
        engine.end_call_with_reason.assert_awaited_once_with(
            EndTaskReason.USER_QUALIFIED.value
        )

    @pytest.mark.asyncio
    async def test_interruption_cancels_hangup_and_returns_to_previous_node(self):
        engine = _make_engine(_build_workflow(end_allow_interrupt=True))
        engine._END_CALL_POST_TTS_GRACE_SECONDS = 0.08
        engine._END_CALL_SILENCE_FALLBACK_SECONDS = 5.0

        await engine.set_node("sales")
        await engine.set_node("end")
        engine._arm_interruptible_end_call()

        await engine.should_mute_user(BotStartedSpeakingFrame())
        await engine.should_mute_user(BotStoppedSpeakingFrame())

        # Retroactive tail / mid-goodbye turn start fires inside grace window
        await engine.handle_user_turn_started_on_end_call()
        # Duplicate call in same turn is a no-op
        await engine.handle_user_turn_started_on_end_call()

        await asyncio.sleep(0.12)
        assert engine._current_node.id == "sales"
        assert engine._end_call_interrupt_count == 1
        assert engine.end_call_with_reason.await_count == 0

    @pytest.mark.asyncio
    async def test_max_interrupt_cap_mutes_on_third_entry(self):
        engine = _make_engine(_build_workflow(end_allow_interrupt=True))
        engine._END_CALL_SILENCE_FALLBACK_SECONDS = 5.0

        for _ in range(engine._MAX_END_CALL_INTERRUPTS):
            await engine.set_node("sales")
            await engine.set_node("end")
            engine._arm_interruptible_end_call()
            await engine.handle_user_turn_started_on_end_call()

        assert engine._end_call_interrupt_count == engine._MAX_END_CALL_INTERRUPTS
        await engine.set_node("end")
        assert await engine.should_mute_user(BotStartedSpeakingFrame()) is True
        engine._cancel_end_call_timers()

    @pytest.mark.asyncio
    async def test_silence_fallback_ends_call_if_no_tts_emitted(self):
        engine = _make_engine(_build_workflow(end_allow_interrupt=True))
        engine._END_CALL_SILENCE_FALLBACK_SECONDS = 0.05

        await engine.set_node("sales")
        await engine.set_node("end")
        engine._arm_interruptible_end_call()

        await asyncio.sleep(0.1)
        engine.end_call_with_reason.assert_awaited_once_with(
            EndTaskReason.USER_QUALIFIED.value
        )

    @pytest.mark.asyncio
    async def test_min_words_batch_transcript_retained_when_fallback_disabled(self):
        ctx = LLMContext()
        agg = LLMUserAggregator(
            ctx,
            params=LLMUserAggregatorParams(
                user_turn_strategies=UserTurnStrategies(
                    start=[
                        MinWordsUserTurnStartStrategy(
                            min_words=2,
                            allow_transcription_fallback=False,
                        )
                    ],
                ),
                allow_transcription_fallback=False,
            ),
        )
        task_manager = TaskManager()
        task_manager.setup(TaskManagerParams(loop=asyncio.get_running_loop()))
        await agg.setup(
            FrameProcessorSetup(
                clock=SystemClock(),
                task_manager=task_manager,
                pipeline_worker=MagicMock(),
            )
        )
        agg.push_frame = AsyncMock()
        await agg.process_frame(StartFrame(), FrameDirection.DOWNSTREAM)
        await agg.process_frame(BotStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)

        await agg.process_frame(
            TranscriptionFrame(
                text="आप क्या कर सकते हैं?",
                user_id="user",
                timestamp=time_now_iso8601(),
            ),
            FrameDirection.DOWNSTREAM,
        )

        assert agg._user_turn_controller.has_active_user_turn is True
        assert "".join(p.text for p in agg._aggregation) == "आप क्या कर सकते हैं?"
        await agg.cleanup()
