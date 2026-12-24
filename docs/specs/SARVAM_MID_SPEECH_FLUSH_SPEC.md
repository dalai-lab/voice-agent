# Sarvam Non-Realtime STT Mid-Speech Flush (for `min_words` Interruption) — Spec

**Status:** Ready for Implementation (Green Light)  
**Target Repo:** `voice-agent`  
**Primary Files:**
- `pipecat/src/pipecat/services/sarvam/stt.py`
- `api/services/pipecat/service_factory.py`
- `api/services/pipecat/run_pipeline.py`
- `api/tests/test_sarvam_service_factory.py` (or `api/tests/test_sarvam_mid_speech_flush.py`)

---

## 1. Scope: Which Models Does This Apply To?

Checked `MODEL_CONFIGS` in `pipecat/src/pipecat/services/sarvam/stt.py`:

| Provider / Model | `use_realtime_endpoint` | Streams Interim Words Mid-Speech? | Needs Mid-Speech Flush? |
| :--- | :---: | :---: | :---: |
| **Sarvam `saaras:v4-legacy`** | `False` | No (flush-only) | **Yes** |
| **Sarvam `saaras:v3`** | `False` | No (flush-only) | **Yes** |
| **Sarvam `saaras:v2.5` / `saarika:v2.5`** | `False` | No (flush-only) | **Yes** |
| **Sarvam `saaras:v4` / `saaras:v4-realtime` / `saaras:v3-realtime`** | `True` | Yes (`RealtimeTranscriptFinal` / interims) | **No** (already streams) |
| **Deepgram (`nova-3`, `flux`) / SmallestAI (`pulse`)** | N/A | Yes | **No** (already streams) |

**Rule:** This feature ONLY activates when:
1. `not self._is_realtime_active` (`use_realtime_endpoint == False`), **AND**
2. `not self._settings.vad_signals` (Pipecat Silero VAD is driving `flush()`), **AND**
3. `mid_speech_flush_interval_secs > 0.0` (recommended `0.55s`, only enabled when `turn_start_strategy == "min_words"`).

---

## 2. Problem Statement

When using **`saaras:v4-legacy`** with **`turn_start_strategy = "min_words"`** (`turn_start_min_words = 2`):
- `SarvamSTTService.process_frame()` currently calls `await self._socket_client.flush()` **only** on `VADUserStoppedSpeakingFrame` / `UserStoppedSpeakingFrame`.
- While the bot is speaking and the caller talks continuously over the bot without pausing, `saaras:v4-legacy` buffers all audio and emits **zero** `TranscriptionFrame`s.
- `MinWordsUserTurnStartStrategy` requires `TranscriptionFrame` words (`>= 2`) to interrupt the bot, so continuous barge-in speech **never interrupts** until the caller stops talking.

---

## 3. Solution Design

Add a lightweight, bot-speaking-only mid-speech flush timer inside `SarvamSTTService` (`pipecat/src/pipecat/services/sarvam/stt.py`):

### 3.1 State Tracking in `SarvamSTTService`
- `_bot_speaking: bool = False` (updated on upstream `BotStartedSpeakingFrame` / `BotStoppedSpeakingFrame`)
- `_user_speaking: bool = False` (updated on downstream `VADUserStartedSpeakingFrame` / `VADUserStoppedSpeakingFrame` / `UserStartedSpeakingFrame` / `UserStoppedSpeakingFrame`)
- `_mid_speech_flush_task: asyncio.Task | None = None`
- `_flush_lock: asyncio.Lock` (serializes `flush()` calls so mid-speech flush and stop-speaking flush never interleave on `_socket_client`)
- `_has_audio_since_flush: bool = False` (set `True` in `run_stt` when non-empty audio is sent; cleared after `flush()` so empty buffers are never flushed)
- `_mid_speech_flush_interval_secs: float` (default `0.0` in `SarvamSTTService` for backwards compatibility; `0.55` passed from `run_pipeline.py` -> `create_stt_service(...)` when `turn_start_strategy == "min_words"`)
- `_max_mid_speech_flushes: int = 3` (caps flushes per barge-in attempt)

### 3.2 Wiring (`run_pipeline.py` & `service_factory.py`)
- `create_stt_service(..., mid_speech_flush_interval_secs: float = 0.0)` accepts the optional keyword argument (default `0.0` so all existing callers/tests are 100% unaffected) and forwards it **only** to `SarvamSTTService(...)`.
- `run_pipeline.py` reads `turn_start_strategy = run_configs.get("turn_start_strategy", DEFAULT_TURN_START_STRATEGY)` and passes `mid_speech_flush_interval_secs=0.55 if turn_start_strategy == "min_words" else 0.0` to `create_stt_service(...)`.

### 3.2 Lifecycle & Exact Behavior
1. **When Bot is Silent (`_bot_speaking == False`):**
   - Mid-speech flush **never runs**. Normal user turns stay 100% intact and flush once on `VADUserStoppedSpeakingFrame`, preserving full-utterance accuracy.
