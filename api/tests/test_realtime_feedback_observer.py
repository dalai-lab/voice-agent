import re
from types import SimpleNamespace

import pytest
from pipecat.frames.frames import (
    ErrorFrame,
    TranscriptionFrame,
    TTSTextFrame,
)
from pipecat.observers.base_observer import FramePushed
from pipecat.processors.frame_processor import FrameDirection
from pipecat.transports.base_output import BaseOutputTransport
from pipecat.transports.base_transport import TransportParams

from api.services.pipecat.in_memory_buffers import InMemoryLogsBuffer
from api.services.pipecat.realtime_feedback_observer import (
    RealtimeFeedbackObserver,
    register_turn_log_handlers,
)
from api.services.pipecat.transcript_log_coordinator import TranscriptLogCoordinator


class _FakeAggregator:
    def __init__(self):
        self.handlers = {}

    def event_handler(self, event_name):
        def decorator(handler):
            self.handlers[event_name] = handler
            return handler

        return decorator


def _frame_pushed(frame, direction, *, source=None):
    return FramePushed(
        source=source or SimpleNamespace(),
        destination=SimpleNamespace(),
        frame=frame,
        direction=direction,
        timestamp=0,
    )


@pytest.mark.asyncio
async def test_observer_streams_upstream_only_transcription_frames():
    messages = []

    async def ws_sender(message):
        messages.append(message)

    observer = RealtimeFeedbackObserver(ws_sender=ws_sender)
    frame = TranscriptionFrame(
        "Hi there",
        user_id="user-1",
        timestamp="2026-01-01T00:00:00+00:00",
    )

    await observer.on_push_frame(_frame_pushed(frame, FrameDirection.UPSTREAM))

    assert messages == [
        {
            "type": "rtf-user-transcription",
            "payload": {
                "text": "Hi there",
                "final": True,
                "timestamp": "2026-01-01T00:00:00+00:00",
                "user_id": "user-1",
            },
        }
    ]


@pytest.mark.asyncio
async def test_observer_ignores_upstream_broadcast_transcription_sibling():
    messages = []

    async def ws_sender(message):
        messages.append(message)

    observer = RealtimeFeedbackObserver(ws_sender=ws_sender)
    frame = TranscriptionFrame(
        "Hi there",
        user_id="user-1",
        timestamp="2026-01-01T00:00:00+00:00",
    )
    frame.broadcast_sibling_id = 1234

    await observer.on_push_frame(_frame_pushed(frame, FrameDirection.UPSTREAM))

    assert messages == []


@pytest.mark.asyncio
async def test_observer_waits_for_tts_text_from_output_transport():
    messages = []

    async def ws_sender(message):
        messages.append(message)

    observer = RealtimeFeedbackObserver(ws_sender=ws_sender)
    frame = TTSTextFrame("Hello", aggregated_by="word")
    frame.pts = 123

    await observer.on_push_frame(_frame_pushed(frame, FrameDirection.DOWNSTREAM))
    assert messages == []

    output_transport = BaseOutputTransport(TransportParams())
    await observer.on_push_frame(
        _frame_pushed(
            frame,
            FrameDirection.DOWNSTREAM,
            source=output_transport,
        )
    )

    assert messages == [
        {
            "type": "rtf-bot-text",
            "payload": {"text": "Hello"},
        }
    ]


@pytest.mark.asyncio
async def test_observer_classifies_each_distinct_error_frame(monkeypatch):
    messages = []
    failures = []

    async def ws_sender(message):
        messages.append(message)

    def capture_failure(failure, **context):
        failures.append((failure, context))

    monkeypatch.setattr(
        "api.services.pipecat.realtime_feedback_observer.log_failure",
        capture_failure,
    )
    processor = type("DeepgramSTTService", (), {})()
    observer = RealtimeFeedbackObserver(ws_sender=ws_sender)

    first = ErrorFrame(
        "Authentication failed",
        processor=processor,
        exception=type("ProviderError", (Exception,), {"status_code": 401})(
            "Authentication failed"
        ),
    )
    repeat = ErrorFrame(
        "Authentication failed again",
        fatal=True,
        processor=processor,
        exception=type("ProviderError", (Exception,), {"status_code": 401})(
            "Authentication failed again"
        ),
    )

    await observer.on_push_frame(_frame_pushed(first, FrameDirection.UPSTREAM))
    await observer.on_push_frame(_frame_pushed(repeat, FrameDirection.UPSTREAM))
    await observer.on_push_frame(_frame_pushed(first, FrameDirection.DOWNSTREAM))

    # Distinct attempts are retained; re-observing the identical frame is not.
    assert len(messages) == 2
    assert len(failures) == 2
    assert failures[0][0].source.value == "stt"
    assert failures[0][0].type.value == "config_error"
    assert failures[0][0].error_owner.value == "user"
    assert failures[0][0].provider == "deepgram"
    assert failures[0][0].code == "deepgram-401"
    assert failures[0][1] == {"fatal": False}
    assert failures[1][1] == {"fatal": True}


