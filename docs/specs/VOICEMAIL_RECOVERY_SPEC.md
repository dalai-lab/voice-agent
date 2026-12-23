# Voicemail Detection Recovery (Grace Window) — Technical Specification

**Status:** Ready for Implementation (Green Light)  
**Target Repo:** `voice-agent`  
**Primary Files:**
- `pipecat/src/pipecat/extensions/voicemail/voicemail_detector.py`
- `api/services/pipecat/run_pipeline.py`
- `api/services/pipecat/pipeline_builder.py`
- `ui/src/types/workflow-configurations.ts`
- `ui/src/app/workflow/[workflowId]/settings/page.tsx`
- `ui/src/app/workflow/[workflowId]/components/VoicemailDetectionDialog.tsx`
- `api/tests/test_voicemail_detector.py`

---

## 1. Problem Statement

Currently, `VoicemailDetector` uses a **single-shot, irreversible** classification lock:

1. `ClassificationProcessor._process_classification` sets `self._decision_made = True` the first time the classifier LLM outputs `"VOICEMAIL"`.
2. It immediately notifies `_gate_notifier` (permanently closing `ClassifierGate`) and `_voicemail_notifier` (permanently locking `LLMGate` and `ConversationGate`).
3. `run_pipeline.py`'s `on_voicemail_detected` handler immediately calls:
   ```python
   await engine.end_call_with_reason(
       reason=EndTaskReason.VOICEMAIL_DETECTED.value,
       abort_immediately=True,
   )
   ```

**Failure Mode in Production:**  
In Indian and global outbound telephony, carriers frequently play short pre-pickup audio (ringback/call-waiting announcements such as *"The person you are calling is on another call, please stay on the line"*, caller tunes, or brief voicemail/IVR prompts) or `FirstTurnSpeechMonitor` triggers at `long_speech_timeout` (`8.0s`) right before a live human picks up and says *"Hello?"*. Because `abort_immediately=True` tears down the pipeline and telephony leg immediately, the call cannot recover even if the human speaks milliseconds later.

---

## 2. Goals & Non-Goals

### Goals
- **Deferred Voicemail Hangup with Human Recovery:** When `"VOICEMAIL"` is first detected, hold the call in a `VOICEMAIL_PENDING` grace window (configurable per workflow, e.g., `5.0s`) instead of hanging up immediately.
- **Zero-Race-Condition State Machine:** Guarantee exactly-once terminal resolution (`CONVERSATION` or `VOICEMAIL_CONFIRMED`) under concurrent STT frames, VAD events, LLM streams, timers, and caller hangups.
- **Zero Bot Leakage:** While in `VOICEMAIL_PENDING`, the main conversation LLM must remain gated (`LLMGate` paused) so the bot never replies to voicemail/carrier audio.
- **100% Backwards Compatible:** Default `recovery_grace_secs = 0.0` preserves existing instant-hangup behavior for all existing workflows.
- **Cost & Loop Protection:** Hard-cap total grace + re-check duration so looping IVRs cannot hold calls open indefinitely.

### Non-Goals
- Changing `CONVERSATION` to re-check for voicemail later in the call (once `CONVERSATION` is reached, voicemail detection remains permanently disabled).
- Realtime S2S (`openai_realtime` / `gemini_live`) recovery — this spec targets **Standard Pipeline Mode** (`STT -> VoicemailDetector -> UserAggregator -> LLMGate -> LLM -> TTS`), though `VoicemailDetector` state transitions remain safe if `LLMGate` is absent.

---

## 3. Configuration Schema

Add two optional fields under `workflow.workflow_configurations["voicemail_detection"]`:

| Key | Type | Default | Bounds | Description |
| :--- | :--- | :--- | :--- | :--- |
| `recovery_grace_secs` | `float` | `0.0` | `0.0 – 15.0` | Seconds to wait in `VOICEMAIL_PENDING` for a live human pickup before confirming voicemail and hanging up. `0.0` = legacy instant hangup. |
| `max_recovery_rechecks` | `int` | `2` | `1 – 5` | Maximum number of additional classifier LLM evaluations allowed during the grace window before confirming `VOICEMAIL_CONFIRMED` (prevents infinite IVR loops). |

