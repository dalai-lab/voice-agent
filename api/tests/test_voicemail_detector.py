"""Tests for understanding voicemail detector behavior with user aggregator and LLM.

This module tests the interaction between the voicemail detector, user aggregator,
and LLM in a pipeline. It demonstrates how the voicemail detector classifies
incoming speech as CONVERSATION or VOICEMAIL and how the main LLM responds.
"""

import asyncio

import pytest
from pipecat.extensions.voicemail.voicemail_detector import VoicemailDetector
from pipecat.frames.frames import (
    CancelFrame,
    EndWorkerFrame,
    Frame,
    FunctionCallFromLLM,
    FunctionCallInProgressFrame,
    FunctionCallResultFrame,
    FunctionCallsStartedFrame,
    LLMContextFrame,
    TranscriptionFrame,
    UserStartedSpeakingFrame,
    UserStoppedSpeakingFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMAssistantAggregatorParams,
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.services.llm_service import FunctionCallParams
from pipecat.tests import MockLLMService
from pipecat.tests.utils import SleepFrame, run_test
from pipecat.turns.user_start import ExternalUserTurnStartStrategy
from pipecat.turns.user_stop import (
    ExternalUserTurnStopStrategy,
)
from pipecat.turns.user_turn_strategies import UserTurnStrategies
from pipecat.utils.time import time_now_iso8601

from api.services.pipecat.worker_runner import run_pipeline_worker


class FrameInjector(FrameProcessor):
    """Simple processor that can inject frames into the pipeline."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self._frames_to_inject: list[Frame] = []

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        await self.push_frame(frame, direction)

    async def inject_frame(
        self, frame: Frame, direction: FrameDirection = FrameDirection.DOWNSTREAM
    ):
        """Inject a frame into the pipeline."""
        await self.push_frame(frame, direction)


class FrameCounter:
    """Helper to count specific frame types seen by a processor."""

    def __init__(self):
        self.user_stopped_speaking_count = 0
        self.user_started_speaking_count = 0

    def wrap_process_frame(self, original_process_frame):
        """Wrap a process_frame method to count UserStoppedSpeakingFrame."""

        async def wrapped(frame: Frame, direction: FrameDirection):
            if isinstance(frame, UserStoppedSpeakingFrame):
                self.user_stopped_speaking_count += 1
            elif isinstance(frame, UserStartedSpeakingFrame):
                self.user_started_speaking_count += 1
            return await original_process_frame(frame, direction)

        return wrapped


class TestVoicemailDetectorWithUserAggregator:
    """Test scenarios with voicemail detector and user aggregator."""

    @pytest.mark.asyncio
    async def test_voicemail_detector_conversation_flow(self):
        """Test: Voicemail detector classifies as CONVERSATION and main LLM responds.

        This test bench shows the flow:
        1. User starts speaking, sends transcription, stops speaking
        2. Voicemail detector's internal LLM classifies as "CONVERSATION"
        3. Main LLM generates response text
        4. Second user turn with transcription
        5. Main LLM runs once more for the second turn

        Pipeline structure mirrors run_pipeline.py:
        injector -> voicemail_detector.detector() -> user_aggregator
                 -> voicemail_detector.llm_gate() -> main_llm -> assistant_aggregator
        """
        context = LLMContext()

        # The injector supplies explicit user-turn boundary frames, matching an
        # STT service that owns turn detection. Use external strategies here so
        # the main aggregator does not broadcast a duplicate upstream
        # UserStartedSpeakingFrame into the voicemail classifier branch.
        user_turn_strategies = UserTurnStrategies(
            start=[ExternalUserTurnStartStrategy()],
            stop=[ExternalUserTurnStopStrategy()],
        )

        user_params = LLMUserAggregatorParams(
            user_turn_strategies=user_turn_strategies,
        )

        assistant_params = LLMAssistantAggregatorParams()

        context_aggregator = LLMContextAggregatorPair(
            context, assistant_params=assistant_params, user_params=user_params
        )
        user_context_aggregator = context_aggregator.user()
        assistant_context_aggregator = context_aggregator.assistant()

        # The first generation responds after CONVERSATION classification.
        # The mock's second generation is intentionally empty.
        main_llm_steps = [
            MockLLMService.create_text_chunks(text="Hello! I'm here to help you today.")
        ]
        main_llm = MockLLMService(mock_steps=main_llm_steps, chunk_delay=0.001)

        # Create mock LLM for voicemail classification
        # First response: "CONVERSATION" to close the voicemail gate
        voicemail_classification_steps = [
            MockLLMService.create_text_chunks(text="CONVERSATION"),
        ]
        voicemail_llm = MockLLMService(
            mock_steps=voicemail_classification_steps, chunk_delay=0.001
        )

        # Create voicemail detector with the classification LLM
        voicemail_detector = VoicemailDetector(
            llm=voicemail_llm,
        )

        # Set up frame counter to track UserStoppedSpeakingFrame in voicemail detector's user aggregator
        voicemail_user_aggregator = voicemail_detector._context_aggregator.user()
        frame_counter = FrameCounter()
        original_process_frame = voicemail_user_aggregator.process_frame
        voicemail_user_aggregator.process_frame = frame_counter.wrap_process_frame(
            original_process_frame
        )

        # Build pipeline similar to run_pipeline.py structure
        injector = FrameInjector()
        pipeline = Pipeline(
            [
                injector,
                voicemail_detector.detector(),  # Classification parallel pipeline
                user_context_aggregator,
                voicemail_detector.llm_gate(),
                main_llm,
                assistant_context_aggregator,
            ]
        )

        task = PipelineWorker(pipeline, params=PipelineParams(), enable_rtvi=False)

        async def run_pipeline():
            await run_pipeline_worker(task)

        async def inject_frames():
            await asyncio.sleep(0.05)

            # === First user turn ===
            # This triggers voicemail classification AND main LLM response
            await injector.inject_frame(UserStartedSpeakingFrame())
            await asyncio.sleep(0)
            await injector.inject_frame(
                TranscriptionFrame("First User Speech", "user-123", time_now_iso8601())
            )
            await asyncio.sleep(0.05)
            await injector.inject_frame(UserStoppedSpeakingFrame())

            # Wait for voicemail classification and the first main-LLM response
            # before starting another externally controlled turn.
            async with asyncio.timeout(1.0):
                while (
                    voicemail_llm.get_current_step() < 1
                    or main_llm.get_current_step() < 1
                ):
                    await asyncio.sleep(0.01)

            # === Second user turn ===
            await injector.inject_frame(UserStartedSpeakingFrame())

            await asyncio.sleep(0)
            await injector.inject_frame(
                TranscriptionFrame(
                    "Second User Speech",
                    "user-123",
                    time_now_iso8601(),
                )
            )

            await asyncio.sleep(0.05)
            await injector.inject_frame(UserStoppedSpeakingFrame())

            async with asyncio.timeout(1.0):
                while main_llm.get_current_step() < 2:
                    await asyncio.sleep(0.01)
            await injector.inject_frame(
                EndWorkerFrame(), direction=FrameDirection.UPSTREAM
            )

        await asyncio.gather(run_pipeline(), inject_frames())

        # Assert voicemail LLM was called once for classification
        assert voicemail_llm.get_current_step() == 1

        # Assert main LLM was called twice (once per user turn)
        assert main_llm.get_current_step() == 2

        # Assert voicemail detector's user aggregator saw UserStoppedSpeakingFrame only once
        # (because the classifier gate closes after CONVERSATION classification,
        # blocking subsequent frames from reaching the voicemail branch)
        assert frame_counter.user_stopped_speaking_count == 1, (
            f"Expected voicemail detector's user aggregator to see UserStoppedSpeakingFrame once, "
            f"but saw it {frame_counter.user_stopped_speaking_count} times"
        )

        # The externally controlled main aggregator does not echo another start
        # frame upstream, and the classifier gate blocks the second turn.
        assert frame_counter.user_started_speaking_count == 1, (
            f"Expected voicemail detector's user aggregator to see UserStartedSpeakingFrame once, "
            f"but saw it {frame_counter.user_started_speaking_count} times"
        )

        # Assert the classifier gate is closed after classification
        assert voicemail_detector._classifier_gate._gate_opened is False, (
            "Expected classifier gate to be closed after CONVERSATION classification"
        )

        # Assert the classifier gate is closed after classification
        assert voicemail_detector._classifier_upstream_gate._gate_open is False, (
            "Expected classifier upstream gate to be closed after CONVERSATION classification"
        )

    @pytest.mark.asyncio
    async def test_voicemail_drops_context_frames_created_during_teardown(self):
        """A late context flush after voicemail detection must not run the main LLM."""
        main_context = LLMContext()
        main_context.add_message({"role": "user", "content": "Please leave a message"})
        main_llm = MockLLMService(
            mock_steps=[
                MockLLMService.create_text_chunks("This must not be generated.")
            ],
            chunk_delay=0.001,
        )
        voicemail_llm = MockLLMService(
            mock_steps=[MockLLMService.create_text_chunks("VOICEMAIL")],
            chunk_delay=0.001,
        )
        voicemail_detector = VoicemailDetector(llm=voicemail_llm)

        injector = FrameInjector()
        teardown_context_injector = FrameInjector()
        pipeline = Pipeline(
            [
                injector,
                voicemail_detector.detector(),
                teardown_context_injector,
                voicemail_detector.llm_gate(),
                main_llm,
            ]
        )
        task = PipelineWorker(pipeline, params=PipelineParams(), enable_rtvi=False)
        teardown_context_injected = asyncio.Event()

        @voicemail_detector.event_handler("on_voicemail_detected")
        async def on_voicemail_detected(_processor):
            # CancelFrame handling can flush pending user text into an
            # LLMContextFrame after the voicemail decision has already been made.
            async with asyncio.timeout(1.0):
                while voicemail_detector._llm_gate._gating_active:
                    await asyncio.sleep(0)
            await teardown_context_injector.inject_frame(LLMContextFrame(main_context))
            teardown_context_injected.set()

        async def inject_frames():
            await asyncio.sleep(0.05)
            await injector.inject_frame(UserStartedSpeakingFrame())
            await injector.inject_frame(
                TranscriptionFrame(
                    "Your service is not available right now.",
                    "user-123",
                    time_now_iso8601(),
                )
            )
            await injector.inject_frame(UserStoppedSpeakingFrame())

            async with asyncio.timeout(1.0):
                await teardown_context_injected.wait()
            await asyncio.sleep(0.05)
            await task.queue_frame(CancelFrame(reason="voicemail_detected"))

        await asyncio.gather(run_pipeline_worker(task), inject_frames())

        assert voicemail_llm.get_current_step() == 1
        assert main_llm.get_current_step() == 0

    @pytest.mark.asyncio
    async def test_function_result_after_conversation_does_not_retrigger_classifier(
        self,
    ):
        """A main-LLM tool result must not invoke the voicemail classifier again."""
        context = LLMContext()
        context_aggregator = LLMContextAggregatorPair(
            context,
            user_params=LLMUserAggregatorParams(
                user_turn_strategies=UserTurnStrategies(
                    start=[ExternalUserTurnStartStrategy()],
                    stop=[ExternalUserTurnStopStrategy()],
                )
            ),
        )

        main_llm = MockLLMService(
            mock_steps=[
                MockLLMService.create_function_call_chunks(
                    "lookup",
                    {"query": "test"},
                ),
                MockLLMService.create_text_chunks("Tool result handled."),
            ],
            chunk_delay=0.001,
        )

        async def lookup(params: FunctionCallParams):
            await params.result_callback({"status": "ok"})

        main_llm.register_function("lookup", lookup)

        voicemail_llm = MockLLMService(
            mock_steps=[
                MockLLMService.create_text_chunks("CONVERSATION"),
                MockLLMService.create_text_chunks("VOICEMAIL"),
            ],
            chunk_delay=0.001,
        )
        voicemail_detector = VoicemailDetector(llm=voicemail_llm)
        voicemail_events = []

        @voicemail_detector.event_handler("on_voicemail_detected")
        async def on_voicemail_detected(_processor):
            voicemail_events.append(True)

        injector = FrameInjector()
        pipeline = Pipeline(
            [
                injector,
                voicemail_detector.detector(),
                context_aggregator.user(),
                voicemail_detector.llm_gate(),
                main_llm,
                context_aggregator.assistant(),
            ]
        )
        task = PipelineWorker(pipeline, params=PipelineParams(), enable_rtvi=False)

        async def inject_frames():
            await asyncio.sleep(0.05)
            await injector.inject_frame(UserStartedSpeakingFrame())
            await asyncio.sleep(0.01)
            await injector.inject_frame(
                TranscriptionFrame("Hello", "user-123", time_now_iso8601())
            )
            await asyncio.sleep(0.05)
            await injector.inject_frame(UserStoppedSpeakingFrame())

            async with asyncio.timeout(1.0):
                while main_llm.get_current_step() < 2:
                    await asyncio.sleep(0.01)

            await injector.inject_frame(
                EndWorkerFrame(), direction=FrameDirection.UPSTREAM
            )

        await asyncio.gather(run_pipeline_worker(task), inject_frames())

        assert voicemail_llm.get_current_step() == 1
        assert main_llm.get_current_step() == 2
        assert voicemail_events == []

    @pytest.mark.asyncio
    async def test_function_result_before_speech_does_not_trigger_classifier(self):
        """Tool frames alone must not invoke voicemail classification."""
        voicemail_llm = MockLLMService(
            mock_steps=[MockLLMService.create_text_chunks("VOICEMAIL")],
            chunk_delay=0.001,
        )
        voicemail_detector = VoicemailDetector(llm=voicemail_llm)
        function_call = FunctionCallFromLLM(
            function_name="lookup",
            tool_call_id="call-1",
            arguments={"query": "test"},
            context=None,
        )

        await run_test(
            voicemail_detector.detector(),
            frames_to_send=[
                FunctionCallsStartedFrame(function_calls=[function_call]),
                FunctionCallInProgressFrame(
                    function_name="lookup",
                    tool_call_id="call-1",
                    arguments={"query": "test"},
                    cancel_on_interruption=True,
                ),
                FunctionCallResultFrame(
                    function_name="lookup",
                    tool_call_id="call-1",
                    arguments={"query": "test"},
                    result={"status": "ok"},
                ),
                SleepFrame(sleep=0.1),
            ],
            frames_to_send_direction=FrameDirection.UPSTREAM,
        )

        assert voicemail_llm.get_current_step() == 0
        assert voicemail_detector._context.messages == []


@pytest.mark.asyncio
async def test_mailbox_message_mode_fires_mailbox_event():
    """In mailbox_message_mode, VOICEMAIL_MAILBOX triggers on_voicemail_mailbox_detected."""
    voicemail_llm = MockLLMService(
        mock_steps=[MockLLMService.create_text_chunks("VOICEMAIL_MAILBOX")],
        chunk_delay=0.001,
    )
    detector = VoicemailDetector(llm=voicemail_llm, mailbox_message_mode=True)

    mailbox_detected = False
    carrier_detected = False
    generic_detected = False
    done_event = asyncio.Event()

    @detector.event_handler("on_voicemail_mailbox_detected")
    async def _on_mailbox(_proc):
        nonlocal mailbox_detected
        mailbox_detected = True
        done_event.set()

    @detector.event_handler("on_voicemail_carrier_detected")
    async def _on_carrier(_proc):
        nonlocal carrier_detected
        carrier_detected = True
        done_event.set()

    @detector.event_handler("on_voicemail_detected")
    async def _on_generic(_proc):
        nonlocal generic_detected
        generic_detected = True
        done_event.set()

    injector = FrameInjector()
    pipeline = Pipeline([injector, detector.detector()])
    task = PipelineWorker(pipeline, params=PipelineParams(), enable_rtvi=False)

    async def _run():
        await asyncio.sleep(0.05)
        await injector.inject_frame(UserStartedSpeakingFrame())
        await injector.inject_frame(
            TranscriptionFrame(
                text="Hi you reached John, leave a message",
                user_id="u1",
                timestamp=time_now_iso8601(),
            )
        )
        await injector.inject_frame(UserStoppedSpeakingFrame())
        await asyncio.wait_for(done_event.wait(), timeout=2.0)
        await task.queue_frame(CancelFrame())

    await asyncio.gather(run_pipeline_worker(task), _run())

    assert mailbox_detected is True
    assert carrier_detected is False
    assert generic_detected is False


@pytest.mark.asyncio
async def test_mailbox_message_mode_fires_carrier_event():
    """In mailbox_message_mode, VOICEMAIL_CARRIER triggers on_voicemail_carrier_detected."""
    voicemail_llm = MockLLMService(
        mock_steps=[MockLLMService.create_text_chunks("VOICEMAIL_CARRIER")],
        chunk_delay=0.001,
    )
    detector = VoicemailDetector(llm=voicemail_llm, mailbox_message_mode=True)

    mailbox_detected = False
    carrier_detected = False
    done_event = asyncio.Event()

    @detector.event_handler("on_voicemail_mailbox_detected")
    async def _on_mailbox(_proc):
        nonlocal mailbox_detected
        mailbox_detected = True
        done_event.set()

    @detector.event_handler("on_voicemail_carrier_detected")
    async def _on_carrier(_proc):
        nonlocal carrier_detected
        carrier_detected = True
        done_event.set()

    injector = FrameInjector()
    pipeline = Pipeline([injector, detector.detector()])
    task = PipelineWorker(pipeline, params=PipelineParams(), enable_rtvi=False)

    async def _run():
        await asyncio.sleep(0.05)
        await injector.inject_frame(UserStartedSpeakingFrame())
        await injector.inject_frame(
            TranscriptionFrame(
                text="The person you are calling is not available",
                user_id="u1",
                timestamp=time_now_iso8601(),
            )
        )
        await injector.inject_frame(UserStoppedSpeakingFrame())
        await asyncio.wait_for(done_event.wait(), timeout=2.0)
        await task.queue_frame(CancelFrame())

    await asyncio.gather(run_pipeline_worker(task), _run())

    assert carrier_detected is True
    assert mailbox_detected is False


@pytest.mark.asyncio
async def test_wait_for_mailbox_silence_debounces_and_times_out():
    """wait_for_mailbox_silence returns True after quiet tail and False if still speaking at max_wait."""
    voicemail_llm = MockLLMService(
        mock_steps=[MockLLMService.create_text_chunks("CONVERSATION")]
    )
    detector = VoicemailDetector(llm=voicemail_llm, mailbox_message_mode=True)
    gate = detector._conversation_gate

    # Case 1: Silence settles after tail_secs
    gate._vad_speaking = False
    settled = await detector.wait_for_mailbox_silence(tail_secs=0.05, max_wait_secs=0.5)
    assert settled is True

    # Case 2: User stays speaking past max_wait_secs -> returns False
    gate._vad_speaking = True
    settled_timeout = await detector.wait_for_mailbox_silence(
        tail_secs=0.05, max_wait_secs=0.1
    )
    assert settled_timeout is False


@pytest.mark.asyncio
async def test_engine_build_render_context_and_speak_and_wait_for_completion():
    """PipecatEngine._build_render_context and speak_and_wait_for_completion work for voicemail messages."""
    from unittest.mock import AsyncMock, MagicMock

    from pipecat.frames.frames import BotStoppedSpeakingFrame, TTSSpeakFrame

    from api.services.workflow.pipecat_engine import PipecatEngine

    engine = PipecatEngine.__new__(PipecatEngine)
    engine._call_context_vars = {"first_name": "Zahoor"}
    engine._gathered_context = {"company": "Total Ingredients"}
    engine._cross_node_variable_injection_enabled = True
    engine._call_disposed = False
    engine._bot_is_speaking = False
    engine._bot_stopped_speaking_event = asyncio.Event()
    engine._queued_speech_mute_state = "idle"
    engine._current_node = None
    engine._end_call_awaiting_tts_finish = False
    engine._end_call_tts_started = False
    engine._end_call_interrupted = False
    engine._end_call_returning = False
    engine._end_call_fallback_timer = None
    engine._end_call_post_tts_grace_task = None
    engine._mute_pipeline = False

    ctx = engine._build_render_context()
    assert ctx["first_name"] == "Zahoor"
    assert ctx["gathered_context"] == {"company": "Total Ingredients"}

    queued_frames = []

    async def _queue_frames(frames):
        queued_frames.extend(frames)
        # Simulate TTS finishing shortly after queueing
        asyncio.get_running_loop().call_later(
            0.02,
            lambda: asyncio.create_task(engine.should_mute_user(BotStoppedSpeakingFrame())),
        )

    engine.task = MagicMock()
    engine.task.queue_frames = AsyncMock(side_effect=_queue_frames)

    spoken = await engine.speak_and_wait_for_completion(
        "Call me back", timeout_secs=1.0, post_speech_drain_secs=0.01
    )
    assert spoken is True
    assert len(queued_frames) == 1
    assert isinstance(queued_frames[0], TTSSpeakFrame)
    assert queued_frames[0].text == "Call me back"

    # Timeout case when BotStoppedSpeakingFrame never arrives
    engine.task.queue_frames = AsyncMock()
    timed_out = await engine.speak_and_wait_for_completion(
        "Call me back", timeout_secs=0.05, post_speech_drain_secs=0.0
    )
    assert timed_out is False


@pytest.mark.asyncio
async def test_conversation_gate_allows_tts_speak_frame_after_voicemail():
    """ConversationGate must pass TTSSpeakFrame downstream even after closing on voicemail."""
    from unittest.mock import AsyncMock

    from pipecat.frames.frames import TTSSpeakFrame
    from pipecat.processors.frame_processor import FrameDirection

    voicemail_llm = MockLLMService(
        mock_steps=[MockLLMService.create_text_chunks("VOICEMAIL_MAILBOX")]
    )
    detector = VoicemailDetector(llm=voicemail_llm, mailbox_message_mode=True)
    gate = detector._conversation_gate
    gate._gate_opened = False

    pushed = []
    gate.push_frame = AsyncMock(side_effect=lambda f, d: pushed.append((f, d)))

    speak_frame = TTSSpeakFrame("Call me back")
    await gate.process_frame(speak_frame, FrameDirection.DOWNSTREAM)

    assert len(pushed) == 1
    assert pushed[0][0] is speak_frame


@pytest.mark.asyncio
async def test_mailbox_mode_disambiguates_plain_voicemail_via_subclassifier_and_fallback():
    """Plain VOICEMAIL in mailbox_message_mode runs sub-classifier and falls back to transcript cues."""
    from unittest.mock import AsyncMock

    # 1. Sub-classifier returns VOICEMAIL_MAILBOX -> fires on_voicemail_mailbox_detected
    llm = MockLLMService(mock_steps=[MockLLMService.create_text_chunks("VOICEMAIL")])
    llm.run_inference = AsyncMock(return_value="VOICEMAIL_MAILBOX")
    detector = VoicemailDetector(llm=llm, mailbox_message_mode=True)
    detector._context.set_messages(
        [{"role": "user", "content": "Your call has been forwarded to voicemail. Please record your message."}]
    )
    detector._classification_processor.broadcast_interruption = AsyncMock()

    mailbox_called = False
    carrier_called = False

    @detector._classification_processor.event_handler("on_voicemail_mailbox_detected")
    async def _on_mailbox(_p):
        nonlocal mailbox_called
        mailbox_called = True

    @detector._classification_processor.event_handler("on_voicemail_carrier_detected")
    async def _on_carrier(_p):
        nonlocal carrier_called
        carrier_called = True

    await detector._classification_processor._process_classification("VOICEMAIL")
    await asyncio.sleep(0.01)
    assert mailbox_called is True
    assert carrier_called is False
    llm.run_inference.assert_awaited_once()

    # 2. Sub-classifier returns VOICEMAIL_CARRIER -> fires on_voicemail_carrier_detected
    llm2 = MockLLMService(mock_steps=[MockLLMService.create_text_chunks("VOICEMAIL")])
    llm2.run_inference = AsyncMock(return_value="VOICEMAIL_CARRIER")
    detector2 = VoicemailDetector(llm=llm2, mailbox_message_mode=True)
    detector2._context.set_messages(
        [{"role": "user", "content": "The number you have dialed is switched off."}]
    )
    detector2._classification_processor.broadcast_interruption = AsyncMock()
    carrier_called_2 = False

    @detector2._classification_processor.event_handler("on_voicemail_carrier_detected")
    async def _on_carrier2(_p):
        nonlocal carrier_called_2
        carrier_called_2 = True

    await detector2._classification_processor._process_classification("VOICEMAIL")
    await asyncio.sleep(0.01)
    assert carrier_called_2 is True

    # 3. Sub-classifier times out -> deterministic cue fallback handles mailbox vs carrier
    llm3 = MockLLMService(mock_steps=[MockLLMService.create_text_chunks("VOICEMAIL")])
    llm3.run_inference = AsyncMock(side_effect=asyncio.TimeoutError())
    detector3 = VoicemailDetector(llm=llm3, mailbox_message_mode=True)
    detector3._context.set_messages(
        [{"role": "user", "content": "Not available at the tone. Please record your message."}]
    )
    detector3._classification_processor.broadcast_interruption = AsyncMock()
    mailbox_called_3 = False

    @detector3._classification_processor.event_handler("on_voicemail_mailbox_detected")
    async def _on_mailbox3(_p):
        nonlocal mailbox_called_3
        mailbox_called_3 = True

    await detector3._classification_processor._process_classification("VOICEMAIL")
    await asyncio.sleep(0.01)
    assert mailbox_called_3 is True

