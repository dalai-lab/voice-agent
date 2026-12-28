# Production Specification: Optional Custom Voicemail Message & Carrier AMD Coordination

## 1. Executive Summary

Currently, Talkar has two independent voicemail detection layers:
1. **Carrier / Telephony AMD** (`api/services/telephony/providers/plivo/provider.py`, `twilio/provider.py`): Configured at the organization telephony trunk level. When a machine is detected, the provider callback tags `voicemail_detected` / `telephony_voicemail` and terminates the call immediately.
2. **AI `VoicemailDetector`** (`api/services/pipecat/run_pipeline.py`, `pipecat/src/pipecat/extensions/voicemail/voicemail_detector.py`): Configured per workflow in `workflow_configurations.voicemail_detection`. When `on_voicemail_detected` fires, `run_pipeline.py` immediately calls `engine.end_call_with_reason(reason=EndTaskReason.VOICEMAIL_DETECTED.value, abort_immediately=True)`.

**Goal:** Allow each workflow/agent to optionally configure a **custom hardcoded voicemail message** (with `{{variable}}` template rendering—**no LLM call**) that is spoken **after** a real voicemail prompt/beep finishes, followed by a clean hangup—while smartly handling carrier unreachability announcements and Carrier AMD conflicts both at runtime and in the UI.

---

## 2. Core Design Principles

1. **Zero LLM Latency / Cost for Leaving the Message:**
   - The voicemail message is rendered from a per-agent static template string (e.g., `"Hi, this is Tara from Talkar calling for {{clinic_name}}. Sorry we missed you — please call us back when convenient."`) using `initial_context` variables and pushed directly as a `TTSSpeakFrame`.
2. **Distinguish Real Mailbox vs. Carrier Unreachability:**
   - **Real Voicemail Box** (*"Please leave a message after the beep/tone"*): Wait for the voicemail greeting to finish, speak the custom message, then hang up.
   - **Carrier Error / IVR** (*"Switched off"*, *"Not reachable"*, *"आप जिस नंबर पर कॉल कर रहे हैं वह अभी व्यस्त है"*, *"Press 1 for..."*): Hang up immediately (`abort_immediately=True`)—no one is listening and no recording exists.
3. **Smart Carrier AMD Coordination (Zero Misconfiguration):**
   - Because Carrier AMD (Plivo/Twilio) tears down the call via webhook before/outside the AI pipeline's beep-wait logic, any outbound call for a workflow with `voicemail_detection.enabled == True` **and** a non-empty `voicemail_message` automatically **skips Carrier AMD** on that call, while showing a clear status notice in the UI.

---

## 3. Configuration Schema Changes

### Backend (`api/schemas/workflow_configurations.py`) & Frontend (`ui/src/types/workflow-configurations.ts`)

Extend `VoicemailDetectionConfiguration` with:

| Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `voicemail_message` | `string \| null` | `null` | Optional message spoken when a real voicemail box answers. Supports `{{initial_context.*}}` / `{{var}}` placeholders. Blank = hang up immediately (existing behavior). |
| `voicemail_message_max_wait_secs` | `float` | `12.0` | Maximum seconds (`3.0–25.0s`) to wait for the voicemail greeting/beep to finish speaking before playing `voicemail_message` or timing out. |

---

## 4. Classifier & Pipeline Flow (`pipecat` + `run_pipeline.py`)

### A. 3-Way Classification (Only When `voicemail_message` Is Set)
- When `voicemail_message` is **empty/unset**: Keep the existing 2-way prompt (`CONVERSATION` | `VOICEMAIL`) for 100% backward compatibility.
- When `voicemail_message` is **non-empty**: Use a 3-way classification instruction:
  - `CONVERSATION` — Live human answered (including *"I'm busy, call me later"*).
  - `VOICEMAIL_MAILBOX` — Personal/business answering machine or mailbox asking the caller to leave a message (*"after the beep"*, *"after the tone"*, *"leave your name and number"*).
  - `VOICEMAIL_CARRIER` — Carrier unreachability/error announcement (*"switched off"*, *"not reachable"*, *"out of service"*, *"व्यस्त है / उपलब्ध नहीं है"*) or automated IVR menu.

