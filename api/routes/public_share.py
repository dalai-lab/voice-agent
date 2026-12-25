"""Public shareable call recording & transcript endpoints.

Provides HMAC-SHA256 signed share tokens with optional expiration so users can
share a clean, read-only call page (audio waveform, transcript, outcome, and
extracted details) without requiring login.
"""

import base64
import hashlib
import hmac
import json
import time
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import RedirectResponse
from loguru import logger
from pydantic import BaseModel, Field

from api.constants import DOGRAH_MPS_SECRET_KEY, OSS_JWT_SECRET
from api.db import db_client
from api.db.models import UserModel
from api.services.auth.depends import get_user
from api.services.storage import get_storage_for_backend
from api.utils.recording_artifacts import (
    get_recording_storage_backend,
    get_recording_storage_key,
)

router = APIRouter(tags=["public-share"])


def _get_signing_secret() -> bytes:
    secret = DOGRAH_MPS_SECRET_KEY or OSS_JWT_SECRET or "talkar-share-fallback-secret"
    return secret.encode("utf-8")


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(s: str) -> bytes:
    pad = "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s + pad)


def create_call_share_token(
    run_id: int,
    organization_id: int | None,
    expires_in_hours: int | None = None,
) -> tuple[str, str | None]:
    now = int(time.time())
    exp = now + expires_in_hours * 3600 if expires_in_hours else None
    payload = {
        "v": 1,
        "rid": run_id,
        "oid": organization_id,
        "iat": now,
        "exp": exp,
    }
    payload_b64 = _b64url_encode(
        json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    )
    sig = hmac.new(
        _get_signing_secret(), payload_b64.encode("ascii"), hashlib.sha256
    ).digest()
    token = f"{payload_b64}.{_b64url_encode(sig)}"
    expires_at = (
        datetime.fromtimestamp(exp, tz=timezone.utc).isoformat() if exp else None
    )
    return token, expires_at


def verify_call_share_token(token: str) -> dict[str, Any]:
    try:
        parts = token.split(".")
        if len(parts) != 2:
            raise ValueError("Invalid token format")
        payload_b64, sig_b64 = parts
        expected_sig = hmac.new(
            _get_signing_secret(), payload_b64.encode("ascii"), hashlib.sha256
        ).digest()
        actual_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, actual_sig):
            raise ValueError("Invalid signature")
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        if not isinstance(payload, dict) or not payload.get("rid"):
            raise ValueError("Invalid payload")
    except Exception:
        raise HTTPException(status_code=404, detail="Invalid share link")

    exp = payload.get("exp")
    if exp is not None and time.time() > float(exp):
        raise HTTPException(status_code=410, detail="This shared link has expired")

    return payload


class CreateShareLinkRequest(BaseModel):
    expires_in_hours: int | None = Field(
        default=168,
        ge=1,
        le=8760,
        description="Optional expiry in hours (null for no expiry)",
    )


class CreateShareLinkResponse(BaseModel):
    token: str
    share_path: str
    expires_at: str | None = None


async def _sign_run_artifact(
    workflow_run: Any,
    file_path: str | None,
    backend_override: str | None = None,
    inline: bool = True,
) -> str | None:
    if not file_path:
        return None
    try:
        storage = get_storage_for_backend(
            backend_override or workflow_run.storage_backend
        )
        return await storage.aget_signed_url(
            file_path=file_path,
            expiration=3600,
            force_inline=inline,
        )
    except Exception as e:
        logger.warning(f"Failed to sign shared artifact {file_path}: {e}")
        return None


def _extract_transcript_from_events(logs: dict[str, Any] | None) -> list[dict[str, Any]]:
    if not isinstance(logs, dict):
        return []
    events = logs.get("realtime_feedback_events")
    if not isinstance(events, list):
        return []
    items: list[dict[str, Any]] = []
    for ev in events:
        if not isinstance(ev, dict):
            continue
        ev_type = ev.get("type")
        payload = ev.get("payload") or {}
        if not isinstance(payload, dict):
            continue
        if ev_type == "rtf-user-transcription" and payload.get("final", True):
            text = str(payload.get("text") or "").strip()
            if text:
                items.append(
                    {
                        "role": "user",
                        "text": text,
                        "timestamp": ev.get("timestamp"),
                    }
                )
        elif ev_type == "rtf-bot-text":
            text = str(payload.get("text") or "").strip()
            if text:
                items.append(
                    {
                        "role": "assistant",
                        "text": text,
                        "timestamp": ev.get("timestamp"),
                    }
                )
    return items


