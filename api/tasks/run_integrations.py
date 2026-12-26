"""Execute integrations (QA analysis, webhooks) after workflow run completion."""

import random
from datetime import UTC, datetime
from typing import Any

from loguru import logger
from pipecat.utils.enums import EndTaskReason
from pipecat.utils.run_context import set_current_org_id, set_current_run_id
from pydantic import ValidationError

from api.constants import BACKEND_API_ENDPOINT, DEFAULT_WEBHOOK_DELIVERY_CONFIG
from api.db import db_client
from api.db.models import WorkflowRunModel
from api.enums import OrganizationConfigurationKey
from api.errors.failure import (
    DograhFailure,
    ErrorSource,
    ErrorType,
    classify_exception,
    log_failure,
)
from api.services.integrations import (
    IntegrationCompletionContext,
    has_completion_handlers,
    run_completion_handlers,
)
from api.services.pipecat.tracing_config import register_org_langfuse_credentials
from api.services.workflow.dto import (
    QANodeData,
    QARFNode,
    WebhookNodeData,
    WebhookRFNode,
)
from api.services.workflow.call_outcome import (
    apply_call_outcome_to_gathered_context,
    evaluate_call_outcome,
)
from api.services.workflow.post_call_intelligence import (
    extract_missing_terminal_node_variables,
    run_post_call_intelligence,
)
from api.services.workflow.qa import run_per_node_qa_analysis
from api.tasks.function_names import FunctionNames
from api.utils.recording_artifacts import get_recording_storage_key
from api.utils.template_renderer import render_template


def _should_skip_qa(
    qa_data: QANodeData,
    workflow_run: WorkflowRunModel,
) -> str | None:
    """Check whether QA analysis should be skipped for this call.

    Returns a reason string if the call should be skipped, or None if it should proceed.
    """
    usage_info = workflow_run.usage_info or {}
    call_duration = usage_info.get("call_duration_seconds")
    if call_duration is not None and call_duration < qa_data.qa_min_call_duration:
        return (
            f"call duration ({call_duration:.1f}s) below minimum "
            f"({qa_data.qa_min_call_duration}s)"
        )

    if not qa_data.qa_voicemail_calls:
        gathered_context = workflow_run.gathered_context or {}
        call_disposition = gathered_context.get("call_disposition", "")
        call_tags = gathered_context.get("call_tags") or []
        if (
            call_disposition in (EndTaskReason.VOICEMAIL_DETECTED.value, "voicemail")
            or "voicemail_detected" in call_tags
        ):
            return "voicemail call and QA voicemail calls is disabled"

    if qa_data.qa_sample_rate < 100:
        roll = random.randint(1, 100)
        if roll > qa_data.qa_sample_rate:
            return (
                f"excluded by sampling ({qa_data.qa_sample_rate}% sample rate, "
                f"rolled {roll})"
            )

    return None


async def _run_qa_nodes(
    qa_nodes: list[dict],
    workflow_run: WorkflowRunModel,
    workflow_run_id: int,
    workflow_definition: dict,
    definition_id: int | None,
) -> dict[str, Any]:
    """Run QA analysis for each enabled QA node and aggregate results.

    Returns:
        Dict keyed by node ID with QA analysis results.
    """
    results: dict[str, Any] = {}

    for node in qa_nodes:
        node_id = node.get("id", "unknown")
        try:
            qa_node = QARFNode.model_validate(node)
        except ValidationError as e:
            logger.warning(f"QA node #{node_id} failed validation, skipping: {e}")
            results[f"qa_{node_id}"] = {"error": "validation_failed"}
            continue

        qa_data = qa_node.data
        node_name = qa_data.name

        if not qa_data.qa_enabled:
            logger.debug(f"QA node '{node_name}' is disabled, skipping")
            continue

        skip_reason = _should_skip_qa(qa_data, workflow_run)
        if skip_reason:
            logger.info(f"Skipping QA node '{node_name}' (#{node_id}): {skip_reason}")
            results[f"qa_{node_id}"] = {"skipped": True, "reason": skip_reason}
            continue

        try:
            logger.info(f"Running QA analysis for node '{node_name}' (#{node_id})")
            result = await run_per_node_qa_analysis(
                qa_data,
                workflow_run,
                workflow_run_id,
                workflow_definition,
                definition_id,
            )
            results[f"qa_{node_id}"] = result
            # Log summary from node_results
            node_results = result.get("node_results", {})
            logger.info(
                f"QA analysis complete for '{node_name}': "
                f"{len(node_results)} nodes analyzed"
            )
        except Exception as e:
            logger.error(f"QA analysis failed for node '{node_name}': {e}")
            results[f"qa_{node_id}"] = {"error": str(e)}

    return results


