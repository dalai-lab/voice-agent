"""MCP tools for querying call logs, conversation transcripts, and audio recordings."""

from __future__ import annotations

import re
from typing import Any

import httpx
from fastapi import HTTPException
from loguru import logger
from sqlalchemy import String, cast, select

from api.db import db_client
from api.db.models import WorkflowModel, WorkflowRunModel
from api.mcp_server.auth import authenticate_mcp_request
from api.mcp_server.tracing import traced_tool
from api.services.storage import get_storage_for_backend, storage_fs
from api.services.workflow.run_usage_response import (
    artifact_url,
    extract_public_extracted_data,
    has_recording_track,
    resolve_call_duration_seconds,
)
from api.utils.recording_artifacts import get_recording_storage_key

_TRANSCRIPT_LINE_RE = re.compile(
    r"^(?:\[(.*?)\]\s*)?(user|assistant)(?:\s*\[keypad\])?:\s*(.*)$",
    re.IGNORECASE,
)


def _error_result(code: str, message: str, **extra: Any) -> dict[str, Any]:
    return {"success": False, "error_code": code, "error": message, **extra}


@traced_tool
async def list_call_logs(
    workflow_id: int | None = None,
    call_type: str = "all",
    phone_number: str | None = None,
    limit: int = 10,
    offset: int = 0,
) -> list[dict[str, Any]]:
    """Search and filter past voice calls placed or received by your organization.

    Returns call duration, status, mode (e.g. telephony carrier vs WebRTC),
    caller/called phone numbers, and flags indicating whether recordings and
    transcripts are available. Optional `call_type` filter: "all", "inbound", "outbound", "web".
    """
    user = await authenticate_mcp_request()
    org_id = user.selected_organization_id
    if not org_id:
        return []

    clean_limit = min(max(1, limit), 50)
    clean_offset = max(0, offset)

    async with db_client.async_session() as session:
        query = (
            select(WorkflowRunModel, WorkflowModel.name)
            .join(WorkflowModel, WorkflowRunModel.workflow_id == WorkflowModel.id)
            .where(WorkflowModel.organization_id == org_id)
        )

        if workflow_id is not None:
            query = query.where(WorkflowRunModel.workflow_id == workflow_id)
        if call_type and call_type.lower() != "all":
            clow = call_type.lower()
            if clow in ("web", "webrtc"):
                query = query.where(WorkflowRunModel.mode.in_(["smallwebrtc", "webrtc", "textchat"]))
            elif clow == "phone":
                query = query.where(~WorkflowRunModel.mode.in_(["smallwebrtc", "webrtc", "textchat"]))
            else:
                query = query.where(WorkflowRunModel.call_type == clow)
        if phone_number:
            clean_num = re.sub(r"[\s\-()]", "", phone_number.strip())
            query = query.where(
                cast(WorkflowRunModel.initial_context, String).ilike(f"%{clean_num}%")
            )

        query = (
            query.order_by(WorkflowRunModel.created_at.desc())
            .limit(clean_limit)
            .offset(clean_offset)
        )
        result = await session.execute(query)
        rows = result.all()

    runs_list = []
    for run, wf_name in rows:
        initial = run.initial_context if isinstance(run.initial_context, dict) else {}
        gathered = run.gathered_context if isinstance(run.gathered_context, dict) else {}

        caller = (
            initial.get("caller_number")
            or initial.get("from_number")
            or initial.get("phone_number")
        )
        called = initial.get("called_number") or initial.get("to_number")
        duration = resolve_call_duration_seconds(run.usage_info, run.cost_info)
        disposition = (
            gathered.get("call_outcome")
            or gathered.get("mapped_call_disposition")
            or gathered.get("call_disposition")
        )

        has_rec = bool(
            run.recording_url
            or has_recording_track(run.extra, "mixed")
            or has_recording_track(run.extra, "user")
            or has_recording_track(run.extra, "bot")
        )

        is_web = getattr(run, "mode", None) in ("smallwebrtc", "webrtc", "textchat")
        runs_list.append(
            {
                "run_id": run.id,
                "workflow_id": run.workflow_id,
                "workflow_name": wf_name,
                "call_type": run.call_type,
                "mode": getattr(run, "mode", None),
                "is_web_call": is_web,
                "caller_number": str(caller) if caller else None,
                "called_number": str(called) if called else None,
                "duration_seconds": duration,
                "disposition": str(disposition) if disposition else None,
                "is_completed": run.is_completed,
                "started_at": run.created_at.isoformat() if run.created_at else None,
                "has_recording": has_rec,
                "has_transcript": bool(run.transcript_url),
            }
        )

    return runs_list


