# Audio–Transcript Synchronization v3 Specification (Sample-Clock Ground Truth)

**Status:** Proposed  
**Scope:** Backend (`pipecat`, `api/services/pipecat`) + Frontend (`ui/src/components/workflow/conversation`)  
**Compatibility:** Backwards-compatible with Phase 1 (basic wall-clock) and Phase 2 (RMS split-track DP alignment + monotonic offsets). Existing historical calls are untouched.

---

## 1. History & Problem Statement (Phases 1 → 3)

### Phase 1 — Basic (Legacy Wall-Clock Timestamps)
- **Mechanism:** `realtime_feedback_events` stored wall-clock ISO `timestamp` strings. The UI subtracted `firstEventTs` (`callStartMs`) and applied a hardcoded `-2.0s` offset to user turns.
- **Failure modes:** Ignored call setup/ring delay, pre-call fetches, silence gaps, and playback buffering. Drift grew unbounded over the call.

### Phase 2 — Current (Split-Track RMS + Monotonic `audio_offset_fn`)
- **Mechanism:**
  - Backend: `run_pipeline.py` wraps `audio_buffer.start_recording()` with `_recording_anchor_mono[0] = time.monotonic()` and passes `_get_audio_offset_ms()` into `TranscriptLogCoordinator`.
  - Frontend: `CustomerTranscriptPanel.tsx` uses `audioStartMs`/`audioEndMs` if any message has them, otherwise falls back to `extractSpeechSegments` (50ms RMS) + DP `alignMessagesToAudioSegments` on `user_recording_url` / `bot_recording_url`.
- **Why Phase 2 still fails in production:**
  1. **Anchor vs. WAV divergence:** `AudioBufferProcessor._fill_buffer_silence_gap` returns early when `last_update_time is None`. Any delay between `start_recording()` and the first `InputAudioRawFrame`/`OutputAudioRawFrame` (pre-call fetch, SIP ring/media connect, WebRTC ICE) is **not** written to the WAV, while `time.monotonic()` is already advancing. Every timestamp is permanently shifted.
  2. **Sub-threshold & flush drift:** `_fill_buffer_silence_gap` drops wall-clock gaps `<= 0.2s`, skips cross-track sync while the opposite speaker is active, and `_reset_primary_audio_buffers()` resets wall-clock timers on periodic `buffer_size` flushes.
  3. **Partial offset dropout in UI:** In `CustomerTranscriptPanel.tsx`, if **any** message has `audioStartMs != null`, `hasExactOffsets` becomes `true`. Any message lacking `audioStartMs` (e.g. `TTSTextFrame(persist_to_logs=True)` from `play_audio` or transition messages) or with `startSec > audioDuration` (from clock drift) is **dropped** from `messageRanges` and never highlights or seeks.
  4. **Missing fallback hook:** `register_turn_log_handlers(...)` in `run_pipeline.py` does not pass `audio_offset_fn`, so models/turns that emit transcripts without `TurnTrackingObserver` speech events receive `audio_start_ms = None`.

### Phase 3 — Target (Sample-Clock Ground Truth)
Anchor all persisted transcript timing directly to the **exact PCM byte/sample count committed to the recording**, eliminating wall-clock drift across all STT/LLM/TTS and Realtime speech-to-speech models.

---

## 2. Architecture & Design

### 2.1 Single Source of Truth: Sample-Accurate Recording Clock
Inside `pipecat/processors/audio/audio_buffer_processor.py` (`AudioBufferProcessor`):
- Track `self._committed_audio_bytes: int = 0` (reset to `0` in `_reset_recording()`) and `self._last_recorded_ms: int | None = None` (reset to `None` in `start_recording()`).
- Increment `self._committed_audio_bytes` **atomically inside `_reset_primary_audio_buffers()`** right before clearing `_user_audio_buffer` and `_bot_audio_buffer`:
  ```python
  self._committed_audio_bytes += max(len(self._user_audio_buffer), len(self._bot_audio_buffer))
  self._user_audio_buffer = bytearray()
  self._bot_audio_buffer = bytearray()
  ```
  (Doing this inside `_reset_primary_audio_buffers()` instead of before `await self._call_on_audio_data_handler()` prevents double-counting if `recorded_audio_ms()` is read while `on_audio_data` is awaiting.)
