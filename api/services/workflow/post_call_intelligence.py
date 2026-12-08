"""Post-Call Intelligence extraction orchestrator."""

import asyncio
import json
from typing import Any

from api.db.models import WorkflowRunModel
from api.services.gen_ai.json_parser import parse_llm_json
from api.services.workflow.dto import QANodeData
from api.services.workflow.qa.conversation import (
    build_conversation_structure,
    format_transcript,
)
from api.services.workflow.qa.llm_config import create_qa_llm_service
from loguru import logger
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.utils.enums import EndTaskReason


async def run_post_call_intelligence(
    workflow_run: WorkflowRunModel,
    post_call_schema: list,
) -> dict[str, Any] | None:
    """Run post-call intelligence extraction on a completed workflow run.

    Returns the extracted data dict, or None if skipped/failed.
    """
    if not post_call_schema:
        return None

    # Check minimum duration (default 10s if not specified)
    usage_info = workflow_run.usage_info or {}
    call_duration = usage_info.get("call_duration_seconds", 0)
    if call_duration < 10:
        logger.info(f"Skipping PCI for run {workflow_run.id}: call_too_short ({call_duration}s)")
        return {"_error": "skipped", "reason": "call_too_short"}

    gathered_context = workflow_run.gathered_context or {}
    call_disposition = gathered_context.get("call_disposition", "")
    call_tags = gathered_context.get("call_tags") or []

    if (
        call_disposition in (EndTaskReason.VOICEMAIL_DETECTED.value, "voicemail")
        or "voicemail_detected" in call_tags
    ):
        logger.info(f"Skipping PCI for run {workflow_run.id}: voicemail")
        return {"_error": "skipped", "reason": "voicemail"}

    logs = workflow_run.logs or {}
    rtf_events = logs.get("realtime_feedback_events", [])
    if not rtf_events:
        logger.info(f"Skipping PCI for run {workflow_run.id}: no_transcript (no events)")
        return {"_error": "skipped", "reason": "no_transcript"}

    conversation = build_conversation_structure(rtf_events)
    transcript = format_transcript(conversation)
    if not transcript:
        logger.info(f"Skipping PCI for run {workflow_run.id}: no_transcript (empty)")
        return {"_error": "skipped", "reason": "no_transcript"}

    # Resolve workflow/org LLM config directly using central factory (Intelligence LLM)
    resolved_llm = await create_qa_llm_service(None, workflow_run)
    if not resolved_llm:
        logger.warning(f"Skipping PCI for run {workflow_run.id}: no_api_key")
        return {"_error": "error", "reason": "no_api_key"}
    
    llm, model = resolved_llm

    # Build system prompt with schema
    schema_json = json.dumps(post_call_schema, indent=2)
    system_prompt = (
        "Extract the following fields from this conversation transcript. "
        "You MUST return a valid JSON object where the keys match the field names exactly, "
        "and the values match the requested types. Do not include markdown formatting.\n\n"
        f"Schema fields to extract:\n{schema_json}"
    )

    messages = [
        {"role": "user", "content": f"## Transcript\n{transcript}"},
    ]

    context = LLMContext()
    context.set_messages(messages)

    raw_response = None
    token_usage = None
    try:
        if hasattr(llm, "run_inference_with_usage"):
            raw_response, token_usage = await llm.run_inference_with_usage(
                context, system_instruction=system_prompt
            )
        else:
            res = await llm.run_inference(context, system_instruction=system_prompt)
            if isinstance(res, tuple):
                raw_response, token_usage = res
            else:
                raw_response = res
    except Exception as e:
        logger.error(f"PCI LLM call failed for run {workflow_run.id}: {e}")
        return {"_error": "error", "reason": str(e)}

    parsed = parse_llm_json(raw_response or "")
    if not isinstance(parsed, dict):
        logger.warning(
            f"PCI LLM returned non-object JSON on run {workflow_run.id}; got {type(parsed).__name__}"
        )
        parsed = {}

    # Attach token usage and model metadata so post-call integrations can record usage
    if token_usage:
        parsed["_token_usage"] = {
            "prompt_tokens": getattr(token_usage, "prompt_tokens", 0) or 0,
            "completion_tokens": getattr(token_usage, "completion_tokens", 0) or 0,
            "total_tokens": getattr(token_usage, "total_tokens", 0) or 0,
            "cache_read_input_tokens": getattr(token_usage, "cache_read_input_tokens", 0) or 0,
            "cache_creation_input_tokens": getattr(token_usage, "cache_creation_input_tokens", 0) or 0,
        }
        parsed["_model"] = model

    return parsed