@pytest.mark.asyncio
async def test_turn_log_handlers_persist_user_message_added_events():
    logs_buffer = InMemoryLogsBuffer(workflow_run_id=123)
    coordinator = TranscriptLogCoordinator(logs_buffer)
    user_aggregator = _FakeAggregator()
    assistant_aggregator = _FakeAggregator()

    register_turn_log_handlers(coordinator, user_aggregator, assistant_aggregator)

    assert "on_user_turn_message_added" in user_aggregator.handlers
    assert "on_user_turn_stopped" not in user_aggregator.handlers

    logs_buffer.set_current_node("node-a", "Node A")
    await user_aggregator.handlers["on_user_turn_message_added"](
        user_aggregator,
        SimpleNamespace(
            content="Hi there",
            timestamp="2026-01-01T00:00:00+00:00",
        ),
    )
    logs_buffer.set_current_node("node-b", "Node B")
    await coordinator.record_turn_ended(1, interrupted=False)

    events = logs_buffer.get_events()
    assert len(events) == 1
    assert events[0]["type"] == "rtf-user-transcription"
    assert events[0]["payload"] == {
        "text": "Hi there",
        "final": True,
        "timestamp": "2026-01-01T00:00:00+00:00",
    }
    assert events[0]["turn"] == 1
    assert events[0]["node_id"] == "node-a"
    assert events[0]["node_name"] == "Node A"


@pytest.mark.asyncio
async def test_coordinator_attaches_speaking_intervals_to_logged_transcript_events():
    logs_buffer = InMemoryLogsBuffer(workflow_run_id=123)
    coordinator = TranscriptLogCoordinator(logs_buffer)

    user_aggregator = _FakeAggregator()
    assistant_aggregator = _FakeAggregator()
    register_turn_log_handlers(coordinator, user_aggregator, assistant_aggregator)

    await coordinator.record_turn_started(1)
    await coordinator.record_user_started_speaking(1)
    await coordinator.record_user_stopped_speaking(1)
    await user_aggregator.handlers["on_user_turn_message_added"](
        user_aggregator,
        SimpleNamespace(
            content="January fifth",
            timestamp="aggregator-user-start",
        ),
    )

    await coordinator.record_bot_started_speaking(1)
    await assistant_aggregator.handlers["on_assistant_turn_stopped"](
        assistant_aggregator,
        SimpleNamespace(
            content="Thank you",
            timestamp="aggregator-bot-start",
        ),
    )
    await assistant_aggregator.handlers["on_assistant_turn_stopped"](
        assistant_aggregator,
        SimpleNamespace(
            content="You're welcome",
            timestamp="second-aggregator-bot-start",
        ),
    )
    await coordinator.record_bot_stopped_speaking(1)
    await coordinator.record_turn_ended(1, interrupted=False)

    user_event, bot_event = [
        event
        for event in logs_buffer.get_events()
        if event["type"] in {"rtf-user-transcription", "rtf-bot-text"}
    ]

    assert user_event["turn"] == 1
    assert bot_event["turn"] == 1
    assert user_event["payload"]["timestamp"] != "aggregator-user-start"
    assert re.match(
        r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+00:00$",
        user_event["payload"]["timestamp"],
    )
    assert user_event["payload"]["end_timestamp"]
    assert bot_event["payload"]["timestamp"] != "aggregator-bot-start"
    assert bot_event["payload"]["text"] == "Thank you\nYou're welcome"
    assert re.match(
        r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+00:00$",
        bot_event["payload"]["timestamp"],
    )
    assert bot_event["payload"]["end_timestamp"]