- In `stop_recording()`, after `await self._call_on_audio_data_handler()` and before `self._reset_recording()`, latch `self._last_recorded_ms = self.recorded_audio_ms()`.
- Expose `recorded_audio_ms(self) -> int | None`:
  - Return `None` if `self._sample_rate <= 0`.
  - If `not self._recording`: return `self._last_recorded_ms` (latched at `stop_recording()`, or `None` if never recorded).
  - Otherwise compute:
    ```python
    total_bytes = self._committed_audio_bytes + max(
        len(self._user_audio_buffer),
        len(self._bot_audio_buffer),
    )
    # 16-bit mono per track -> 2 bytes per sample
    return int((total_bytes * 1000) / (self._sample_rate * 2))
    ```
- **Invariant:** Because `on_audio_data` / `on_track_audio_data` encodes these exact bytes into the final `.wav`, `recorded_audio_ms()` is **mathematically locked** to the `.wav` playback timeline (`0` drift at startup, `0` drift across flushes, `0` drift across silence/pauses).

### 2.2 Wiring `run_pipeline.py`
Replace `_recording_anchor_mono` + `_get_audio_offset_ms()` in `api/services/pipecat/run_pipeline.py`:
```python
def _get_audio_offset_ms() -> int | None:
    return audio_buffer.recorded_audio_ms()
```
Pass `audio_offset_fn=_get_audio_offset_ms` to **all three** consumers:
1. `TranscriptLogCoordinator(in_memory_logs_buffer, audio_offset_fn=_get_audio_offset_ms)`
2. `RealtimeFeedbackObserver(ws_sender=ws_sender, logs_buffer=in_memory_logs_buffer, audio_offset_fn=_get_audio_offset_ms)`
3. `register_turn_log_handlers(transcript_log_coordinator, user_context_aggregator, assistant_context_aggregator, audio_offset_fn=_get_audio_offset_ms)`

### 2.3 Versioned Payload Tag (`audio_clock_version: 3`)
In `TranscriptLogCoordinator._emit_user` and `_emit_assistant` (and `RealtimeFeedbackObserver` for persisted `TTSSpeakFrame`/`TTSTextFrame`), whenever `audio_start_ms` or `audio_end_ms` is attached from the sample clock, also include:
```json
{
  "audio_start_ms": 4120,
  "audio_end_ms": 6890,
  "audio_clock_version": 3
}
```
This cleanly distinguishes Phase 3 sample-accurate calls from Phase 2 monotonic calls and Phase 1 legacy calls without touching any historical database rows.

---

## 3. Model-Agnostic Coverage

| Model / Pipeline Family | User Speech Start/End | Bot Speech Start/End | Persisted Transcript Source |
|---|---|---|---|
| **Standard Pipeline** (`build_pipeline`: Deepgram/Sarvam/Google/Whisper STT + any LLM + Cartesia/ElevenLabs/Sarvam/OpenAI TTS) | `TurnTrackingObserver` (`UserStartedSpeakingFrame` / `UserStoppedSpeakingFrame` from VAD) | `TurnTrackingObserver` (`BotStartedSpeakingFrame` / `BotStoppedSpeakingFrame` from `BaseOutputTransport`) | `register_turn_log_handlers` → `TranscriptLogCoordinator` |
| **Realtime Speech-to-Speech** (`build_realtime_pipeline`: OpenAI Realtime, Gemini Live, Azure Realtime, Grok Realtime, Ultravox) | `TurnTrackingObserver` if VAD frames emit; fallback to `audio_offset_fn` in `on_user_turn_message_added` | `TurnTrackingObserver` (`BotStarted/StoppedSpeakingFrame` from transport output) | `register_turn_log_handlers` → `TranscriptLogCoordinator` |
| **Pre-recorded / Engine Speech** (`RecordingRouterProcessor`, `play_audio`, transition `TTSSpeakFrame`) | N/A | `RealtimeFeedbackObserver` stamps `audio_start_ms` when `TTSSpeakFrame` / `TTSTextFrame(persist_to_logs=True)` is persisted | `RealtimeFeedbackObserver` → `InMemoryLogsBuffer` |
| **Text-only / Non-audio** (`text_chat`) | `audio_offset_fn` returns `None` | `audio_offset_fn` returns `None` | No `audio_start_ms` emitted (no-op) |

---

## 4. Edge Cases & Race Conditions

### EC-1: Startup Delay / Pre-Call Fetch / Ringer / SIP Connect
- **Scenario:** `start_recording()` runs before media frames arrive (or pre-call fetch plays a ringer).
- **Handling:** `_committed_audio_bytes` and buffer lengths remain `0` until actual PCM frames reach `audio_buffer`, so `recorded_audio_ms()` stays `0` (exact match to sample 0 of the WAV).

### EC-2: Periodic `buffer_size` Flushes (`_reset_primary_audio_buffers`)
- **Scenario:** Long call triggers multiple flushes to `InMemoryRecordingBuffers`.
- **Handling:** `_committed_audio_bytes` accumulates flushed lengths atomically inside `_call_on_audio_data_handler()` before `_reset_primary_audio_buffers()` clears the active bytearrays.