def _serialize_token_usage(token_usage: Any) -> dict[str, int] | None:
    """Convert LLMTokenUsage object or dict into a JSON-serializable dict."""
    if not token_usage:
        return None
    if isinstance(token_usage, dict):
        return token_usage
    return {
        "prompt_tokens": getattr(token_usage, "prompt_tokens", 0) or 0,
        "completion_tokens": getattr(token_usage, "completion_tokens", 0) or 0,
        "total_tokens": getattr(token_usage, "total_tokens", 0) or 0,
        "cache_read_input_tokens": getattr(token_usage, "cache_read_input_tokens", 0) or 0,
        "cache_creation_input_tokens": getattr(token_usage, "cache_creation_input_tokens", 0) or 0,
    }


async def extract_missing_terminal_node_variables(
    workflow_run: WorkflowRunModel,
    workflow_definition: dict[str, Any] | None,
) -> dict[str, Any] | None:
    """Fallback post-call extraction for terminal/last-visited node variables.

    Zero-cost no-op if the node's extraction_variables were already extracted in-call,
    or if the call did not connect / had zero user speech.
    """
    if not isinstance(workflow_definition, dict):
        return None

    gc = workflow_run.gathered_context if isinstance(workflow_run.gathered_context, dict) else {}
    outcome = str(gc.get("call_outcome") or gc.get("mapped_call_disposition") or "").strip().lower()
    if outcome in (
        "voicemail",
        "voicemail_detected",
        "busy",
        "no_answer",
        "no-answer",
        "failed",
        "no_speech",
        "carrier_loopback",
    ):
        return None

    nodes = workflow_definition.get("nodes") or []
    if not isinstance(nodes, list):
        return None

    nodes_visited = gc.get("nodes_visited") or []
    last_node_name = str(nodes_visited[-1]).strip() if nodes_visited else ""
    target_data: dict[str, Any] | None = None

    if last_node_name:
        for node in nodes:
            if not isinstance(node, dict):
                continue
            data = node.get("data") or {}
            if str(data.get("name") or "").strip() == last_node_name:
                target_data = data
                break
    elif gc.get("termination_reason") == "user_qualified":
        for node in nodes:
            if isinstance(node, dict) and node.get("type") == "endCall":
                target_data = node.get("data") or {}
                break

    if not target_data or not target_data.get("extraction_enabled"):
        return None

    vars_list = target_data.get("extraction_variables") or []
    if not isinstance(vars_list, list) or not vars_list:
        return None

    existing_extracted = (
        gc.get("extracted_variables")
        if isinstance(gc.get("extracted_variables"), dict)
        else {}
    )
    missing_vars = [
        v
        for v in vars_list
        if isinstance(v, dict)
        and v.get("name")
        and v["name"] not in gc
        and v["name"] not in existing_extracted
    ]
    if not missing_vars:
        return None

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
        return None

    resolved_llm = await create_qa_llm_service(None, workflow_run)
    if not resolved_llm:
        return None

    llm, model = resolved_llm
    vars_desc = "\n".join(
        f"- {v['name']} ({v.get('type', 'string')}): {v.get('prompt', '')}"
        for v in missing_vars
    )
    extra_prompt = str(target_data.get("extraction_prompt") or "").strip()
    system_prompt = (
        "You are an assistant tasked with extracting structured data from the conversation. "
        "Return ONLY a valid JSON object with the requested variables as top-level keys. Do not wrap the JSON in markdown."
    )
    if extra_prompt:
        system_prompt = f"{system_prompt}\n\n{extra_prompt}"

    context = LLMContext()
    context.set_messages(
        [
            {
                "role": "user",
                "content": f"Variables to extract:\n{vars_desc}\n\n## Transcript\n{transcript}",
            }
        ]
    )

    try:
        token_usage = None
        if hasattr(llm, "run_inference_with_usage"):
            raw_response, token_usage = await asyncio.wait_for(
                llm.run_inference_with_usage(context, system_instruction=system_prompt),
                timeout=15.0,
            )
        else:
            raw_response = await asyncio.wait_for(
                llm.run_inference(context, system_instruction=system_prompt),
                timeout=15.0,
            )
    except Exception as exc:
        logger.warning(f"Terminal node fallback extraction failed for run {workflow_run.id}: {exc}")
        return None

    parsed = parse_llm_json(raw_response or "")
    if not isinstance(parsed, dict):
        return None

    allowed_names = {v["name"] for v in missing_vars}
    extracted = {k: v for k, v in parsed.items() if k in allowed_names and v is not None}
    if not extracted:
        return None

    result: dict[str, Any] = {"extracted": extracted}
    serialized_usage = _serialize_token_usage(token_usage)
    if serialized_usage:
        result["_token_usage"] = serialized_usage
        result["_model"] = model
    return result
