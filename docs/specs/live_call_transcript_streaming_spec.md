# Live Call Transcript Streaming Specification (On-Demand SSE + Redis Multiplexer)

**Status:** Proposed  
**Scope:** Backend (`api/services/pipecat`, `api/routes`) + Frontend (`ui/src/components/workflow-runs`, `ui/src/components/workflow/conversation`)  
**Goal:** Stream live conversation turns, node transitions, and tool calls into `RunSplitPane` and `RunDetailContent` **only on-demand when a user is actively viewing a call**, across **all** models, with **0ms call-pipeline latency** and **zero Redis/DB overhead for unwatched calls**.

---

## 1. Non-Goals & Resource Guarantees

1. **Zero Work When Unwatched (True On-Demand):** If 500 campaign calls are running and nobody has a live call open, **0 Redis writes, 0 Redis keys, and 0 streaming tasks** run for those calls.
2. **Zero Postgres Writes During the Call:** Postgres continues to receive a single final `logs` write on `on_pipeline_finished`.
3. **Zero Audio-Pipeline Blocking:** When watched, publishing runs through a bounded non-blocking `asyncio.Queue(maxsize=256)` via `put_nowait()`. If Redis stalls or the queue fills, only `final=false` interim events are dropped — the voice pipeline never waits.
4. **1 Shared Redis Pub/Sub Connection Per Worker:** Each worker maintains one shared `LiveStreamMultiplexer` Pub/Sub connection (`api.constants.REDIS_URL`) fanning out in-memory to local SSE queues and pipeline `ctrl` listeners.
5. **Fail-Open:** If Redis is unreachable, calls proceed normally with zero errors.

---

## 2. On-Demand Architecture

### 2.1 Control & Data Channels (Zero Keys Until Watched)
- `live_call:{run_id}:viewers` — Redis counter (`INCR` / `DECR`, `EXPIRE 45` refreshed every 20s by active SSE streams as a crash-safe lease).
- `live_call:{run_id}:ctrl` — Control channel carrying `{ "action": "watch" | "unwatch" }` to the worker hosting that call's pipeline.
- `live_call:{run_id}:channel` — Data channel carrying `rtf-backlog`, live interim/final events, and `rtf-call-ended` while watched.

### 2.2 Per-Call Publisher (`LiveCallPublisher` in `api/services/pipecat/live_call_stream.py`)
- Starts **dormant** (`_watched = False`, no background Redis task running).
- Registers with the worker's shared `LiveStreamMultiplexer` on `live_call:{run_id}:ctrl`:
  - **On `"watch"`:**
    1. Sets `_watched = True` and starts the async drain task (if not already running).
    2. Snapshots `InMemoryLogsBuffer.get_events()` synchronously on the event loop and enqueues `{ "type": "rtf-backlog", "events": snapshot, "seq": current_seq }` so late-joining viewers immediately get all prior turns.
  - **On `"unwatch"` (or 45s lease expiry if no viewer refreshes):**
    - Sets `_watched = False` so subsequent frames incur zero serialization or Redis I/O.
- **When `_watched` is `True`:**
  - **Interim Coalescing / Throttling:** Ephemeral interim events (`rtf-user-transcription` `final=false`, streaming `rtf-bot-text` chunks) are throttled to **1 publish per 150ms per speaker** (latest text wins).
  - **Priority Queue Protection:** Bounded `asyncio.Queue(maxsize=256)` never drops final/critical events (`final=true`, `rtf-node-transition`, `rtf-function-call-*`, `rtf-pipeline-error`, `rtf-call-ended`). Under backpressure, only `final=false` interim events are dropped.
  - **Call-End Ordering:** When `on_pipeline_finished` (or `on_pipeline_error` / `on_client_disconnected` fallback) finishes committing `db_client.update_workflow_run(...)`, if `_watched` is `True`, enqueue `rtf-call-ended`, drain (`timeout=1.5s`), and unregister from `LiveStreamMultiplexer`.

