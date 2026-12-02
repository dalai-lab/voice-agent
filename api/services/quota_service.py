"""Quota checking service for Dograh credits.

This module provides reusable quota checking functionality that can be used
across different endpoints (WebRTC signaling, telephony, public API triggers).
"""

from dataclasses import dataclass
from typing import Any

import httpx
from api.constants import DEPLOYMENT_MODE, TALKAR_SERVICE_URL, TALKAR_BILLING_API_TOKEN
from api.db import db_client
from api.db.models import UserModel
from api.errors.failure import (
    DograhFailure,
    ErrorSource,
    ErrorType,
    classify_exception,
    log_failure,
)
from api.services.configuration.ai_model_configuration import (
    get_effective_ai_model_configuration_for_workflow,
)
from api.services.configuration.registry import ServiceProviders
from api.services.managed_model_services import (
    MPS_CORRELATION_ID_CONTEXT_KEY,
    get_dograh_service_api_key,
    uses_managed_model_services_v2,
)
from api.services.mps_service_key_client import mps_service_key_client
from loguru import logger

MINIMUM_DOGRAH_CREDITS_FOR_CALL = 0.10

_MPS_UNREACHABLE_ERRORS = (
    httpx.TimeoutException,
    httpx.NetworkError,
    httpx.RemoteProtocolError,
    httpx.ProxyError,
)

OSS_QUOTA_EXCEEDED_MESSAGE = (
    "You have exhausted your trial credits. "
    "Please sign up on app.dograh.com to create a "
    "new service key and set up in your model configurations."
)

HOSTED_QUOTA_EXCEEDED_MESSAGE = (
    "You have exhausted your Dograh credits. "
    "Please purchase more credits from /billing "
    "or change providers in Models configurations."
)

OSS_HOSTED_KEY_QUOTA_EXCEEDED_MESSAGE = (
    "The organization linked to this Dograh service key has insufficient credits. "
    "Please add credits at app.dograh.com or change providers in Models configurations."
)

SERVICE_TOKEN_ORG_MISMATCH_MESSAGE = (
    "The Dograh service token being used is created from another account. "
    "Please create a new service token from the Developers tab and use it in "
    "your model configuration."
)


@dataclass
class QuotaCheckResult:
    """Result of a quota check."""

    has_quota: bool
    error_message: str = ""
    error_code: str = ""


def _log_mps_exception(
    error: BaseException,
    *,
    organization_id: int | None = None,
    workflow_run_id: int | None = None,
    operation: str | None = None,
) -> None:
    log_failure(
        classify_exception(
            error,
            source=ErrorSource.PLATFORM,
            provider="dograh",
            error_owner="operator",
        ),
        organization_id=organization_id,
        workflow_run_id=workflow_run_id,
        operation=operation,
    )


def _log_mps_system_failure(
    code: str,
    message: str,
    *,
    organization_id: int | None = None,
    workflow_run_id: int | None = None,
) -> None:
    log_failure(
        DograhFailure(
            source=ErrorSource.PLATFORM,
            type=ErrorType.SYSTEM_ERROR,
            code=f"dograh-{code}",
            internal_message=message,
            external_message="Dograh could not verify managed model access.",
            provider="dograh",
            error_owner="operator",
            retryable=None,
        ),
        organization_id=organization_id,
        workflow_run_id=workflow_run_id,
    )


def _log_insufficient_dograh_credits(
    *,
    organization_id: int | None = None,
    workflow_run_id: int | None = None,
) -> None:
    log_failure(
        DograhFailure(
            source=ErrorSource.PLATFORM,
            type=ErrorType.QUOTA_ERROR,
            code="dograh-insufficient-credits",
            internal_message="Insufficient Dograh credits",
            external_message="Your organization has insufficient Dograh credits.",
            provider="dograh",
            error_owner="user",
            retryable=False,
        ),
        organization_id=organization_id,
        workflow_run_id=workflow_run_id,
    )