### B. Waiting for the Beep / Prompt End (Mailbox Path)
When `on_voicemail_mailbox_detected` fires:
1. Keep `LLMGate` closed so the main agent LLM never generates a conversational turn.
2. Cancel/flush any active `StartCall` greeting playback (`StartInterruptionFrame`) and clear startup greeting mute / `_mute_pipeline` so outgoing `TTSSpeakFrame` is never blocked.
3. Disarm `max_user_idle_timeout_seconds`, `FirstTurnSpeechMonitor`, and normal `UserTurnController` LLM triggers.
4. Wait for the voicemail greeting + beep to finish cleanly:
   - Wait for `UserStoppedSpeakingFrame`, then start a **`1.0s` debounce tail** (covers the trailing beep before the mailbox starts recording).
   - **Debounce reset rule:** If a new `UserStartedSpeakingFrame` arrives during that `1.0s` tail (e.g. a second sentence *"At the tone..."* or the beep itself), cancel the tail timer and wait for the next `UserStoppedSpeakingFrame`.
   - If the greeting is already silent when `VOICEMAIL_MAILBOX` fires, wait `1.0s` (resetting if speech/beep starts).
   - Cap total wait with `voicemail_message_max_wait_secs` (default `12.0s`). **Timeout rule:** If `max_wait_secs` expires while speech is still active (`_vad_speaking == True`), it is likely a looping IVR—hang up immediately (`abort_immediately=True`, `voicemail_message_left=False`) instead of talking over it.
5. Render `voicemail_message` against `initial_context` (with safe fallback for missing variables) and push:
   - `TTSSpeakFrame(rendered_message)`
6. Record telemetry in `gathered_context`:
   - `voicemail_type = "mailbox"`
   - `voicemail_message_left = True`
7. End the call cleanly **after** TTS finishes playing:
   - `await engine.end_call_with_reason(reason=EndTaskReason.VOICEMAIL_DETECTED.value, abort_immediately=False)`

### C. Carrier Announcement Path (`VOICEMAIL_CARRIER`)
- Record `voicemail_type = "carrier"` and `voicemail_message_left = False`.
- Immediately call `await engine.end_call_with_reason(reason=EndTaskReason.VOICEMAIL_DETECTED.value, abort_immediately=True)`.

---

## 5. Carrier AMD Coordination (Plivo & Twilio)

### Runtime Behavior
1. In `api/services/telephony/providers/plivo/provider.py` and `twilio/provider.py`:
   - Accept an optional `skip_carrier_amd: bool = False` flag in outbound dial parameter builders (`apply_answering_machine_detection_call_params`).
   - When `skip_carrier_amd=True`, omit `machine_detection=true` / AMD callback params for that specific call.
2. In outbound call dispatch (single outbound calls + campaign dispatcher):
   - Check the workflow's `voicemail_detection` config:
     ```python
     has_custom_vm_message = bool(
         vm_cfg.get("enabled") and (vm_cfg.get("voicemail_message") or "").strip()
     )
     ```
   - Pass `skip_carrier_amd=has_custom_vm_message` so:
     - Workflows **with** a custom voicemail message automatically bypass Carrier AMD and use AI `VoicemailDetector` (which can wait for the beep and speak `voicemail_message`).
     - Workflows **without** a custom voicemail message continue using Carrier AMD normally if enabled on the trunk.