### 2.3 All-Model Pipeline Tap (`run_pipeline.py` & `RealtimeFeedbackObserver`)
`RealtimeFeedbackObserver` and `PipecatEngine` already receive frames from **every** model family:
- **Standard Pipeline** (`Deepgram/Sarvam/Google/Whisper STT` + `any LLM` + `Cartesia/ElevenLabs/Sarvam/OpenAI TTS`)
- **Realtime Speech-to-Speech** (`OpenAI Realtime`, `Gemini Live`, `Azure Realtime`, `Grok Realtime`, `Ultravox`)
- **Pre-recorded / Engine Speech** (`TTSSpeakFrame`, `TTSTextFrame(persist_to_logs=True)`)

**Critical Telephony vs WebRTC Note:** For telephony calls (Plivo, Twilio, Vonage, etc.), the transport `ws_sender` is `None`, which would cause `RealtimeFeedbackObserver._send_ws()` to return early. In `run_pipeline.py`, we always pass `live_publisher` into `RealtimeFeedbackObserver` (and wrap `ws_sender` for node transitions) so **both telephony and WebRTC** calls support on-demand live transcripts when watched.

### 2.4 Multiplexed SSE Endpoint (`GET /api/v1/workflow/{workflow_id}/runs/{run_id}/live-stream`)
- **Auth & Isolation:** Authenticate user and verify `workflow_run.organization_id == user.organization_id` once on connect.
- **Short-Circuit if Already Completed:** If `workflow_run.is_completed` is already `True`, immediately emit `event: call_ended` and close (zero Redis operations).
- **On-Demand Watch Handshake (No Missed Events):**
  1. Enforce `MAX_VIEWERS_PER_RUN = 25` (check `live_call:{run_id}:viewers`).
  2. Subscribe to `live_call:{run_id}:channel` in the worker's `LiveStreamMultiplexer` **first**.
  3. `INCR live_call:{run_id}:viewers` (`EXPIRE 45`) and publish `{"action": "watch"}` to `live_call:{run_id}:ctrl`.
  4. Stream `rtf-backlog` + subsequent live events (`seq > backlog_seq`), refreshing `EXPIRE 45` every 20s alongside `: keepalive\n\n` every 15s.
  5. In `finally` on disconnect/completion: unsubscribe from `channel`, `DECR live_call:{run_id}:viewers` (clamped at 0), and if `<= 0` publish `{"action": "unwatch"}` to `ctrl` and `UNSUBSCRIBE` when 0 local viewers remain.

### 2.5 Fix Missing Idle Prompts ("Are you still there?") & Idle-Timeout Goodbye
**Root Cause Found in `pipecat_engine_callbacks.py` + `transcript_log_coordinator.py`:**
When `UserIdleHandler.handle_idle()` triggers (`_retry_count == 1` "Are you still there?" or `_retry_count >= 2` disconnect goodbye), the previous conversation turn `N` has **already ended and emitted** (`state.assistant.emitted == True`). Because `TurnTrackingObserver` does not start a new turn for `LLMMessagesAppendFrame`, `on_bot_started_speaking` / `on_assistant_turn_stopped` arrive for Turn `N` after `side.emitted == True` and are silently dropped.

**Fix in `TranscriptLogCoordinator` (Collision-Free Synthetic Sub-Turns):**
- **Never allocate `N + 1`** as a synthetic turn ID (because `TurnTrackingObserver` will assign `N + 1` when the caller wakes up and responds!).
- Instead, track unsolicited/post-emit assistant utterances in a separate list `_unsolicited_assistant_states` keyed internally without touching `_states[N + 1]`:
  - When `record_bot_started_speaking(turn_id)` arrives and `state(turn_id).assistant.emitted` is already `True`, create a new unsolicited `_TurnTranscriptState(turn_id=turn_id, ended=True)` with `assistant.speaking = True`, capture `audio_start_ms` / `speech_start_timestamp`, and keep it as the active unsolicited assistant target until `BotStoppedSpeakingFrame` + `record_assistant_transcript` complete it.
  - `_select_assistant_turn()` checks any active/pending unsolicited assistant state whose `assistant.text is None` before falling back to `_states`.
  - When `record_bot_stopped_speaking(turn_id)` arrives while an unsolicited assistant state is `speaking=True`, it closes that unsolicited state and emits it (with `audio_start_ms`, `audio_end_ms`, `audio_clock_version: 3`, `turn=turn_id`) to both `InMemoryLogsBuffer` and `LiveCallPublisher`.