@pytest.mark.asyncio
async def test_user_speaking_frames_define_full_multi_segment_turn_envelope():
    logs_buffer = InMemoryLogsBuffer(workflow_run_id=123)
    coordinator = TranscriptLogCoordinator(logs_buffer)
    user_aggregator = _FakeAggregator()
    assistant_aggregator = _FakeAggregator()
    register_turn_log_handlers(coordinator, user_aggregator, assistant_aggregator)

    await coordinator.record_turn_started(2)
    await coordinator.record_user_started_speaking(2, "2026-07-14T09:55:22.132+00:00")
    await coordinator.record_user_stopped_speaking(2, "2026-07-14T09:55:27.713+00:00")
    await user_aggregator.handlers["on_user_turn_message_added"](
        user_aggregator,
        SimpleNamespace(
            content="Yeah, yeah. I'm just like,",
            timestamp="2026-07-14T09:55:22.132+00:00",
        ),
    )

    # The user resumes before the bot speaks, so this remains canonical Turn 2.
    await coordinator.record_user_started_speaking(2, "2026-07-14T09:55:28.393+00:00")
    await coordinator.record_user_stopped_speaking(2, "2026-07-14T09:55:29.994+00:00")
    await user_aggregator.handlers["on_user_turn_message_added"](
        user_aggregator,
        SimpleNamespace(
            content="what to get",
            timestamp="2026-07-14T09:55:28.393+00:00",
        ),
    )
    await coordinator.record_turn_ended(2, interrupted=False)

    user_event = logs_buffer.get_events()[0]
    assert user_event["turn"] == 2
    assert user_event["payload"] == {
        "text": "Yeah, yeah. I'm just like,\nwhat to get",
        "final": True,
        "timestamp": "2026-07-14T09:55:22.132+00:00",
        "end_timestamp": "2026-07-14T09:55:29.994+00:00",
    }


@pytest.mark.asyncio
async def test_appended_events_are_not_mutated_by_later_turn_activity():
    logs_buffer = InMemoryLogsBuffer(workflow_run_id=123)
    first = {"type": "rtf-bot-text", "payload": {"text": "First"}}

    await logs_buffer.append(first, turn=1)
    first["payload"]["text"] = "Mutated outside the buffer"
    logs_buffer.set_current_turn(2)
    await logs_buffer.append({"type": "rtf-bot-text", "payload": {"text": "Second"}})

    assert logs_buffer.get_events()[0]["payload"] == {"text": "First"}


@pytest.mark.asyncio
async def test_stored_events_are_sorted_by_event_timestamp_not_payload_timestamp():
    logs_buffer = InMemoryLogsBuffer(workflow_run_id=123)

    await logs_buffer.append(
        {
            "type": "rtf-bot-text",
            "payload": {"text": "Speech started first", "timestamp": "payload-1"},
        },
        timestamp="2026-01-01T00:00:02.000+00:00",
        turn=1,
    )
    await logs_buffer.append(
        {
            "type": "rtf-node-transition",
            "payload": {"timestamp": "payload-2"},
        },
        timestamp="2026-01-01T00:00:01.000+00:00",
        turn=1,
    )

    assert [event["timestamp"] for event in logs_buffer.get_events()] == [
        "2026-01-01T00:00:01.000+00:00",
        "2026-01-01T00:00:02.000+00:00",
    ]


@pytest.mark.asyncio
async def test_completed_user_turn_does_not_reuse_speaking_frame_timestamps():
    logs_buffer = InMemoryLogsBuffer(workflow_run_id=123)
    coordinator = TranscriptLogCoordinator(logs_buffer)

    await coordinator.record_turn_started(1)
    await coordinator.record_user_started_speaking(1, "2026-01-01T00:00:01.000+00:00")
    await coordinator.record_user_stopped_speaking(1, "2026-01-01T00:00:02.000+00:00")
    await coordinator.record_user_transcript(text="First", timestamp=None)
    await coordinator.record_turn_ended(1, interrupted=False)

    await coordinator.record_turn_started(2)
    await coordinator.record_user_started_speaking(2, "2026-01-01T00:00:10.000+00:00")
    await coordinator.record_user_stopped_speaking(2, "2026-01-01T00:00:12.000+00:00")
    await coordinator.record_user_transcript(text="Second", timestamp=None)
    await coordinator.record_turn_ended(2, interrupted=False)

    second_event = logs_buffer.get_events()[-1]
    assert second_event["payload"]["timestamp"] == "2026-01-01T00:00:10.000+00:00"
    assert second_event["payload"]["end_timestamp"] == "2026-01-01T00:00:12.000+00:00"


