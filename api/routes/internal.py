import copy
import json
import os
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from loguru import logger
from pydantic import BaseModel
from sqlalchemy import func, or_, select, text, update
from sqlalchemy.orm import joinedload
from sqlalchemy.orm.attributes import flag_modified

from api.constants import DOGRAH_DEVOPS_SECRET, TALKAR_BILLING_API_TOKEN
from api.db import db_client
from api.db.models import (
    APIKeyModel,
    OrganizationConfigurationModel,
    OrganizationModel,
    TelephonyConfigurationModel,
    TelephonyPhoneNumberModel,
    UserModel,
    WorkflowDefinitionModel,
    WorkflowModel,
    WorkflowRunModel,
    organization_users_association,
)
from api.enums import WorkflowRunState, WorkflowStatus

router = APIRouter(prefix="/internal", tags=["internal"])


async def verify_internal_token(
    authorization: Annotated[str | None, Header()] = None,
    x_service_token: Annotated[str | None, Header(alias="X-Service-Token")] = None,
    x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
) -> None:
    """Validate internal service-to-service authentication token."""
    provided_tokens: list[str] = []
    if x_service_token:
        provided_tokens.append(x_service_token.strip())
    if x_api_key:
        provided_tokens.append(x_api_key.strip())
    if authorization:
        auth = authorization.strip()
        if auth.lower().startswith("bearer "):
            provided_tokens.append(auth[7:].strip())
        else:
            provided_tokens.append(auth)

    valid_tokens = set(
        filter(
            None,
            [
                TALKAR_BILLING_API_TOKEN,
                DOGRAH_DEVOPS_SECRET,
                os.getenv("TALKAR_BILLING_API_TOKEN"),
                os.getenv("DOGRAH_ADMIN_TOKEN"),
            ],
        )
    )

    for tok in provided_tokens:
        if tok and any(secrets.compare_digest(tok, vt) for vt in valid_tokens):
            return

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid internal service token",
    )


class UpsertOrgConfigRequest(BaseModel):
    key: str
    value: Any


@router.post("/org-config/{org_id}")
async def upsert_org_configuration(
    org_id: int,
    request: UpsertOrgConfigRequest,
    _: None = Depends(verify_internal_token),
):
    """Upsert an organization configuration key-value pair."""
    org = await db_client.get_organization_by_id(org_id)
    if not org:
        raise HTTPException(status_code=404, detail=f"Organization {org_id} not found")

    await db_client.upsert_configuration(
        organization_id=org_id,
        key=request.key,
        value=request.value,
    )
    if request.key == "CONCURRENCY_GROUP_ID":
        try:
            from api.services.call_concurrency.service import call_concurrency
            await call_concurrency.invalidate_concurrency_group(org_id)
        except Exception:
            pass
    return {"status": "success", "org_id": org_id, "key": request.key}


@router.get("/org-config/{org_id}/{key}")
async def get_org_configuration(
    org_id: int,
    key: str,
    _: None = Depends(verify_internal_token),
):
    """Retrieve an organization configuration value by key."""
    cfg = await db_client.get_configuration(organization_id=org_id, key=key)
    return {"org_id": org_id, "key": key, "value": cfg.value if cfg else None}


