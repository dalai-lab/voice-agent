"""Universal post-call Call Outcome evaluator (completed / partial / failed)."""

import asyncio
from typing import Any

from loguru import logger
from pipecat.processors.aggregators.llm_context import LLMContext

from api.db.models import WorkflowRunModel

VALID_CALL_OUTCOMES = frozenset({"completed", "partial", "failed"})

COMPLETED_TERMINATION_REASONS = frozenset({"agent_ended", "user_qualified"})
INCOMPLETE_TERMINATION_REASONS = frozenset(
    {
        "customer_hung_up",
        "user_hangup",
        "inactivity_timeout",
        "max_duration",
        "network_error",
    }
)

PROTECTED_DISPOSITIONS = frozenset(
    {
        "xfer",
        "transfer_call",
        "call_transferred",
        "transferred",
        "voicemail",
        "voicemail_detected",
        "carrier_loopback",
        "dnc",
        "busy",
        "no-answer",
        "no_answer",
        "failed",
    }
)

NON_CONNECTED_DISPOSITIONS = frozenset(
    {
        "busy",
        "no-answer",
        "no_answer",
        "failed",
        "voicemail",
        "voicemail_detected",
        "carrier_loopback",
    }
)

CANONICAL_DISPOSITION_ALIASES: dict[str, str] = {
    "voicemail_detected": "voicemail",
    "voicemail": "voicemail",
    "no-answer": "no_answer",
    "no_answer": "no_answer",
    "xfer": "transferred",
    "transfer_call": "transferred",
    "call_transferred": "transferred",
    "transferred": "transferred",
    "dnc": "dnc",
    "completed": "completed",
    "partial": "partial",
    "no_speech": "no_speech",
    "busy": "busy",
    "failed": "failed",
    "carrier_loopback": "carrier_loopback",
    "user_hangup": "user_hangup",
}

DISPOSITION_FILTER_SYNONYMS: dict[str, tuple[str, ...]] = {
    "voicemail": ("voicemail", "voicemail_detected"),
    "voicemail_detected": ("voicemail", "voicemail_detected"),
    "no_answer": ("no_answer", "no-answer"),
    "no-answer": ("no_answer", "no-answer"),
    "transferred": ("transferred", "XFER", "xfer", "transfer_call", "call_transferred"),
    "xfer": ("transferred", "XFER", "xfer", "transfer_call", "call_transferred"),
    "transfer_call": ("transferred", "XFER", "xfer", "transfer_call", "call_transferred"),
    "dnc": ("dnc", "DNC"),
    "user_hangup": ("user_hangup", "customer_hung_up"),
    "customer_hung_up": ("user_hangup", "customer_hung_up"),
}

# Lazily loaded inside evaluate_call_outcome to avoid circular imports with api.db;
# kept at module level so tests can patch `api.services.workflow.call_outcome.create_qa_llm_service`.
create_qa_llm_service: Any = None


def canonicalize_disposition(raw: str | None) -> str:
    """Normalize legacy/provider disposition aliases into canonical keys."""
    if not raw:
        return ""
    norm = str(raw).strip().lower()
    return CANONICAL_DISPOSITION_ALIASES.get(norm, norm)


def resolve_canonical_outcome(
    gathered_context: dict[str, Any] | None,
    fallback: str | None = None,
) -> str:
    """Resolve the canonical outcome, preserving protected terminal codes (e.g. XFER, DNC)."""
    gc = gathered_context if isinstance(gathered_context, dict) else {}
    mapped = str(gc.get("mapped_call_disposition") or "").strip()
    call_disp = str(gc.get("call_disposition") or "").strip()

    for candidate in (mapped, call_disp):
        if candidate and candidate.lower() in PROTECTED_DISPOSITIONS:
            return canonicalize_disposition(candidate)

    raw = (
        gc.get("call_outcome")
        or mapped
        or fallback
        or call_disp
        or gc.get("disposition")
        or ""
    )
    return canonicalize_disposition(str(raw)) if raw else ""


def expand_disposition_filter_codes(codes: list[str]) -> list[str]:
    """Expand canonical or legacy filter codes to include all DB synonym variants."""
    expanded: list[str] = []
    seen: set[str] = set()
    for code in codes:
        if not code:
            continue
        raw = str(code).strip()
        variants = DISPOSITION_FILTER_SYNONYMS.get(raw.lower(), (raw,))
        for v in (raw, *variants):
            if v not in seen:
                seen.add(v)
                expanded.append(v)
    return expanded

_FLOW_NODE_TYPES = frozenset({"startCall", "agentNode", "endCall"})