@pytest.mark.asyncio
async def test_interrupted_bot_transcript_keeps_the_interrupted_turn_interval():
    logs_buffer = InMemoryLogsBuffer(workflow_run_id=2122)
    coordinator = TranscriptLogCoordinator(logs_buffer)

    await coordinator.record_turn_started(2)
    await coordinator.record_bot_started_speaking(2, "2026-07-14T13:33:02.254+00:00")

    # The user interrupts: logical Turn 2 ends and Turn 3 starts before the
    # output transport reports that Turn 2's audio has physically stopped.
    await coordinator.record_turn_ended(2, interrupted=True)
    await coordinator.record_turn_started(3)
    await coordinator.record_bot_stopped_speaking(2, "2026-07-14T13:33:03.817+00:00")
    await coordinator.record_assistant_transcript(
        text="A minivan, too easy,",
        timestamp="2026-07-14T13:33:06.654+00:00",
        event_timestamp="2026-07-14T13:33:03.819+00:00",
    )

    [event] = logs_buffer.get_events()
    assert event["type"] == "rtf-bot-text"
    assert event["timestamp"] == "2026-07-14T13:33:03.819+00:00"
    assert event["turn"] == 2
    assert event["payload"] == {
        "text": "A minivan, too easy,",
        "timestamp": "2026-07-14T13:33:02.254+00:00",
        "end_timestamp": "2026-07-14T13:33:03.817+00:00",
    }

    await coordinator.record_bot_started_speaking(3, "2026-07-14T13:33:06.654+00:00")
    assert event["payload"]["timestamp"] == "2026-07-14T13:33:02.254+00:00"



@pytest.mark.asyncio
async def test_audio_buffer_sample_clock_across_flush_and_stop_recording():
    from pipecat.clocks.system_clock import SystemClock
    from pipecat.frames.frames import InputAudioRawFrame, StartFrame
    from pipecat.processors.audio.audio_buffer_processor import AudioBufferProcessor
    from pipecat.processors.frame_processor import FrameProcessorSetup
    from pipecat.utils.asyncio.task_manager import TaskManager

    task_manager = TaskManager()

    # 16kHz 16-bit mono = 32,000 bytes/sec -> 16,000 bytes = 500ms
    processor = AudioBufferProcessor(sample_rate=16000, buffer_size=16000)
    await processor.setup(
        FrameProcessorSetup(clock=SystemClock(), task_manager=task_manager, pipeline_worker=None)
    )
    assert processor.recorded_audio_ms() is None

    await processor.process_frame(StartFrame(audio_out_sample_rate=16000), FrameDirection.DOWNSTREAM)
    assert processor.recorded_audio_ms() is None

    await processor.start_recording()
    # Startup delay before any audio arrives must stay 0ms on the sample clock
    assert processor.recorded_audio_ms() == 0

    # Push 0.5s (16,000 bytes), triggering a flush and buffer reset
    await processor.process_frame(
        InputAudioRawFrame(audio=b"\x01\x00" * 8000, sample_rate=16000, num_channels=1),
        FrameDirection.DOWNSTREAM,
    )
    assert processor.recorded_audio_ms() == 500

    # Push another 0.25s (8,000 bytes) after flush
    await processor.process_frame(
        InputAudioRawFrame(audio=b"\x01\x00" * 4000, sample_rate=16000, num_channels=1),
        FrameDirection.DOWNSTREAM,
    )
    assert processor.recorded_audio_ms() == 750

    # Stop recording and verify duration remains latched for post-stop flush()
    await processor.stop_recording()
    assert processor.recorded_audio_ms() == 750
    await processor.cleanup()