def _safe_float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _insufficient_hosted_quota_result() -> QuotaCheckResult:
    return QuotaCheckResult(
        has_quota=False,
        error_code="insufficient_credits",
        error_message=HOSTED_QUOTA_EXCEEDED_MESSAGE,
    )


def _insufficient_oss_quota_result() -> QuotaCheckResult:
    return QuotaCheckResult(
        has_quota=False,
        error_code="quota_exceeded",
        error_message=OSS_QUOTA_EXCEEDED_MESSAGE,
    )


def _mps_unreachable_result(
    operation: str,
    error: httpx.RequestError,
    *,
    organization_id: int | None = None,
    workflow_run_id: int | None = None,
) -> QuotaCheckResult:
    _log_mps_exception(
        error,
        organization_id=organization_id,
        workflow_run_id=workflow_run_id,
        operation=operation,
    )
    return QuotaCheckResult(has_quota=True)


def _managed_v2_authorization_failed_result() -> QuotaCheckResult:
    return QuotaCheckResult(
        has_quota=False,
        error_code="quota_check_failed",
        error_message="Could not verify Dograh credits. Please try again.",
    )


def _required_correlation_id(authorization: dict[str, Any]) -> str | None:
    correlation_id = authorization.get("correlation_id")
    if not isinstance(correlation_id, str):
        return None
    correlation_id = correlation_id.strip()
    return correlation_id or None


def _oss_run_authorization_denied_result(
    authorization: dict[str, Any],
) -> QuotaCheckResult:
    if authorization.get("error") == "insufficient_credits":
        message = authorization.get("message")
        return QuotaCheckResult(
            has_quota=False,
            error_code="insufficient_credits",
            error_message=(
                message
                if isinstance(message, str) and message.strip()
                else OSS_HOSTED_KEY_QUOTA_EXCEEDED_MESSAGE
            ),
        )
    return _insufficient_oss_quota_result()


def _service_uses_dograh(service: Any) -> bool:
    provider = getattr(service, "provider", None)
    return (
        provider == ServiceProviders.DOGRAH or provider == ServiceProviders.DOGRAH.value
    )


def _dograh_api_keys(user_config: Any) -> set[str]:
    api_keys: set[str] = set()
    for section_name in ("llm", "stt", "tts", "embeddings"):
        service = getattr(user_config, section_name, None)
        if not _service_uses_dograh(service):
            continue
        if hasattr(service, "get_all_api_keys"):
            all_api_keys = [
                api_key
                for api_key in service.get_all_api_keys()
                if isinstance(api_key, str) and api_key
            ]
            if all_api_keys:
                api_keys.update(all_api_keys)
                continue
        api_key = getattr(service, "api_key", None)
        if api_key:
            api_keys.add(api_key)
    return api_keys


def _is_service_key_org_mismatch_error(error: Exception) -> bool:
    response = getattr(error, "response", None)
    if getattr(response, "status_code", None) != 403:
        return False

    detail: Any = None
    try:
        payload = response.json()
        if isinstance(payload, dict):
            detail = payload.get("detail")
    except Exception:
        detail = None

    if isinstance(detail, str):
        return detail.lower() == "service key organization mismatch"

    response_text = getattr(response, "text", "")
    return "Service key organization mismatch" in response_text


async def _store_run_correlation_id(
    workflow_run_id: int | None,
    correlation_id: str | None,
) -> None:
    if not workflow_run_id or not correlation_id:
        return

    workflow_run = await db_client.get_workflow_run_by_id(workflow_run_id)
    if not workflow_run:
        logger.warning(
            "Could not store MPS correlation id for missing workflow run {}",
            workflow_run_id,
        )
        return

    initial_context = dict(workflow_run.initial_context or {})
    if initial_context.get(MPS_CORRELATION_ID_CONTEXT_KEY) == correlation_id:
        return

    initial_context[MPS_CORRELATION_ID_CONTEXT_KEY] = correlation_id
    await db_client.update_workflow_run(
        workflow_run_id,
        initial_context=initial_context,
    )


