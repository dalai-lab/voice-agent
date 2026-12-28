# Production Specification: Asymmetric VAD Silent-Mode & Post-Bot Handoff Fixes

## 1. Problem Statement & Production Evidence

Observed in production outbound calls on workflow `150` (`run_id=19100`, `run_id=19236`, `run_id=19247`, and `run_id=19319`) and reproduced locally on `recordings/19100/user.wav` (`user (21).wav`) using `scripts/wav_pipeline_sandbox.py`:

1. **Silent-Mode Confidence Inflation (`noise_confidence_scaling` + `min_confidence_clamp`):**
   - When `enable_asymmetric_vad=True` and `dynamic_noise_floor=True`, `DynamicNoiseFloorTracker.get_effective_parameters()` in `api/services/pipecat/dynamic_noise_floor.py` adds `noise_confidence_scaling` (up to `+0.10`, capped at `silent_upper_cap = max(0.75, base_confidence)`) **even when the bot is completely silent** (`_bot_speaking == False`).
   - In **`run_id=19319`**, at `15:07:13.788` (`_noise_floor = 0.266 > 0.15`), `noise_confidence_scaling` bumped `vad_confidence` to `~0.746` and **missed the doctor's clear `"Yeah"`**, firing `user_idle` at `15:07:26.428`. Immediately after that, `_noise_floor` dropped to `0.122 (< 0.15)`, resetting `noise_confidence_scaling` to `0.0` (`vad_confidence = 0.70`), and the pipeline caught every single 1-word reply (`"Hello."`, `"Yes."`, `"Sure."`) for the rest of the call.
   - Additionally, `max(self.config.min_confidence_clamp, ...)` (`0.55`) silently overrides user-configured `vad_confidence < 0.55` (e.g. `0.45`) in silent mode whenever `asymmetric_enabled=True`.
   - On `user (21).wav` at `27.26s–27.94s` (`"Sushmita"`, `max_conf = 0.761`):
     - `asymmetric_enabled=False` (`base_confidence = 0.70`) **caught** `(27.46, 27.84)`.
     - `asymmetric_enabled=True, bot_speaking=False` (`effective_confidence = 0.75`) **dropped `"Sushmita"` completely**.
2. **Post-Bot Asymmetric Boost Tail (`_bot_tail_until` in `is_interruption_zone`):**
   - `DynamicNoiseFloorTracker.set_bot_speaking(False)` sets `_bot_tail_until = now + 0.25s`.
   - `is_interruption_zone` currently checks `(not vad_state_speaking) and (self._bot_speaking or (now < self._bot_tail_until))`.
   - Because `BotStoppedSpeakingFrame` already fires **300–500ms after** the bot's last spoken audio frame, keeping `is_interruption_zone = True` for an extra `250ms` keeps `speaking_volume_boost` (`+0.15`), `speaking_start_secs` (`0.28s`), and `speaking_confidence_boost` (`+0.12`, up to `0.82–0.90`) active for **~550–750ms after the bot actually finished speaking**.
   - Fast caller replies right after a bot question (e.g. `"Thank you. May I know your name?"` → `"Sushmita"` in `run_id=19100`, or `run_id=19236` triggering `user_idle` 10.8s later) are rejected by Silero VAD, and with `allow_transcription_fallback=False` / `require_vad_for_interruption=True`, Sarvam's transcript is also ignored.

---

## 2. Core Design & Code Changes

### A. `api/services/pipecat/dynamic_noise_floor.py` (`DynamicNoiseFloorTracker.get_effective_parameters`)

1. **Silent Mode Uses Exact Configured `base_confidence` (No `noise_confidence_scaling` or `min_confidence_clamp` Override):**
   - Remove silent-mode `noise_confidence_scaling` / `silent_upper_cap` / `min_confidence_clamp` inflation when `not is_interruption_zone`.
   - When the bot is not speaking, `get_effective_parameters()` must return `(base_volume, base_start_secs, base_confidence)` — matching `asymmetric_enabled=False` identically so user-configured `vad_confidence` (whether `0.45`, `0.70`, or `0.85`) is never silently altered.
2. **Immediate Deactivation of Asymmetric VAD on `BotStoppedSpeakingFrame`:**
   - Change `is_interruption_zone` from:
     ```python
     is_interruption_zone = (
         (not vad_state_speaking)
         and (self._bot_speaking or (now < self._bot_tail_until))
     )
     ```
     to:
     ```python
     is_interruption_zone = (not vad_state_speaking) and self._bot_speaking
     ```
   - Keep `self._bot_tail_until` (`250ms`) **strictly** inside `update_and_get_threshold()` (`is_egress_tail_active`) so noise-floor baseline adaptation remains frozen during egress drain without penalizing VAD sensitivity for real callers.