async def _update_usage_info_with_qa_tokens(
    workflow_run_id: int,
    workflow_run: WorkflowRunModel,
    qa_results: dict[str, Any],
) -> None:
    """Add QA analysis LLM token usage to the workflow run's usage_info."""
    try:
        fresh_run, _ = await db_client.get_workflow_run_with_context(workflow_run_id)
        current_run = fresh_run or workflow_run
        usage_info = dict(current_run.usage_info or {})
        llm_usage = dict(usage_info.get("llm", {}))

        for _node_key, result in qa_results.items():
            token_usage = result.get("token_usage")
            model = result.get("model")
            if not token_usage or not model:
                continue

            key = f"QAAnalysis|||{model}"
            if key in llm_usage:
                # Aggregate if multiple QA nodes use the same model
                existing = dict(llm_usage[key])
                for field in (
                    "prompt_tokens",
                    "completion_tokens",
                    "total_tokens",
                    "cache_read_input_tokens",
                    "cache_creation_input_tokens",
                ):
                    existing[field] = (existing.get(field) or 0) + (
                        token_usage.get(field) or 0
                    )
                llm_usage[key] = existing
            else:
                llm_usage[key] = token_usage

        usage_info["llm"] = llm_usage
        await db_client.update_workflow_run(
            run_id=workflow_run_id, usage_info=usage_info
        )
        logger.info(f"Updated usage_info with QA token usage for run {workflow_run_id}")
    except Exception as e:
        logger.error(f"Failed to update usage_info with QA tokens: {e}")


async def _update_usage_info_with_pci_tokens(
    workflow_run_id: int,
    workflow_run: WorkflowRunModel,
    token_usage: dict[str, Any],
    model: str,
) -> None:
    """Add Post-Call Intelligence LLM token usage to the workflow run's usage_info."""
    try:
        fresh_run, _ = await db_client.get_workflow_run_with_context(workflow_run_id)
        current_run = fresh_run or workflow_run
        usage_info = dict(current_run.usage_info or {})
        llm_usage = dict(usage_info.get("llm", {}))

        key = f"PostCallIntelligence|||{model}"
        if key in llm_usage:
            existing = dict(llm_usage[key])
            for field in (
                "prompt_tokens",
                "completion_tokens",
                "total_tokens",
                "cache_read_input_tokens",
                "cache_creation_input_tokens",
            ):
                existing[field] = (existing.get(field) or 0) + (
                    token_usage.get(field) or 0
                )
            llm_usage[key] = existing
        else:
            llm_usage[key] = token_usage

        usage_info["llm"] = llm_usage
        await db_client.update_workflow_run(
            run_id=workflow_run_id, usage_info=usage_info
        )
        logger.info(f"Updated usage_info with PCI token usage for run {workflow_run_id}")
    except Exception as e:
        logger.error(f"Failed to update usage_info with PCI tokens: {e}")


