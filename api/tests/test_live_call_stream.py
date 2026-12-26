import asyncio

import pytest

from api.services.pipecat.live_call_stream import (
    LiveCallPublisher,
    LiveStreamMultiplexer,
)


class _FakeMux(LiveStreamMultiplexer):
    def __init__(self):
        super().__init__(redis_url="redis://localhost:6379/0")
        self.published_data = []
        self.registered = set()

    async def register_ctrl(self, run_id, callback):
        self.registered.add(run_id)

    async def unregister_ctrl(self, run_id):
        self.registered.discard(run_id)

    async def publish_data(self, run_id, payload):
        self.published_data.append((run_id, payload))


@pytest.mark.asyncio
async def test_live_publisher_is_dormant_until_watched():
    mux = _FakeMux()
    backlog_calls = 0

    def get_backlog():
        nonlocal backlog_calls
        backlog_calls += 1
        return [{"type": "rtf-bot-text", "turn": 1, "payload": {"text": "Hello"}}]

    pub = LiveCallPublisher(workflow_run_id=777, get_backlog_fn=get_backlog, multiplexer=mux)
    await pub.start()
    assert 777 in mux.registered

    # Unwatched: publishing does zero work and never triggers drain/backlog
    pub.publish({"type": "rtf-user-transcription", "payload": {"text": "Hi", "final": True}})
    await asyncio.sleep(0.02)
    assert mux.published_data == []
    assert backlog_calls == 0

    # Viewer sends watch: snapshots backlog and starts streaming
    pub._on_ctrl({"action": "watch"})
    pub.publish({"type": "rtf-user-transcription", "payload": {"text": "Yes", "final": True}})
    await asyncio.sleep(0.05)

    assert backlog_calls == 1
    assert len(mux.published_data) == 2
    assert mux.published_data[0][1]["type"] == "rtf-backlog"
    assert mux.published_data[0][1]["seq"] == 1
    assert mux.published_data[1][1]["type"] == "rtf-user-transcription"
    assert mux.published_data[1][1]["seq"] == 2

    # Unwatch returns publisher to dormant state
    pub._on_ctrl({"action": "unwatch"})
    pub.publish({"type": "rtf-bot-text", "payload": {"text": "Ignored when unwatched"}})
    await asyncio.sleep(0.02)
    assert len(mux.published_data) == 2

    # Re-watch sends call_ended when closed while watched
    pub._on_ctrl({"action": "watch"})
    await pub.close(emit_call_ended=True)
    assert 777 not in mux.registered
    assert mux.published_data[-1][1]["type"] == "rtf-call-ended"


@pytest.mark.asyncio
async def test_live_publisher_throttles_interim_but_never_drops_final():
    mux = _FakeMux()
    pub = LiveCallPublisher(workflow_run_id=778, get_backlog_fn=lambda: [], multiplexer=mux)
    await pub.start()
    pub._on_ctrl({"action": "watch"})

    # Burst 10 interim frames within < 10ms -> only first passes 150ms throttle
    for i in range(10):
        pub.publish(
            {
                "type": "rtf-user-transcription",
                "payload": {"text": f"partial {i}", "final": False},
            }
        )
    # Final frame must never be throttled
    pub.publish(
        {
            "type": "rtf-user-transcription",
            "payload": {"text": "final answer", "final": True},
        }
    )
    await asyncio.sleep(0.05)

    types_and_finals = [
        (item["type"], (item.get("payload") or {}).get("final"))
        for _, item in mux.published_data
    ]
    assert types_and_finals == [
        ("rtf-backlog", None),
        ("rtf-user-transcription", False),
        ("rtf-user-transcription", True),
    ]
    await pub.close(emit_call_ended=False)