Derived internal bound:
- `hard_cap_secs = recovery_grace_secs + 4.0` (absolute ceiling from entering `VOICEMAIL_PENDING` to forced `VOICEMAIL_CONFIRMED`, even if speech/LLM re-checks are still active).

---

## 4. State Machine Architecture

Replace the boolean `self._decision_made` in `ClassificationProcessor` with an explicit 4-state enum protected by an `asyncio.Lock` (`self._state_lock`):

```
                    ┌────────────────────────────────────────┐
                    │               UNDECIDED                │
                    └───────┬────────────────────────┬───────┘
                            │                        │
                 "CONVERSATION"                 "VOICEMAIL"
                            │                        │
                            │         ┌──────────────┴───────────────┐
                            │         │ grace == 0.0                 │ grace > 0.0
                            ▼         ▼                              ▼
                 ┌──────────────┐  ┌──────────────────┐   ┌────────────────────┐
                 │ CONVERSATION │  │VOICEMAIL_CONFIRMED│  │ VOICEMAIL_PENDING  │
                 │  (terminal)  │  │    (terminal)    │   └────┬──────────┬────┘
                 └──────────────┘  └──────────────────┘        │          │
                        ▲                                      │          │
                        │       "CONVERSATION" during grace    │          │ grace timer /
                        └──────────────────────────────────────┘          │ hard cap /
                                                                          │ max_rechecks
                                                                          ▼
                                                               ┌──────────────────┐
                                                               │VOICEMAIL_CONFIRMED│
                                                               │    (terminal)    │
                                                               └──────────────────┘
```

### State Transition Rules & Invariants

1. **`UNDECIDED` → `CONVERSATION`**
   - Triggered when classifier returns `"CONVERSATION"`.
   - Actions: notify `_gate_notifier` (closes `ClassifierGate`), notify `_conversation_notifier` (opens `LLMGate`, `TTSGate`, `ClassifierUpstreamGate`), emit `on_conversation_detected`.

2. **`UNDECIDED` → `VOICEMAIL_CONFIRMED`** *(when `recovery_grace_secs <= 0.0`)*
   - Identical to current behavior: notify `_gate_notifier`, notify `_voicemail_notifier`, `broadcast_interruption()`, emit `on_voicemail_detected`.

3. **`UNDECIDED` → `VOICEMAIL_PENDING`** *(when `recovery_grace_secs > 0.0`)*
   - Do **NOT** notify `_gate_notifier` (`ClassifierGate` stays open so subsequent human speech reaches the classifier LLM).
   - Do **NOT** notify `_voicemail_notifier` (`LLMGate` stays in `_gating_active = True`, buffering the latest `LLMContextFrame` and keeping the main LLM silent).
   - Do **NOT** call `broadcast_interruption()` (avoids cancelling in-flight audio/pipeline tasks prematurely).
   - Start two timers:
     - `grace_timer` (`recovery_grace_secs`)
     - `hard_cap_timer` (`recovery_grace_secs + 4.0`)
   - Emit optional observability event `on_voicemail_pending`.