### B. `pipecat/src/pipecat/processors/aggregators/llm_response_universal.py` (Greeting Trailing-Edge Buffering)

To preserve greeting interruption protection (`MuteUntilFirstBotCompleteUserMuteStrategy` stays ON) while ensuring fast `"Yes"` / `"Hello"` replies spoken right at the end of the greeting still fire the LLM:

1. **Buffer `TranscriptionFrame`s During the First-Greeting Trailing Window:**
   - Inside `LLMUserAggregator._maybe_mute_frame` (`llm_response_universal.py:1098-1137`), track `_first_bot_started: bool = False` (set on the first `BotStartedSpeakingFrame`).
   - When `should_mute_frame` is `True` **solely** because `MuteUntilFirstBotCompleteUserMuteStrategy` is waiting for the first `BotStoppedSpeakingFrame` (and `_first_bot_started` is `True`, and neither `FunctionCallUserMuteStrategy` nor `CallbackUserMuteStrategy` is muting), buffer incoming final `TranscriptionFrame`s in `_first_greeting_buffered_transcriptions` (bounded to e.g. 5 frames, with arrival timestamp).
   - Do **not** buffer `InterimTranscriptionFrame` or `VADUserStartedSpeakingFrame` (so the greeting is never interrupted mid-sentence), and do **not** buffer frames arriving *before* `_first_bot_started` (e.g. during `delayed_start=1.2s` before the greeting even begins).
2. **Flush & Fire LLM on `BotStoppedSpeakingFrame` Unmute:**
   - The exact moment `MuteUntilFirstBotCompleteUserMuteStrategy` completes (`_user_is_muted` transitions `True → False` on `BotStoppedSpeakingFrame`), if `_first_greeting_buffered_transcriptions` is non-empty (and no other mute strategy is active):
     - Keep only frames received within the greeting's trailing window (or since `_first_bot_started`), append their text via `_handle_transcription` + `push_frame(..., DOWNSTREAM)`, and explicitly trigger turn start / `push_aggregation()` so it still fires **even when `allow_transcription_fallback=False`** (since `VADUserStartedSpeakingFrame` was suppressed while muted).
   - Clear `_first_greeting_buffered_transcriptions` immediately after flushing, or on `CancelFrame` / `EndFrame` / `InterruptionFrame`.

---

## 3. Edge Cases, Interactions & Race Conditions

### A. `VADAnalyzer._vad_starting_count` Transition Across `BotStoppedSpeakingFrame`
- **Scenario:** Caller begins speaking `"Sushmita"` `120ms` before `BotStoppedSpeakingFrame` arrives. While `_bot_speaking == True`, `req_start_secs = 0.28s` (`~9` frames at `32ms`), so `VADState` is `STARTING` with `_vad_starting_count = 4`.
- **On `BotStoppedSpeakingFrame`:** `_bot_speaking` flips to `False`, `req_start_secs` drops immediately to `normal_start_secs` (`0.10s` = `3` frames), and `vad_analyzer.py:252` updates `self._vad_start_frames = 3`.
- **Verification Needed:** Ensure `vad_analyzer.py` transitions `STARTING → SPEAKING` on the very next speech frame (`_vad_starting_count >= self._vad_start_frames`) rather than resetting `_vad_starting_count` to `0`, and confirm `VADUserStartedSpeakingFrame` is emitted immediately.

### B. `MinWordsUserTurnStartStrategy` + `require_vad_for_interruption=True` Boundary
- **Scenario:** When `enable_asymmetric_vad=True` and `turn_start_strategy="min_words"`, `run_pipeline.py:306-315` sets `require_vad_for_interruption=True`.
- **Race 1 (1-word reply starting just before `BotStoppedSpeakingFrame`):**
  - Caller says `"Sushmita"` (1 word) while `_bot_speaking` is still `True` inside `MinWordsUserTurnStartStrategy`.
  - If VAD approves (`_vad_approved_during_bot = True`) and `MinWordsUserTurnStartStrategy` sees `word_count=1 < min_words=2`, it waits. When `BotStoppedSpeakingFrame` arrives (`_handle_bot_stopped_speaking`), `should_handoff = self._vad_speaking or (self._require_vad_for_interruption and self._vad_approved_during_bot)` fires `trigger_user_turn_started()`.
  - **Edge Case:** If `BotStoppedSpeakingFrame` arrives *before* `TranscriptionFrame("Sushmita.")` AND VAD already closed (`_vad_speaking=False`), `_handle_bot_stopped_speaking` fires `trigger_user_turn_started()` via `_vad_approved_during_bot`, **so `user_turn_stop_timeout` starts counting immediately**. If Sarvam takes `~2.7s` and `user_turn_stop_timeout=2.0s`, the turn still closes empty before `"Sushmita."` arrives!
  - **Mitigation:** Ensure `user_turn_stop_timeout >= 3.0s` (or `turn_silence_timeout_secs` + STT latency buffer) when using batch/chunked STT like `saaras:v4-legacy`, or enable `allow_transcription_fallback=True` as a safety net for late final transcripts.