@router.post(
    "/workflow/runs/{run_id}/share-link",
    response_model=CreateShareLinkResponse,
)
async def create_run_share_link(
    run_id: int,
    body: CreateShareLinkRequest | None = None,
    user: UserModel = Depends(get_user),
):
    run = await db_client.get_workflow_run(
        run_id, organization_id=user.selected_organization_id
    )
    if not run:
        raise HTTPException(status_code=404, detail="Workflow run not found")

    expires_in_hours = body.expires_in_hours if body is not None else 168
    token, expires_at = create_call_share_token(
        run_id=run.id,
        organization_id=user.selected_organization_id,
        expires_in_hours=expires_in_hours,
    )
    return CreateShareLinkResponse(
        token=token,
        share_path=f"/share/{token}",
        expires_at=expires_at,
    )


@router.get("/public/share/call/{token}")
async def get_public_shared_call(token: str):
    payload = verify_call_share_token(token)
    run_id = int(payload["rid"])
    org_id = payload.get("oid")

    run = await db_client.get_workflow_run(run_id, organization_id=org_id)
    if not run:
        raise HTTPException(status_code=404, detail="Shared call not found")

    workflow_name = None
    try:
        wf = await db_client.get_workflow_by_id(run.workflow_id)
        if wf:
            workflow_name = wf.name
    except Exception:
        pass

    user_key = get_recording_storage_key(run.extra, "user")
    user_backend = get_recording_storage_backend(run.extra, "user")
    bot_key = get_recording_storage_key(run.extra, "bot")
    bot_backend = get_recording_storage_backend(run.extra, "bot")

    recording_url = await _sign_run_artifact(run, run.recording_url, inline=True)
    recording_download_url = await _sign_run_artifact(
        run, run.recording_url, inline=False
    )
    user_recording_url = await _sign_run_artifact(
        run, user_key, backend_override=user_backend, inline=True
    )
    bot_recording_url = await _sign_run_artifact(
        run, bot_key, backend_override=bot_backend, inline=True
    )
    transcript_url = await _sign_run_artifact(run, run.transcript_url, inline=True)

    initial_ctx = run.initial_context if isinstance(run.initial_context, dict) else {}
    gathered_ctx = (
        run.gathered_context if isinstance(run.gathered_context, dict) else {}
    )
    usage_info = run.usage_info if isinstance(run.usage_info, dict) else {}
    cost_info = run.cost_info if isinstance(run.cost_info, dict) else {}

    contact_name = (
        str(
            initial_ctx.get("first_name")
            or initial_ctx.get("name")
            or initial_ctx.get("full_name")
            or ""
        ).strip()
        or None
    )
    phone_number = (
        str(
            initial_ctx.get("phone_number")
            or initial_ctx.get("called_number")
            or initial_ctx.get("to_number")
            or ""
        ).strip()
        or None
    )
    caller_number = (
        str(
            initial_ctx.get("caller_number")
            or initial_ctx.get("from_number")
            or ""
        ).strip()
        or None
    )
    called_number = (
        str(
            initial_ctx.get("called_number")
            or initial_ctx.get("phone_number")
            or initial_ctx.get("to_number")
            or ""
        ).strip()
        or None
    )

    duration_seconds = (
        usage_info.get("call_duration_seconds")
        or cost_info.get("call_duration_seconds")
        or None
    )

    # Filter gathered_context & initial_context strictly (no telephony/plivo/provider/uuid/id internals)
    internal_substrs = (
        "node",
        "visited",
        "plivo",
        "twilio",
        "vonage",
        "telnyx",
        "vobiz",
        "cloudonix",
        "provider",
        "uuid",
        "sid",
        "telephony",
        "runtime",
        "token",
        "secret",
        "api_key",
        "apikey",
        "trace",
        "workflow",
        "organization",
        "campaign",
        "callid",
        "runid",
    )
    hidden_gathered_exact = {
        "disposition",
        "call_disposition",
        "mapped_call_disposition",
        "termination_reason",
        "outcome_reason",
        "goal_achieved",
        "outcome_summary",
        "call_outcome_reasoning",
        "call_phase",
        "extracted_variables",
        "extracted_data",
        "call_summary",
        "summary",
        "conversation_summary",
    }
    extracted_details: dict[str, Any] = {}
    for k, v in gathered_ctx.items():
        if v is None or str(v).strip() == "":
            continue
        lk = str(k).lower()
        clean = "".join(ch for ch in lk if ch.isalnum())
        if (
            lk in hidden_gathered_exact
            or clean in {"extractedvariables", "extracteddata", "callsummary", "summary", "conversationsummary"}
            or lk.startswith("_")
            or any(sub in lk or sub in clean for sub in internal_substrs)
        ):
            continue
        extracted_details[k] = v

    hidden_initial_exact = {
        "caller_number",
        "called_number",
        "from_number",
        "to_number",
        "is_outbound",
        "call_type",
        "trigger_mode",
        "agent_identifier",
        "auth",
    }
    lead_context: dict[str, Any] = {}
    for k, v in initial_ctx.items():
        if v is None or str(v).strip() == "":
            continue
        lk = str(k).lower()
        clean = "".join(ch for ch in lk if ch.isalnum())
        if (
            lk in hidden_initial_exact
            or lk.startswith("_")
            or any(sub in lk or sub in clean for sub in internal_substrs)
        ):
            continue
        lead_context[k] = v

    exp = payload.get("exp")
    expires_at = (
        datetime.fromtimestamp(exp, tz=timezone.utc).isoformat() if exp else None
    )

    return {
        "run_id": run.id,
        "workflow_id": run.workflow_id,
        "workflow_name": workflow_name,
        "mode": run.mode,
        "is_completed": run.is_completed,
        "created_at": run.created_at.isoformat() if run.created_at else None,
        "expires_at": expires_at,
        "contact_name": contact_name,
        "phone_number": phone_number,
        "caller_number": caller_number,
        "called_number": called_number,
        "call_type": getattr(run, "call_type", None),
        "duration_seconds": duration_seconds,
        "disposition": gathered_ctx.get("mapped_call_disposition")
        or gathered_ctx.get("call_disposition")
        or gathered_ctx.get("disposition")
        or gathered_ctx.get("termination_reason"),
        "termination_reason": gathered_ctx.get("termination_reason"),
        "outcome_summary": gathered_ctx.get("call_summary")
        or gathered_ctx.get("summary")
        or gathered_ctx.get("outcome_summary")
        or gathered_ctx.get("call_outcome_reasoning"),
        "extracted_details": extracted_details,
        "lead_context": lead_context,
        "recording_url": recording_url,
        "recording_download_url": recording_download_url,
        "user_recording_url": user_recording_url,
        "bot_recording_url": bot_recording_url,
        "transcript_url": transcript_url,
        "transcript_items": _extract_transcript_from_events(run.logs),
        "logs": {
            "realtime_feedback_events": (run.logs or {}).get(
                "realtime_feedback_events", []
            )
        }
        if isinstance(run.logs, dict)
        else None,
    }


@router.get("/public/share/call/{token}/download")
async def download_public_shared_audio(
    token: str,
    track: str = Query(default="full", pattern="^(full|user|bot)$"),
):
    payload = verify_call_share_token(token)
    run_id = int(payload["rid"])
    org_id = payload.get("oid")

    run = await db_client.get_workflow_run(run_id, organization_id=org_id)
    if not run:
        raise HTTPException(status_code=404, detail="Shared call not found")

    if track == "user":
        file_path = get_recording_storage_key(run.extra, "user")
        backend = get_recording_storage_backend(run.extra, "user")
    elif track == "bot":
        file_path = get_recording_storage_key(run.extra, "bot")
        backend = get_recording_storage_backend(run.extra, "bot")
    else:
        file_path = run.recording_url
        backend = None

    signed = await _sign_run_artifact(run, file_path, backend_override=backend, inline=False)
    if not signed:
        raise HTTPException(status_code=404, detail="Recording not available")
    return RedirectResponse(url=signed, status_code=302)