async def _authorize_hosted_workflow_run_start(
    *,
    workflow_owner: UserModel,
    organization_id: int | None,
    workflow_id: int | None,
    workflow_run_id: int | None,
    user_config: Any,
) -> QuotaCheckResult:
    """Authorize a hosted workflow run against the org's MPS billing account."""
    if organization_id is None:
        return QuotaCheckResult(has_quota=True)

    requires_correlation = bool(
        workflow_run_id and uses_managed_model_services_v2(user_config)
    )
    service_key = (
        get_dograh_service_api_key(user_config) if requires_correlation else None
    )
    if requires_correlation and not service_key:
        _log_mps_system_failure(
            "invalid-service-key",
            "Managed-v2 workflow configuration has no Dograh service key",
            organization_id=organization_id,
            workflow_run_id=workflow_run_id,
        )
        return QuotaCheckResult(
            has_quota=False,
            error_code="invalid_service_key",
            error_message=(
                "You have invalid keys in your model configuration. "
                "Please validate the service keys."
            ),
        )

    try:
        authorization = await mps_service_key_client.authorize_workflow_run_start(
            organization_id=organization_id,
            workflow_run_id=workflow_run_id,
            service_key=service_key,
            require_correlation_id=requires_correlation,
            minimum_credits=MINIMUM_DOGRAH_CREDITS_FOR_CALL,
            created_by=(
                str(workflow_owner.provider_id)
                if workflow_owner.provider_id is not None
                else None
            ),
            metadata={
                "dograh_user_id": str(workflow_owner.id),
                "workflow_id": workflow_id,
            },
        )
    except _MPS_UNREACHABLE_ERRORS as e:
        _log_mps_exception(
            e,
            organization_id=organization_id,
            workflow_run_id=workflow_run_id,
            operation="hosted run authorization",
        )
        if requires_correlation:
            return _managed_v2_authorization_failed_result()
        # Already emitted above because this branch needs the same record whether
        # managed-v2 fails closed or a legacy check fails open.
        return QuotaCheckResult(has_quota=True)
    except Exception as e:
        _log_mps_exception(
            e,
            organization_id=organization_id,
            workflow_run_id=workflow_run_id,
            operation="hosted run authorization",
        )
        if _is_service_key_org_mismatch_error(e):
            return QuotaCheckResult(
                has_quota=False,
                error_code="service_key_org_mismatch",
                error_message=SERVICE_TOKEN_ORG_MISMATCH_MESSAGE,
            )
        return QuotaCheckResult(
            has_quota=False,
            error_code="quota_check_failed",
            error_message="Could not verify Dograh credits. Please try again.",
        )

    remaining = _safe_float(authorization.get("remaining_credits"))
    if (
        not authorization.get("allowed", False)
        or remaining < MINIMUM_DOGRAH_CREDITS_FOR_CALL
    ):
        _log_insufficient_dograh_credits(
            organization_id=organization_id,
            workflow_run_id=workflow_run_id,
        )
        return _insufficient_hosted_quota_result()

    correlation_id = _required_correlation_id(authorization)
    if requires_correlation and not correlation_id:
        _log_mps_system_failure(
            "missing-correlation-id",
            "MPS authorized a managed-v2 workflow run without a correlation id",
            organization_id=organization_id,
            workflow_run_id=workflow_run_id,
        )
        return _managed_v2_authorization_failed_result()

    try:
        await _store_run_correlation_id(
            workflow_run_id,
            correlation_id,
        )
    except Exception as e:
        _log_mps_exception(
            e,
            organization_id=organization_id,
            workflow_run_id=workflow_run_id,
            operation="store run correlation id",
        )
        return QuotaCheckResult(
            has_quota=False,
            error_code="quota_check_failed",
            error_message="Could not verify Dograh credits. Please try again.",
        )
    logger.info(
        "Dograh run authorization passed for org {}: {:.2f} credits remaining",
        organization_id,
        remaining,
    )
    return QuotaCheckResult(has_quota=True)