@pytest.mark.asyncio
async def test_live_audio_publisher_is_dormant_until_started_and_emits_anchor():
    from pipecat.clocks.system_clock import SystemClock
    from pipecat.frames.frames import InputAudioRawFrame, StartFrame
    from pipecat.processors.audio.audio_buffer_processor import AudioBufferProcessor
    from pipecat.processors.frame_processor import FrameDirection, FrameProcessorSetup
    from pipecat.utils.asyncio.task_manager import TaskManager

    from api.services.pipecat.live_call_stream import LiveAudioPublisher

    class _AudioMux(_FakeMux):
        def __init__(self):
            super().__init__()
            self.audio_ctrl = set()
            self.audio_data = []

        async def register_audio_ctrl(self, run_id, callback):
            self.audio_ctrl.add(run_id)

        async def unregister_audio_ctrl(self, run_id):
            self.audio_ctrl.discard(run_id)

        async def publish_audio_data(self, run_id, payload):
            self.audio_data.append((run_id, payload))

    mux = _AudioMux()
    processor = AudioBufferProcessor(sample_rate=16000, buffer_size=6400)
    await processor.setup(
        FrameProcessorSetup(
            clock=SystemClock(), task_manager=TaskManager(), pipeline_worker=None
        )
    )
    await processor.process_frame(
        StartFrame(audio_out_sample_rate=16000), FrameDirection.DOWNSTREAM
    )
    await processor.start_recording()

    pub = LiveAudioPublisher(
        workflow_run_id=888,
        sample_rate=16000,
        set_tap_fn=lambda cb: processor.set_live_audio_callback(cb, chunk_bytes=3200),
        get_offset_ms_fn=processor.recorded_audio_ms,
        multiplexer=mux,
    )
    await pub.start()
    assert 888 in mux.audio_ctrl

    # Unwatched: 200ms audio produces zero live chunks
    await processor.process_frame(
        InputAudioRawFrame(audio=b"\x01\x00" * 3200, sample_rate=16000, num_channels=1),
        FrameDirection.DOWNSTREAM,
    )
    await asyncio.sleep(0.02)
    assert mux.audio_data == []
    assert processor.recorded_audio_ms() == 200

    # Start audio: emits audio_format with exact start_offset_ms=200, then streams chunks
    pub._on_ctrl({"action": "start_audio"})
    await processor.process_frame(
        InputAudioRawFrame(audio=b"\x02\x00" * 2000, sample_rate=16000, num_channels=1),
        FrameDirection.DOWNSTREAM,
    )
    await asyncio.sleep(0.05)

    assert len(mux.audio_data) >= 2
    fmt = mux.audio_data[0][1]
    assert fmt["type"] == "audio_format"
    assert fmt["sample_rate"] == 16000
    assert fmt["start_offset_ms"] == 200
    assert mux.audio_data[1][1]["type"] == "audio_chunk"
    assert len(mux.audio_data[1][1]["pcm_b64"]) > 0

    await pub.close(emit_call_ended=True)
    assert mux.audio_data[-1][1]["type"] == "call_ended"
    assert 888 not in mux.audio_ctrl
    await processor.cleanup()



@pytest.mark.asyncio
async def test_live_publisher_emits_call_ending_when_watched():
    mux = _FakeMux()
    pub = LiveCallPublisher(workflow_run_id=779, get_backlog_fn=lambda: [], multiplexer=mux)
    await pub.start()

    # Dormant when unwatched
    pub.publish_call_ending()
    await asyncio.sleep(0.02)
    assert mux.published_data == []

    # Emits rtf-call-ending immediately when watched
    pub._on_ctrl({"action": "watch"})
    pub.publish_call_ending()
    await asyncio.sleep(0.05)

    assert [item["type"] for _, item in mux.published_data] == [
        "rtf-backlog",
        "rtf-call-ending",
    ]
    await pub.close(emit_call_ended=False)


@pytest.mark.asyncio
async def test_observer_downgrades_ephemeral_user_transcription_for_live_stream():
    from pipecat.frames.frames import TranscriptionFrame
    from pipecat.observers.base_observer import FramePushed
    from pipecat.processors.frame_processor import FrameDirection

    from api.services.pipecat.realtime_feedback_observer import RealtimeFeedbackObserver

    mux = _FakeMux()
    pub = LiveCallPublisher(workflow_run_id=780, get_backlog_fn=lambda: [], multiplexer=mux)
    await pub.start()
    pub._on_ctrl({"action": "watch"})

    observer = RealtimeFeedbackObserver(ws_sender=None, live_publisher=pub)
    frame = TranscriptionFrame(text="Yes doctor", user_id="u1", timestamp="2026-12-26T20:00:00Z")
    await observer.on_push_frame(
        FramePushed(
            source=object(),
            destination=object(),
            frame=frame,
            direction=FrameDirection.DOWNSTREAM,
            timestamp=0,
        )
    )
    await asyncio.sleep(0.05)

    user_events = [
        item for _, item in mux.published_data if item.get("type") == "rtf-user-transcription"
    ]
    assert len(user_events) == 1
    assert user_events[0]["payload"]["final"] is False
    assert user_events[0]["payload"]["text"] == "Yes doctor"
    await pub.close(emit_call_ended=False)