- Result: Both `"Are you still there?"` prompts and idle-timeout goodbye messages are preserved in live streaming, final DB `logs`, and sample-clock audio sync across all models — with **zero** turn-ID collision when the user replies afterward.

---

## 3. Frontend Integration

### 3.1 `useLiveCallStream(workflowId, runId, isCompleted)` Hook
- Connects via `fetch` ReadableStream (`Authorization: Bearer <token>`) **only** when `!isCompleted && !isTextChatRun` and the user actually has the Split Pane or Call Detail Page open.
- Replaces blind 3-second REST polling while active — zero REST polling load during the call.
- **Backlog + Interim Coalescing:** Hydrates from `rtf-backlog`, deduplicates by `seq`, and updates the active `final=false` user interim bubble in place (`"hel"` → `"hello doc"` → `"hello doctor"`) so no duplicate bubbles appear.
- **Post-`call_ended` Retry Guard:** On `call_ended`, closes the stream and fetches `getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet` (retrying up to 3 times at `500ms`, `1000ms`, `2000ms` if `is_completed` is still propagating).

### 3.2 `CustomerTranscriptPanel.tsx` Live State
- Accepts `isLive?: boolean` and `livePhase?: "Ringing" | "On Call"`.
- When `messages.length === 0 && isLive`, renders `"Waiting for caller to answer..."` (`Ringing`) or `"Listening for live speech..."` (`On Call`) instead of `"No transcript available"`.

---

## 4. Edge Cases & Race Conditions

| Edge Case | Handling |
|---|---|
| **500 campaign calls, 0 viewers** | `_watched` stays `False`; 0 Redis writes, 0 background tasks, 0 extra CPU. |
| **User opens panel 45s into a call** | SSE subscribes to `channel` first, sends `watch`, receives `rtf-backlog` from `InMemoryLogsBuffer`, then streams `seq > backlog_seq`. |
| **User opens 2nd tab on same call** | 2nd tab gets its own `rtf-backlog` triggered by `watch` (`seq` deduplication prevents resetting the 1st tab); `unwatch` only fires when `viewers <= 0`. |
| **Browser crashes without clean close** | `live_call:{run_id}:viewers` TTL (`45s`) expires automatically; `LiveCallPublisher` can also re-check `viewers` every 30s and auto-sleep if expired. |
| **Telephony call (`ws_sender=None`)** | `live_publisher` is tapped directly in `RealtimeFeedbackObserver` & node transitions regardless of WebRTC `ws_sender`. |
| **`call_ended` vs DB commit race** | `rtf-call-ended` fires only after `db_client.update_workflow_run` commits, plus UI retries up to 3x if needed. |
| **Redis unavailable** | `LiveCallPublisher` and SSE fail open cleanly; calls never lag or error. |

---

## 5. Verification Plan
1. **Backend Unit Tests:**
   - Dormant mode (`_watched=False`) performs zero Redis calls.
   - `watch` → `rtf-backlog` snapshot → live `seq` streaming → `unwatch` lifecycle.
   - 150ms interim coalescing, `Queue(maxsize=256)` priority protection, and fail-open on Redis failure.
   - `LiveStreamMultiplexer` multi-viewer `seq` deduplication and `UNSUBSCRIBE` on 0 viewers.
2. **Frontend Checks:**
   - `useLiveCallStream` backlog hydration, interim bubble replacement, clean `AbortController` teardown, and `npx tsc --noEmit --pretty false`.