### UI / UX Behavior (`VoicemailDetectionDialog.tsx`)
1. Add a **Leave a Voicemail Message (Optional)** section inside `VoicemailDetectionDialog`:
   - Textarea for `voicemail_message` with placeholder e.g. `"Hi, this is Tara from Talkar calling for {{clinic_name}}. Please call us back when convenient."`
   - Helper caption: *"Spoken directly via TTS after the voicemail greeting/beep ends (no LLM call). Leave blank to hang up immediately. Carrier announcements (switched off / not reachable) still hang up immediately."*
   - Optional numeric input for **Max Wait for Beep (sec)** (`voicemail_message_max_wait_secs`, default `12.0s`).
2. **Smart Carrier AMD Indicator Banner:**
   - Read the org's active telephony configuration (`amd_enabled` from Plivo/Twilio provider config).
   - Whenever `amd_enabled === true` on the trunk **and** `voicemail_message` is non-empty, display a clear amber info banner inside `VoicemailDetectionDialog`:
     > **Carrier AMD Auto-Bypass Active:** Carrier-level Answering Machine Detection is enabled on your telephony trunk. Calls for this agent will automatically bypass Carrier AMD so the AI Voicemail Detector can wait for the beep and leave your custom message.
   - If the user disables AI Voicemail Detection (`enabled = false`) while Carrier AMD is on, show a subtle note:
     > **Note:** Carrier-level AMD is still enabled on your telephony trunk and will hang up on voicemails automatically.

---

## 6. Edge Cases, Campaign Interactions & Race Conditions

### A. Campaign & Retry Interactions (`campaign_orchestrator.py`)
1. **Prevent Duplicate Voicemail Spam on `retry_on_voicemail: true` (`status_processor.py` + `campaign_orchestrator.py`):**
   - Currently `api/services/telephony/status_processor.py:184-210` checks `is_voicemail = ("voicemail_detected" in call_tags or ...)` and unconditionally calls `publisher.publish_retry_needed(reason="voicemail")`, which triggers `campaign_orchestrator.py:285` to redial the lead.
   - **Rule:** In `status_processor.py`, check `not latest_context.get("voicemail_message_left")` before calling `publish_retry_needed(reason="voicemail")`. When `voicemail_message_left == True`, let normal `publish_call_completed` mark the queued run completed instead of scheduling a retry (preventing duplicate voicemail messages). When `VOICEMAIL_CARRIER` (`voicemail_message_left == False`) hangs up immediately, `retry_on_voicemail` continues to retry normally.
2. **Campaign Circuit Breaker Isolation:**
   - `voicemail_message_left == True` must **not** be counted as a dial/carrier failure in the campaign circuit breaker window so a batch of voicemail boxes does not auto-pause a healthy campaign.
3. **Centralized `skip_carrier_amd` Across All Outbound Entry Points (Pop Before `data.update(kwargs)`):**
   - `plivo/provider.py` (`initiate_call`) and `twilio/provider.py` currently call `apply_answering_machine_detection_call_params` unconditionally inside `initiate_call`, and `plivo/provider.py:92` does `data.update(kwargs)`.
   - **Rule:** Pop `skip_carrier_amd = bool(kwargs.pop("skip_carrier_amd", False))` **before** `data.update(kwargs)` so an unknown `skip_carrier_amd` field is never serialized into the Plivo/Twilio HTTP request body. Resolve `skip_carrier_amd` centrally in the shared outbound dial helper (used by single outbound calls, `trigger` API calls, campaign initial dials, and campaign retries/redials) so no campaign or retry path accidentally leaks `machine_detection=true`.

### B. Pipeline & Audio Race Conditions (`run_pipeline.py` + `pipecat`)
1. **Overlap with `StartCall` Greeting (`TTSSpeakFrame`):**
   - If `VoicemailDetector` detects `VOICEMAIL_MAILBOX` while `StartCall`'s opening `greeting` is still speaking, pushing `voicemail_message` immediately would queue behind or collide with the greeting.
   - **Rule:** Cancel/flush any active `StartCall` greeting playback (`StartInterruptionFrame`) and ensure no startup greeting mute or `_mute_pipeline` blocks the outgoing `TTSSpeakFrame(rendered_message)` as soon as `VOICEMAIL_MAILBOX` is confirmed, *before* waiting for the mailbox prompt/beep to finish.