async def run_integrations_post_workflow_run(_ctx, workflow_run_id: int):
    """
    Run integrations after a workflow run completes.

    This function:
    1. Gets the workflow run and its contexts
    2. Runs QA analysis nodes (if any)
    3. Stores QA results in annotations
    4. Executes webhook nodes with QA results available in render context
    """
    set_current_run_id(workflow_run_id)
    logger.info("Running integrations for workflow run")

    try:
        # Step 1: Get workflow run with full context
        workflow_run, organization_id = await db_client.get_workflow_run_with_context(
            workflow_run_id
        )

        if not workflow_run or not workflow_run.workflow:
            logger.warning("Workflow run or workflow not found")
            return

        if not organization_id:
            logger.warning("No organization found, skipping integrations")
            return

        # Set org context for tracing and register org-specific Langfuse credentials
        # FIXME: If an org removes langfuse credentials during an exisitng deployment
        # we should unregister an existing langfuse credentials for that org.
        set_current_org_id(organization_id)
        langfuse_config = await db_client.get_configuration_value(
            organization_id,
            OrganizationConfigurationKey.LANGFUSE_CREDENTIALS.value,
        )
        if langfuse_config:
            register_org_langfuse_credentials(
                org_id=organization_id,
                host=langfuse_config.get("host"),
                public_key=langfuse_config.get("public_key"),
                secret_key=langfuse_config.get("secret_key"),
            )

        # Step 2: Get workflow definition from the run's pinned version
        workflow_definition = workflow_run.definition.workflow_json
        definition_id = workflow_run.definition.id

        if not workflow_definition:
            logger.debug("No workflow definition, skipping integrations")
            return

        # Step 3: Extract integration nodes
        nodes = workflow_definition.get("nodes", [])
        qa_nodes = [n for n in nodes if n.get("type") == "qa"]
        webhook_nodes = [n for n in nodes if n.get("type") == "webhook"]
        has_registered_integrations = has_completion_handlers(workflow_definition)

        # Step 4: Generate a public access token for any run that needs post-call work.
        has_campaign = workflow_run.campaign_id is not None
        post_call_schema = None
        if workflow_run.definition and getattr(
            workflow_run.definition, "post_call_schema", None
        ):
            post_call_schema = workflow_run.definition.post_call_schema
        elif workflow_run.workflow and getattr(
            workflow_run.workflow, "post_call_schema", None
        ):
            post_call_schema = workflow_run.workflow.post_call_schema
        has_pci = bool(post_call_schema)

        # Step 3b: Universal Call Outcome evaluation (always runs before webhooks/early-return)
        combined_gc_updates: dict[str, Any] = {}
        existing_gc = dict(workflow_run.gathered_context or {})
        if existing_gc.get("post_call_status") not in ("completed", "skipped"):
            await db_client.update_workflow_run(
                workflow_run_id, gathered_context={"post_call_status": "processing"}
            )
        if not existing_gc.get("call_outcome"):
            try:
                outcome_result = await evaluate_call_outcome(
                    workflow_run, workflow_definition
                )
                outcome_tokens = outcome_result.pop("_token_usage", None)
                outcome_model = outcome_result.pop("_model", None)
                if outcome_tokens and outcome_model:
                    await _update_usage_info_with_pci_tokens(
                        workflow_run_id, workflow_run, outcome_tokens, outcome_model
                    )
                gc_updates = apply_call_outcome_to_gathered_context(
                    existing_gc, outcome_result
                )
                combined_gc_updates.update(gc_updates)
                workflow_run.gathered_context = {**existing_gc, **gc_updates}
                if gc_updates.get("mapped_call_disposition"):
                    try:
                        await db_client.add_call_disposition_code(
                            workflow_run.workflow_id, gc_updates["mapped_call_disposition"]
                        )
                    except Exception as disp_err:
                        logger.warning(
                            f"Could not register disposition code for workflow {workflow_run.workflow_id}: {disp_err}"
                        )
            except Exception as outcome_exc:
                logger.warning(
                    f"Non-fatal call outcome evaluation error for run {workflow_run_id}: {outcome_exc}"
                )

        # Step 3c: Safety fallback for terminal/last-visited node extraction_variables
        # if in-pipeline extraction raced with EndFrame or abrupt hangup.
        try:
            fallback_ext = await extract_missing_terminal_node_variables(
                workflow_run, workflow_definition
            )
            if fallback_ext and fallback_ext.get("extracted"):
                ext_tokens = fallback_ext.get("_token_usage")
                ext_model = fallback_ext.get("_model")
                if ext_tokens and ext_model:
                    await _update_usage_info_with_pci_tokens(
                        workflow_run_id, workflow_run, ext_tokens, ext_model
                    )
                cur_gc = dict(workflow_run.gathered_context or {})
                cur_ext_vars = (
                    dict(cur_gc.get("extracted_variables"))
                    if isinstance(cur_gc.get("extracted_variables"), dict)
                    else {}
                )
                node_gc_updates: dict[str, Any] = {}
                for k, v in fallback_ext["extracted"].items():
                    if k not in cur_gc:
                        node_gc_updates[k] = v
                    if k not in cur_ext_vars:
                        cur_ext_vars[k] = v
                node_gc_updates["extracted_variables"] = cur_ext_vars
                combined_gc_updates.update(node_gc_updates)
                workflow_run.gathered_context = {**cur_gc, **node_gc_updates}
                logger.info(
                    f"Post-call fallback extracted {len(fallback_ext['extracted'])} missing terminal node variables for run {workflow_run_id}"
                )
        except Exception as ext_exc:
            logger.warning(
                f"Non-fatal terminal node fallback extraction error for run {workflow_run_id}: {ext_exc}"
            )

        has_deferred_analysis = bool(qa_nodes or post_call_schema)
        if not has_deferred_analysis:
            combined_gc_updates["post_call_status"] = "completed"

        if combined_gc_updates:
            await db_client.update_workflow_run(
                workflow_run_id, gathered_context=combined_gc_updates
            )

        if (
            not webhook_nodes
            and not qa_nodes
            and not has_registered_integrations
            and not has_campaign
            and not has_pci
        ):
            logger.debug("No integration nodes, PCI, or campaign, skipping")
            return

        public_token = await db_client.ensure_public_access_token(workflow_run_id)

        # Step 5: Run QA analysis before webhooks
        if qa_nodes:
            logger.info(f"Found {len(qa_nodes)} QA nodes to execute")
            qa_results = await _run_qa_nodes(
                qa_nodes,
                workflow_run,
                workflow_run_id,
                workflow_definition,
                definition_id,
            )

            if qa_results:
                # Add QA token usage to workflow run's usage_info
                await _update_usage_info_with_qa_tokens(
                    workflow_run_id, workflow_run, qa_results
                )

                # Collect unique tags across all QA node results for top-level filtering
                all_tags: set[str] = set()
                for qa_key, qa_result in qa_results.items():
                    for node_result in qa_result.get("node_results", {}).values():
                        for tag in node_result.get("tags", []):
                            if isinstance(tag, str):
                                all_tags.add(tag)
                            elif isinstance(tag, dict) and "tag" in tag:
                                all_tags.add(tag["tag"])
                if all_tags:
                    qa_results["tags"] = sorted(all_tags)

                await db_client.update_workflow_run(
                    workflow_run_id, annotations=qa_results
                )

                # Re-fetch workflow_run to get updated annotations
                workflow_run, _ = await db_client.get_workflow_run_with_context(
                    workflow_run_id
                )

        # Step 5b: Run Post-Call Intelligence
        if post_call_schema:
            logger.info(f"Running PCI extraction for run {workflow_run_id}")
            extracted_data = await run_post_call_intelligence(
                workflow_run, post_call_schema
            )
            if extracted_data and "_error" not in extracted_data:
                token_usage = extracted_data.pop("_token_usage", None)
                pci_model = extracted_data.pop("_model", None)
                if token_usage and pci_model:
                    await _update_usage_info_with_pci_tokens(
                        workflow_run_id, workflow_run, token_usage, pci_model
                    )
                await db_client.update_workflow_run(
                    workflow_run_id, extracted_data=extracted_data
                )
                workflow_run, _ = await db_client.get_workflow_run_with_context(
                    workflow_run_id
                )

        # Mark post-call AI analysis (outcome + QA + PCI extraction) as completed
        if has_deferred_analysis:
            await db_client.update_workflow_run(
                workflow_run_id, gathered_context={"post_call_status": "completed"}
            )

        # Step 6: Run registered third-party integrations after uploads are complete
        integration_results = await run_completion_handlers(
            context=IntegrationCompletionContext(
                workflow_run_id=workflow_run_id,
                workflow_run=workflow_run,
                workflow_definition=workflow_definition,
                definition_id=definition_id,
                organization_id=organization_id,
                public_token=public_token,
            )
        )

        if integration_results:
            await db_client.update_workflow_run(
                workflow_run_id, annotations=integration_results
            )
            workflow_run, _ = await db_client.get_workflow_run_with_context(
                workflow_run_id
            )

        # Step 7: Execute webhooks
        if not webhook_nodes:
            logger.debug("No webhook nodes in workflow")
            return

        logger.info(f"Found {len(webhook_nodes)} webhook nodes to execute")

        # Step 8: Build render context (includes annotations from QA and integrations)
        render_context = _build_render_context(workflow_run, public_token)

        # Step 9: Execute each webhook node
        for node in webhook_nodes:
            node_id = node.get("id", "unknown")
            try:
                webhook_node = WebhookRFNode.model_validate(node)
            except ValidationError as e:
                log_failure(
                    DograhFailure(
                        source=ErrorSource.WEBHOOK,
                        type=ErrorType.CONFIG_ERROR,
                        code="webhook-invalid-config",
                        internal_message=f"Webhook node #{node_id} failed validation: {e}",
                        external_message="Check the webhook node configuration.",
                        provider="webhook",
                        error_owner="user",
                        retryable=False,
                    ),
                    organization_id=organization_id,
                    workflow_run_id=workflow_run_id,
                    node_id=str(node_id),
                )
                continue

            webhook_data = webhook_node.data
            try:
                await _enqueue_webhook_delivery(
                    webhook_data=webhook_data,
                    render_context=render_context,
                    organization_id=organization_id,
                    workflow_run_id=workflow_run_id,
                    webhook_node_id=str(node_id),
                )
            except Exception as e:
                log_failure(
                    classify_exception(
                        e,
                        source=ErrorSource.WEBHOOK,
                        provider="webhook",
                        error_owner="user",
                    ),
                    organization_id=organization_id,
                    workflow_run_id=workflow_run_id,
                    node_id=str(node_id),
                )

    except Exception as e:
        try:
            await db_client.update_workflow_run(
                workflow_run_id, gathered_context={"post_call_status": "failed"}
            )
        except Exception:
            pass
        log_failure(
            classify_exception(e, source=ErrorSource.INTEGRATION),
            workflow_run_id=workflow_run_id,
        )
        raise