async def _authorize_oss_dograh_keys(
    *,
    dograh_api_keys: set[str],
) -> QuotaCheckResult:
    """Check per-key MPS credits for OSS deployments before a run starts."""
    for api_key in dograh_api_keys:
        try:
            usage = await mps_service_key_client.check_service_key_usage(api_key)
            remaining = usage.get("remaining_credits", 0.0)

            # Require at least $0.10 for a short call
            if remaining < MINIMUM_DOGRAH_CREDITS_FOR_CALL:
                _log_insufficient_dograh_credits()
                return _insufficient_oss_quota_result()

            logger.info(
                f"Dograh quota check passed for key ...{api_key[-8:]}: "
                f"{remaining:.2f} credits remaining"
            )
        except _MPS_UNREACHABLE_ERRORS as e:
            return _mps_unreachable_result("OSS service-key quota check", e)
        except Exception as e:
            _log_mps_exception(e, operation="OSS service-key quota check")
            error_str = str(e)
            if "404" in error_str or "not found" in error_str.lower():
                return QuotaCheckResult(
                    has_quota=False,
                    error_code="invalid_service_key",
                    error_message="You have invalid keys in your model configuration. Please validate the service keys.",
                )
            return QuotaCheckResult(
                has_quota=False,
                error_code="quota_check_failed",
                error_message="Could not verify Dograh credits. Please try again.",
            )

    return QuotaCheckResult(has_quota=True)


async def _authorize_oss_managed_v2_correlation(
    *,
    workflow_id: int,
    workflow_run_id: int | None,
    user_config: Any,
) -> QuotaCheckResult:
    if not workflow_run_id or not uses_managed_model_services_v2(user_config):
        return QuotaCheckResult(has_quota=True)

    service_key = get_dograh_service_api_key(user_config)
    if not service_key:
        _log_mps_system_failure(
            "invalid-service-key",
            "OSS managed-v2 workflow configuration has no Dograh service key",
            workflow_run_id=workflow_run_id,
        )
        return QuotaCheckResult(
            has_quota=False,
            error_code="invalid_service_key",
            error_message=(
                "You have invalid keys in your model configuration. "
                "Please validate the service keys."
            ),
        )

    try:
        response = await mps_service_key_client.create_correlation_id(
            service_key=service_key,
            workflow_run_id=workflow_run_id,
        )
        correlation_id = _required_correlation_id(response)
        if not correlation_id:
            _log_mps_system_failure(
                "missing-correlation-id",
                "MPS correlation endpoint returned no correlation id",
                workflow_run_id=workflow_run_id,
            )
            return _managed_v2_authorization_failed_result()
        await _store_run_correlation_id(
            workflow_run_id,
            correlation_id,
        )
    except _MPS_UNREACHABLE_ERRORS as e:
        _log_mps_exception(
            e,
            workflow_run_id=workflow_run_id,
            operation="OSS managed-v2 correlation creation",
        )
        return _managed_v2_authorization_failed_result()
    except Exception as e:
        _log_mps_exception(
            e,
            workflow_run_id=workflow_run_id,
            operation="OSS managed-v2 correlation creation",
        )
        return QuotaCheckResult(
            has_quota=False,
            error_code="quota_check_failed",
            error_message="Could not verify Dograh credits. Please try again.",
        )

    return QuotaCheckResult(has_quota=True)