4. **`VOICEMAIL_PENDING` → `CONVERSATION` (Recovery!)**
   - Triggered if a subsequent utterance during the grace window is classified as `"CONVERSATION"`.
   - Under `_state_lock`:
     - Cancel `grace_timer` and `hard_cap_timer`.
     - Transition to `CONVERSATION`.
     - Notify `_gate_notifier` and `_conversation_notifier` (`LLMGate` immediately releases the latest buffered `LLMContextFrame` — which holds the human's pickup turn — to the main LLM).
     - Emit `on_conversation_detected` (and `on_voicemail_recovered` for telemetry).

5. **`VOICEMAIL_PENDING` → `VOICEMAIL_CONFIRMED`**
   - Triggered when ANY of the following occurs first:
     - `grace_timer` expires **and** `_user_speaking == False` **and** `_classification_in_flight == False`.
     - `hard_cap_timer` expires (unconditional ceiling — overrides speaking/in-flight).
     - A subsequent utterance is classified `"VOICEMAIL"` **and** `_recheck_count >= max_recovery_rechecks` (or `grace_timer` has already elapsed).
   - Under `_state_lock`:
     - Cancel `grace_timer` and `hard_cap_timer`.
     - Transition to `VOICEMAIL_CONFIRMED`.
     - Notify `_gate_notifier` and `_voicemail_notifier` (`LLMGate` discards buffered frames and blocks future `LLMContextFrame`s; `ConversationGate` blocks downstream frames).
     - Call `broadcast_interruption()`.
     - Emit `on_voicemail_detected` → `run_pipeline.py` calls `engine.end_call_with_reason(reason=EndTaskReason.VOICEMAIL_DETECTED.value, abort_immediately=True)`.

---

## 5. Edge Cases & Race Condition Prevention

### 5.1 Human Starts Speaking at `4.8s` of a `5.0s` Grace Window
- **Problem:** If the grace timer fires at `5.0s` while the human is mid-word (*"Hello, who is..."*), the call would drop right as they speak.
- **Solution:** `ClassificationProcessor` tracks:
  - `_user_speaking`: set `True` on `UserStartedSpeakingFrame`, `False` on `UserStoppedSpeakingFrame`.
  - `_classification_in_flight`: set `True` on `LLMFullResponseStartFrame`, `False` on `LLMFullResponseEndFrame`.
  - When `grace_timer` fires, if `_user_speaking` or `_classification_in_flight` is `True`, set `_grace_expired_waiting_turn = True` and **defer** finalization until `LLMFullResponseEndFrame` completes (bounded by `hard_cap_timer` so a stuck stream or continuous IVR cannot hang forever).

### 5.2 `FirstTurnSpeechMonitor` Interaction
- **Problem:** Currently `FirstTurnSpeechMonitor` calls `await self._gate_notifier.notify()` when `long_speech_timeout` fires, which would permanently close `ClassifierGate` and block recovery re-checks!
- **Solution:** Remove `await self._gate_notifier.notify()` from `FirstTurnSpeechMonitor._on_timeout()` when `recovery_grace_secs > 0.0` (or let `ClassificationProcessor` be the single owner of `_gate_notifier.notify()`). `FirstTurnSpeechMonitor` already sets `self._triggered = True` and `self._is_first_turn = False`, so it will never fire twice.

### 5.3 Duplicate / Concurrent Timer & LLM Finalization
- **Problem:** `grace_timer`, `hard_cap_timer`, and `LLMFullResponseEndFrame` run as concurrent asyncio callbacks/coroutines.
- **Solution:** Every state-changing path acquires `async with self._state_lock:` and checks `if self._state != ClassifierState.VOICEMAIL_PENDING: return`. Only one path can ever transition out of `VOICEMAIL_PENDING`.

### 5.4 Main Pipeline Context Contamination
- **Problem:** Before recovery, `user_context_aggregator` in the main pipeline may have accumulated the carrier/voicemail transcript in its buffered `LLMContextFrame`.
- **Behavior:** When `LLMGate` releases the latest buffered `LLMContextFrame` upon `CONVERSATION` recovery, the latest frame already contains the human's fresh *"Hello?"* turn appended after any initial text, so the main LLM responds naturally to the human's greeting.
- **Enhancement (Optional Phase 2):** If `FirstTurnSpeechMonitor` fired early, `UserContextAggregator` in the main branch still flushes cleanly on `UserStoppedSpeakingFrame`, updating `LLMGate._buffered_context_frame` with the latest context.

### 5.5 Caller Hangs Up During `VOICEMAIL_PENDING`
- **Problem:** Telephony disconnect sends `CancelFrame` / `EndFrame` and calls `cleanup()`.
- **Solution:** In `ClassificationProcessor.cleanup()` (and on `CancelFrame` / `EndFrame`), acquire state/cleanup and cancel both `grace_timer` and `hard_cap_timer` immediately. Never emit `on_voicemail_detected` during teardown if the call is already cancelling.

### 5.6 Non-Classification / Interrupted Classifier LLM Output
- If `LLMFullResponseEndFrame` arrives with neither `"CONVERSATION"` nor `"VOICEMAIL"` (e.g., partial/truncated response), stay in current state (`UNDECIDED` or `VOICEMAIL_PENDING`) so the next turn or grace timer resolves it cleanly.

### 5.7 Unbiased Classifier Context on Re-Check
- Pass `context: LLMContext` into `ClassificationProcessor`. When entering `VOICEMAIL_PENDING`, clear `self._context` (`set_messages([])`) under `_state_lock` so the next utterance (e.g., *"Hello?"*) is evaluated independently without being anchored to the earlier carrier/voicemail text.
- Note: `VoicemailDetector.DEFAULT_SYSTEM_PROMPT` and UI `DEFAULT_VOICEMAIL_SYSTEM_PROMPT` (in `settings/page.tsx` and `VoicemailDetectionDialog.tsx`) are already updated to treat live busy/callback requests and carrier call-waiting hold messages as `CONVERSATION`.

---

## 6. Component Changes Summary

### 6.1 `pipecat/src/pipecat/extensions/voicemail/voicemail_detector.py`
- Add `ClassifierState(Enum)`: `UNDECIDED`, `VOICEMAIL_PENDING`, `CONVERSATION`, `VOICEMAIL_CONFIRMED`.
- Update `VoicemailDetector.__init__` to accept:
  - `recovery_grace_secs: float = 0.0`
  - `max_recovery_rechecks: int = 2`
- Update `FirstTurnSpeechMonitor` to not close `ClassifierGate` prematurely when `recovery_grace_secs > 0.0`.
- Update `ClassificationProcessor`:
  - Track `_state`, `_state_lock`, `_user_speaking`, `_classification_in_flight`, `_recheck_count`, `_grace_timer`, `_hard_cap_timer`, `_grace_expired_waiting_turn`.
  - Register `on_voicemail_pending` and `on_voicemail_recovered` events (forwarded by `VoicemailDetector`).
  - Cancel all timers in `cleanup()` and on `CancelFrame`/`EndFrame`.

### 6.2 `api/services/pipecat/run_pipeline.py`
- Read `recovery_grace_secs = float(voicemail_config.get("recovery_grace_secs", 0.0) or 0.0)` (clamped to `[0.0, 15.0]`) and `max_recovery_rechecks = int(voicemail_config.get("max_recovery_rechecks", 2) or 2)` (clamped to `[1, 5]`).
- Pass them to `VoicemailDetector(...)`.
- Log `on_voicemail_pending` and `on_voicemail_recovered` with `workflow_run_id` for production observability.

### 6.3 UI & Types (`ui/src/types/workflow-configurations.ts`, `settings/page.tsx`, `VoicemailDetectionDialog.tsx`)
- Add `recovery_grace_secs?: number;` and `max_recovery_rechecks?: number;` to `VoicemailDetectionConfiguration` (default `0.0` / `2` in `DEFAULT_VOICEMAIL_DETECTION_CONFIGURATION` for backwards compatibility).
- Expose a `Recovery Grace Window (seconds)` numeric/slider control (`0`–`15s`, default `0`) in Workflow Settings → Voicemail Detection.

---

## 7. Test Plan (`api/tests/test_voicemail_detector.py`)

All tests must run deterministically (using short timeouts like `0.15s`–`0.3s` and mock LLMs):

1. **Legacy Default (`recovery_grace_secs=0.0`):** `"VOICEMAIL"` immediately fires `on_voicemail_detected` and locks `LLMGate`.
2. **Grace Expiry (No Pickup):** `"VOICEMAIL"` enters `VOICEMAIL_PENDING`, `LLMGate` stays closed, no human speech arrives → after `recovery_grace_secs`, fires `on_voicemail_detected` once.
3. **Human Pickup Recovery:** `"VOICEMAIL"` enters `VOICEMAIL_PENDING` → human speaks → classifier returns `"CONVERSATION"` → cancels hangup timer, fires `on_conversation_detected` + `on_voicemail_recovered`, `LLMGate` releases buffered `LLMContextFrame`, `on_voicemail_detected` never fires.
4. **Speaking-Aware Extension:** Human sends `UserStartedSpeakingFrame` just before `grace_timer` expires → timer defers until `UserStoppedSpeakingFrame` + `"CONVERSATION"` classification completes → recovers cleanly.
5. **Hard Cap Against Looping IVR:** Continuous speech/re-checks exceeding `hard_cap_secs` or `max_recovery_rechecks` → forces `VOICEMAIL_CONFIRMED` and fires `on_voicemail_detected` exactly once.
6. **Teardown / Caller Hangup During Grace Window:** `CancelFrame` / `cleanup()` during `VOICEMAIL_PENDING` cancels timers cleanly without firing `on_voicemail_detected`.
7. **Concurrent Timer + Classification Race:** Simultaneous timer expiry and `"CONVERSATION"` classification resolves to exactly one terminal state under `_state_lock`.