def _build_render_context(
    workflow_run: WorkflowRunModel, public_token: str | None = None
) -> dict[str, Any]:
    """Build the context dict for template rendering.

    Args:
        workflow_run: The workflow run model
        public_token: Optional public access token for download URLs

    Returns:
        Dict containing all fields available for template rendering
    """
    extra = workflow_run.extra or {}
    user_recording_key = get_recording_storage_key(extra, "user")
    bot_recording_key = get_recording_storage_key(extra, "bot")

    context = {
        # Top-level fields
        "workflow_run_id": workflow_run.id,
        "workflow_run_name": workflow_run.name,
        "workflow_id": workflow_run.workflow_id,
        "workflow_name": workflow_run.workflow.name if workflow_run.workflow else None,
        "campaign_id": workflow_run.campaign_id,
        "call_time": (workflow_run.created_at or datetime.now(UTC)).isoformat(),
        # Nested contexts
        "initial_context": workflow_run.initial_context or {},
        "gathered_context": workflow_run.gathered_context or {},
        "cost_info": workflow_run.usage_info or {},
        # Annotations (includes QA results)
        "annotations": workflow_run.annotations or {},
        "extracted_data": workflow_run.extracted_data or {},
        "extra": extra,
    }

    # Add public download URLs if token is available
    if public_token:
        base_url = (
            f"{BACKEND_API_ENDPOINT}/api/v1/public/download/workflow/{public_token}"
        )
        context["recording_url"] = (
            f"{base_url}/recording" if workflow_run.recording_url else None
        )
        context["transcript_url"] = (
            f"{base_url}/transcript" if workflow_run.transcript_url else None
        )
        context["user_recording_url"] = (
            f"{base_url}/user_recording" if user_recording_key else None
        )
        context["bot_recording_url"] = (
            f"{base_url}/bot_recording" if bot_recording_key else None
        )
    else:
        context["recording_url"] = workflow_run.recording_url
        context["transcript_url"] = workflow_run.transcript_url
        context["user_recording_url"] = user_recording_key
        context["bot_recording_url"] = bot_recording_key

    return context


