# Production Specification: VAD-Gated `MinWords` Interruption Protection

## Executive Summary
In [`ALLOW_TRANSCRIPTION_FALLBACK_SPEC.md`](./ALLOW_TRANSCRIPTION_FALLBACK_SPEC.md), `allow_transcription_fallback = false` (Talkar's default in `api/schemas/workflow_configurations.py`) was designed to enforce strict acoustic isolation:

- When the bot is **silent**, only Silero VAD (including Dynamic Noise Floor) can open a user turn.
- When the bot is **speaking**, Smart Asymmetric VAD raises the volume, duration, and confidence thresholds so background noise, TV chatter, and echo cannot falsely interrupt the bot.

However, scanning `pipecat/src/pipecat/turns/user_start/min_words_user_turn_start_strategy.py` reveals a gap:
`MinWordsUserTurnStartStrategy._handle_transcription` currently checks `allow_transcription_fallback` **only when the bot is silent** (`if not self._bot_speaking and not self._allow_transcription_fallback:`). When `self._bot_speaking` is `True`, **any** `TranscriptionFrame` or `InterimTranscriptionFrame` with `word_count >= min_words` triggers `trigger_user_turn_started()` and interrupts the bot—even if Silero / Asymmetric VAD **never** detected speech (`VADUserStartedSpeakingFrame` never fired).

This causes false interruptions across:
1. **Streaming / Realtime STTs** (Sarvam Realtime, Deepgram, Cartesia, AssemblyAI, Google, etc.) that stream audio 24/7 and transcribe background noise or bot echo even when Asymmetric VAD rejected the audio.
2. **Batch / Segmented STTs** (`saaras:v4-legacy`, Whisper, OpenAI, etc.) when a pre-bot or stale buffered utterance finishes transcribing right after `BotStartedSpeakingFrame` arrives.

This spec defines a universal, STT-agnostic, `min_words`-agnostic fix inside `MinWordsUserTurnStartStrategy` (`require_vad_for_interruption: bool = False`), enabled in `run_pipeline.py` whenever **Smart Asymmetric VAD** (`enable_asymmetric_vad = True`) is active, so **no transcription can interrupt the bot unless Asymmetric VAD actually approved speech for that utterance**.

---

## 1. Design Principles & Guarantees

1. **Universal across all STTs:** Works identically for streaming STTs (interim + final frames while VAD is active) and batch/segmented STTs (`saaras:v4-legacy`, Whisper, etc., where final `TranscriptionFrame` arrives *after* `VADUserStoppedSpeakingFrame`).
2. **Works for any `min_words` (`1, 2, 3, ...`):**
   - For `min_words = 1`: Requires **both** VAD gate approval (`VADUserStartedSpeakingFrame`) **and** at least 1 transcribed word (so pure non-speech clicks/bangs that pass VAD without producing words still do not interrupt).
   - For `min_words >= 2`: Requires **both** VAD gate approval **and** `word_count >= min_words`.
3. **100% Backward Compatible:**
   - `require_vad_for_interruption` defaults to `False` on `MinWordsUserTurnStartStrategy`, so all existing Pipecat and `voice-agent` tests (including `test_end_call_interruption.py::test_min_words_batch_transcript_retained_when_fallback_disabled`) continue to pass unchanged.
   - In `run_pipeline.py`, `require_vad_for_interruption` is set to `bool(run_configs.get("enable_asymmetric_vad", DEFAULT_ENABLE_ASYMMETRIC_VAD))`, so enabling **Smart Asymmetric VAD** automatically enforces the VAD gate on `MinWords` interruptions.
4. **No new UI flags or DB migrations required:** Driven directly by the existing `enable_asymmetric_vad` workflow setting.

---

## 2. Architecture & State Machine

### 2.1 State Variables in `MinWordsUserTurnStartStrategy`
Add one boolean state flag alongside `_bot_speaking` and `_vad_speaking`:

```python
self._vad_approved_during_bot: bool = False
```

**Why not just check `self._vad_speaking`?**
In batch STTs (such as `saaras:v4-legacy`), the caller speaks (`VADUserStartedSpeakingFrame`), pauses (`VADUserStoppedSpeakingFrame` sets `_vad_speaking = False`), and the HTTP transcription response arrives **100–600 ms later**. Checking `self._vad_speaking` at transcript arrival time would permanently break interruptions for batch STTs. `_vad_approved_during_bot` bridges that gap safely.

### 2.2 State Transitions

```mermaid
stateDiagram-v2
    [*] --> Idle: "init / reset / handle_user_turn_started"
    Idle --> BotSpeaking_Locked: "BotStartedSpeakingFrame\n(_bot_speaking=True, _vad_approved_during_bot=_vad_speaking)"
    BotSpeaking_Locked --> BotSpeaking_Unlocked: "VADUserStartedSpeakingFrame\n(_vad_speaking=True, _vad_approved_during_bot=True)"
    BotSpeaking_Unlocked --> BotSpeaking_Unlocked: "VADUserStoppedSpeakingFrame\n(_vad_speaking=False, keep _vad_approved_during_bot=True)"
    BotSpeaking_Unlocked --> BotSpeaking_Locked: "Final TranscriptionFrame AND !vad_speaking AND words < min_words\n(_vad_approved_during_bot=False)"
    BotSpeaking_Unlocked --> UserTurnStarted: "Interim/Final TranscriptionFrame AND words >= min_words"
    BotSpeaking_Locked --> BotSpeaking_Locked: "Interim/Final TranscriptionFrame\n(BLOCKED when !allow_transcription_fallback)"
    BotSpeaking_Locked --> Idle: "BotStoppedSpeakingFrame\n(_bot_speaking=False, _vad_approved_during_bot=False)"
    BotSpeaking_Unlocked --> UserTurnStarted: "BotStoppedSpeakingFrame AND (_vad_speaking OR _vad_approved_during_bot)"
    BotSpeaking_Unlocked --> Idle: "UserMuteStartedFrame\n(_vad_speaking=False, _vad_approved_during_bot=False)"
```

### 2.3 Exact Frame Rules

| Event / Frame | Action on State |
| :--- | :--- |
| `__init__` | `_bot_speaking = False`, `_vad_speaking = False`, `_vad_approved_during_bot = False` |
| `handle_user_turn_started()` | `_bot_speaking = False`, `_vad_speaking = False`, `_vad_approved_during_bot = False` *(Note: do **not** override deprecated `reset()` in `BaseUserTurnStartStrategy`, as `__init_subclass__` emits a `DeprecationWarning`.)* |
| `BotStartedSpeakingFrame` | `_bot_speaking = True`, `_vad_approved_during_bot = self._vad_speaking` |
| `BotStoppedSpeakingFrame` | `_bot_speaking = False`. Capture `should_handoff = self._vad_speaking or (self._require_vad_for_interruption and self._vad_approved_during_bot)`, set `_vad_approved_during_bot = False`. If `should_handoff` is `True`, immediately `trigger_user_turn_started()` and return `STOP`. |
| `VADUserStartedSpeakingFrame` | `_vad_speaking = True`. If `_bot_speaking` is `True`: set `_vad_approved_during_bot = True`. If `_bot_speaking` is `False`: `trigger_user_turn_started()` and return `STOP`. |
| `VADUserStoppedSpeakingFrame` | `_vad_speaking = False` (**preserve** `_vad_approved_during_bot` so in-flight batch STT final transcripts can still complete). |
| `UserMuteStartedFrame` | `_vad_speaking = False`, `_vad_approved_during_bot = False`. |
| `TranscriptionFrame` / `InterimTranscriptionFrame` | See `_handle_transcription` below. |

### 2.4 `_handle_transcription` Logic

```python
if not self._bot_speaking and not self._allow_transcription_fallback:
    return ProcessFrameResult.CONTINUE

if self._bot_speaking and self._require_vad_for_interruption and not self._vad_approved_during_bot:
    logger.debug(
        f"{self} ignoring transcription while bot speaking (Asymmetric VAD gate not passed): "
        f"interim={isinstance(frame, InterimTranscriptionFrame)}"
    )
    return ProcessFrameResult.CONTINUE
```

Then compute `word_count = len(frame.text.split())` and `should_trigger = word_count >= min_words`:

- If `should_trigger` is `True`:
  - `await self.trigger_user_turn_started()`
  - Return `ProcessFrameResult.STOP` (and `UserTurnController` invokes `handle_user_turn_started()`).
- If `should_trigger` is `False`:
  - If `self._bot_speaking and not is_interim and not self._vad_speaking`:
    - `self._vad_approved_during_bot = False` (consume the VAD approval on a failed final utterance so a 1-word cough cannot leave the gate unlocked for later background noise).
  - `await self.trigger_reset_aggregation()`
  - Return `ProcessFrameResult.CONTINUE`

---

## 3. Comprehensive Edge Case Analysis

### Edge Case 1: Streaming STT Transcribes Background Noise / Echo While Bot Speaks
* **Scenario:** Bot is speaking. Background TV/fan/echo causes Sarvam Realtime or Deepgram to emit `"yeah"` or `"hello how are you"`. Asymmetric VAD rejects the audio, so `VADUserStartedSpeakingFrame` never fires.
* **Handling:** `_vad_approved_during_bot` is `False` and `allow_transcription_fallback` is `False`. `_handle_transcription` returns `ProcessFrameResult.CONTINUE` without triggering interruption or resetting aggregation. Bot continues speaking uninterrupted.

### Edge Case 2: Batch STT (`saaras:v4-legacy`) Late Final Transcript After VAD Closes
* **Scenario:** Bot is speaking. Caller interrupts loudly with `"Wait one second"`. Asymmetric VAD fires `VADUserStartedSpeakingFrame` (`_vad_approved_during_bot = True`). Caller pauses (`VADUserStoppedSpeakingFrame` sets `_vad_speaking = False`). 300 ms later, Sarvam returns `TranscriptionFrame("Wait one second")`.
* **Handling:** `_vad_approved_during_bot` remained `True` across `VADUserStoppedSpeakingFrame`. `word_count (3) >= min_words (2)` triggers `trigger_user_turn_started()` and interrupts the bot cleanly.

### Edge Case 3: Batch STT Pre-Bot Utterance Arriving Right After `BotStartedSpeakingFrame`
* **Scenario:** Caller mumbled right before the bot started speaking; the batch STT HTTP response arrives 200 ms *after* `BotStartedSpeakingFrame` fires while VAD is quiet (`_vad_speaking = False`).
* **Handling:** `BotStartedSpeakingFrame` sets `_vad_approved_during_bot = self._vad_speaking` (`False`). The stale transcript is blocked from interrupting the bot's opening words.

### Edge Case 4: Single-Word Cough / Filler Passes VAD, Fails `min_words`, Then Stops
* **Scenario:** `min_words = 2`. Caller coughs (`"uh"`, 1 word) loudly enough to trigger Asymmetric VAD (`_vad_approved_during_bot = True`), then stops (`_vad_speaking = False`). Final `TranscriptionFrame("uh")` arrives (`1 < 2`). 4 seconds later while the bot is still speaking, streaming STT hallucinates 2 words from background noise without VAD.
* **Handling:** When the final `TranscriptionFrame("uh")` fails `should_trigger` while `not self._vad_speaking`, `_vad_approved_during_bot` is reset to `False`. The later noise transcript 4 seconds later is blocked.

### Edge Case 5: Caller Says 1 Word, Pauses Briefly, Continues Speaking While VAD Remains Open
* **Scenario:** `min_words = 3`. Caller starts speaking (`VADUserStartedSpeakingFrame` -> `_vad_approved_during_bot = True`, `_vad_speaking = True`). Interim `"Wait"` (`1 < 3`) arrives, then final `"Wait hold on"` (`3 >= 3`) arrives.
* **Handling:** While `_vad_speaking` is `True` (or on interim frames), `_vad_approved_during_bot` is NOT cleared on `< min_words`. As soon as `"Wait hold on"` reaches `3 >= 3`, interruption triggers immediately.

### Edge Case 6: `min_words = 1`
* **Scenario:** Workflow sets `turn_start_min_words = 1` and `allow_transcription_fallback = False`.
* **Handling:** Raw `VADUserStartedSpeakingFrame` sets `_vad_approved_during_bot = True` without immediately interrupting (preserving `min_words = 1` noise click immunity). Once 1 real word is transcribed (`1 >= 1`), interruption triggers. Meanwhile, 1-word STT hallucinations *without* VAD approval are blocked.

### Edge Case 7: Bot Stops Speaking Mid-User-Sentence or While Batch STT Is In-Flight (`BotStoppedSpeakingFrame`)
* **Scenario A (still speaking):** Caller started speaking loudly during the bot's final 200 ms (`VADUserStartedSpeakingFrame` set `_vad_speaking = True`, `_vad_approved_during_bot = True`), and `BotStoppedSpeakingFrame` arrives before STT returns `min_words`.
* **Scenario B (batch STT race):** Caller spoke `"Wait hold on"` (VAD passed -> `_vad_approved_during_bot = True`), paused (`VADUserStoppedSpeakingFrame` -> `_vad_speaking = False`), and `BotStoppedSpeakingFrame` arrives 50 ms *before* `saaras:v4-legacy` / Whisper returns the HTTP `TranscriptionFrame`. Without handing off here, `_bot_speaking` would flip `False` and `allow_transcription_fallback = False` would drop the in-flight transcript!
* **Handling:** `_handle_bot_stopped_speaking` checks `if self._vad_speaking or self._vad_approved_during_bot:`, clears `_bot_speaking = False` and `_vad_approved_during_bot = False`, and immediately calls `trigger_user_turn_started()`. If a 1-word cough already failed `< min_words` earlier, Edge Case 4 already reset `_vad_approved_during_bot = False`, so false coughs will NOT trigger this handoff.

### Edge Case 8: `UserMuteStartedFrame` (Push-to-Talk / Mute)
* **Scenario:** User is muted while speaking.
* **Handling:** `UserMuteStartedFrame` resets both `_vad_speaking = False` and `_vad_approved_during_bot = False`.

### Edge Case 9: Repeated `BotStartedSpeakingFrame` Without Intervening `BotStoppedSpeakingFrame`
* **Scenario:** Back-to-back TTS segments emit `BotStartedSpeakingFrame` twice while the user is actively holding VAD open.
* **Handling:** `_handle_bot_started_speaking` sets `_vad_approved_during_bot = self._vad_speaking`—locking if VAD is quiet (`False`), and preserving approval (`True`) if the user is actively speaking right now.

### Edge Case 10: Active User Turn (`UserTurnController._user_turn == True`)
* **Scenario:** `UserTurnController.process_frame` still forwards frames to start strategies while a user turn is active.
* **Handling:** Blocked transcriptions return `ProcessFrameResult.CONTINUE` **before** `trigger_reset_aggregation()`, so an unapproved or silent-bot transcription never wipes an active user turn's buffered text.

---

## 4. Files to Modify

1. **`pipecat/src/pipecat/turns/user_start/min_words_user_turn_start_strategy.py`**
   - Add `require_vad_for_interruption: bool = False` to `__init__` and `self._vad_approved_during_bot: bool = False` in `__init__` and `handle_user_turn_started()`.
   - Update `_handle_bot_started_speaking`, `_handle_bot_stopped_speaking`, `process_frame`, and `_handle_transcription` per Section 2.
2. **`api/services/pipecat/run_pipeline.py`**
   - Pass `require_vad_for_interruption=bool(run_configs.get("enable_asymmetric_vad", DEFAULT_ENABLE_ASYMMETRIC_VAD))` when constructing `MinWordsUserTurnStartStrategy` in `_create_non_realtime_user_turn_start_strategies`.
3. **`pipecat/tests/test_user_turn_start_strategy.py`**
   - Add unit tests covering all edge cases in Section 3 (strict VAD gate blocking streaming noise, allowing real VAD-gated interruptions for `min_words=1,2,3`, batch STT late final after `VADUserStoppedSpeakingFrame`, 1-word cough reset vs continued speech, pre-bot stale transcript blocked, `require_vad_for_interruption=False` backward compatibility, `UserMuteStartedFrame`, duplicate `BotStartedSpeakingFrame`).

---

## 5. Verification Plan

1. Run Pipecat turn-start test suites:
   ```bash
   .tmp-venv-313/bin/pytest pipecat/tests/test_user_turn_start_strategy.py pipecat/tests/test_turn_start_vad_state.py pipecat/tests/test_user_turn_controller.py -v
   ```
2. Run `voice-agent` pipeline & interruption test suites:
   ```bash
   cd api && ../.tmp-venv-313/bin/pytest tests/test_end_call_interruption.py tests/test_run_pipeline_realtime_turn_config.py -v
   ```