@router.post("/concurrency-group/{org_id}/invalidate")
@router.post("/org-concurrency-group/{org_id}/invalidate")
async def invalidate_concurrency_group_cache(
    org_id: int,
    _: None = Depends(verify_internal_token),
):
    """Invalidate memory and Redis concurrency group cache for an organization (Blocker 25)."""
    try:
        from api.services.call_concurrency.service import call_concurrency
        await call_concurrency.invalidate_concurrency_group(org_id)
    except Exception as e:
        logger.error(f"Error invalidating concurrency group cache for org {org_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))
    return {"status": "success", "org_id": org_id, "message": "Concurrency group cache invalidated"}



@router.get("/runs/{run_id}")
async def get_internal_run(
    run_id: int,
    _: None = Depends(verify_internal_token),
):
    """Fetch run metadata and duration for Talkar billing reconciliation."""
    run = await db_client.get_workflow_run_by_id(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Run not found")

    dur = 0.0
    if run.usage_info and isinstance(run.usage_info, dict):
        raw_dur = run.usage_info.get("call_duration_seconds")
        if raw_dur is not None:
            try:
                dur = float(raw_dur)
            except (ValueError, TypeError):
                dur = 0.0

    org_id = None
    if run.workflow:
        org_id = run.workflow.organization_id

    runtime_config = {}
    init_ctx = getattr(run, "initial_context", None)
    if init_ctx:
        if isinstance(init_ctx, str):
            try:
                import json
                init_ctx = json.loads(init_ctx)
            except Exception:
                init_ctx = {}
        if isinstance(init_ctx, dict):
            runtime_config = init_ctx.get("runtime_configuration") or {}

    return {
        "id": run.id,
        "organization_id": org_id,
        "workflow_id": run.workflow_id,
        "status": getattr(run.state, "value", str(run.state)),
        "mode": run.mode,
        "duration_seconds": dur,
        "usage_info": run.usage_info or {},
        "runtime_configuration": runtime_config,
    }


@router.get("/runs/completed")
async def get_internal_completed_runs(
    hours: int = Query(default=25, ge=1, le=720),
    _: None = Depends(verify_internal_token),
):
    """Fetch completed runs in the last N hours for cron reconciliation."""
    cutoff = datetime.now(UTC) - timedelta(hours=hours)
    async with db_client.async_session() as session:
        result = await session.execute(
            select(WorkflowRunModel)
            .options(joinedload(WorkflowRunModel.workflow))
            .where(
                WorkflowRunModel.state == WorkflowRunState.COMPLETED.value,
                WorkflowRunModel.created_at >= cutoff,
                or_(WorkflowRunModel.mode.is_(None), WorkflowRunModel.mode != "textchat"),
            )
        )
        runs_models = result.scalars().all()
        runs_out = []
        for r in runs_models:
            dur = 0.0
            if r.usage_info and isinstance(r.usage_info, dict):
                raw_dur = r.usage_info.get("call_duration_seconds")
                if raw_dur is not None:
                    try:
                        dur = float(raw_dur)
                    except (ValueError, TypeError):
                        dur = 0.0
            org_id = r.workflow.organization_id if r.workflow else None
            runs_out.append(
                {
                    "id": r.id,
                    "organization_id": org_id,
                    "workflow_id": r.workflow_id,
                    "status": getattr(r.state, "value", str(r.state)),
                    "mode": r.mode,
                    "duration_seconds": dur,
                    "created_at": r.created_at.isoformat() if r.created_at else None,
                }
            )
        return runs_out


@router.get("/org-users/verify")
async def verify_org_user(
    org_id: int = Query(...),
    user_id: int | None = Query(default=None),
    email: str | None = Query(default=None),
    require_owner: bool = Query(default=False),
    _: None = Depends(verify_internal_token),
):
    """Verify whether a user belongs to an organization, and optionally verify if they are an owner/admin."""
    if not org_id or (user_id is None and not email):
        return {"verified": False}

    org = await db_client.get_organization_by_id(org_id)
    if not org:
        return {"verified": False}

    async with db_client.async_session() as session:
        query = (
            select(UserModel)
            .join(
                organization_users_association,
                organization_users_association.c.user_id == UserModel.id,
            )
            .where(organization_users_association.c.organization_id == org_id)
        )
        if user_id is not None:
            query = query.where(UserModel.id == user_id)
        if email:
            clean_email = email.strip().lower()
            query = query.where(func.lower(UserModel.email) == clean_email)

        result = await session.execute(query.limit(1))
        matched_user = result.scalars().first()
        if not matched_user:
            return {"verified": False}

        if not require_owner:
            return {"verified": True}

        # --- Owner / Admin Verification (Issue 8 Prevention) ---
        # 1. Platform superuser check
        if matched_user.is_superuser:
            return {"verified": True}

        # 2. Check ORGANIZATION_OWNER_ID in organization_configurations
        owner_cfg = await db_client.get_configuration(org_id, "ORGANIZATION_OWNER_ID")
        if owner_cfg and owner_cfg.value:
            val = owner_cfg.value
            if isinstance(val, dict):
                if val.get("user_id") == matched_user.id:
                    return {"verified": True}
                if matched_user.email and val.get("email") and val.get("email").strip().lower() == matched_user.email.strip().lower():
                    return {"verified": True}
            elif str(val) == str(matched_user.id):
                return {"verified": True}

        # 3. Check APIKeyModel creator (the user who created the organization has Default API Key created_by)
        api_key_res = await session.execute(
            select(APIKeyModel.created_by)
            .where(APIKeyModel.organization_id == org_id)
            .order_by(APIKeyModel.id.asc())
            .limit(1)
        )
        creator_id = api_key_res.scalar_one_or_none()
        if creator_id is not None and creator_id == matched_user.id:
            return {"verified": True}

        # 4. Check if matched_user is the sole member of the organization
        total_users_res = await session.execute(
            select(func.count())
            .select_from(organization_users_association)
            .where(organization_users_association.c.organization_id == org_id)
        )
        total_users = total_users_res.scalar()
        if total_users == 1:
            return {"verified": True}

        # Otherwise, the user is an invited member / collaborator, NOT the organization owner
        return {"verified": False}


class SyncPhoneNumberRequest(BaseModel):
    org_id: int
    phone_number: str
    workflow_id: int | None = None


@router.post("/telephony/sync-number")
async def sync_phone_number(
    request: SyncPhoneNumberRequest,
    _: None = Depends(verify_internal_token),
):
    """Sync assigned PSTN number into Dograh's telephony tables."""
    clean_number = request.phone_number.strip()
    if not clean_number:
        raise HTTPException(status_code=400, detail="Empty phone number")

    normalized = clean_number if clean_number.startswith("+") else f"+{clean_number}"
    country_code = "IN" if normalized.startswith("+91") else None

    org = await db_client.get_organization_by_id(request.org_id)
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")

    async with db_client.async_session() as session:
        # 1. Telephony configuration
        cfg_res = await session.execute(
            select(TelephonyConfigurationModel)
            .where(TelephonyConfigurationModel.organization_id == request.org_id)
            .order_by(TelephonyConfigurationModel.id.asc())
            .limit(1)
        )
        cfg = cfg_res.scalars().first()
        if not cfg:
            cfg = TelephonyConfigurationModel(
                organization_id=request.org_id,
                name="talkar_telephony",
                provider="plivo",
                credentials={},
                is_default_outbound=True,
            )
            session.add(cfg)
            await session.commit()
            await session.refresh(cfg)

        # 2. Resolve default active workflow if not provided
        target_wf_id = request.workflow_id
        if target_wf_id is None:
            wf_res = await session.execute(
                select(WorkflowModel.id)
                .where(
                    WorkflowModel.organization_id == request.org_id,
                    WorkflowModel.status == "active",
                )
                .order_by(WorkflowModel.id.asc())
                .limit(1)
            )
            target_wf_id = wf_res.scalar_one_or_none()

        # 3. Check if number exists
        num_res = await session.execute(
            select(TelephonyPhoneNumberModel)
            .where(
                TelephonyPhoneNumberModel.organization_id == request.org_id,
                TelephonyPhoneNumberModel.address_normalized == normalized,
            )
            .limit(1)
        )
        phone_row = num_res.scalars().first()
        if phone_row:
            phone_row.is_active = True
            if target_wf_id:
                phone_row.inbound_workflow_id = target_wf_id
            phone_row.updated_at = datetime.now(UTC)
        else:
            phone_row = TelephonyPhoneNumberModel(
                organization_id=request.org_id,
                telephony_configuration_id=cfg.id,
                address=clean_number,
                address_normalized=normalized,
                address_type="pstn_number",
                country_code=country_code,
                inbound_workflow_id=target_wf_id,
                is_active=True,
                is_default_caller_id=True,
                extra_metadata={},
            )
            session.add(phone_row)

        await session.commit()
        return {
            "status": "success",
            "phone_number": clean_number,
            "inbound_workflow_id": target_wf_id,
        }


class ReleasePhoneNumberRequest(BaseModel):
    org_id: int
    phone_number: str


@router.post("/telephony/release-number")
async def release_phone_number(
    request: ReleasePhoneNumberRequest,
    _: None = Depends(verify_internal_token),
):
    """Deactivate released PSTN number in Dograh's telephony tables."""
    clean_number = request.phone_number.strip()
    if not clean_number:
        raise HTTPException(status_code=400, detail="Empty phone number")

    normalized = clean_number if clean_number.startswith("+") else f"+{clean_number}"

    async with db_client.async_session() as session:
        num_res = await session.execute(
            select(TelephonyPhoneNumberModel).where(
                TelephonyPhoneNumberModel.organization_id == request.org_id,
                TelephonyPhoneNumberModel.address_normalized == normalized,
            )
        )
        phone_rows = num_res.scalars().all()
        for phone_row in phone_rows:
            phone_row.is_active = False
            phone_row.updated_at = datetime.now(UTC)
        await session.commit()

        logger.info(
            f"Deactivated {len(phone_rows)} Dograh telephony record(s) for {clean_number} (org {request.org_id})"
        )
        return {
            "status": "success",
            "phone_number": clean_number,
            "deactivated_count": len(phone_rows),
        }


@router.get("/org-workflows/{org_id}")
async def get_org_workflows(
    org_id: int,
    _: None = Depends(verify_internal_token),
):
    """Retrieve workflows belonging to an organization for Talkar agent syncing."""
    async with db_client.async_session() as session:
        res = await session.execute(
            select(WorkflowModel).where(WorkflowModel.organization_id == org_id)
        )
        wfs = res.scalars().all()
        return [
            {
                "id": w.id,
                "name": w.name,
                "status": w.status,
                "created_at": w.created_at.isoformat() if w.created_at else None,
            }
            for w in wfs
        ]


@router.post("/organizations/{org_id}/archive")
async def archive_organization(
    org_id: int,
    _: None = Depends(verify_internal_token),
):
    """Archive an organization in Dograh, revoking keys, pausing numbers, and disabling call limits."""
    org = await db_client.get_organization_by_id(org_id)
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")

    # 1. Block calls and mark org archived in configuration
    await db_client.create_or_update_organization_configuration(
        org_id, "CONCURRENT_CALL_LIMIT", {"value": 0}
    )
    await db_client.create_or_update_organization_configuration(
        org_id, "TALKAR_ORG_STATUS", {"value": "archived"}
    )

    # 2. Invalidate API keys, deactivate telephony phone numbers, archive workflows
    async with db_client.async_session() as session:
        now = datetime.now(UTC)
        await session.execute(
            update(APIKeyModel)
            .where(APIKeyModel.organization_id == org_id)
            .values(is_active=False, archived_at=now)
        )
        await session.execute(
            update(TelephonyPhoneNumberModel)
            .where(TelephonyPhoneNumberModel.organization_id == org_id)
            .values(is_active=False)
        )
        await session.execute(
            update(WorkflowModel)
            .where(
                WorkflowModel.organization_id == org_id,
                WorkflowModel.status != WorkflowStatus.ARCHIVED.value,
            )
            .values(status=WorkflowStatus.ARCHIVED.value)
        )
        await session.commit()

    logger.info(f"Internal request: archived Dograh org {org_id}")
    return {"status": "success", "org_id": org_id, "action": "archived"}


@router.delete("/organizations/{org_id}")
async def delete_organization(
    org_id: int,
    _: None = Depends(verify_internal_token),
):
    """Delete an organization and all associated data in Dograh."""
    org = await db_client.get_organization_by_id(org_id)
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")

    async with db_client.async_session() as session:
        # 1. Unlink user active organization
        await session.execute(
            text("UPDATE users SET selected_organization_id = NULL WHERE selected_organization_id = :org_id"),
            {"org_id": org_id},
        )

        # 2. Delete organization_users association
        await session.execute(
            text("DELETE FROM organization_users WHERE organization_id = :org_id"),
            {"org_id": org_id},
        )

        # 3. Handle campaigns and unbind runs
        await session.execute(
            text("""
                UPDATE workflow_runs SET campaign_id = NULL
                WHERE campaign_id IN (SELECT id FROM campaigns WHERE organization_id = :org_id)
            """),
            {"org_id": org_id},
        )
        await session.execute(
            text("DELETE FROM campaigns WHERE organization_id = :org_id"),
            {"org_id": org_id},
        )

        # 4. Handle workflows and their runs / definitions
        await session.execute(
            text("""
                DELETE FROM workflow_runs
                WHERE workflow_id IN (SELECT id FROM workflows WHERE organization_id = :org_id)
            """),
            {"org_id": org_id},
        )
        await session.execute(
            text("""
                DELETE FROM workflow_definitions
                WHERE workflow_id IN (SELECT id FROM workflows WHERE organization_id = :org_id)
            """),
            {"org_id": org_id},
        )
        await session.execute(
            text("DELETE FROM workflows WHERE organization_id = :org_id"),
            {"org_id": org_id},
        )

        # 5. Delete folders
        await session.execute(
            text("DELETE FROM folders WHERE organization_id = :org_id"),
            {"org_id": org_id},
        )

        # 6. Delete integrations
        await session.execute(
            text("DELETE FROM integrations WHERE organization_id = :org_id"),
            {"org_id": org_id},
        )

        # 7. Delete organization usage cycles
        await session.execute(
            text("DELETE FROM organization_usage_cycles WHERE organization_id = :org_id"),
            {"org_id": org_id},
        )

        # 8. Delete organization (cascades configs, api_keys, telephony tables, tools, docs, etc.)
        await session.execute(
            text("DELETE FROM organizations WHERE id = :org_id"),
            {"org_id": org_id},
        )
        await session.commit()

    logger.info(f"Internal request: deleted Dograh org {org_id}")
    return {"status": "success", "org_id": org_id, "action": "deleted"}


class MockTelephonyOverrideRequest(BaseModel):
    organization_id: int
    min_duration_seconds: int | None = None
    max_duration_seconds: int | None = None
    outcomes: dict[str, int] | None = None


@router.post("/mock-telephony/override")
async def set_mock_telephony_override(
    request: MockTelephonyOverrideRequest,
    _: None = Depends(verify_internal_token),
):
    """Set live Redis simulation override parameters for an organization without restarting."""
    import redis.asyncio as aioredis
    from api.constants import REDIS_URL

    redis_client = await aioredis.from_url(REDIS_URL, decode_responses=True)
    override_dict = {
        k: v
        for k, v in request.model_dump().items()
        if v is not None and k != "organization_id"
    }

    key = f"mock_telephony:config:{request.organization_id}"
    await redis_client.set(key, json.dumps(override_dict))
    logger.info(
        f"Internal request: updated mock telephony override for org {request.organization_id}: {override_dict}"
    )
    return {
        "status": "success",
        "organization_id": request.organization_id,
        "config": override_dict,
    }


@router.get("/mock-telephony/override")
async def get_mock_telephony_override(
    organization_id: int = Query(..., description="Organization ID"),
    _: None = Depends(verify_internal_token),
):
    """Get active live Redis simulation override for an organization."""
    import redis.asyncio as aioredis
    from api.constants import REDIS_URL

    redis_client = await aioredis.from_url(REDIS_URL, decode_responses=True)
    raw = await redis_client.get(f"mock_telephony:config:{organization_id}")
    config = json.loads(raw) if raw else None
    return {
        "organization_id": organization_id,
        "config": config,
    }


@router.delete("/mock-telephony/override")
async def clear_mock_telephony_override(
    organization_id: int = Query(..., description="Organization ID"),
    _: None = Depends(verify_internal_token),
):
    """Delete live Redis simulation override for an organization, reverting to campaign/telephony config defaults."""
    import redis.asyncio as aioredis
    from api.constants import REDIS_URL

    redis_client = await aioredis.from_url(REDIS_URL, decode_responses=True)
    deleted = await redis_client.delete(f"mock_telephony:config:{organization_id}")
    logger.info(
        f"Internal request: cleared mock telephony override for org {organization_id}"
    )
    return {
        "status": "success",
        "organization_id": organization_id,
        "cleared": bool(deleted),
    }


class PlatformSafetyPauseRequest(BaseModel):
    paused_reason: str = "platform_safety_shutdown"
    paused_vendor: str = "unknown"
    reason: str = "Platform safety shutdown triggered"


class PlatformSafetyResumeRequest(BaseModel):
    campaign_ids: list[int]


@router.get("/platform-safety/live-counts")
async def get_platform_safety_live_counts(
    _: None = Depends(verify_internal_token),
):
    """Return read-only counts of active campaigns and live in-progress calls."""
    from sqlalchemy import func, select
    from api.db.models import CampaignModel, WorkflowRunModel

    async with db_client.async_session() as session:
        c_res = await session.execute(
            select(func.count(CampaignModel.id)).where(
                CampaignModel.state.in_(["running", "syncing"])
            )
        )
        r_res = await session.execute(
            select(func.count(WorkflowRunModel.id)).where(
                WorkflowRunModel.is_completed.is_(False),
                WorkflowRunModel.state.in_([WorkflowRunState.RUNNING.value, WorkflowRunState.INITIALIZED.value]),
            )
        )
        db_active = int(r_res.scalar() or 0)

    fleet_active = db_active
    try:
        from api.services.call_concurrency.service import call_concurrency
        fleet_calls = await call_concurrency.get_fleet_active_calls()
        if isinstance(fleet_calls, int):
            fleet_active = max(db_active, fleet_calls)
        elif isinstance(fleet_calls, list):
            fleet_active = max(db_active, len(fleet_calls))
    except Exception:
        pass

    return {
        "running_campaigns": int(c_res.scalar() or 0),
        "active_calls": fleet_active,
    }


@router.post("/platform-safety/pause-campaigns")
async def pause_campaigns_for_platform_safety(
    request: PlatformSafetyPauseRequest,
    _: None = Depends(verify_internal_token),
):
    """Gracefully pause all running/syncing campaigns without killing active calls."""
    from datetime import UTC, datetime
    import redis.asyncio as aioredis
    from sqlalchemy import select
    from api.constants import REDIS_URL
    from api.db.models import CampaignModel
    from api.services.campaign.campaign_event_publisher import CampaignEventPublisher

    now_iso = datetime.now(UTC).isoformat()
    paused_ids: list[int] = []

    async with db_client.async_session() as session:
        res = await session.execute(
            select(CampaignModel).where(CampaignModel.state.in_(["running", "syncing"]))
        )
        campaigns = list(res.scalars().all())
        for camp in campaigns:
            meta = dict(camp.orchestrator_metadata or {})
            meta["paused_reason"] = request.paused_reason
            meta["paused_vendor"] = request.paused_vendor
            meta["paused_at"] = now_iso
            camp.state = "paused"
            camp.orchestrator_metadata = meta
            paused_ids.append(camp.id)
        await session.commit()

    if paused_ids:
        r_conn = None
        try:
            r_conn = await aioredis.from_url(REDIS_URL, decode_responses=True)
            publisher = CampaignEventPublisher(r_conn)
            for cid in paused_ids:
                await r_conn.delete(
                    f"campaign:batch_in_progress:{cid}",
                    f"campaign:batch:scheduling_lock:{cid}",
                )
                await publisher.publish_campaign_paused(
                    cid,
                    metadata={
                        "paused_reason": request.paused_reason,
                        "paused_vendor": request.paused_vendor,
                    },
                )
                await db_client.append_campaign_log(
                    campaign_id=cid,
                    level="warning",
                    event="campaign_paused_platform_safety",
                    message=request.reason,
                    details={
                        "paused_reason": request.paused_reason,
                        "paused_vendor": request.paused_vendor,
                    },
                )
        except Exception as e:
            logger.warning(f"Failed to broadcast platform safety pause events: {e}")
        finally:
            if r_conn is not None:
                try:
                    await r_conn.aclose()
                except Exception:
                    pass

    return {
        "status": "success",
        "paused_count": len(paused_ids),
        "paused_campaign_ids": paused_ids,
    }


@router.post("/platform-safety/resume-campaigns")
async def resume_campaigns_after_platform_safety(
    request: PlatformSafetyResumeRequest,
    _: None = Depends(verify_internal_token),
):
    """Resume ONLY campaigns whose paused_reason matches platform safety shutdown/test."""
    from api.services.campaign.runner import campaign_runner_service

    resumed_ids: list[int] = []
    for cid in request.campaign_ids:
        try:
            camp = await db_client.get_campaign_by_id(cid)
            if not camp or camp.state != "paused":
                continue
            meta = camp.orchestrator_metadata or {}
            if meta.get("paused_reason") not in ("platform_safety_shutdown", "platform_safety_test"):
                continue
            await campaign_runner_service.resume_campaign(cid)
            resumed_ids.append(cid)
        except Exception as e:
            logger.warning(f"Failed to resume campaign {cid} after platform safety clear: {e}")

    return {
        "status": "success",
        "resumed_count": len(resumed_ids),
        "resumed_campaign_ids": resumed_ids,
    }


_PROVIDER_ALIASES = {
    "smallest_ai": "smallest",
}

_PIPELINE_SECTIONS = ("llm", "extraction_llm", "tts", "stt", "embeddings")


def _normalize_provider_name(provider: str) -> str:
    norm = (provider or "").strip().lower()
    return _PROVIDER_ALIASES.get(norm, norm)


def _is_masked_secret(value: str) -> bool:
    s = (value or "").strip()
    return not s or "•" in s or "****" in s or "..." in s


def _maybe_rotate_slot(
    slot: Any,
    *,
    provider: str,
    new_api_key: str,
    old_api_key: str | None,
    replace_all_for_provider: bool,
    allow_inherited_provider: bool = False,
) -> tuple[bool, bool]:
    """Rotate api_key on a single config slot if it matches.

    Returns (updated, skipped_other_key).
    """
    if not isinstance(slot, dict):
        return False, False

    slot_provider = _normalize_provider_name(str(slot.get("provider") or ""))
    current_key = slot.get("api_key")
    has_provider_match = slot_provider == provider
    if isinstance(current_key, list):
        non_empty_keys = [k for k in current_key if isinstance(k, str) and k.strip()]
        inherited_match = (
            allow_inherited_provider
            and not slot_provider
            and bool(old_api_key)
            and old_api_key in non_empty_keys
        )
        if not has_provider_match and not inherited_match:
            return False, False
        if not non_empty_keys:
            return False, False
        if replace_all_for_provider:
            if non_empty_keys == [new_api_key]:
                return False, False
            slot["api_key"] = [new_api_key]
            return True, False
        if not old_api_key or old_api_key not in non_empty_keys:
            return False, non_empty_keys != [new_api_key]
        updated_list = list(
            dict.fromkeys(new_api_key if k == old_api_key else k for k in non_empty_keys)
        )
        if updated_list == non_empty_keys:
            return False, False
        slot["api_key"] = updated_list
        return True, False

    inherited_match = (
        allow_inherited_provider
        and not slot_provider
        and bool(old_api_key)
        and isinstance(current_key, str)
        and current_key == old_api_key
    )
    if not has_provider_match and not inherited_match:
        return False, False

    if not isinstance(current_key, str) or not current_key.strip():
        return False, False
    if not replace_all_for_provider:
        if not old_api_key or current_key != old_api_key:
            return False, current_key != new_api_key

    if current_key == new_api_key:
        return False, False

    slot["api_key"] = new_api_key
    return True, False


def _rotate_v2_config_dict(
    cfg: dict[str, Any],
    *,
    provider: str,
    new_api_key: str,
    old_api_key: str | None,
    replace_all_for_provider: bool,
) -> tuple[int, int]:
    """Mutate a MODEL_CONFIGURATION_V2 / V2-override dict in place. Returns (updated_slots, skipped)."""
    updated = 0
    skipped = 0
    byok = cfg.get("byok")
    if not isinstance(byok, dict):
        return 0, 0

    pipeline = byok.get("pipeline")
    if isinstance(pipeline, dict):
        for section in _PIPELINE_SECTIONS:
            u, sk = _maybe_rotate_slot(
                pipeline.get(section),
                provider=provider,
                new_api_key=new_api_key,
                old_api_key=old_api_key,
                replace_all_for_provider=replace_all_for_provider,
            )
            updated += int(u)
            skipped += int(sk)

    u, sk = _maybe_rotate_slot(
        byok.get("realtime"),
        provider=provider,
        new_api_key=new_api_key,
        old_api_key=old_api_key,
        replace_all_for_provider=replace_all_for_provider,
    )
    updated += int(u)
    skipped += int(sk)
    return updated, skipped


def _rotate_workflow_configs_dict(
    wf_configs: dict[str, Any],
    *,
    provider: str,
    new_api_key: str,
    old_api_key: str | None,
    replace_all_for_provider: bool,
) -> tuple[int, int]:
    """Mutate workflow_configurations in place across V1 overrides, V2 overrides, and voicemail_detection."""
    updated = 0
    skipped = 0

    model_overrides = wf_configs.get("model_overrides")
    if isinstance(model_overrides, dict):
        for section in (*_PIPELINE_SECTIONS, "realtime"):
            u, sk = _maybe_rotate_slot(
                model_overrides.get(section),
                provider=provider,
                new_api_key=new_api_key,
                old_api_key=old_api_key,
                replace_all_for_provider=replace_all_for_provider,
                allow_inherited_provider=True,
            )
            updated += int(u)
            skipped += int(sk)

    v2_override = wf_configs.get("model_configuration_v2_override")
    if isinstance(v2_override, dict):
        u, sk = _rotate_v2_config_dict(
            v2_override,
            provider=provider,
            new_api_key=new_api_key,
            old_api_key=old_api_key,
            replace_all_for_provider=replace_all_for_provider,
        )
        updated += u
        skipped += sk

    vm_cfg = wf_configs.get("voicemail_detection")
    if isinstance(vm_cfg, dict) and vm_cfg.get("api_key"):
        u, sk = _maybe_rotate_slot(
            vm_cfg,
            provider=provider,
            new_api_key=new_api_key,
            old_api_key=old_api_key,
            replace_all_for_provider=replace_all_for_provider,
        )
        updated += int(u)
        skipped += int(sk)

    return updated, skipped


def _rotate_workflow_qa_nodes(
    workflow_json: dict[str, Any],
    *,
    provider: str,
    new_api_key: str,
    old_api_key: str | None,
    replace_all_for_provider: bool,
) -> tuple[int, int]:
    """Mutate qa nodes in workflow_json in place when qa_use_workflow_llm is False."""
    nodes = workflow_json.get("nodes")
    if not isinstance(nodes, list):
        return 0, 0

    updated = 0
    skipped = 0
    for node in nodes:
        if not isinstance(node, dict) or node.get("type") != "qa":
            continue
        data = node.get("data")
        if not isinstance(data, dict) or data.get("qa_use_workflow_llm", True):
            continue
        qa_provider = _normalize_provider_name(str(data.get("qa_provider") or ""))
        if qa_provider != provider:
            continue
        current_key = data.get("qa_api_key")
        if not isinstance(current_key, str) or not current_key.strip():
            continue
        if not replace_all_for_provider:
            if not old_api_key or current_key != old_api_key:
                if current_key != new_api_key:
                    skipped += 1
                continue
        if current_key != new_api_key:
            data["qa_api_key"] = new_api_key
            updated += 1
    return updated, skipped


class RotateProviderKeyRequest(BaseModel):
    provider: str
    new_api_key: str
    old_api_key: str | None = None
    replace_all_for_provider: bool = False
    dry_run: bool = True


@router.post("/rotate-provider-key")
async def rotate_provider_key(
    request: RotateProviderKeyRequest,
    _: None = Depends(verify_internal_token),
):
    """Rotate a provider's API key across org configs, workflows, and definitions without altering models/plans."""
    provider = _normalize_provider_name(request.provider)
    if not provider:
        raise HTTPException(status_code=400, detail="provider is required")

    new_key = (request.new_api_key or "").strip()
    if _is_masked_secret(new_key):
        raise HTTPException(status_code=400, detail="new_api_key is missing or looks masked")

    old_key = (request.old_api_key or "").strip() or None
    if not old_key and not request.replace_all_for_provider:
        raise HTTPException(
            status_code=400,
            detail="Provide old_api_key or set replace_all_for_provider=true",
        )

    orgs_scanned = 0
    orgs_updated = 0
    workflows_updated = 0
    definitions_updated = 0
    slots_updated = 0
    slots_skipped = 0

    async with db_client.async_session() as session:
        org_rows = (
            await session.execute(
                select(OrganizationConfigurationModel).where(
                    OrganizationConfigurationModel.key == "MODEL_CONFIGURATION_V2"
                )
            )
        ).scalars().all()

        for row in org_rows:
            orgs_scanned += 1
            if not isinstance(row.value, dict):
                continue
            val = copy.deepcopy(row.value)
            u, sk = _rotate_v2_config_dict(
                val,
                provider=provider,
                new_api_key=new_key,
                old_api_key=old_key,
                replace_all_for_provider=request.replace_all_for_provider,
            )
            slots_skipped += sk
            if u > 0:
                orgs_updated += 1
                slots_updated += u
                if not request.dry_run:
                    row.value = val
                    flag_modified(row, "value")

        wf_rows = (await session.execute(select(WorkflowModel))).scalars().all()
        for wf in wf_rows:
            wf_changed = False
            if isinstance(wf.workflow_configurations, dict):
                cfg = copy.deepcopy(wf.workflow_configurations)
                u, sk = _rotate_workflow_configs_dict(
                    cfg,
                    provider=provider,
                    new_api_key=new_key,
                    old_api_key=old_key,
                    replace_all_for_provider=request.replace_all_for_provider,
                )
                slots_skipped += sk
                if u > 0:
                    slots_updated += u
                    wf_changed = True
                    if not request.dry_run:
                        wf.workflow_configurations = cfg
                        flag_modified(wf, "workflow_configurations")
            if isinstance(wf.workflow_definition, dict):
                wf_def = copy.deepcopy(wf.workflow_definition)
                u, sk = _rotate_workflow_qa_nodes(
                    wf_def,
                    provider=provider,
                    new_api_key=new_key,
                    old_api_key=old_key,
                    replace_all_for_provider=request.replace_all_for_provider,
                )
                slots_skipped += sk
                if u > 0:
                    slots_updated += u
                    wf_changed = True
                    if not request.dry_run:
                        wf.workflow_definition = wf_def
                        flag_modified(wf, "workflow_definition")
            if wf_changed:
                workflows_updated += 1

        def_rows = (await session.execute(select(WorkflowDefinitionModel))).scalars().all()
        for wd in def_rows:
            wd_changed = False
            if isinstance(wd.workflow_configurations, dict):
                cfg = copy.deepcopy(wd.workflow_configurations)
                u, sk = _rotate_workflow_configs_dict(
                    cfg,
                    provider=provider,
                    new_api_key=new_key,
                    old_api_key=old_key,
                    replace_all_for_provider=request.replace_all_for_provider,
                )
                slots_skipped += sk
                if u > 0:
                    slots_updated += u
                    wd_changed = True
                    if not request.dry_run:
                        wd.workflow_configurations = cfg
                        flag_modified(wd, "workflow_configurations")
            if isinstance(wd.workflow_json, dict):
                wf_json = copy.deepcopy(wd.workflow_json)
                u, sk = _rotate_workflow_qa_nodes(
                    wf_json,
                    provider=provider,
                    new_api_key=new_key,
                    old_api_key=old_key,
                    replace_all_for_provider=request.replace_all_for_provider,
                )
                slots_skipped += sk
                if u > 0:
                    slots_updated += u
                    wd_changed = True
                    if not request.dry_run:
                        wd.workflow_json = wf_json
                        flag_modified(wd, "workflow_json")
            if wd_changed:
                definitions_updated += 1

        if not request.dry_run and slots_updated > 0:
            await session.commit()

    return {
        "provider": provider,
        "dry_run": request.dry_run,
        "orgs_scanned": orgs_scanned,
        "orgs_updated": orgs_updated,
        "workflows_updated": workflows_updated,
        "definitions_updated": definitions_updated,
        "slots_updated": slots_updated,
        "slots_skipped_other_key": slots_skipped,
    }

