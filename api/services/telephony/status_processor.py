"""Provider-agnostic call status processing.

Extracted from ``api/routes/telephony.py`` so that per-provider route
modules can import the processor and normalized request type without
introducing a circular import on the routes module.
"""

import time
from datetime import UTC, datetime, timedelta

from api.db import db_client
from api.enums import TelephonyCallStatus, WorkflowRunState
from api.services.call_concurrency import call_concurrency
from api.services.campaign.campaign_call_dispatcher import campaign_call_dispatcher
from api.services.campaign.campaign_event_publisher import (
    get_campaign_event_publisher,
)
from api.services.campaign.circuit_breaker import circuit_breaker
from api.tasks.arq import enqueue_job
from api.tasks.function_names import FunctionNames
from loguru import logger
from pydantic import BaseModel

TERMINAL_NOT_CONNECTED_STATUSES = frozenset(
    {
        TelephonyCallStatus.FAILED,
        TelephonyCallStatus.BUSY,
        TelephonyCallStatus.NO_ANSWER,
        TelephonyCallStatus.CANCELED,
        TelephonyCallStatus.ERROR,
    }
)
IN_FLIGHT_STATUSES = frozenset(
    {
        TelephonyCallStatus.INITIATED,
        TelephonyCallStatus.RINGING,
        TelephonyCallStatus.IN_PROGRESS,
        TelephonyCallStatus.ANSWERED,
    }
)
RETRYABLE_NOT_CONNECTED_STATUSES = frozenset(
    {TelephonyCallStatus.BUSY, TelephonyCallStatus.NO_ANSWER}
)
FAILURE_NOT_CONNECTED_STATUSES = frozenset(
    {TelephonyCallStatus.ERROR, TelephonyCallStatus.FAILED}
)


def _status_value(value: object) -> str:
    status = TelephonyCallStatus.from_raw(value)
    if status is not None:
        return status.value

    return str(value or "").lower()


def _duration_seconds(duration: str | None) -> int | float:
    if duration in (None, ""):
        return 0

    try:
        parsed = float(duration)
    except (TypeError, ValueError):
        return 0

    return int(parsed) if parsed.is_integer() else parsed


def _append_unique_tags(existing_tags: object, new_tags: list[str]) -> list[str]:
    tags = existing_tags if isinstance(existing_tags, list) else []
    merged = list(tags)
    for tag in new_tags:
        if tag not in merged:
            merged.append(tag)
    return merged


async def _enqueue_integrations_for_unconnected_run(
    workflow_run_id: int,
    status: str,
) -> None:
    """Fire post-call integrations and workflow completion (including Talkar
    wallet deduction / zero-duration CallLog recording) when a call ends before
    the Pipecat pipeline ever starts.
    """
    await enqueue_job(FunctionNames.PROCESS_WORKFLOW_COMPLETION, workflow_run_id)
    logger.info(
        f"[run {workflow_run_id}] Enqueued post-call workflow completion after terminal "
        f"telephony status: {status}"
    )


class StatusCallbackRequest(BaseModel):
    """Normalized status callback shape used across all telephony providers.

    Provider-specific route handlers map raw webhook payloads into this shape,
    then hand it off to :func:`_process_status_update`.
    """

    call_id: str
    status: TelephonyCallStatus | str
    from_number: str | None = None
    to_number: str | None = None
    direction: str | None = None
    duration: str | None = None

    extra: dict = {}