def _build_webhook_payload(
    webhook_data: WebhookNodeData, render_context: dict[str, Any]
) -> Any:
    """Render the webhook payload once, so retries are deterministic.

    Always surfaces the call disposition on the outgoing payload, even when the
    template author didn't reference it. Fill only if absent so a template that
    sets it explicitly keeps its own value.
    """
    payload = render_template(webhook_data.payload_template or {}, render_context)

    if isinstance(payload, dict):
        gathered_context = render_context.get("gathered_context") or {}
        payload.setdefault(
            "call_disposition", gathered_context.get("call_disposition", "")
        )

    return payload


# Substrings that mark a header as likely carrying a secret. Matched against the
# normalized key so variants are caught too (e.g. ``X-Custom-Auth-Token``,
# ``My-Api-Key``), not just exact names. Their values are NOT persisted on the
# delivery row (which would store them in plaintext); secrets belong in the
# credential store, re-resolved at send time. Bare "key" is intentionally absent
# to avoid dropping benign headers like ``X-Idempotency-Key``.
_SECRET_HEADER_MARKERS = (
    "authorization",
    "auth",
    "token",
    "secret",
    "password",
    "passwd",
    "cookie",
    "credential",
    "api-key",
    "apikey",
    "api_key",
    "access-key",
)