async def _authorize_talkar_workflow_run_start(
    organization_id: int,
    mode: str | None = None,
    workflow_run_id: int | None = None,
    workflow_id: int | None = None,
    check_concurrency: bool = True,
) -> QuotaCheckResult:
    try:
        import os
        from api.services.call_concurrency.rate_limiter import rate_limiter

        concurrent_calls = 1
        try:
            from api.services.call_concurrency.service import call_concurrency
            group_id = await call_concurrency.get_concurrency_group_id(organization_id)
            slot_position = None
            if workflow_run_id is not None:
                slot_position = await rate_limiter.get_workflow_slot_position(workflow_run_id)

            if not check_concurrency:
                # Pre-flight check for campaign queuing/starting: only evaluate wallet balance,
                # active customer status, and account unblocked status. Concurrency slots are managed
                # by the campaign dispatcher at dispatch time.
                concurrent_calls = 1
            elif slot_position is not None:
                # Use the call's exact 1-based position (rank + 1) in the concurrency set.
                # This prevents burst incoming calls from evaluating against aggregate peak
                # active_calls simultaneously and starving valid calls funded by available balance.
                concurrent_calls = slot_position
            elif workflow_run_id is not None:
                # The slot for this workflow_run_id was already acquired and registered in Redis
                # before this quota check. Therefore, active_count already includes this call.
                # Do NOT add +1, as that double-counts the current call and causes false
                # concurrency_limit_exceeded rejections (e.g. 2nd call on limit=2 evaluated as 3).
                active_count = await rate_limiter.get_concurrent_count(group_id)
                concurrent_calls = max(1, active_count)
            else:
                # Pre-flight check where no workflow_run_id / slot has been acquired yet.
                # This call will be the (active_count + 1)-th call once acquired.
                active_count = await rate_limiter.get_concurrent_count(group_id)
                concurrent_calls = active_count + 1
        except Exception as e:
            logger.warning(
                f"Failed to query concurrency rate_limiter for org {organization_id}: {e}"
            )
            concurrent_calls = 1

        if concurrent_calls < 1:
            concurrent_calls = 1

        talkar_billing_token = (
            os.getenv("TALKAR_BILLING_API_TOKEN")
            or TALKAR_BILLING_API_TOKEN
            or "change-me-in-production-billing-token"
        ).strip()
        request_headers: dict = {"Content-Type": "application/json"}
        if talkar_billing_token:
            request_headers["Authorization"] = f"Bearer {talkar_billing_token}"

        async with httpx.AsyncClient() as client:
            json_payload = {
                "organization_id": organization_id,
                "active_calls": concurrent_calls,
            }
            if mode:
                json_payload["mode"] = mode
            if workflow_run_id:
                json_payload["workflow_run_id"] = workflow_run_id
            if workflow_id:
                json_payload["workflow_id"] = workflow_id
                
            resp = await client.post(
                f"{TALKAR_SERVICE_URL}/billing/check-quota",
                json=json_payload,
                headers=request_headers,
                timeout=3.0
            )
            if resp.status_code == 200:
                data = resp.json()
                if data.get("has_quota"):
                    return QuotaCheckResult(has_quota=True)
                reason = data.get("reason", "insufficient_quota")
                if not check_concurrency and reason in (
                    "concurrency_limit_exceeded",
                    "sub_org_concurrency_limit_exceeded",
                    "insufficient_reserve",
                ):
                    return QuotaCheckResult(has_quota=True)
                error_msg = "Talkar wallet balance is exhausted."
                if reason == "concurrency_limit_exceeded":
                    error_msg = f"Concurrent call limit reached ({data.get('active_calls', 0)}/{data.get('concurrent_call_limit', 0)})."
                elif reason == "insufficient_reserve":
                    error_msg = "Insufficient wallet reserve for active concurrent calls."
                elif reason == "master_suspended":
                    error_msg = "Master account is suspended."
                elif reason == "customer_status_suspended":
                    error_msg = "Account is currently suspended. Please contact support or resolve billing issues."
                elif reason == "customer_status_under_review":
                    error_msg = "Account is currently under review by administration."
                elif reason == "spending_cap_exceeded":
                    month_spend = data.get("month_spend_paise", 0) // 100
                    cap = data.get("monthly_spending_cap_paise", 0) // 100
                    error_msg = f"Monthly spending cap exceeded ({month_spend}/{cap} INR)."
                elif reason == "platform_safety_shutdown":
                    error_msg = data.get("message") or "Talkar is temporarily paused for platform maintenance. Please try again shortly."
                elif reason == "insufficient_balance":
                    error_msg = "Talkar wallet balance is exhausted."
                elif reason.startswith("customer_status_"):
                    status_name = reason.replace("customer_status_", "").replace("_", " ")
                    error_msg = f"Account status is '{status_name}'. Calls cannot be initiated."
                return QuotaCheckResult(
                    has_quota=False,
                    error_code=reason,
                    error_message=error_msg,
                )
            from loguru import logger
            logger.error(f"Talkar billing returned HTTP {resp.status_code}: {resp.text}")
            return QuotaCheckResult(
                has_quota=False,
                error_code="billing_service_unavailable",
                error_message="Talkar billing and quota verification is temporarily unavailable. Calls are paused for safety.",
            )
    except Exception as e:
        from loguru import logger
        logger.error(f"Talkar billing service unreachable: {e}. Failing closed to block unbilled calls.")
        return QuotaCheckResult(
            has_quota=False,
            error_code="billing_service_unavailable",
            error_message="Talkar billing and quota verification is temporarily unavailable. Calls are paused for safety."
        )

