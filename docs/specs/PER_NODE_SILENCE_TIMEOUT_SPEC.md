# Production Specification: Per-Node Custom Silence Timeout (`turn_silence_timeout_secs`)

## Executive Summary
Currently, `turn_silence_timeout_secs` is configured **once per workflow** in `workflow_configurations` (`api/schemas/workflow_configurations.py`: `DEFAULT_TURN_SILENCE_TIMEOUT_SECS = 0.75`, bounds `[0.3, 3.0]`). Every node in a call—from the initial greeting/hook (`startCall`) to complex data-collection nodes (`agentNode`) to wrap-up (`endCall`)—shares the exact same end-of-turn silence timeout.

In practice, different conversation stages have opposite latency needs:
- **Start / Greeting Nodes (`startCall`):** Users typically reply with short confirmations (*"Hello"*, *"Yes"*, *"Speaking"*). A lower silence timeout (e.g., `0.35s–0.50s`) makes the bot snap back immediately and hook the caller.
- **Main / Qualification / Data-Collection Nodes (`agentNode`):** Users pause mid-thought to recall dates, read phone numbers/OTPs, or explain requirements. A higher silence timeout (e.g., `1.0s–1.8s`) lets users speak freely without the bot cutting in between thoughts.
- **End / Closing Nodes (`endCall`):** A crisp timeout (`0.4s–0.6s`) keeps call wrap-up fast.

This spec defines **per-node `turn_silence_timeout_secs`** (`float | None = None`), allowing any `startCall`, `agentNode`, or `endCall` node to optionally override the workflow's global `turn_silence_timeout_secs` in-place during `PipecatEngine.set_node()`, with **100% backwards compatibility** when unset (`None`).

---

## 1. Design Principles & Backwards Compatibility Guarantees