def _looks_like_secret_header(key: str) -> bool:
    normalized = key.strip().lower()
    return any(marker in normalized for marker in _SECRET_HEADER_MARKERS)


def _safe_custom_headers(
    webhook_data: WebhookNodeData, webhook_name: str
) -> list[dict]:
    """Custom headers to persist, with secret-looking ones dropped.

    Persisting arbitrary header values would store credentials (Authorization,
    X-API-Key, ...) in plaintext on the delivery row. Drop those and tell the
    operator to use a credential instead.
    """
    safe = []
    for h in webhook_data.custom_headers or []:
        if not (h.key and h.value):
            continue
        if _looks_like_secret_header(h.key):
            logger.warning(
                f"Webhook '{webhook_name}' custom header '{h.key}' looks like a "
                f"secret; it will not be stored or sent. Use a credential instead."
            )
            continue
        safe.append({"key": h.key, "value": h.value})
    return safe


async def _enqueue_webhook_delivery(
    webhook_data: WebhookNodeData,
    render_context: dict[str, Any],
    organization_id: int,
    workflow_run_id: int,
    webhook_node_id: str,
) -> None:
    """Persist a durable delivery record and enqueue its first send attempt.

    The actual HTTP request is performed by the ``deliver_webhook`` task, which
    retries transient failures with backoff and dead-letters exhausted/permanent
    ones. This replaces the previous one-shot, best-effort inline POST that lost
    the webhook entirely on a single network error.

    Idempotent on ``(workflow_run_id, webhook_node_id)``: a retried run reuses the
    existing delivery row and does not enqueue a second send.
    """
    webhook_name = webhook_data.name

    if not webhook_data.enabled:
        logger.debug(f"Webhook '{webhook_name}' is disabled, skipping")
        return

    url = webhook_data.endpoint_url
    if not url:
        logger.warning(f"Webhook '{webhook_name}' has no endpoint URL")
        return

    payload = _build_webhook_payload(webhook_data, render_context)

    # Persist non-secret request definition. The credential is stored by reference
    # (uuid) and re-resolved at send time so secrets never land in this row.
    custom_headers = _safe_custom_headers(webhook_data, webhook_name)
    method = (webhook_data.http_method or "POST").upper()

    delivery, created = await db_client.create_webhook_delivery(
        workflow_run_id=workflow_run_id,
        organization_id=organization_id,
        endpoint_url=url,
        payload=payload,
        max_attempts=DEFAULT_WEBHOOK_DELIVERY_CONFIG["max_attempts"],
        http_method=method,
        webhook_name=webhook_name,
        custom_headers=custom_headers or None,
        credential_uuid=webhook_data.credential_uuid,
        webhook_node_id=webhook_node_id,
    )

    if not created:
        logger.info(
            f"Webhook '{webhook_name}' delivery already exists for run "
            f"{workflow_run_id} node {webhook_node_id}; not re-enqueuing"
        )
        return

    # Lazy import avoids a circular import (arq imports this module at load time).
    from api.tasks.arq import enqueue_job

    await enqueue_job(
        FunctionNames.DELIVER_WEBHOOK,
        delivery.id,
        _job_id=f"webhook-delivery-{delivery.id}-0",
    )
    logger.info(
        f"Enqueued webhook '{webhook_name}' delivery {delivery.delivery_uuid} "
        f"for run {workflow_run_id}"
    )