async def _authorize_oss_managed_v2_run(
    *,
    workflow_id: int,
    workflow_run_id: int,
    service_key: str,
    user_config: Any,
) -> QuotaCheckResult:
    try:
        authorization = await mps_service_key_client.authorize_service_key_run_start(
            service_key=service_key,
            workflow_run_id=workflow_run_id,
            require_correlation_id=True,
            minimum_credits=MINIMUM_DOGRAH_CREDITS_FOR_CALL,
            metadata={"workflow_id": workflow_id},
        )
    except httpx.HTTPStatusError as e:
        status_code = getattr(e.response, "status_code", None)
        if status_code not in {404, 405}:
            _log_mps_exception(
                e,
                workflow_run_id=workflow_run_id,
                operation="OSS managed-v2 run authorization",
            )
            return QuotaCheckResult(
                has_quota=False,
                error_code="quota_check_failed",
                error_message="Could not verify Dograh credits. Please try again.",
            )

        logger.info(
            "MPS service-key run authorization is unavailable; using legacy "
            "quota and correlation endpoints"
        )
        legacy_quota = await _authorize_oss_dograh_keys(
            dograh_api_keys={service_key},
        )
        if not legacy_quota.has_quota:
            return legacy_quota
        return await _authorize_oss_managed_v2_correlation(
            workflow_id=workflow_id,
            workflow_run_id=workflow_run_id,
            user_config=user_config,
        )
    except _MPS_UNREACHABLE_ERRORS as e:
        _log_mps_exception(
            e,
            workflow_run_id=workflow_run_id,
            operation="OSS managed-v2 run authorization",
        )
        return _managed_v2_authorization_failed_result()
    except Exception as e:
        _log_mps_exception(
            e,
            workflow_run_id=workflow_run_id,
            operation="OSS managed-v2 run authorization",
        )
        return QuotaCheckResult(
            has_quota=False,
            error_code="quota_check_failed",
            error_message="Could not verify Dograh credits. Please try again.",
        )

    remaining = _safe_float(authorization.get("remaining_credits"))
    if (
        not authorization.get("allowed", False)
        or remaining < MINIMUM_DOGRAH_CREDITS_FOR_CALL
    ):
        _log_insufficient_dograh_credits(workflow_run_id=workflow_run_id)
        return _oss_run_authorization_denied_result(authorization)

    correlation_id = _required_correlation_id(authorization)
    if not correlation_id:
        _log_mps_system_failure(
            "missing-correlation-id",
            "MPS authorized an OSS managed-v2 run without a correlation id",
            workflow_run_id=workflow_run_id,
        )
        return _managed_v2_authorization_failed_result()

    try:
        await _store_run_correlation_id(
            workflow_run_id,
            correlation_id,
        )
    except Exception as e:
        _log_mps_exception(
            e,
            workflow_run_id=workflow_run_id,
            operation="store run correlation id",
        )
        return QuotaCheckResult(
            has_quota=False,
            error_code="quota_check_failed",
            error_message="Could not verify Dograh credits. Please try again.",
        )

    logger.info(
        "Dograh run authorization passed for key ...{}: {:.2f} credits remaining",
        service_key[-8:],
        remaining,
    )
    return QuotaCheckResult(has_quota=True)