- **Race 2 (Noise spike sets `_vad_approved_during_bot = True`):**
  - Because `require_vad_for_interruption` relies on `VADUserStartedSpeakingFrame`, keeping asymmetric VAD active while `_bot_speaking == True` prevents false `_vad_approved_during_bot` from background noise.

### C. `MuteUntilFirstBotCompleteUserMuteStrategy` (Greeting Trailing Edge)
- **Scenario:** On `Start`, `MuteUntilFirstBotCompleteUserMuteStrategy` mutes **all** user frames (`VADUserStartedSpeakingFrame` and `TranscriptionFrame`) until `BotStoppedSpeakingFrame` arrives (`~300–500ms` after the last greeting audio frame).
- **Edge Cases for Section 2.B Buffering:**
  1. **Shutdown / `allow_interrupt=False` / Tool-Call Muting Must NOT Flush:** If `CallbackUserMuteStrategy` (`_mute_pipeline=True` on hangup/voicemail) or `FunctionCallUserMuteStrategy` is also active, never flush buffered frames on unmute. Clear the buffer on `EndFrame`, `CancelFrame`, and `VoicemailDetector` detection.
  2. **Only First Greeting:** Once `MuteUntilFirstBotCompleteUserMuteStrategy._first_speech_handled` becomes `True`, buffering is permanently disabled for the rest of the call so later `allow_interrupt=False` nodes behave normally.
  3. **Bypass `allow_transcription_fallback=False` on Flushed Greeting Frames:** Because `VADUserStartedSpeakingFrame` was suppressed while muted, `MinWordsUserTurnStartStrategy` would ignore the replayed `TranscriptionFrame` when `allow_transcription_fallback=False`. Flushing must explicitly trigger the user turn / aggregation (while still allowing `TurnAnalyzer` / `SpeechTimeout` to wait if the caller keeps speaking past `BotStoppedSpeakingFrame`).
  4. **Pre-Greeting `delayed_start` (`1.2s`) Speech:** Caller saying `"Hello?"` during `delayed_start` *before* `BotStartedSpeakingFrame` must **not** be buffered and treated as an answer to a greeting that hasn't been spoken yet (enforced via `_first_bot_started`).
  5. **Downstream `TranscriptLogCoordinator` Sync:** Flushed `TranscriptionFrame`s must also be pushed downstream (`FrameDirection.DOWNSTREAM`) so live transcripts and `TranscriptLogCoordinator` record `"Yes."` accurately.

### D. `TurnTrackingObserver` vs. `BotStoppedSpeakingFrame` Ordering
- `DynamicNoiseFloorTracker._bot_speaking` is driven by `TurnTrackingObserver` (`on_bot_started_speaking` / `on_bot_stopped_speaking`), which is fed by the pipeline observer on `BotStartedSpeakingFrame` / `BotStoppedSpeakingFrame`.
- **Edge Case (Interrupted Bot Turn):** If the user interrupts the bot (`InterruptionFrame` → `BotStoppedSpeakingFrame`), `on_bot_stopped_speaking` fires and clears `self._bot_speaking = False`. Verify `vad_state_speaking` is already `True` so `is_interruption_zone` stays `False` throughout the user's turn.
- **Edge Case (Rapid Back-to-Back Bot Turns / Tool Transition Speech):** If a queued `TTSSpeakFrame` starts immediately after another `BotStoppedSpeakingFrame`, `on_bot_started_speaking` re-arms `self._bot_speaking = True` cleanly.

