# On-Demand Live Call Audio Monitoring ("Listen Live") Specification

**Status:** Proposed  
**Scope:** Backend (`pipecat`, `api/services/pipecat`, `api/routes`) + Frontend (`ui/src/hooks`, `ui/src/components/workflow-runs`)  
**Goal:** Allow operators to click **Listen Live** on any active call (Split Pane or Call Detail Page) to hear mixed Caller + Agent audio in real time across **all** models, with **zero bytes/CPU overhead when nobody is listening** and **0ms impact on call latency**.

---

## 1. Non-Goals & Performance Guarantees

1. **Opt-In Only (`Listen Live` Button):** Opening a call in `RunSplitPane` or `RunDetailContent` streams **only** text/transcript events by default. Live audio starts **only** when the user explicitly clicks **Listen Live**, and stops immediately on **Stop Listening**, panel close, or call end.
2. **Zero Overhead When Unlistened:** When `0` audio listeners are active, the pipeline performs **zero** chunk slicing, **zero** base64/binary framing, and **zero** Redis publishes.
3. **Zero Audio-Pipeline Blocking:** Audio tapping uses a bounded non-blocking `asyncio.Queue(maxsize=32)` (~5 seconds max backlog) with **drop-oldest** backpressure. If a listener's network stalls, the live call is completely unaffected.
4. **Lightweight Bandwidth:** 16kHz 16-bit mono raw PCM = **32 KB/s (~256 kbps)** per active listener with **0% CPU encoding cost** (batched in **160ms chunks** = ~6.25 messages/sec, 5,120 bytes/chunk).

---

## 2. Backend Architecture

### 2.1 Non-Blocking Live Audio Tap (`AudioBufferProcessor` + `LiveAudioPublisher`)
- **Zero Hot-Path Cost When Dormant:**
  - `AudioBufferProcessor` checks a single boolean `_live_audio_watched`. When `False`, it returns immediately.
  - When `_live_audio_watched` is `True` (set via `live_call:{run_id}:audio_ctrl` in `LiveStreamMultiplexer`):
    - Reads newly appended PCM via **read-only cursors** (`_live_user_cursor`, `_live_bot_cursor`). Before `_reset_primary_audio_buffers()` clears the buffers every ~5s, any remaining `< 5120`-byte tail is flushed and both cursors reset to `0` so **zero** milliseconds are dropped across buffer flushes.
    - Whenever `max(len(user) - _live_user_cursor, len(bot) - _live_bot_cursor) >= 5120` (160ms at 16kHz), takes up to `5120` bytes from each buffer, zero-pads the shorter slice to `5120` bytes (so one-sided speech never stalls waiting for the silent track), mixes via `mix_audio()`, and calls `live_audio_publisher.enqueue_pcm(chunk_bytes)` via `put_nowait()`.
    - **Multi-Worker Safe `start_offset_ms`:** When `LiveAudioPublisher` receives `"start_audio"`, it reads `audio_buffer.recorded_audio_ms() or 0` on the **pipeline worker** and emits `{"type": "audio_format", "sample_rate": 16000, "channels": 1, "start_offset_ms": ...}` into `audio_data` so any API worker serving the WebSocket receives the exact call-timeline anchor.
- **Separate Redis Channels & Lease:**
  - `live_call:{run_id}:audio_listeners` — Redis counter (`INCR` / `DECR`, `EXPIRE 30` refreshed every 15s; `MAX_AUDIO_LISTENERS_PER_RUN = 10`).
  - `live_call:{run_id}:audio_ctrl` — `"start_audio"` / `"stop_audio"`.
  - `live_call:{run_id}:audio_data` — Raw/base64 160ms PCM frames with `{ "seq": int, "sr": 16000, "pcm_b64": str }`.
- **Single Shared Multiplexer:** Reuses `LiveStreamMultiplexer`'s **one** Redis Pub/Sub connection per API worker (`UNSUBSCRIBE`s immediately when local listeners drop to 0).

### 2.2 WebSocket Endpoint (`WS /api/v1/workflow/{workflow_id}/runs/{run_id}/live-audio`)
- **Auth & Org Check:** Authenticate Bearer token (passed via query param `?token=...` or `Sec-WebSocket-Protocol`) and verify `workflow_run.organization_id == user.organization_id`.
- **Short-Circuit if Completed:** If `run.is_completed`, close immediately with code `4000` (`call_completed`).
- **Stream Binary PCM Frames Directly to Browser:**
  - Forwards the `audio_format` JSON metadata frame (`sample_rate`, `channels`, `start_offset_ms`) emitted by the pipeline worker's `LiveAudioPublisher`.
  - Sends raw `Int16Array` PCM binary frames (`send_bytes(pcm_bytes)`) with zero JSON parsing overhead on the client.
  - Sends `{"type": "call_ended"}` and closes cleanly when the call finishes.