2. **When Bot is Speaking AND User Starts Speaking (`_bot_speaking == True` and `_user_speaking == True`):**
   - Start `_mid_speech_flush_task` (if not already running).
   - Wait `_mid_speech_flush_interval_secs` (`1.2s`).
   - Re-check `self._bot_speaking and self._user_speaking and self._socket_client and not self._is_realtime_active`.
   - Acquire `_flush_lock` and call `await self._socket_client.flush()` if `_has_audio_since_flush` is `True` (catch exceptions cleanly if socket is closing).
   - `saaras:v4-legacy` emits a `TranscriptionFrame` (~250ms later) → `MinWordsUserTurnStartStrategy` sees `>= 2` words → triggers interruption (`InterruptionFrame` + stops bot audio), while `UserContextAggregator` keeps all `TranscriptionFrame`s in the same user turn!
   - Repeat up to `_max_mid_speech_flushes` (`3`) times if bot is somehow still speaking and user is still speaking.
3. **Cumulative Barge-In Buffer (Behaves Like Realtime Interims):**
   - Because `saaras:v4-legacy` clears its server buffer on each `flush()`, a slow speaker saying `"Wait..."` (1 word before `1.2s`) followed by `"...stop"` (1 word after `1.2s`) would otherwise emit two separate 1-word `TranscriptionFrame`s, causing `MinWordsUserTurnStartStrategy` to call `trigger_reset_aggregation()` and wipe both!
   - **Solution:** Pass `mid_speech_flush_min_words: int = 2` (matching `turn_start_min_words`) into `SarvamSTTService`. In `_handle_message` (non-realtime branch only), whenever `transcript` arrives:
     - First prepend `_barge_in_pending_text` (if non-empty) and clear `_barge_in_pending_text`.
     - If `self._bot_speaking and self._user_speaking` and `0 < len(combined.split()) < self._mid_speech_flush_min_words`: hold `combined` in `_barge_in_pending_text` instead of pushing a < `min_words` frame that `MinWordsUserTurnStartStrategy` would wipe.
     - Otherwise (either `>= min_words`, or bot/user already stopped), push `TranscriptionFrame(combined, ...)` immediately!
     - If an empty transcript arrives from Sarvam's final `flush()` or `BotStoppedSpeakingFrame` arrives while `_user_speaking == False` and `_barge_in_pending_text` is non-empty, push `_barge_in_pending_text` immediately so zero spoken words are ever lost.
4. **Cancellation / Cleanup (Zero Double-Flush & Zero Leaked Tasks):**
   - Cancel `_mid_speech_flush_task` immediately on:
     - `BotStoppedSpeakingFrame`
     - `VADUserStoppedSpeakingFrame` / `UserStoppedSpeakingFrame` (before acquiring `_flush_lock` and running normal `flush()`)
     - `InterruptionFrame` (once interrupted, bot stops speaking — no more mid-speech flushes needed)
     - `CancelFrame` / `EndFrame` / `StopFrame` / `cleanup()` / `_disconnect()`

---

## 4. Edge Cases & Tradeoffs

1. **CRITICAL — `MinWordsUserTurnStartStrategy` Does NOT Accumulate Across Frames:**
   - Verified in `min_words_user_turn_start_strategy.py`: each `TranscriptionFrame` is checked **individually** (`len(frame.text.split()) >= min_words`), and any frame with `< min_words` calls `trigger_reset_aggregation()` (wiping that chunk).
   - Using **`1.2s`** (instead of `0.5s` or `0.9s`) ensures a continuous speaker has time to produce `2–4` words in one chunk so it triggers `min_words = 2` cleanly without getting wiped as a 1-word fragment.
2. **Mid-Word Split at `1.2s`:** Flushing mid-speech can occasionally split a word at the 1.2s boundary across two `TranscriptionFrame`s; since this only triggers during active barge-in over the bot, normal turns are unaffected.
3. **Noisy Background (Fans / Traffic Horns):** Non-speech noise produces 0 transcribed words, so `min_words` **still does not interrupt** — preserving noise immunity unlike raw VAD or Provisional VAD.
4. **User Stops Right Before `1.2s`:** `VADUserStoppedSpeakingFrame` cancels `_mid_speech_flush_task` and acquires `_flush_lock` before running the normal `flush()`, preventing duplicate or interleaved flushes; `_has_audio_since_flush` prevents flushing an empty buffer.
5. **Already Interrupted / Reconnecting:** `BotStoppedSpeakingFrame`, `InterruptionFrame`, and `_disconnect()` cancel the task immediately so the rest of the user's sentence is transcribed as one clean final chunk and no flush hits a closing socket.
6. **Backwards Compatibility:** Default `_mid_speech_flush_interval_secs = 0.0` leaves standalone `SarvamSTTService` behavior unchanged; `service_factory.py` enables `1.2s` only for non-realtime Sarvam models when `turn_start_strategy == "min_words"`.