async def authorize_workflow_run_start(
    *,
    workflow_id: int,
    organization_id: int,
    workflow_run_id: int | None = None,
    actor_user: UserModel | None = None,
    check_concurrency: bool = True,
) -> QuotaCheckResult:
    """Authorize a workflow run before any billable call/text runtime starts.

    The workflow organization is the billing subject for hosted deployments.
    OSS deployments are billed per service key instead. The workflow owner is
    used only as billing metadata.
    """
    if organization_id is None:
        logger.warning(
            "Workflow start authorization denied: missing organization scope for workflow {}",
            workflow_id,
        )
        return QuotaCheckResult(
            has_quota=False,
            error_code="workflow_not_found",
            error_message="Workflow not found",
        )

    try:
        workflow = await db_client.get_workflow(
            workflow_id,
            organization_id=organization_id,
        )
    except Exception as e:
        log_failure(
            classify_exception(e, source=ErrorSource.PLATFORM),
            organization_id=organization_id,
            workflow_run_id=workflow_run_id,
            workflow_id=workflow_id,
            operation="load workflow for quota authorization",
        )
        return QuotaCheckResult(
            has_quota=False,
            error_code="workflow_not_found",
            error_message="Workflow not found",
        )

    if not workflow:
        logger.warning(
            "Workflow start authorization denied: workflow {} not found for org {}",
            workflow_id,
            organization_id,
        )
        return QuotaCheckResult(
            has_quota=False,
            error_code="workflow_not_found",
            error_message="Workflow not found",
        )

    try:
        actor_id = getattr(actor_user, "id", None) if actor_user is not None else None
        if actor_user is not None and actor_id is None:
            logger.warning(
                "Workflow start authorization denied: actor is missing id for workflow {} org {}",
                workflow_id,
                organization_id,
            )
            return QuotaCheckResult(
                has_quota=False,
                error_code="workflow_not_found",
                error_message="Workflow not found",
            )

        if actor_id is not None:
            try:
                is_member = await db_client.is_user_member_of_organization(
                    user_id=actor_id,
                    organization_id=organization_id,
                )
            except Exception as e:
                log_failure(
                    classify_exception(e, source=ErrorSource.PLATFORM),
                    organization_id=organization_id,
                    workflow_run_id=workflow_run_id,
                    workflow_id=workflow_id,
                    operation="validate quota authorization actor",
                )
                return QuotaCheckResult(
                    has_quota=False,
                    error_code="workflow_not_found",
                    error_message="Workflow not found",
                )
            if not is_member:
                logger.warning(
                    "Workflow start authorization denied: actor {} is not a member of workflow {} org {}",
                    actor_id,
                    workflow_id,
                    organization_id,
                )
                return QuotaCheckResult(
                    has_quota=False,
                    error_code="workflow_not_found",
                    error_message="Workflow not found",
                )

        # A DB read failure here is a "cannot verify" condition, not a
        # definitive "not found": let it fall through to the outer handler so
        # it fails closed. The None case below is a genuine missing row and keeps
        # its specific code.
        workflow_owner = await db_client.get_user_by_id(workflow.user_id)
        if not workflow_owner:
            return QuotaCheckResult(
                has_quota=False,
                error_code="user_not_found",
                error_message="User not found",
            )

        # The run executes its pinned definition's configuration, so the MPS
        # correlation must be minted for the service key in that snapshot.
        # workflow.workflow_configurations is a legacy column synced to the
        # draft on every save, which can carry a different service key than
        # the definition the run will actually use.
        workflow_configurations = workflow.workflow_configurations
        if workflow_run_id is not None:
            # As with the owner lookup, a DB read failure falls through to the
            # outer fail-closed handler; only a genuinely missing/mismatched run
            # returns the specific code below.
            workflow_run = await db_client.get_workflow_run(
                workflow_run_id, organization_id=organization_id
            )
            if workflow_run is None or workflow_run.workflow_id != workflow.id:
                logger.warning(
                    "Workflow start authorization denied: workflow run {} not found for workflow {} org {}",
                    workflow_run_id,
                    workflow_id,
                    organization_id,
                )
                return QuotaCheckResult(
                    has_quota=False,
                    error_code="workflow_run_not_found",
                    error_message="Workflow run not found",
                )
            if workflow_run.definition is not None:
                workflow_configurations = (
                    workflow_run.definition.workflow_configurations
                )

        user_config = await get_effective_ai_model_configuration_for_workflow(
            organization_id=organization_id,
            workflow_configurations=workflow_configurations,
        )

        if DEPLOYMENT_MODE == "talkar":
            run_mode = None
            if workflow_run_id is not None and "workflow_run" in locals() and workflow_run:
                run_mode = workflow_run.mode
            return await _authorize_talkar_workflow_run_start(
                organization_id,
                run_mode,
                workflow_run_id,
                getattr(workflow, "id", None),
                check_concurrency=check_concurrency,
            )

        if DEPLOYMENT_MODE != "oss":
            return await _authorize_hosted_workflow_run_start(
                workflow_owner=workflow_owner,
                organization_id=organization_id,
                workflow_id=workflow.id,
                workflow_run_id=workflow_run_id,
                user_config=user_config,
            )

        dograh_api_keys = _dograh_api_keys(user_config)
        if workflow_run_id is None or not uses_managed_model_services_v2(user_config):
            if dograh_api_keys:
                return await _authorize_oss_dograh_keys(
                    dograh_api_keys=dograh_api_keys,
                )
            return QuotaCheckResult(has_quota=True)

        correlation_service_key = get_dograh_service_api_key(user_config)
        if not correlation_service_key:
            _log_mps_system_failure(
                "invalid-service-key",
                "Managed-v2 workflow configuration has no Dograh service key",
                organization_id=organization_id,
                workflow_run_id=workflow_run_id,
            )
            return QuotaCheckResult(
                has_quota=False,
                error_code="invalid_service_key",
                error_message=(
                    "You have invalid keys in your model configuration. "
                    "Please validate the service keys."
                ),
            )

        keys_requiring_legacy_check = dograh_api_keys - {correlation_service_key}
        if keys_requiring_legacy_check:
            oss_result = await _authorize_oss_dograh_keys(
                dograh_api_keys=keys_requiring_legacy_check,
            )
            if not oss_result.has_quota:
                return oss_result

        return await _authorize_oss_managed_v2_run(
            workflow_id=workflow.id,
            workflow_run_id=workflow_run_id,
            service_key=correlation_service_key,
            user_config=user_config,
        )

    except Exception as e:
        log_failure(
            classify_exception(e, source=ErrorSource.PLATFORM),
            organization_id=organization_id,
            workflow_run_id=workflow_run_id,
            workflow_id=workflow_id,
        )
        # Only an httpx transport failure raised while calling MPS is allowed to
        # fail open, and those failures are handled at the MPS call sites above.
        # Database, configuration, response-validation, and programming errors
        # all reach this handler and fail closed.
        return QuotaCheckResult(
            has_quota=False,
            error_code="quota_check_failed",
            error_message="Could not verify Dograh credits. Please try again.",
        )



def http_status_for_quota_denial(error_code: str | None) -> int:
    """Return 503 for platform maintenance/outage vs 402 for customer billing denials."""
    if error_code in ("platform_safety_shutdown", "platform_safety_test", "billing_service_unavailable"):
        return 503
    return 402