2. **Suppressing `UserIdle` & `FirstTurnSpeechMonitor` During Beep Wait:**
   - `max_user_idle_timeout_seconds` (`7.0s`) or `FirstTurnSpeechMonitor` could fire *"Are you still there?"* while waiting up to `12.0s` for a long voicemail greeting to finish.
   - **Rule:** Immediately disarm idle check-ins, `FirstTurnSpeechMonitor`, and normal `UserTurnController` LLM triggers the moment `VOICEMAIL_MAILBOX` is detected.
3. **Atomic `TTSSpeakFrame` + `EndFrame` Ordering (No Mid-Message Cutoff):**
   - `engine.end_call_with_reason(..., abort_immediately=False)` sets `self._mute_pipeline = True` and queues `EndFrame()`.
   - **Rule:** Push `TTSSpeakFrame(rendered_message)` **first** and queue `EndFrame` / `end_call_with_reason(..., abort_immediately=False)` **only after** `TTSSpeakFrame` is enqueued (or wait for `BotStoppedSpeakingFrame` of that utterance with a safety timeout) so the farewell voicemail message is never truncated mid-word.
4. **Remote Hangup During Beep Wait or Playback:**
   - If the mailbox hangs up (`CancelFrame` / transport disconnect) while waiting for `UserStoppedSpeakingFrame` or during TTS playback, cancel the wait task cleanly inside cleanup/disconnect handlers so no orphaned `asyncio.Task` leaks.
5. **Inbound & Web Call Guard (`call_type == "outbound"`):**
   - `run_pipeline.py` should ensure `VoicemailDetector` (and `voicemail_message`) only activates for **outbound telephony** calls (never inbound calls or WebRTC/simulator web calls, unless explicitly testing outbound simulation).

### C. Real-World Telephony & Template Edge Cases
1. **Unresolved `{{variable}}` Placeholders & Campaign CSV Variable Scanning:**
   - `api/services/workflow/workflow_graph.py` (`extract_template_variables`) currently scans `node.prompt`, `node.greeting`, and `edge.transition_speech`.
   - **Rule:** When `voicemail_detection.enabled` is `True` and `voicemail_message` is non-empty, also scan `voicemail_message` for `{{variables}}` so Campaign CSV validation & `CsvUploadSelector.tsx` automatically surface and map any required columns before launch.
   - At runtime, render `voicemail_message` with safe fallback (empty string or `there` if `{{first_name | fallback:there}}`) so an unresolved `{{var}}` is never spoken literally to a voicemail box.
2. **Looping / Endless Carrier Recordings:**
   - `voicemail_message_max_wait_secs` (`3.0–25.0s`, default `12.0s`) caps the wait so a looping 45-second carrier recording never stalls the pipeline; if the cap is reached without `UserStoppedSpeakingFrame`, either play `voicemail_message` or hang up cleanly based on config.
3. **Post-Call Billing, Outcome, Integrations & Manual Redial Consistency (`call_outcome.py` + `post_call_intelligence.py` + `run_integrations.py` + `campaign.py`):**
   - A call where `voicemail_message_left == True` still has connected duration (`> 0s`) and bills normally; its `call_disposition` / `mapped_call_disposition` remains `"voicemail"` with `voicemail_type: "mailbox"`, `voicemail_message_left: true`, and `goal_achieved: false` (leaving a voicemail is not a live conversation goal).
   - `post_call_intelligence.py:43`, `run_integrations.py:70`, and `ui/src/lib/postCallStatus.ts:59` already skip AI post-call analysis/QA when `"voicemail_detected" in call_tags`, ensuring `/runs` never shows a stuck *"Analyzing AI call outcome..."* spinner.
   - `pipecat_engine.py:1222-1312` must preserve `voicemail_type` and `voicemail_message_left` in `gathered_context` during `end_call_with_reason`.
   - Because the queued run is marked `completed` (not `failed` / `voicemail` retry), manual **Redial** (`POST /api/v1/campaign/{id}/redial` with `include_voicemail=True`) also will not spam leads that already received a custom voicemail message.