def _build_workflow_goal_summary(workflow_definition: dict[str, Any] | None) -> str:
    """Build a compact summary of flow node names and prompts (excludes global/QA/webhook nodes)."""
    if not isinstance(workflow_definition, dict):
        return ""
    nodes = workflow_definition.get("nodes") or []
    parts: list[str] = []
    total_chars = 0
    for node in nodes:
        if not isinstance(node, dict):
            continue
        node_type = str(node.get("type") or "")
        if node_type and node_type not in _FLOW_NODE_TYPES:
            continue
        data = node.get("data") or {}
        name = str(data.get("name") or node_type or "Node").strip()
        prompt = str(data.get("prompt") or "").strip()
        if not prompt:
            continue
        snippet = prompt[:450].replace("\n", " ").strip()
        line = f"- {name}: {snippet}"
        if total_chars + len(line) > 3000:
            break
        parts.append(line)
        total_chars += len(line)
    return "\n".join(parts)


def _did_reach_end_node(
    workflow_definition: dict[str, Any] | None,
    nodes_visited: Any,
) -> bool:
    """Return True when the last visited node in workflow_definition is an endCall node."""
    if not isinstance(workflow_definition, dict) or not isinstance(nodes_visited, (list, tuple)) or not nodes_visited:
        return False
    last_node_name = str(nodes_visited[-1]).strip()
    if not last_node_name:
        return False
    nodes = workflow_definition.get("nodes")
    if not isinstance(nodes, list):
        return False
    return any(
        isinstance(node, dict)
        and node.get("type") == "endCall"
        and str((node.get("data") or {}).get("name") or "").strip() == last_node_name
        for node in nodes
    )


def _fallback_outcome(
    termination_reason: str,
    reason_msg: str,
    *,
    reached_end_node: bool = False,
) -> dict[str, Any]:
    norm_reason = str(termination_reason or "").strip().lower()
    if norm_reason in COMPLETED_TERMINATION_REASONS:
        return {
            "call_outcome": "completed",
            "goal_achieved": True,
            "outcome_reason": f"Agent completed call flow ({reason_msg})",
            "_fallback": True,
        }
    if norm_reason in INCOMPLETE_TERMINATION_REASONS:
        return {
            "call_outcome": "partial",
            "goal_achieved": False,
            "outcome_reason": f"Caller disconnected before completion ({reason_msg})",
            "_fallback": True,
        }
    if not norm_reason and reached_end_node:
        return {
            "call_outcome": "completed",
            "goal_achieved": True,
            "outcome_reason": f"Agent completed call flow ({reason_msg})",
            "_fallback": True,
        }
    return {
        "call_outcome": "partial",
        "goal_achieved": False,
        "outcome_reason": f"Caller disconnected before completion ({reason_msg})",
        "_fallback": True,
    }


def apply_call_outcome_to_gathered_context(
    gathered_context: dict[str, Any] | None,
    outcome_result: dict[str, Any],
) -> dict[str, Any]:
    """Build gathered_context update dict with call_outcome and safe mapped_call_disposition sync."""
    existing = dict(gathered_context or {})
    updates: dict[str, Any] = {
        "call_outcome": outcome_result["call_outcome"],
        "goal_achieved": bool(outcome_result.get("goal_achieved", False)),
    }
    if outcome_result.get("outcome_reason"):
        updates["outcome_reason"] = str(outcome_result["outcome_reason"])[:240]

    current_mapped = str(
        existing.get("mapped_call_disposition")
        or existing.get("call_disposition")
        or ""
    ).strip().lower()

    if current_mapped not in PROTECTED_DISPOSITIONS:
        updates["mapped_call_disposition"] = outcome_result["call_outcome"]

    return updates