1. **Zero breaking changes to existing workflows:**
   - `turn_silence_timeout_secs` on node DTOs defaults to `None`.
   - Any existing workflow JSON in DB without `turn_silence_timeout_secs` on its nodes deserializes cleanly and behaves **byte-for-byte identically** to today (always using the workflow's `turn_silence_timeout_secs` / `DEFAULT_TURN_SILENCE_TIMEOUT_SECS`).
2. **No DB schema migration required:**
   - Node properties live inside the workflow definition JSON (`ReactFlowDTO`), validated by Pydantic (`api/services/workflow/dto.py`) and rendered automatically via `spec_field` in `NodeEditForm.tsx` / `PropertyInput.tsx`.
3. **No pipeline restart on node switch:**
   - Updates happen in-place on the active stop strategies (`TurnAnalyzerUserTurnStopStrategy`, `SpeechTimeoutUserTurnStopStrategy`) and `UserTurnController` watchdog when `PipecatEngine.set_node()` executes.
4. **Aligned bounds & safety invariants:**
   - Valid range matches `workflow_configurations.py`: `MIN_TURN_SILENCE_TIMEOUT_SECS (0.3) <= turn_silence_timeout_secs <= MAX_TURN_SILENCE_TIMEOUT_SECS (3.0)`.
   - `standard` stack tier floor (`max(effective, 1.2)` in `run_pipeline.py`) is preserved dynamically on per-node overrides.
   - Smart Turn fallback invariant (`max(effective + 0.6, smart_turn_stop_secs + 0.5)`) is updated dynamically on node switch.
   - `UserTurnController` watchdog (`user_turn_stop_timeout`, which defaults to `2.0s` in Golden Baseline!) is dynamically raised to `max(base_user_turn_stop_timeout, effective + 0.8)` when a node uses a longer silence timeout (e.g. `2.5s`), preventing the watchdog from prematurely cutting off a valid node silence window.
5. **Realtime & External-Turn safety:**
   - Realtime LLM pipelines (`Gemini Live`, `OpenAI Realtime`) and external-turn STTs (`ExternalUserTurnStopStrategy`) ignore `user_speech_timeout` cleanly with no errors or side effects.

---

## 2. Data Model & Spec-Driven UI (`dto.py`, `workflow_graph.py`, `types.ts`)

### 2.1 Backend DTO (`api/services/workflow/dto.py`)
Add `turn_silence_timeout_secs: float | None` to `_PromptedNodeDataMixin` (right alongside `allow_interrupt` and `add_global_prompt`):

```python
turn_silence_timeout_secs: float | None = spec_field(
    default=None,
    ge=MIN_TURN_SILENCE_TIMEOUT_SECS,
    le=MAX_TURN_SILENCE_TIMEOUT_SECS,
    min_value=MIN_TURN_SILENCE_TIMEOUT_SECS,
    max_value=MAX_TURN_SILENCE_TIMEOUT_SECS,
    ui_type=PropertyType.number,
    display_name="Silence Timeout (sec)",
    description=(
        "Optional per-node silence timeout before ending the user's turn "
        f"({MIN_TURN_SILENCE_TIMEOUT_SECS}–{MAX_TURN_SILENCE_TIMEOUT_SECS}s). "
        "Leave blank to use the workflow's default Turn Detection setting."
    ),
    placeholder="Workflow default",
)
```
*(Note: Both `ge`/`le` for Pydantic validation and `min_value`/`max_value` for `spec_field` metadata are required because `model_spec.py` does not auto-derive `min_value` from `ge`; `min_value=0.3 < 1` is also what triggers `step={0.1}` in `NumberWidget`.)*

**Exact Class & Property-Order Wiring in `dto.py`:**
- `_PromptedNodeDataMixin` is inherited by `StartCallNodeData`, `AgentNodeData`, `EndCallNodeData`, **and** `GlobalNodeData`.
- Add a `@field_validator("turn_silence_timeout_secs", mode="before")` on `_PromptedNodeDataMixin` to coerce `""` to `None` cleanly (protecting against any raw JSON/form empty strings).
- **Exclude from `GlobalNodeData`:** Add `"turn_silence_timeout_secs": {"spec_exclude": True}` to `GlobalNodeData`'s `field_overrides` (right next to `"allow_interrupt": {"spec_exclude": True}` at line 580) because `globalNode` is not an active conversational turn state.
- **Include in `StartCallNodeData`, `AgentNodeData`, and `EndCallNodeData`:** Add `"turn_silence_timeout_secs"` to each node class's `property_order=(...)` tuple (right after `"allow_interrupt"` on `StartCallNodeData`/`AgentNodeData` and after `"add_global_prompt"` on `EndCallNodeData`), **and update `test_node_spec_property_order_stable` in `api/tests/test_node_specs.py`** which asserts the exact property order list for `"startCall"`, `"agentNode"`, `"endCall"`, and `"globalNode"` (`["name", "prompt"]`).
- **UI `NumberWidget` compatibility (`ui/src/components/flow/renderer/PropertyInput.tsx`):**
  - `NumberWidget` already converts `""` to `undefined` (`onChange(next === "" ? undefined : parseFloat(next))`) and uses `step={0.1}` whenever `spec.min_value < 1` (`0.3 < 1`).
  - When `value` is `undefined`/`null`, the input displays `placeholder="Workflow default"`, and saving omits the key cleanly.
  - Add `turn_silence_timeout_secs?: number | null;` to `FlowNodeData` in `ui/src/components/flow/types.ts`.

### 2.2 Graph Representation (`api/services/workflow/workflow_graph.py`)
In `Node.__init__`:
```python
self.turn_silence_timeout_secs: float | None = getattr(
    data, "turn_silence_timeout_secs", None
)
```

---

## 3. Pipecat Turn-Stop Strategy & Controller Support

### 3.1 `SpeechTimeoutUserTurnStopStrategy` (`pipecat/src/pipecat/turns/user_stop/speech_timeout_user_turn_stop_strategy.py`)
`TurnAnalyzerUserTurnStopStrategy` already exposes `@property def user_speech_timeout` and `@user_speech_timeout.setter`, whereas `SpeechTimeoutUserTurnStopStrategy` currently only sets `self._user_speech_timeout` in `__init__`.

Add symmetric property + setter to `SpeechTimeoutUserTurnStopStrategy`:
```python
@property
def user_speech_timeout(self) -> float:
    """Silence debounce duration after speech before ending a turn."""
    return self._user_speech_timeout

@user_speech_timeout.setter
def user_speech_timeout(self, value: float) -> None:
    self._user_speech_timeout = max(0.0, float(value or 0.0))
```

### 3.2 `UserTurnController` Watchdog (`pipecat/src/pipecat/turns/user_turn_controller.py`)
`UserTurnController` runs `_user_turn_stop_timeout_task_handler()` using `self._user_turn_stop_timeout` (which is `2.0s` in Talkar's Golden Baseline). If a node sets `turn_silence_timeout_secs = 2.5s` (valid up to `3.0s`), a `2.0s` watchdog would prematurely force-close the turn before `2.5s` elapses!

Expose a safe property/setter on `UserTurnController` (and a read-only `@property def user_turn_controller(self) -> UserTurnController` on `LLMUserAggregator` in `pipecat/src/pipecat/processors/aggregators/llm_response_universal.py` so callers don't reach into private `_user_turn_controller`):
```python
@property
def user_turn_stop_timeout(self) -> float:
    """Watchdog timeout before force-closing a stalled user turn."""
    return self._user_turn_stop_timeout

@user_turn_stop_timeout.setter
def user_turn_stop_timeout(self, value: float) -> None:
    self._user_turn_stop_timeout = max(0.5, float(value or 0.5))
```

### 3.3 Mid-Turn Update Semantics (Zero Timer Races)
- Neither `TurnAnalyzerUserTurnStopStrategy.user_speech_timeout.setter` nor `SpeechTimeoutUserTurnStopStrategy.user_speech_timeout.setter` cancels an already-sleeping `_user_speech_timeout_task` mid-turn.
- **Why:** Cancelling or mutating an in-flight `asyncio.sleep` task mid-turn risks leaving `_user_speech_wait_done` or `_stt_wait_done` inconsistent. Instead, any already-ticking sleep task finishes cleanly, and the very next `_restart_user_speech_timer()` (or next turn) reads the updated `self._user_speech_timeout`.
- Similarly, `UserTurnController._user_turn_stop_timeout` is read on each `asyncio.wait_for(..., timeout=self._user_turn_stop_timeout)` iteration, so updating it has zero task-cancellation races.

---

## 4. Runtime Resolution & `PipecatEngine` Wiring

### 4.1 Baseline Calculation & Wiring (`api/services/pipecat/run_pipeline.py`)
1. Compute baseline silence timeout:
   - For **non-realtime** pipelines (`not is_realtime`):
     ```python
     base_silence_secs = float(
         run_configs.get("turn_silence_timeout_secs", DEFAULT_TURN_SILENCE_TIMEOUT_SECS)
     )
     if stack_tier == "standard":
         base_silence_secs = max(base_silence_secs, 1.2)
     ```
   - For **realtime pipelines using local VAD** (`GOOGLE_REALTIME`, `GOOGLE_VERTEX_REALTIME`, `ULTRAVOX_REALTIME` via `local_vad_turn_config`):
     `local_vad_turn_config` constructs `SpeechTimeoutUserTurnStopStrategy(wait_for_transcript=False)` with Pipecat's default `0.6s`, so `base_silence_secs = 0.6` when `is_realtime` (preserving exact existing behavior when `node.turn_silence_timeout_secs is None`, while still allowing explicit per-node overrides!).
2. Compute `smart_turn_stop_secs = float(run_configs.get("smart_turn_stop_secs", DEFAULT_SMART_TURN_STOP_SECS))` and `base_user_turn_stop_timeout = user_turn_stop_timeout`.
3. Attach `engine.set_silence_timeout_callback(...)` **after** `context_aggregator = LLMContextAggregatorPair(...)` (~line 1280) and **before** `await engine.initialize()` (~line 1532):
   - **Critical Ordering:** `engine = PipecatEngine(...)` is constructed at ~line 1171 *before* `context_aggregator` exists at ~line 1280. Attaching the callback right after `context_aggregator` is created ensures that `await engine.initialize()` → `set_node(start_node.id)` applies the **Start Node's** custom silence timeout before the very first frame of the call!

### 4.2 Effective Timeout Resolution Rule (Per Node)
When `PipecatEngine.set_node(node_id)` runs:
```python
def _resolve_node_silence_timeout(self, node: Node) -> float:
    raw = node.turn_silence_timeout_secs
    effective = (
        float(raw) if raw is not None else self._base_turn_silence_timeout_secs
    )
    if self._stack_tier == "standard":
        effective = max(effective, 1.2)
    return max(MIN_TURN_SILENCE_TIMEOUT_SECS, min(MAX_TURN_SILENCE_TIMEOUT_SECS, effective))
```

### 4.3 Updating Active Strategies & Watchdog Safely
When `PipecatEngine.set_node(node_id)` resolves `target_silence_secs`:
1. Skip if `context_aggregator` / `user_turn_controller` is not attached (e.g., unit tests without a pipeline, or text-only runs).
2. Read `stop_strategies = controller.user_turn_strategies.stop or []`.
3. Detect `has_turn_analyzer = any(isinstance(s, TurnAnalyzerUserTurnStopStrategy) for s in stop_strategies)`.
4. Update each stop strategy:
   - `TurnAnalyzerUserTurnStopStrategy`: `s.user_speech_timeout = target_silence_secs`
   - `SpeechTimeoutUserTurnStopStrategy`:
     - If `has_turn_analyzer`: `s.user_speech_timeout = max(target_silence_secs + 0.6, self._smart_turn_stop_secs + 0.5)`
     - Else: `s.user_speech_timeout = target_silence_secs`
   - `ExternalUserTurnStopStrategy` (or realtime): no-op.
5. Update `UserTurnController` watchdog:
   - Only when `not uses_external_turns` and `not is_realtime`:
     `controller.user_turn_stop_timeout = min(MAX_USER_TURN_STOP_TIMEOUT, max(self._base_user_turn_stop_timeout, target_silence_secs + 0.8))`

---

## 5. Edge Cases & Race Conditions

| Edge Case | Expected Behavior |
|---|---|
| **Existing workflows with no per-node `turn_silence_timeout_secs`** | `node.turn_silence_timeout_secs` is `None` -> resolves to `self._base_turn_silence_timeout_secs` (100% identical to current behavior). |
| **Start node `0.4s` -> Main node `None`** | Start node uses `0.4s`; transitioning to Main node automatically restores workflow default (`self._base_turn_silence_timeout_secs`, e.g. `0.75s`). |
| **Main node `2.5s` with Golden Baseline (`user_turn_stop_timeout=2.0s`)** | Watchdog dynamically scales to `max(2.0, 2.5 + 0.8) = 3.3s` on that node, then restores `2.0s` when transitioning back to a fast node. |
| **Node transitions during an active user turn** | Strategy & watchdog properties update immediately; any in-flight `asyncio.sleep` finishes cleanly without cancellation races, and the next speech-stop timer uses the new node's timeout. |
| **Smart Turn fallback invariant** | Secondary `SpeechTimeoutUserTurnStopStrategy` fallback is always kept at `max(target + 0.6, smart_turn_stop_secs + 0.5)` so a `2.5s` node timeout is never cut off by a stale `2.5s` fallback. |
| **`standard` stack tier** | `max(effective, 1.2)` floor is enforced on node overrides too, preventing accidental sub-1.2s cutoffs on slower tiers. |
| **All standard LLM + STT models** (OpenAI, Anthropic, Gemini, Groq, Sarvam, Deepgram, Whisper, etc.) | Full dynamic per-node `turn_silence_timeout_secs` support for both `TurnAnalyzerUserTurnStopStrategy` and `SpeechTimeoutUserTurnStopStrategy`. |
| **Local-VAD Realtime models** (`GOOGLE_REALTIME` / Gemini Live, `GOOGLE_VERTEX_REALTIME`, `ULTRAVOX_REALTIME`) | Uses `SpeechTimeoutUserTurnStopStrategy(wait_for_transcript=False)` (`0.6s` baseline when node is `None`; dynamically applies explicit per-node `turn_silence_timeout_secs`). |
| **Server-VAD Realtime / External-turn models** (`OPENAI_REALTIME`, `AZURE_REALTIME`, `GROK_REALTIME`, `uses_external_turns=True` STTs) | `ExternalUserTurnStopStrategy` is untouched (clean no-op without error, since the remote provider owns server-side VAD/turn-end). |
| **`globalNode` exclusion** | `GlobalNodeData` excludes `turn_silence_timeout_secs` via `spec_exclude: True`, matching `allow_interrupt`. |
| **UI clearing override (`""`)** | `NumberWidget` in `PropertyInput.tsx` emits `undefined` when cleared (not `""` or `0`), reverting the node to the workflow default. |
| **Text chat runner (`text_chat_runner.py`)** | Text chat does not use audio VAD/turn-stop timers; DTO & `WorkflowGraph` accept `None` or float cleanly with zero impact. |
| **EndCall interrupt rollback (`_pre_end_node_id`)** | Transitioning `Main (1.2s) -> EndCall (0.4s)` sets `0.4s`; if user interrupts EndCall and engine rolls back via `set_node(self._pre_end_node_id)`, `Main`'s `1.2s` is automatically restored. |

---

## 6. Verification Plan

1. **Unit tests (`api/tests/test_per_node_silence_timeout.py`):**
   - `DTO` validation: `None` accepted, `0.3` and `3.0` accepted, `0.1` rejected (`< 0.3`), `5.0` rejected (`> 3.0`), `GlobalNodeData` spec excludes `turn_silence_timeout_secs`.
   - `PipecatEngine.set_node()`:
     - Start node (`0.4s`) -> `TurnAnalyzerUserTurnStopStrategy.user_speech_timeout == 0.4`, fallback `== max(1.0, 2.5) == 2.5`, watchdog `== max(2.0, 1.2) == 2.0`.
     - Main node (`2.5s`) -> `TurnAnalyzerUserTurnStopStrategy.user_speech_timeout == 2.5`, fallback `== 3.1`, watchdog `== 3.3`.
     - End node (`None`) -> reverts to `base_turn_silence_timeout_secs`, fallback, and `base_user_turn_stop_timeout`.
     - `SpeechTimeout`-only mode -> updates `SpeechTimeoutUserTurnStopStrategy` directly.
     - `standard` stack tier -> enforces `>= 1.2` floor even if node specifies `0.4s`.
     - `ExternalUserTurnStopStrategy` -> no-op without error.
2. **Pipecat tests:**
   - `SpeechTimeoutUserTurnStopStrategy.user_speech_timeout` getter/setter updates subsequent `_restart_user_speech_timer()` calls.
   - `UserTurnController.user_turn_stop_timeout` getter/setter updates cleanly.
3. **Frontend typecheck:**
   - `cd voice-agent/ui && npx tsc --noEmit --pretty false` passes with zero errors.