4. **Classifier Response Fallback (`ClassificationProcessor`):**
   - If the classifier LLM returns unexpected output in 3-way mode: match `"VOICEMAIL_MAILBOX"` → mailbox path; `"VOICEMAIL_CARRIER"` or `"VOICEMAIL"` → immediate hangup path; anything else → `CONVERSATION` (never falsely drop a live human).
4. **Realtime S2S Workflows (`is_realtime=True`):**
   - `VoicemailDetector` is disabled in realtime mode; both `VoicemailDetectionDialog.tsx` and `/workflow/[workflowId]/settings#voicemail` should show a clear note that `Voicemail Detection` & `voicemail_message` apply to standard pipeline workflows only.
5. **Dual Settings Surfaces in UI (`settings/page.tsx` + `VoicemailDetectionDialog.tsx`):**
   - Workflow voicemail settings exist in **both** `VoicemailDetectionDialog.tsx` and the inline `#voicemail` card in `ui/src/app/workflow/[workflowId]/settings/page.tsx`. Both surfaces must expose `voicemail_message`, `voicemail_message_max_wait_secs`, and the Carrier AMD auto-bypass notice (including dirty-state tracking in `useUnsavedChanges("voicemail", isDirty)`).
6. **Campaign UI Hint for `retry_on_voicemail`:**
   - In `campaigns/new/page.tsx`, `CampaignEditContent.tsx`, and `CampaignDetailContent.tsx`, when the selected workflow has `voicemail_message` configured, display a subtle note next to `retry_on_voicemail`: *"Calls where a custom voicemail message was left won't be redialed."*

---

## 7. Files to Modify (Implementation Checklist)

1. `api/schemas/workflow_configurations.py` & `api/mcp_server/tools/workflow_settings.py` — Add and preserve `voicemail_message` & `voicemail_message_max_wait_secs`.
2. `api/services/workflow/workflow_graph.py` — Include `voicemail_message` in campaign template variable extraction.
3. `pipecat/src/pipecat/extensions/voicemail/voicemail_detector.py` — Add optional `VOICEMAIL_MAILBOX` vs `VOICEMAIL_CARRIER` classification events when mailbox-message mode is enabled.
4. `api/services/pipecat/run_pipeline.py` — Handle `on_voicemail_mailbox_detected` (cancel greeting, disarm idle/first-turn, wait for prompt end -> `TTSSpeakFrame` -> `end_call_with_reason(..., abort_immediately=False)`) vs `on_voicemail_carrier_detected` (immediate hangup), gated strictly on outbound telephony.
5. `api/services/telephony/providers/plivo/provider.py` & `twilio/provider.py` + outbound/campaign dispatchers — Pop `skip_carrier_amd` before `data.update(kwargs)` (checking `self.amd_enabled and not skip_carrier_amd`) and resolve it centrally when `voicemail_message` is configured.
6. **`api/services/telephony/status_processor.py` & `api/services/campaign/campaign_orchestrator.py`** — Skip `publish_retry_needed(reason="voicemail")` and circuit-breaker failure counting when `voicemail_message_left == True`.
7. `ui/src/types/workflow-configurations.ts`, `ui/src/app/workflow/[workflowId]/components/VoicemailDetectionDialog.tsx`, and `ui/src/app/workflow/[workflowId]/settings/page.tsx` — Add `voicemail_message`, `voicemail_message_max_wait_secs`, `isDirty` tracking, and the Carrier AMD auto-bypass notice banner.
8. `ui/src/app/campaigns/new/page.tsx` & `CampaignEditContent.tsx` — Show `retry_on_voicemail` note when the selected workflow leaves a custom voicemail message.