async def _process_status_update(workflow_run_id: int, status: StatusCallbackRequest):
    """Process status updates from telephony providers.

    Idempotent: handles repeated callbacks (e.g. from both webhook and CDR).
    """
    normalized_status = TelephonyCallStatus.from_raw(status.status)
    status_value = _status_value(status.status)
    workflow_run = await db_client.get_workflow_run_by_id(workflow_run_id)
    if not workflow_run:
        logger.warning(
            f"[run {workflow_run_id}] Workflow run not found in status update"
        )
        return

    telephony_callback_logs = workflow_run.logs.get("telephony_status_callbacks", [])
    telephony_callback_log = {
        "status": status_value,
        "timestamp": datetime.now(UTC).isoformat(),
        "call_id": status.call_id,
        "duration": status.duration,
        **status.extra,
    }
    telephony_callback_logs.append(telephony_callback_log)

    await db_client.update_workflow_run(
        run_id=workflow_run_id,
        logs={"telephony_status_callbacks": telephony_callback_logs},
    )

    already_finalized = bool(
        workflow_run.is_completed
        or workflow_run.state == WorkflowRunState.COMPLETED.value
    )

    if normalized_status == TelephonyCallStatus.COMPLETED:
        logger.info(
            f"[run {workflow_run_id}] Call completed with duration: {status.duration}s"
        )

        await campaign_call_dispatcher.release_call_slot(workflow_run_id)
        await call_concurrency.unregister_active_call(workflow_run_id)

        if not already_finalized and workflow_run.campaign_id:
            existing_ctx = workflow_run.gathered_context or {}
            existing_tags = existing_ctx.get("call_tags", [])
            is_preexisting_loopback = (
                "carrier_loopback" in existing_tags
                or existing_ctx.get("mapped_call_disposition") == "carrier_loopback"
                or existing_ctx.get("call_disposition") == "carrier_loopback"
            )
            if not is_preexisting_loopback:
                await circuit_breaker.record_and_evaluate(
                    workflow_run.campaign_id, is_failure=False
                )

        latest_run = workflow_run
        if not already_finalized:
            updated_run = await db_client.update_workflow_run(
                run_id=workflow_run_id,
                is_completed=True,
                state=WorkflowRunState.COMPLETED.value,
            )
            if isinstance(getattr(updated_run, "gathered_context", None), dict):
                latest_run = updated_run

        if latest_run.campaign_id is not None:
            latest_context = latest_run.gathered_context or {}
            call_tags = latest_context.get("call_tags", [])
            answered_by = (
                latest_context.get("answered_by")
                or (status.extra or {}).get("AnsweredBy")
                or (status.extra or {}).get("answered_by")
                or ""
            )
            is_voicemail = (
                "voicemail_detected" in call_tags
                or str(answered_by).startswith("machine_")
                or answered_by == "fax"
            )
            is_carrier_loopback = (
                "carrier_loopback" in call_tags
                or latest_context.get("mapped_call_disposition") == "carrier_loopback"
                or latest_context.get("call_disposition") == "carrier_loopback"
            )

            if is_carrier_loopback:
                publisher = await get_campaign_event_publisher()
                await publisher.publish_retry_needed(
                    workflow_run_id=workflow_run_id,
                    reason="carrier_loopback",
                    campaign_id=latest_run.campaign_id,
                    queued_run_id=latest_run.queued_run_id,
                )
            elif is_voicemail and not latest_context.get("voicemail_message_left"):
                publisher = await get_campaign_event_publisher()
                await publisher.publish_retry_needed(
                    workflow_run_id=workflow_run_id,
                    reason="voicemail",
                    campaign_id=latest_run.campaign_id,
                    queued_run_id=latest_run.queued_run_id,
                )

    elif normalized_status in TERMINAL_NOT_CONNECTED_STATUSES:
        logger.warning(
            f"[run {workflow_run_id}] Call failed with status: {normalized_status.value}"
        )

        await campaign_call_dispatcher.release_call_slot(workflow_run_id)
        await call_concurrency.unregister_active_call(workflow_run_id)

        if not already_finalized:
            if workflow_run.campaign_id:
                is_failure = normalized_status in FAILURE_NOT_CONNECTED_STATUSES
                await circuit_breaker.record_and_evaluate(
                    workflow_run.campaign_id,
                    is_failure=is_failure,
                    workflow_run_id=workflow_run_id if is_failure else None,
                    reason=normalized_status.value if is_failure else None,
                )
                if is_failure:
                    target_phone = (
                        (workflow_run.initial_context or {}).get("phone_number")
                        or (workflow_run.initial_context or {}).get("called_number")
                        or "Unknown"
                    )
                    if workflow_run.queued_run_id:
                        try:
                            await db_client.update_queued_run(
                                queued_run_id=workflow_run.queued_run_id,
                                state="failed",
                            )
                        except Exception as q_err:
                            logger.warning(
                                f"Failed to mark queued_run {workflow_run.queued_run_id} as failed: {q_err}"
                            )
                    try:
                        await db_client.increment_campaign_failed_rows(workflow_run.campaign_id)
                    except Exception as inc_err:
                        logger.warning(
                            f"Failed to increment campaign failed rows: {inc_err}"
                        )
                    logger.info(
                        f"Carrier reported terminal failure [{normalized_status.value}] for run {workflow_run_id} to {target_phone}"
                    )

            if normalized_status in RETRYABLE_NOT_CONNECTED_STATUSES:
                if workflow_run.campaign_id is not None:
                    publisher = await get_campaign_event_publisher()
                    await publisher.publish_retry_needed(
                        workflow_run_id=workflow_run_id,
                        reason=normalized_status.value.replace("-", "_"),
                        campaign_id=workflow_run.campaign_id,
                        queued_run_id=workflow_run.queued_run_id,
                    )

        call_tags = (
            workflow_run.gathered_context.get("call_tags", [])
            if workflow_run.gathered_context
            else []
        )
        call_tags = _append_unique_tags(
            call_tags,
            ["not_connected", f"telephony_{normalized_status.value}"],
        )

        term_reason = (
            "no_answer"
            if normalized_status.value == "no-answer"
            else ("network_error" if normalized_status.value == "failed" else normalized_status.value)
        )
        gathered_context = {
            "call_tags": call_tags,
            "call_disposition": normalized_status.value,
            "mapped_call_disposition": normalized_status.value,
            "termination_reason": term_reason,
        }
        if status.call_id:
            gathered_context["call_id"] = status.call_id

        should_run_post_call_integrations = (
            workflow_run.state == WorkflowRunState.INITIALIZED.value
            and not workflow_run.is_completed
        )

        update_kwargs = {
            "run_id": workflow_run_id,
            "is_completed": True,
            "state": WorkflowRunState.COMPLETED.value,
            "gathered_context": gathered_context,
        }
        if should_run_post_call_integrations:
            update_kwargs["usage_info"] = {
                "call_duration_seconds": _duration_seconds(status.duration)
            }

        await db_client.update_workflow_run(**update_kwargs)

        if should_run_post_call_integrations:
            await _enqueue_integrations_for_unconnected_run(
                workflow_run_id, normalized_status.value
            )
    elif normalized_status in IN_FLIGHT_STATUSES:
        if not already_finalized:
            existing_phase = (workflow_run.gathered_context or {}).get("call_phase")
            if normalized_status == TelephonyCallStatus.ANSWERED:
                if existing_phase != "on_call":
                    await db_client.update_workflow_run(
                        run_id=workflow_run_id,
                        gathered_context={"call_phase": "on_call"},
                    )
            elif (
                normalized_status == TelephonyCallStatus.RINGING
                and existing_phase not in ("ringing", "on_call")
            ):
                await db_client.update_workflow_run(
                    run_id=workflow_run_id,
                    gathered_context={"call_phase": "ringing"},
                )
    else:
        logger.warning(
            f"[run {workflow_run_id}] Unexpected status update: {status.status}"
        )