@traced_tool
async def get_call_details(
    run_id: int,
    max_turns: int = 50,
) -> dict[str, Any]:
    """Retrieve full conversation transcript, extracted customer variables, and audio playback URL for a specific call.

    On failure, returns `success: false`, a machine-readable `error_code`,
    and a human-readable `error`. Possible `error_code` values:
    - `not_found` — the call run does not exist or belongs to another organization.
    - `fetch_failed` — unexpected error reading transcript or call metadata.
    """
    user = await authenticate_mcp_request()
    org_id = user.selected_organization_id
    if not org_id:
        return _error_result("not_found", "No organization selected")

    async with db_client.async_session() as session:
        query = (
            select(WorkflowRunModel, WorkflowModel.name)
            .join(WorkflowModel, WorkflowRunModel.workflow_id == WorkflowModel.id)
            .where(
                WorkflowRunModel.id == run_id,
                WorkflowModel.organization_id == org_id,
            )
        )
        result = await session.execute(query)
        row = result.first()

    if not row:
        return _error_result("not_found", f"Call run {run_id} not found in your organization")

    run, wf_name = row

    initial = run.initial_context if isinstance(run.initial_context, dict) else {}
    gathered = run.gathered_context if isinstance(run.gathered_context, dict) else {}

    caller = (
        initial.get("caller_number")
        or initial.get("from_number")
        or initial.get("phone_number")
    )
    called = initial.get("called_number") or initial.get("to_number")
    duration = resolve_call_duration_seconds(run.usage_info, run.cost_info)
    disposition = (
        gathered.get("call_outcome")
        or gathered.get("mapped_call_disposition")
        or gathered.get("call_disposition")
    )

    # Audio Recording URL resolution
    recording_url = None
    try:
        backend_fs = (
            get_storage_for_backend(run.storage_backend)
            if run.storage_backend
            else storage_fs
        )
        rec_key = run.recording_url or get_recording_storage_key(run.extra, "mixed")
        if rec_key:
            recording_url = await backend_fs.aget_signed_url(rec_key, expiration=7200)
    except Exception as e:
        logger.warning(f"Could not generate recording URL for run {run_id}: {e}")

    # Transcript turns resolution
    turns: list[dict[str, str]] = []
    if run.transcript_url:
        try:
            backend_fs = (
                get_storage_for_backend(run.storage_backend)
                if run.storage_backend
                else storage_fs
            )
            signed_url = await backend_fs.aget_signed_url(
                run.transcript_url, expiration=300, use_internal_endpoint=True
            )
            if signed_url:
                async with httpx.AsyncClient(timeout=4.0) as client:
                    resp = await client.get(signed_url)
                    if resp.status_code == 200:
                        lines = resp.text.splitlines()
                        for line in lines:
                            line_str = line.strip()
                            if not line_str:
                                continue
                            match = _TRANSCRIPT_LINE_RE.match(line_str)
                            if match:
                                ts, role, text = match.groups()
                                turns.append(
                                    {
                                        "role": role.lower(),
                                        "message": text.strip(),
                                        "timestamp": ts or "",
                                    }
                                )
                            else:
                                # Fallback line parsing
                                turns.append({"role": "system", "message": line_str, "timestamp": ""})
        except Exception as e:
            logger.warning(f"Could not fetch transcript text for run {run_id}: {e}")

    total_turns = len(turns)
    truncated = total_turns > max_turns
    capped_turns = turns[:max_turns] if truncated else turns

    extracted_vars = extract_public_extracted_data(run.extracted_data, run.gathered_context)

    is_web = getattr(run, "mode", None) in ("smallwebrtc", "webrtc", "textchat")

    return {
        "success": True,
        "run_id": run.id,
        "workflow_id": run.workflow_id,
        "workflow_name": wf_name or run.name,
        "call_type": run.call_type,
        "mode": getattr(run, "mode", None),
        "is_web_call": is_web,
        "caller_number": str(caller) if caller else None,
        "called_number": str(called) if called else None,
        "duration_seconds": duration,
        "disposition": str(disposition) if disposition else None,
        "call_outcome": gathered.get("call_outcome"),
        "termination_reason": gathered.get("termination_reason"),
        "goal_achieved": gathered.get("goal_achieved"),
        "outcome_reason": gathered.get("outcome_reason"),
        "is_completed": run.is_completed,
        "extracted_variables": extracted_vars,
        "recording_url": recording_url,
        "total_turns": total_turns,
        "truncated": truncated,
        "transcript": capped_turns,
    }