@pytest.mark.asyncio
async def test_sample_clock_offsets_with_vad_lookback_and_barge_in():
    clock_ms = 0
    logs_buffer = InMemoryLogsBuffer(workflow_run_id=9901)
    coordinator = TranscriptLogCoordinator(
        logs_buffer,
        audio_offset_fn=lambda: clock_ms,
    )

    # Turn 1: User speaks at 100ms (VAD fires at 350ms -> lookback 250ms => 100ms)
    await coordinator.record_turn_started(1)
    clock_ms = 350
    await coordinator.record_user_started_speaking(1)
    clock_ms = 1200
    await coordinator.record_user_stopped_speaking(1)
    await coordinator.record_user_transcript(text="Hello", timestamp=None)

    # Bot starts speaking at 1500ms, user interrupts at 2800ms
    clock_ms = 1500
    await coordinator.record_bot_started_speaking(1)
    clock_ms = 2800
    await coordinator.record_turn_ended(1, interrupted=True)
    await coordinator.record_turn_started(2)
    await coordinator.record_user_started_speaking(2)  # 2800 - 250 = 2550ms (>= last user end 1200ms)
    clock_ms = 3100
    await coordinator.record_bot_stopped_speaking(1)
    await coordinator.record_assistant_transcript(text="Hi there, I can help—", timestamp=None)

    clock_ms = 4000
    await coordinator.record_user_stopped_speaking(2)
    await coordinator.record_user_transcript(text="Stop please", timestamp=None)
    await coordinator.record_turn_ended(2, interrupted=False)

    events = logs_buffer.get_events()
    assert len(events) == 3

    user1, bot1, user2 = events
    assert user1["payload"]["audio_start_ms"] == 100
    assert user1["payload"]["audio_end_ms"] == 1200
    assert user1["payload"]["audio_clock_version"] == 3

    assert bot1["payload"]["audio_start_ms"] == 1500
    assert bot1["payload"]["audio_end_ms"] == 3100
    assert bot1["payload"]["audio_clock_version"] == 3

    assert user2["payload"]["audio_start_ms"] == 2550
    assert user2["payload"]["audio_end_ms"] == 4000
    assert user2["payload"]["audio_clock_version"] == 3


@pytest.mark.asyncio
async def test_persisted_tts_text_frame_stamps_sample_clock():
    from pipecat.frames.frames import TTSTextFrame
    from pipecat.transports.base_output import BaseOutputTransport

    logs_buffer = InMemoryLogsBuffer(workflow_run_id=9902)
    observer = RealtimeFeedbackObserver(
        ws_sender=None,
        logs_buffer=logs_buffer,
        audio_offset_fn=lambda: 2450,
    )

    frame = TTSTextFrame(text="Pre-recorded greeting", aggregated_by="sentence")
    frame.persist_to_logs = True
    output_source = BaseOutputTransport.__new__(BaseOutputTransport)

    await observer.on_push_frame(
        _frame_pushed(frame, FrameDirection.DOWNSTREAM, source=output_source)
    )

    [event] = logs_buffer.get_events()
    assert event["type"] == "rtf-bot-text"
    assert event["payload"] == {
        "text": "Pre-recorded greeting",
        "audio_start_ms": 2450,
        "audio_clock_version": 3,
    }



@pytest.mark.asyncio
async def test_idle_prompt_and_subsequent_user_reply_are_preserved_without_collision():
    clock_ms = 0
    logs_buffer = InMemoryLogsBuffer(workflow_run_id=9903)
    coordinator = TranscriptLogCoordinator(
        logs_buffer,
        audio_offset_fn=lambda: clock_ms,
    )

    # Normal Turn 1 completes and emits
    await coordinator.record_turn_started(1)
    clock_ms = 500
    await coordinator.record_bot_started_speaking(1)
    clock_ms = 1800
    await coordinator.record_bot_stopped_speaking(1)
    await coordinator.record_assistant_transcript(text="How can I help?", timestamp=None)
    await coordinator.record_turn_ended(1, interrupted=False)

    # User is quiet -> idle prompt triggers after Turn 1 already emitted
    clock_ms = 9000
    await coordinator.record_bot_started_speaking(1)
    clock_ms = 10500
    await coordinator.record_bot_stopped_speaking(1)
    await coordinator.record_assistant_transcript(text="Hello, are you still there?", timestamp=None)

    # User wakes up -> TurnTrackingObserver starts Turn 2 (must not collide!)
    await coordinator.record_turn_started(2)
    clock_ms = 11200
    await coordinator.record_user_started_speaking(2)
    clock_ms = 12000
    await coordinator.record_user_stopped_speaking(2)
    await coordinator.record_user_transcript(text="Yes, I am here", timestamp=None)
    await coordinator.record_turn_ended(2, interrupted=False)

    events = logs_buffer.get_events()
    assert [e["payload"]["text"] for e in events] == [
        "How can I help?",
        "Hello, are you still there?",
        "Yes, I am here",
    ]
    assert events[1]["payload"]["audio_start_ms"] == 9000
    assert events[1]["payload"]["audio_end_ms"] == 10500
    assert events[1]["payload"]["audio_clock_version"] == 3
    assert events[2]["turn"] == 2