### E. Speakerphone / Long PSTN Echo (>500ms)
- Removing `now < self._bot_tail_until` from `is_interruption_zone` relies on `BotStoppedSpeakingFrame`'s built-in 300–500ms egress silence tail to clear normal PSTN echo.
- **Edge Case:** On an extreme >500ms speakerphone echo, normal VAD (`base_confidence`, `base_volume`, `normal_start_secs`) evaluates the echo. If `base_confidence` is very low (e.g. `< 0.50`) and `base_volume` is very low (`< 0.10`), echo could trigger a false `VADUserStartedSpeakingFrame`. With standard `vad_confidence` (`0.60–0.70`) or `DynamicNoiseFloor` (`margin=0.15`), normal echo is still rejected while real speech (`"Sushmita"` at `0.761`) passes.

### F. `DynamicNoiseFloorConfig` Clamp & `ambient_confidence` While Bot Is Speaking
- While `self._bot_speaking == True` (`is_interruption_zone == True`), `effective_confidence` should still use `base_confidence + speaking_confidence_boost` (clamped to `max(self.config.max_confidence_clamp, base_confidence)` so a manual `vad_confidence > 0.90` like `0.95` is never downgraded to `0.90` while speaking), rather than adding `noise_confidence_scaling` on top of `base_confidence`.
- Using `raw_confidence = base_confidence + self.config.speaking_confidence_boost` makes interruption thresholds predictable (`0.70 + 0.12 = 0.82`) regardless of `_noise_floor` drift, while preserving `test_asymmetric_vad_manual_high_thresholds_preserved` (`base_confidence = 0.85` -> `0.90`).

### I. Realtime S2S Local-VAD Pipelines (`_create_realtime_user_turn_config`)
- `run_pipeline.py:396` shares the same `DynamicNoiseFloorTracker` instance with `SileroVADAnalyzer` for realtime providers using local VAD; fixing `get_effective_parameters()` fixes both standard pipeline and realtime S2S calls with zero extra wiring.

### G. `BotStoppedSpeakingFrame` Output-Transport Delay (`BOT_VAD_STOP_SECS`)
- In Pipecat's `BaseOutputTransport`, `BotStoppedSpeakingFrame` is emitted `~0.35s–0.50s` *after* the last `OutputAudioRawFrame` is written.
- During that `0.35s–0.50s` window, `self._bot_speaking` is still `True`, which is intentional for PSTN echo protection, and removing `_bot_tail_until` from `is_interruption_zone` prevents stacking an *extra* `250ms` (`550–750ms` total) on top of it.

### H. `test_dynamic_noise_floor.py` Backward Compatibility
- `api/tests/test_dynamic_noise_floor.py:366-378` (`test_asymmetric_vad_silent_vs_speaking_and_clamps`, step 4) currently asserts that `vad_state_speaking=False` during `_bot_tail_until` stays elevated at `(0.40, 0.28, 0.77)`. When implementing this spec, update step 4 to assert that after `set_bot_speaking(False)`, `get_effective_parameters()` drops **immediately** back to silent parameters `(0.25, 0.20, 0.65)` while `update_and_get_threshold()` still freezes `_noise_floor` adaptation until `_bot_tail_until` expires.

---

## 4. Verification Plan

1. **Unit Tests (`api/tests/test_dynamic_noise_floor.py`):**
   - Verify `get_effective_parameters()` returns **exact** `(base_volume, base_start_secs, base_confidence)` when `bot_speaking=False`, even when `asymmetric_enabled=True` and `_noise_floor=0.35`.
   - Verify `get_effective_parameters()` drops asymmetric boosts **immediately** on `set_bot_speaking(False)` (no 250ms post-bot boost), while `update_and_get_threshold()` still freezes `_noise_floor` adaptation during `_bot_tail_until`.
   - Verify `get_effective_parameters()` applies `speaking_volume_boost`, `speaking_start_secs`, and `speaking_confidence_boost` while `set_bot_speaking(True)`.
2. **Audio Regression (`scripts/wav_pipeline_sandbox.py` + `user (21).wav`):**
   - Re-run `SileroVADAnalyzer` + `DynamicNoiseFloorTracker` with `enable_asymmetric_vad=True` and workflow 150's exact settings (`confidence=0.70`, `min_volume=0.35`) and assert `27.46s–27.84s` (`"Sushmita"`) is **detected** both in silent mode and immediately after `set_bot_speaking(False)`.
3. **Greeting Trailing-Edge Unit Test (`api/tests/`):**
   - Test `LLMUserAggregator` + `MuteUntilFirstBotCompleteUserMuteStrategy`: send `BotStartedSpeakingFrame`, send `TranscriptionFrame("Yes.")` while muted, verify LLM is **not** interrupted during greeting, then send `BotStoppedSpeakingFrame` and verify `"Yes."` flushes and triggers `LLMContextFrame`.