async def evaluate_call_outcome(
    workflow_run: WorkflowRunModel,
    workflow_definition: dict[str, Any] | None,
) -> dict[str, Any]:
    """Evaluate post-call Call Outcome using full transcript and workflow goals."""
    from api.services.gen_ai.json_parser import parse_llm_json
    from api.services.workflow.qa.conversation import (
        build_conversation_structure,
        format_transcript,
    )
    from api.services.workflow.qa.llm_config import run_llm_inference_with_retry
    qa_llm_loader = create_qa_llm_service
    if qa_llm_loader is None:
        from api.services.workflow.qa.llm_config import create_qa_llm_service as _loader

        qa_llm_loader = _loader
    gathered = workflow_run.gathered_context or {}
    raw_disp = str(
        gathered.get("mapped_call_disposition")
        or gathered.get("call_disposition")
        or ""
    ).strip().lower()
    call_tags = [str(t).lower() for t in (gathered.get("call_tags") or [])]

    if raw_disp in NON_CONNECTED_DISPOSITIONS or "voicemail_detected" in call_tags:
        normalized = (
            "no_answer"
            if raw_disp == "no-answer"
            else ("voicemail" if "voicemail" in raw_disp or "voicemail_detected" in call_tags else raw_disp)
        )
        return {
            "call_outcome": normalized,
            "goal_achieved": False,
            "outcome_reason": "",
        }

    logs = workflow_run.logs or {}
    rtf_events = logs.get("realtime_feedback_events", [])
    conversation = build_conversation_structure(rtf_events) if rtf_events else []
    has_user_speech = any(
        isinstance(turn, dict)
        and str(turn.get("speaker") or turn.get("role") or "").lower() == "user"
        and str(turn.get("text") or turn.get("content") or "").strip()
        for turn in conversation
    )
    transcript = format_transcript(conversation) if conversation else ""

    if not transcript or not has_user_speech:
        return {
            "call_outcome": "no_speech",
            "goal_achieved": False,
            "outcome_reason": "No caller speech detected",
        }

    termination_reason = str(
        gathered.get("termination_reason")
        or gathered.get("disconnect_reason")
        or ""
    ).strip()

    wf_configs: dict[str, Any] = {}
    if workflow_run.definition and getattr(workflow_run.definition, "workflow_configurations", None):
        wf_configs = workflow_run.definition.workflow_configurations or {}
    elif workflow_run.workflow and getattr(workflow_run.workflow, "workflow_configurations", None):
        wf_configs = workflow_run.workflow.workflow_configurations or {}

    mode = str(wf_configs.get("call_outcome_mode") or "auto").strip().lower()
    custom_prompt = str(wf_configs.get("call_outcome_prompt") or "").strip()

    if mode == "custom" and custom_prompt:
        criteria_section = f"## Custom Evaluation Criteria\n{custom_prompt}"
    else:
        goal_summary = _build_workflow_goal_summary(workflow_definition)
        criteria_section = (
            f"## Workflow Nodes & Goals\n{goal_summary}"
            if goal_summary
            else "## Workflow Nodes & Goals\nDetermine if the conversation reached its intended conclusion."
        )

    nodes_visited = gathered.get("nodes_visited") or []
    reached_end_node = _did_reach_end_node(workflow_definition, nodes_visited)
    system_prompt = (
        "You are an objective voice-call outcome evaluator. "
        "Read the workflow goals, nodes visited, termination reason, and full transcript, "
        "then classify the call into EXACTLY ONE of:\n"
        "- \"completed\": Conversation reached a natural conclusion (task finished, or caller declined/rescheduled/wrong number and agent wrapped up).\n"
        "- \"partial\": Caller engaged in the conversation but dropped off mid-flow before finishing.\n"
        "- \"failed\": Connected call with no meaningful conversation or a technical/audio breakdown.\n\n"
        "Return ONLY valid JSON with keys:\n"
        "{\"call_outcome\": \"completed\"|\"partial\"|\"failed\", \"goal_achieved\": true|false, \"outcome_reason\": \"1 concise sentence\"}"
    )

    user_content = (
        f"{criteria_section}\n\n"
        f"## Call Metadata\n"
        f"- Nodes visited: {nodes_visited}\n"
        f"- Termination reason: {termination_reason or 'unknown'}\n\n"
        f"## Transcript\n{transcript}"
    )

    try:
        resolved_llm = await qa_llm_loader(None, workflow_run)
        if not resolved_llm:
            return _fallback_outcome(
                termination_reason, "no_api_key", reached_end_node=reached_end_node
            )

        llm, model = resolved_llm
        context = LLMContext()
        context.set_messages([{"role": "user", "content": user_content}])

        raw_response, token_usage = await run_llm_inference_with_retry(
            llm,
            context,
            system_instruction=system_prompt,
            timeout_seconds=20.0,
            max_attempts=2,
            retry_delay_seconds=0.5,
        )

        if not raw_response:
            return _fallback_outcome(
                termination_reason, "empty_response", reached_end_node=reached_end_node
            )

        parsed = parse_llm_json(raw_response)
        if not isinstance(parsed, dict):
            return _fallback_outcome(
                termination_reason, "invalid_json", reached_end_node=reached_end_node
            )

        outcome = str(parsed.get("call_outcome") or "").strip().lower()
        if outcome not in VALID_CALL_OUTCOMES:
            return _fallback_outcome(
                termination_reason, "invalid_enum", reached_end_node=reached_end_node
            )

        serialized_usage = None
        if token_usage is not None:
            if isinstance(token_usage, dict):
                serialized_usage = token_usage
            elif hasattr(token_usage, "model_dump"):
                serialized_usage = token_usage.model_dump()
            else:
                serialized_usage = {
                    k: getattr(token_usage, k, 0) or 0
                    for k in (
                        "prompt_tokens",
                        "completion_tokens",
                        "total_tokens",
                        "cache_read_input_tokens",
                        "cache_creation_input_tokens",
                    )
                }

        return {
            "call_outcome": outcome,
            "goal_achieved": bool(parsed.get("goal_achieved", False)),
            "outcome_reason": str(parsed.get("outcome_reason") or "").strip()[:240],
            "_token_usage": serialized_usage,
            "_model": model,
        }
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        exc_name = type(exc).__name__
        logger.warning(
            f"Call outcome evaluation failed for run {workflow_run.id} ({exc_name}): {exc or repr(exc)}"
        )
        return _fallback_outcome(
            termination_reason, exc_name, reached_end_node=reached_end_node
        )