### EC-3: Call Teardown Ordering (`stop_recording()` vs. `transcript_log_coordinator.flush()`)
- **Scenario:** Disconnect triggers `audio_buffer.stop_recording()` before `transcript_log_coordinator.flush()` emits the final turn.
- **Handling:** `stop_recording()` latches `_last_recorded_ms` before resetting `_recording = False` and clearing buffers. `recorded_audio_ms()` returns `_last_recorded_ms` after stop, so `flush()` still gets the exact end offset and never overwrites an existing `audio_end_ms` with `None`.

### EC-4: Barge-In / Overlapping Speech & Interruptions
- **Scenario:** User interrupts bot mid-utterance (`UserStartedSpeakingFrame` advances Turn `N+1` while `BotStoppedSpeakingFrame` for Turn `N` arrives afterward).
- **Handling:** `TurnTrackingObserver` tracks `_bot_speaking_turn` independently of `_turn_count`. `TranscriptLogCoordinator` updates Turn `N`'s `assistant.audio_end_ms` and Turn `N+1`'s `user.audio_start_ms` under `self._lock` using the monotonically non-decreasing `recorded_audio_ms()`.

### EC-5: VAD Onset Latency (~200–350ms)
- **Scenario:** `UserStartedSpeakingFrame` fires ~250ms after the user actually started speaking because VAD requires consecutive speech frames.
- **Handling:** Apply a configurable `USER_VAD_LOOKBACK_MS = 250` in `TranscriptLogCoordinator.record_user_started_speaking()`, clamped to:
  - `>= 0`
  - `>= previous_emitted_user_audio_end_ms` (prevents backwards overlap with prior user turn).

### EC-6: Duplicate / Late `record_*_speaking` Events
- **Scenario:** Multiple `UserStartedSpeakingFrame` or `TTSTextFrame` chunks arrive for the same turn.
- **Handling:** `audio_start_ms` uses first-write-wins (`if side.audio_start_ms is None`), while `audio_end_ms` advances monotonically (`max(side.audio_end_ms, next_ms)`). Both enforce `audio_end_ms >= audio_start_ms`.

### EC-7: Out-of-Order Transcript vs. Speech Events
- **Scenario:** Slow STT finalization (`on_user_turn_message_added`) arrives after `on_turn_ended`, or `BotStoppedSpeakingFrame` arrives before `on_assistant_turn_stopped`.
- **Handling:** `TranscriptLogCoordinator._lock` serializes all mutations and only emits when both turn completion and text are present (or on `flush()`).

### EC-8: Backwards-Compatible Frontend Resolution (`CustomerTranscriptPanel.tsx` & `RunDetailContent.tsx`)
1. **Phase 3 detection:** Check if messages carry `audioClockVersion === 3` (or valid `audioStartMs` within `[0, audioDuration + 1.0]`).
2. **Sanity guard:** If `audioDuration > 0` and `> 50%` of `audioStartMs` values exceed `audioDuration + 1.0s` (Phase 2 clock-drifted calls), **automatically ignore** the drifted `audioStartMs` and fall back to Phase 2 `alignMessagesToAudioSegments`.
3. **Never drop unanchored messages:** When using exact offsets (`exactMap`), any message without `audioStartMs` is **interpolated monotonically** between its nearest anchored predecessor (`prev.end`) and successor (`next.start`, or `audioDuration`), ensuring every message in the transcript can highlight and seek.
4. **Phase 2 & Phase 1 fallback:** Calls without `audioStartMs` continue using `extractSpeechSegments` + `alignMessagesToAudioSegments` (Phase 2) or timestamp deltas (Phase 1) with zero regression.

---

## 5. Verification Plan

1. **Backend Unit Tests:**
   - `AudioBufferProcessor.recorded_audio_ms()` across startup delay, `buffer_size` flushes, silence gaps, and post-`stop_recording()` latch.
   - `TranscriptLogCoordinator` with VAD lookback clamping, barge-in ordering, `audio_clock_version == 3`, and fallback `audio_offset_fn` in `register_turn_log_handlers`.
   - `RealtimeFeedbackObserver` stamping `audio_start_ms` on `TTSTextFrame(persist_to_logs=True)`.
2. **Frontend Unit / Type Checks:**
   - `CustomerTranscriptPanel.tsx` hybrid `messageRanges` (Phase 3 exact + interpolated gaps, Phase 2 drifted-offset fallback, Phase 1 timestamp fallback).
   - `npx tsc --noEmit --pretty false`.