---

## 3. Frontend Architecture & UI

### 3.1 `useLiveCallAudio(workflowId, runId, listening)` Hook (with Client-Side DVR Seek)
- Connects WebSocket **only** while `listening === true && !isCompleted`.
- **Browser AudioContext (`16000Hz` + Resample Fallback):** Creates `new AudioContext({ sampleRate: 16000 })` inside the user click handler (auto-resumes for browser autoplay policy), with automatic linear resampling if the host OS/browser forces a different sample rate.
- **Zero-Server-Cost Client DVR & Seeking:**
  - Stores received `Int16Array` chunks in a client-side buffer (`~1.9 MB/min` in browser RAM — **0** extra server/Redis load).
  - **Live Edge Mode (default):** Plays incoming chunks through a `200ms` jitter pre-buffer (`AudioWorklet`) with an `800ms` drift catch-up guard.
  - **Drag / Seek Backwards:** Operators can drag the live scrubber anywhere from `0:00` of the listening session up to the live edge while incoming live audio continues buffering in the background.
  - **Jump to Live:** Clicking the `"LIVE"` pill snaps the playback cursor right back to `liveEdge - 200ms`.
  - **Clean Teardown:** Closes WebSocket, `AudioContext`, and releases the client chunk buffer on Stop Listening, call switch, or unmount.

### 3.2 Transcript Click-to-Seek & Live Highlight Sync (`CustomerTranscriptPanel` + `LiveCallStatusBanner`)
- **Exact Timeline Anchor (`start_offset_ms`):**
  - `useLiveCallAudio` exposes `dvrStartSec = start_offset_ms / 1000`, `liveEdgeSec = dvrStartSec + dvrDurationSec`, and `callCurrentTimeSec = dvrStartSec + dvrPlaybackSec`.
  - Pass `currentTime={callCurrentTimeSec}`, `onSeekToTime`, and `minSeekableTimeSec={dvrStartSec}` into `CustomerTranscriptPanel` while listening!
  - **Live Highlighting:** Even if the operator scrubs backwards during a live call, the matching earlier transcript bubble highlights in real time (synced via Phase 3 `audio_start_ms` / `audio_end_ms`).
  - **Click-to-Seek on Bubbles:**
    - If `targetSec >= minSeekableTimeSec` (recorded since Listen Live started): seeks the DVR immediately to `targetSec`.
    - If `targetSec < minSeekableTimeSec` (spoken *before* Listen Live was clicked): bubble stays non-seekable so clicking it never jumps to the wrong timestamp.
- **UI Controls (`LiveCallStatusBanner.tsx`, `RunSplitPane.tsx`, `RunDetailContent.tsx`):**
  - Show a compact **"Listen Live"** button (`Volume2` icon) when `phaseLabel === "On Call"`.
  - When active: shows **Mute/Stop**, a draggable seek scrubber (`0:46 / ● LIVE 0:52`), and a clickable **`● LIVE`** badge to jump back to live edge if scrubbed back.
  - Works identically in both `RunSplitPane` (compact) and `RunDetailContent` (card).

---

## 4. Edge Cases & Race Conditions

| Edge Case | Handling |
|---|---|
| **0 listeners** | `_live_audio_watched = False`; zero slicing, zero Redis ops, zero WebSocket traffic. |
| **Listener connects during `Ringing` before audio starts** | Metadata frame sent; `AudioWorklet` stays silent until first PCM frame arrives. |
| **Slow listener network / tab backgrounded** | Backend `Queue(maxsize=32)` drops oldest chunks (never blocks call); browser ring buffer caps drift at `800ms`. |
| **Multiple listeners on same call** | `audio_listeners` ref-counted; `"stop_audio"` only fires when count reaches `0` (plus `30s` lease TTL crash guard). |
| **Call ends while listening** | Pipeline sends `call_ended`; WebSocket closes cleanly; UI automatically resets `listening = false` and loads the final replay player. |
| **Browser autoplay policy** | `AudioContext` is created/resumed directly inside the user's **"Listen Live"** click handler (`await ctx.resume()`), guaranteeing playback never gets blocked by browser autoplay rules. |
