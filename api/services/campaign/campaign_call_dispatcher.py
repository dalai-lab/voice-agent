import asyncio
import random
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from api.db import db_client
from api.db.models import QueuedRunModel, WorkflowRunModel
from api.enums import WorkflowRunState
from api.services.call_concurrency import (
    CallConcurrencyLimitError,
    CallConcurrencySlot,
    call_concurrency,
)
from api.services.call_concurrency.rate_limiter import rate_limiter
from api.services.campaign.circuit_breaker import circuit_breaker
from api.services.campaign.errors import (
    CampaignQuotaExceededError,
    CampaignRateLimitTimeoutError,
    ConcurrentSlotAcquisitionError,
    PhoneNumberPoolExhaustedError,
)
from api.services.campaign.schedule import is_within_campaign_schedule
from api.services.quota_service import authorize_workflow_run_start
from api.services.workflow.initial_context import merge_external_initial_context
from api.services.workflow.run_creation import prepare_workflow_run_inputs
from api.utils.common import get_backend_endpoints
from loguru import logger

if TYPE_CHECKING:
    # Type-only — importing api.services.telephony eagerly triggers the
    # provider package init, which can pull in this module via the routes
    # chain and create a circular import. Runtime calls below lazy-import the
    # factory helpers inside methods instead.
    from api.services.telephony.base import TelephonyProvider


class CampaignCallDispatcher:
    """Manages rate-limited and concurrent-limited call dispatching"""

    async def get_provider_for_campaign(self, campaign) -> "TelephonyProvider":
        """Get the telephony provider pinned to this campaign's config. Falls back
        to the org's default config for legacy campaigns whose
        ``telephony_configuration_id`` was never backfilled."""
        from api.services.telephony.factory import (
            get_default_telephony_provider,
            get_telephony_provider_by_id,
        )

        if campaign.telephony_configuration_id:
            return await get_telephony_provider_by_id(
                campaign.telephony_configuration_id, campaign.organization_id
            )
        logger.warning(
            f"Campaign {campaign.id} has no telephony_configuration_id; "
            f"falling back to org default for {campaign.organization_id}"
        )
        return await get_default_telephony_provider(campaign.organization_id)

    async def get_org_concurrent_limit(self, organization_id: int) -> int:
        """Get the concurrent call limit for an organization."""
        return await call_concurrency.get_effective_org_concurrent_limit(organization_id)

    async def process_batch(self, campaign_id: int, batch_size: int = 10) -> int:
        """
        Processes a batch of queued runs with priority for scheduled retries.
        Thread-safe: uses SELECT FOR UPDATE SKIP LOCKED to prevent concurrent processing.
        Returns: number of processed runs
        """
        # Get campaign details
        campaign = await db_client.get_campaign_by_id(campaign_id)
        if not campaign:
            raise ValueError(f"Campaign {campaign_id} not found")

        # Check if campaign is in running state
        if campaign.state != "running":
            logger.info(
                f"Campaign {campaign_id} is not in running state: {campaign.state}"
            )
            return 0

        # Fast pre-check: if the org is definitely at its concurrency limit,
        # skip claiming queued runs entirely.  This avoids the expensive
        # claim → wait-30s → unclaim cycle when all slots are genuinely occupied.
        # The check is stale-aware (evicts expired heartbeat entries atomically)
        # so it won't block on phantom stuck slots.
        #
        # • False  → org is full; raise immediately so task-level retry handles it
        # • None   → Redis is unreachable; fall through — acquire_org_slot will
        #            grant a synthetic slot so the campaign keeps running
        # • True   → slots available; proceed normally
        campaign_max_concurrency = None
        if campaign.orchestrator_metadata:
            campaign_max_concurrency = campaign.orchestrator_metadata.get(
                "max_concurrency"
            )
        scope_key = (
            f"campaign:{campaign.id}"
            if campaign_max_concurrency is not None
            else None
        )

        slots_available = await call_concurrency.check_slots_available(
            campaign.organization_id,
            scope_key=scope_key,
            scope_max_concurrent=campaign_max_concurrency,
        )
        if slots_available is False:
            effective_limit = campaign_max_concurrency
            if effective_limit is None:
                effective_limit = await call_concurrency.get_effective_org_concurrent_limit(
                    campaign.organization_id
                )
            logger.warning(
                f"Campaign {campaign_id} (org {campaign.organization_id}): "
                f"concurrent slots occupied (limit: {effective_limit}) — skipping claim."
            )
            raise ConcurrentSlotAcquisitionError(
                organization_id=campaign.organization_id,
                campaign_id=campaign_id,
                wait_time=0.0,
                max_concurrent=effective_limit,
            )
        elif slots_available is None:
            logger.warning(
                f"Campaign {campaign_id}: Redis unavailable for slot pre-check; "
                "proceeding — acquire_org_slot will fail open if Redis stays down."
            )

        # Atomically claim queued runs for processing (thread-safe)
        # This uses SELECT FOR UPDATE SKIP LOCKED to prevent race conditions
        queued_runs = await db_client.claim_queued_runs_for_processing(
            campaign_id=campaign_id,
            scheduled_before=datetime.now(UTC),
            limit=batch_size,
        )

        if not queued_runs:
            logger.info(f"No more queued runs for campaign {campaign_id}")
            return 0

        # Initialize from_number pool for this campaign's telephony config.
        try:
            provider = await self.get_provider_for_campaign(campaign)
            if provider.from_numbers:
                await rate_limiter.initialize_from_number_pool(
                    campaign.organization_id,
                    provider.from_numbers,
                    telephony_configuration_id=campaign.telephony_configuration_id,
                )
        except Exception as e:
            logger.warning(f"Failed to initialize from_number pool: {e}")

        processed_count = 0
        processed_run_ids: set[int] = set()
        for i, queued_run in enumerate(queued_runs):
            # Campaign state check: if campaign state was paused or stopped,
            # return remaining claims immediately instead of continuing to dial.
            # Checked for all leads (i >= 0) to avoid dialing lead 0 on paused campaigns.
            current_campaign = await db_client.get_campaign_by_id(campaign_id)
            if not current_campaign or current_campaign.state != "running":
                state_str = current_campaign.state if current_campaign else "deleted"
                logger.info(
                    f"Campaign {campaign_id} transitioned to state '{state_str}' (checked at lead {i}); "
                    f"returning remaining {len(queued_runs) - i} claimed runs back to queued"
                )
                await self._return_unprocessed_claims(
                    queued_runs, processed_run_ids, reason="campaign_stopped_mid_batch"
                )
                break

            if not is_within_campaign_schedule(current_campaign):
                logger.info(
                    f"Campaign {campaign_id} outside scheduled calling window (checked at lead {i}); "
                    f"returning remaining {len(queued_runs) - i} claimed runs back to queued"
                )
                await self._return_unprocessed_claims(
                    queued_runs, processed_run_ids, reason="outside_schedule_window"
                )
                break

            try:
                # Apply rate limiting, i.e lets not initiate more than rate_limit_per_second
                # calls per second. It is different than concurrency limit.
                await self.apply_rate_limit(
                    campaign.organization_id,
                    campaign.rate_limit_per_second,
                    campaign_id=campaign_id,
                )

                # Acquire concurrent slot - waits until a slot is available
                concurrency_slot = await self.acquire_concurrent_slot(
                    campaign.organization_id, campaign
                )

                # Dispatch the call
                workflow_run = await self.dispatch_call(
                    queued_run, campaign, concurrency_slot
                )

                if not workflow_run:
                    logger.warning(
                        f"Failed to dispatch workflow run for queued_run {queued_run.id}; reverting to queued"
                    )
                    if concurrency_slot is not None:
                        try:
                            await call_concurrency.release_slot(concurrency_slot)
                        except Exception as slot_err:
                            logger.debug(
                                f"Error releasing concurrency slot on None workflow_run: {slot_err}"
                            )
                    await db_client.update_queued_run(
                        queued_run_id=queued_run.id,
                        state="queued",
                        processed_at=None,
                    )
                    processed_run_ids.add(queued_run.id)
                    continue

                # Update queued run as processed
                await db_client.update_queued_run(
                    queued_run_id=queued_run.id,
                    state="processed",
                    workflow_run_id=workflow_run.id,
                    processed_at=datetime.now(UTC),
                )

                processed_count += 1
                processed_run_ids.add(queued_run.id)

                # Update campaign processed count atomically (only for initial lead attempts, not retries)
                if queued_run.retry_count == 0:
                    await db_client.increment_campaign_processed_rows(campaign_id)

            except asyncio.CancelledError:
                logger.warning(
                    f"Campaign {campaign_id} batch cancelled; returning claimed "
                    "queued runs that were not dispatched"
                )
                await self._return_unprocessed_claims(
                    queued_runs, processed_run_ids, reason="task_cancelled"
                )
                raise

            except (CampaignRateLimitTimeoutError, TimeoutError) as e:
                logger.warning(
                    f"Rate limit timeout for campaign {campaign_id}; "
                    "returning claimed queued runs that were not dispatched: "
                    f"{e}"
                )
                await self._return_unprocessed_claims(
                    queued_runs,
                    processed_run_ids,
                    reason="rate_limit_timeout",
                )
                if isinstance(e, CampaignRateLimitTimeoutError):
                    raise
                raise CampaignRateLimitTimeoutError(
                    organization_id=campaign.organization_id,
                    campaign_id=campaign_id,
                    wait_time=getattr(e, "wait_time", 10.0),
                )

            except PhoneNumberPoolExhaustedError as e:
                logger.warning(
                    f"Phone number pool exhausted for campaign {campaign_id}; "
                    "returning claimed queued runs that were not dispatched: "
                    f"{e}"
                )
                await self._return_unprocessed_claims(
                    queued_runs,
                    processed_run_ids,
                    reason="phone_number_pool_exhausted",
                )
                # Re-raise to propagate to process_campaign_batch
                raise

            except ConcurrentSlotAcquisitionError as e:
                logger.warning(
                    f"Concurrent slot acquisition failed for campaign {campaign_id}; "
                    "returning claimed queued runs that were not dispatched: "
                    f"{e}"
                )
                await self._return_unprocessed_claims(
                    queued_runs,
                    processed_run_ids,
                    reason="concurrent_slot_acquisition_failed",
                )
                # Re-raise to propagate to process_campaign_batch
                raise

            except CampaignQuotaExceededError as e:
                logger.warning(
                    f"Quota check failed for campaign {campaign_id}; "
                    "returning claimed queued runs that were not dispatched: "
                    f"{e}"
                )
                await self._return_unprocessed_claims(
                    queued_runs,
                    processed_run_ids,
                    reason="quota_exceeded",
                )
                # Re-raise to propagate to process_campaign_batch
                raise

            except Exception as e:
                logger.warning(f"Error processing queued run {queued_run.id}: {e}")

                retry_config = campaign.retry_config or {}
                retry_enabled = (
                    retry_config.get("enabled", True)
                    if isinstance(retry_config, dict)
                    else getattr(retry_config, "enabled", True)
                )
                max_retries = (
                    retry_config.get("max_retries", 1)
                    if isinstance(retry_config, dict)
                    else getattr(retry_config, "max_retries", 1)
                )

                phone_num = (
                    queued_run.context_variables.get("phone_number", "Unknown")
                    if queued_run.context_variables
                    else "Unknown"
                )

                if retry_enabled and queued_run.retry_count < max_retries:
                    try:
                        await db_client.update_queued_run(
                            queued_run_id=queued_run.id,
                            state="failed",
                            processed_at=datetime.now(UTC),
                        )
                        # Publish retry event or schedule directly
                        try:
                            from api.services.campaign.campaign_event_publisher import (
                                get_campaign_event_publisher,
                            )

                            publisher = await get_campaign_event_publisher()
                            await publisher.publish_retry_needed(
                                workflow_run_id=0,
                                reason="call_initiation_failed",
                                campaign_id=campaign_id,
                                queued_run_id=queued_run.id,
                            )
                            logger.info(
                                f"campaign_id: {campaign_id} - Published retry event for failed initialization of queued run {queued_run.id} (attempt {queued_run.retry_count + 1}/{max_retries})"
                            )
                        except Exception as pub_err:
                            logger.warning(
                                f"campaign_id: {campaign_id} - Failed to publish retry event, creating scheduled retry directly: {pub_err}"
                            )
                            delay_seconds = (
                                retry_config.get("retry_delay_seconds", 120)
                                if isinstance(retry_config, dict)
                                else getattr(retry_config, "retry_delay_seconds", 120)
                            )
                            jitter = random.uniform(0.8, 1.2)
                            effective_delay = max(1, int(delay_seconds * jitter))
                            retry_source_uuid = f"{queued_run.source_uuid}_retry_{queued_run.retry_count + 1}"
                            await db_client.create_queued_run(
                                campaign_id=campaign_id,
                                source_uuid=retry_source_uuid,
                                context_variables=queued_run.context_variables,
                                state="queued",
                                retry_count=queued_run.retry_count + 1,
                                parent_queued_run_id=queued_run.id,
                                scheduled_for=datetime.now(UTC) + timedelta(seconds=effective_delay),
                                retry_reason="call_initiation_failed",
                            )

                    except Exception as retry_err:
                        logger.error(
                            f"Failed to schedule retry for queued run {queued_run.id}: {retry_err}"
                        )
                else:
                    # Final terminal failure (retries exhausted or disabled)
                    try:
                        await db_client.update_queued_run(
                            queued_run_id=queued_run.id,
                            state="failed",
                            processed_at=datetime.now(UTC),
                        )
                        try:
                            await db_client.increment_campaign_failed_rows(campaign_id)
                        except Exception as inc_err:
                            logger.warning(
                                f"campaign_id: {campaign_id} - Failed to atomically increment failed rows: {inc_err}"
                            )
                        logger.info(
                            f"Marked queued run {queued_run.id} as permanently failed (retries exhausted/disabled) due to error: {e}"
                        )
                    except Exception as update_error:
                        logger.error(
                            f"Failed to mark queued run {queued_run.id} as failed: {update_error}"
                        )

        return processed_count

    async def _return_unprocessed_claims(
        self,
        queued_runs: list[QueuedRunModel],
        processed_run_ids: set[int],
        *,
        reason: str,
    ) -> None:
        queued_run_ids = [
            queued_run.id
            for queued_run in queued_runs
            if queued_run.id not in processed_run_ids
        ]
        if not queued_run_ids:
            return

        try:
            returned_count = (
                await db_client.return_processing_queued_runs_without_workflow(
                    queued_run_ids
                )
            )
            logger.info(
                f"Returned {returned_count}/{len(queued_run_ids)} claimed queued runs "
                f"back to queued state; reason={reason}; "
                f"queued_run_ids={queued_run_ids}"
            )
        except Exception as revert_error:
            logger.error(
                f"Failed to return claimed queued runs; reason={reason}; "
                f"queued_run_ids={queued_run_ids}; error={revert_error}"
            )

    async def dispatch_call(
        self,
        queued_run: QueuedRunModel,
        campaign: any,
        concurrency_slot: CallConcurrencySlot,
    ) -> WorkflowRunModel | None:
        """Creates workflow run and initiates call. Requires a pre-acquired slot."""
        from_number = None
        lease_id = None
        mapping_stored = False
        workflow_run = None
        slot_bound = False

        try:
            # Get workflow details
            workflow = await db_client.get_workflow(
                campaign.workflow_id,
                organization_id=campaign.organization_id,
            )
            if not workflow:
                raise ValueError(f"Workflow {campaign.workflow_id} not found")

            # Extract phone number
            phone_number = queued_run.context_variables.get("phone_number")
            if not phone_number:
                raise ValueError(f"No phone number in queued run {queued_run.id}")

            # Get provider for this campaign's pinned telephony config.
            provider = await self.get_provider_for_campaign(campaign)
            workflow_run_mode = provider.PROVIDER_NAME

            preferred_number = queued_run.context_variables.get("caller_number")

            # Acquire a from_number (shared CLI allowed via least-loaded leases)
            # scoped to this campaign's telephony configuration.
            if "acquire_from_number" in self.__dict__:
                from_number = await self.acquire_from_number(
                    campaign.organization_id,
                    telephony_configuration_id=campaign.telephony_configuration_id,
                    preferred_number=preferred_number,
                )
                if from_number is None:
                    raise PhoneNumberPoolExhaustedError(
                        organization_id=campaign.organization_id,
                        telephony_configuration_id=campaign.telephony_configuration_id,
                        campaign_id=campaign.id,
                    )
            else:
                acquired = await self.acquire_from_number_with_lease(
                    campaign.organization_id,
                    telephony_configuration_id=campaign.telephony_configuration_id,
                    preferred_number=preferred_number,
                    from_numbers=provider.from_numbers,
                )
                if acquired is None:
                    raise PhoneNumberPoolExhaustedError(
                        organization_id=campaign.organization_id,
                        telephony_configuration_id=campaign.telephony_configuration_id,
                        campaign_id=campaign.id,
                    )
                from_number, lease_id = acquired

            logger.info(f"Provider name: {provider.PROVIDER_NAME}")
            logger.info(f"Queued run context: {queued_run.context_variables}")

            # Merge context variables (queued_run context already includes retry info if applicable)
            initial_context = {
                **merge_external_initial_context({}, queued_run.context_variables),
                "campaign_id": campaign.id,
                "provider": provider.PROVIDER_NAME,
                "source_uuid": queued_run.source_uuid,
                "caller_number": from_number,
                "called_number": phone_number,
                "telephony_configuration_id": campaign.telephony_configuration_id,
            }

            logger.info(f"Final initial_context: {initial_context}")

            # Create workflow run with queued_run_id tracking
            workflow_run_name = f"WR-CAMPAIGN-{campaign.id}-{queued_run.id}"
            run_inputs = await prepare_workflow_run_inputs(db_client, workflow)
            workflow_run = await db_client.create_workflow_run(
                name=workflow_run_name,
                workflow_id=campaign.workflow_id,
                mode=workflow_run_mode,
                user_id=campaign.created_by,
                initial_context=initial_context,
                campaign_id=campaign.id,
                queued_run_id=queued_run.id,  # Link to queued run for retry tracking
                organization_id=campaign.organization_id,
                definition_id=run_inputs.definition_id,
            )
            if concurrency_slot is not None:
                await call_concurrency.bind_workflow_run(concurrency_slot, workflow_run.id)
                slot_bound = True

            # Store from_number mapping for cleanup on call completion
            await rate_limiter.store_workflow_from_number_mapping(
                workflow_run.id,
                campaign.organization_id,
                from_number,
                telephony_configuration_id=campaign.telephony_configuration_id,
                lease_id=lease_id,
            )
            mapping_stored = True
        except Exception:
            # Release slot and from_number on error
            if slot_bound and workflow_run:
                await call_concurrency.release_workflow_run_slot(workflow_run.id)
            elif concurrency_slot is not None:
                await call_concurrency.release_slot(concurrency_slot)
            if from_number:
                await rate_limiter.release_from_number(
                    campaign.organization_id,
                    from_number,
                    telephony_configuration_id=campaign.telephony_configuration_id,
                    lease_id=lease_id,
                )
            if mapping_stored and workflow_run:
                await rate_limiter.delete_workflow_from_number_mapping(workflow_run.id)
            raise

        # Add "retry" tag if this is a retry call
        if queued_run.context_variables.get("is_retry"):
            retry_reason = queued_run.context_variables.get("retry_reason", "unknown")
            await db_client.update_workflow_run(
                run_id=workflow_run.id,
                gathered_context={
                    "call_tags": ["retry", f"retry_reason_{retry_reason}"]
                },
            )

        quota_result = await authorize_workflow_run_start(
            workflow_id=campaign.workflow_id,
            organization_id=campaign.organization_id,
            workflow_run_id=workflow_run.id,
        )
        if not quota_result.has_quota:
            error_message = quota_result.error_message or "Quota exceeded"
            error_code = quota_result.error_code or "insufficient_quota"
            logger.warning(
                f"Campaign {campaign.id} quota check failed for workflow run "
                f"{workflow_run.id}: [{error_code}] {error_message}"
            )
            is_maintenance = error_code in ("platform_safety_shutdown", "platform_safety_test")
            disposition = "platform_maintenance" if is_maintenance else "quota_exhausted"
            await db_client.update_workflow_run(
                run_id=workflow_run.id,
                is_completed=True,
                state=WorkflowRunState.COMPLETED.value,
                gathered_context={
                    "error": error_message,
                    "error_code": error_code,
                    "mapped_call_disposition": disposition,
                    "call_tags": ["not_connected", disposition],
                },
                queued_run_id=None,
            )

            await self.release_call_slot(workflow_run.id)

            # Revert the current queued run so it remains in queued state and is NOT failed
            await db_client.update_queued_run(
                queued_run_id=queued_run.id,
                state="queued",
            )

            raise CampaignQuotaExceededError(
                organization_id=campaign.organization_id,
                campaign_id=campaign.id,
                error_code=error_code,
                error_message=error_message,
            )

        # Initiate call via telephony provider
        try:
            # Construct webhook URL with parameters
            backend_endpoint, _ = await get_backend_endpoints()
            webhook_endpoint = provider.WEBHOOK_ENDPOINT
            webhook_url = (
                f"{backend_endpoint}/api/v1/telephony/{webhook_endpoint}"
                f"?workflow_id={campaign.workflow_id}"
                f"&workflow_run_id={workflow_run.id}"
                f"&organization_id={campaign.organization_id}"
            )

            vm_cfg = (workflow.workflow_configurations or {}).get("voicemail_detection") or {}
            skip_carrier_amd = bool(
                vm_cfg.get("enabled")
                and (vm_cfg.get("voicemail_message") or "").strip()
            )

            call_result = await provider.initiate_call(
                to_number=phone_number,
                webhook_url=webhook_url,
                workflow_run_id=workflow_run.id,
                from_number=from_number,
                workflow_id=campaign.workflow_id,
                organization_id=campaign.organization_id,
                skip_carrier_amd=skip_carrier_amd,
            )

            # Store provider type and metadata in gathered_context
            # (required for WebSocket handler to route to correct provider)
            await db_client.update_workflow_run(
                run_id=workflow_run.id,
                gathered_context={
                    "provider": provider.PROVIDER_NAME,
                    **(call_result.provider_metadata or {}),
                },
            )

            logger.info(
                f"Call initiated for workflow run {workflow_run.id}, Call ID: {call_result.call_id}"
            )

        except Exception as e:
            logger.error(
                f"Failed to initiate call for workflow run {workflow_run.id}: {e}"
            )

            # Update workflow run as failed
            telephony_callback_logs = workflow_run.logs.get(
                "telephony_status_callbacks", []
            )
            telephony_callback_log = {
                "status": "failed",
                "timestamp": datetime.now(UTC).isoformat(),
                "data": {"error": str(e)},
            }
            telephony_callback_logs.append(telephony_callback_log)
            await db_client.update_workflow_run(
                run_id=workflow_run.id,
                is_completed=True,
                state=WorkflowRunState.COMPLETED.value,
                gathered_context={
                    "error": str(e),
                    "mapped_call_disposition": "failed",
                    "termination_reason": "network_error",
                    "call_tags": ["not_connected", "telephony_failed", "initiation_failed"],
                },
                logs={
                    "telephony_status_callbacks": telephony_callback_logs,
                },
            )
            await db_client.update_queued_run(
                queued_run_id=queued_run.id,
                workflow_run_id=workflow_run.id,
            )

            # Record call initiation failure in circuit breaker
            await circuit_breaker.record_and_evaluate(
                campaign.id,
                is_failure=True,
                workflow_run_id=workflow_run.id,
                reason="call_initiation_failed",
            )

            await self.release_call_slot(workflow_run.id)

            raise

        return workflow_run

    async def apply_rate_limit(
        self, organization_id: int, rate_limit: int, campaign_id: int | None = None
    ) -> None:
        """
        Enforces rate limiting - waits if necessary to comply with rate limit

        Example usage:
        ```
        # This will wait up to 10 seconds if needed to respect rate limit
        await self.apply_rate_limit(org_id, 1, campaign_id=campaign_id)  # 1 call per second
        await twilio.initiate_call(...)  # Now safe to call
        ```
        """
        max_wait = 10.0  # Allow up to 10s to smoothly acquire tokens across concurrent campaigns
        start_time = time.time()
        effective_rate_limit = max(1, rate_limit or 1)
        campaign_scope = f"campaign:{campaign_id}" if campaign_id else None

        while True:
            # Try to acquire token
            if await rate_limiter.acquire_token(
                organization_id, effective_rate_limit, scope_key=campaign_scope
            ):
                return  # Got permission to proceed

            # Check how long to wait
            wait_time = await rate_limiter.get_next_available_slot(
                organization_id, effective_rate_limit, scope_key=campaign_scope
            )

            # Don't wait forever
            if time.time() - start_time + wait_time > max_wait:
                elapsed = time.time() - start_time
                raise CampaignRateLimitTimeoutError(
                    organization_id=organization_id,
                    campaign_id=campaign_id or 0,
                    wait_time=elapsed,
                )

            # Wait for next available slot
            await asyncio.sleep(wait_time)

    async def acquire_concurrent_slot(
        self, organization_id: int, campaign: any, timeout: float = 30
    ) -> CallConcurrencySlot:
        """
        Acquires a concurrent call slot - waits if necessary until a slot is available.

        Args:
            organization_id: The organization ID
            campaign: The campaign object
            timeout: Maximum time to wait for a slot per attempt (default 30s).
                     The task-level retry loop in process_campaign_batch provides
                     additional retries, giving ~3 min of total grace time without
                     blocking the arq worker thread for the full duration.

        Returns the slot which must be released when the call completes.

        Raises:
            ConcurrentSlotAcquisitionError: If slot cannot be acquired within timeout
        """
        # Check for campaign-level max_concurrency in orchestrator_metadata.
        # It caps this campaign's own concurrent calls via a campaign-scoped
        # counter — the org-wide limit still applies on top, but calls from
        # other sources (WebRTC, inbound, other campaigns) don't count
        # against the campaign's cap.
        campaign_max_concurrency = None
        if campaign.orchestrator_metadata:
            campaign_max_concurrency = campaign.orchestrator_metadata.get(
                "max_concurrency"
            )

        try:
            return await call_concurrency.acquire_org_slot(
                organization_id,
                source=f"campaign:{campaign.id}",
                timeout=timeout,
                scope_key=(
                    f"campaign:{campaign.id}"
                    if campaign_max_concurrency is not None
                    else None
                ),
                scope_max_concurrent=campaign_max_concurrency,
                retry_interval=1,
            )
        except CallConcurrencyLimitError as e:
            raise ConcurrentSlotAcquisitionError(
                organization_id=organization_id,
                campaign_id=campaign.id,
                wait_time=e.wait_time,
                max_concurrent=e.max_concurrent,
            ) from e

    async def acquire_from_number_with_lease(
        self,
        organization_id: int,
        telephony_configuration_id: int | None = None,
        preferred_number: str | None = None,
        timeout: float = 20,
        from_numbers: list[str] | None = None,
    ) -> tuple[str, str] | None:
        """
        Acquire a (from_number, lease_id) from the (org, telephony config) pool.
        Uses least-loaded shared leases so concurrency can exceed CLI count.
        If preferred_number is specified and no longer in the pool, falls back
        immediately to any available number.
        """
        wait_start = time.time()
        reinitialized = False

        while True:
            if preferred_number:
                lease_id = f"{int(time.time() * 1000)}_{uuid.uuid4().hex[:8]}"
                success = await rate_limiter.acquire_specific_from_number(
                    organization_id,
                    telephony_configuration_id,
                    preferred_number,
                    allow_shared=True,
                    lease_id=lease_id,
                )
                if success:
                    return (preferred_number, lease_id)
                logger.warning(
                    f"Preferred from_number {preferred_number} unavailable in pool for org {organization_id} "
                    f"config {telephony_configuration_id}. Falling back to any available number in pool."
                )
                preferred_number = None

            acquired = await rate_limiter.acquire_from_number_with_lease(
                organization_id,
                telephony_configuration_id,
                allow_shared=True,
            )
            if acquired:
                return acquired

            if not reinitialized and from_numbers:
                reinitialized = True
                await rate_limiter.initialize_from_number_pool(
                    organization_id,
                    from_numbers,
                    telephony_configuration_id=telephony_configuration_id,
                )
                acquired = await rate_limiter.acquire_from_number_with_lease(
                    organization_id,
                    telephony_configuration_id,
                    allow_shared=True,
                )
                if acquired:
                    return acquired

            wait_time = time.time() - wait_start
            if wait_time > timeout:
                logger.warning(
                    f"From number pool exhausted for org {organization_id} "
                    f"config {telephony_configuration_id} after waiting "
                    f"{wait_time:.1f}s"
                )
                return None

            logger.debug(
                f"From number pool empty/unavailable for org {organization_id} "
                f"config {telephony_configuration_id}, waited {wait_time:.1f}s, "
                "retrying..."
            )
            await asyncio.sleep(1)

    async def acquire_from_number(
        self,
        organization_id: int,
        telephony_configuration_id: int | None = None,
        preferred_number: str | None = None,
        timeout: float = 20,
    ) -> str | None:
        """Backwards-compatible wrapper returning only the acquired from_number."""
        acquired = await self.acquire_from_number_with_lease(
            organization_id,
            telephony_configuration_id=telephony_configuration_id,
            preferred_number=preferred_number,
            timeout=timeout,
        )
        return acquired[0] if acquired else None

    async def release_call_slot(self, workflow_run_id: int) -> bool:
        """
        Release concurrent slot and from_number when a call completes.
        Called by Twilio webhooks or workflow completion handlers.
        """
        slot_released = await call_concurrency.release_workflow_run_slot(
            workflow_run_id
        )

        # Release from_number back to its (org, telephony config) pool
        from_number_mapping = await rate_limiter.get_workflow_from_number_mapping(
            workflow_run_id
        )
        if from_number_mapping:
            fn_org_id, fn_number, fn_tcid = from_number_mapping
            lease_id = await rate_limiter.get_workflow_from_number_lease(
                workflow_run_id
            )
            fn_success = await rate_limiter.release_from_number(
                fn_org_id,
                fn_number,
                telephony_configuration_id=fn_tcid,
                lease_id=lease_id,
            )
            if fn_success:
                await rate_limiter.delete_workflow_from_number_mapping(workflow_run_id)
                logger.info(
                    f"Released from_number {fn_number} for workflow run {workflow_run_id}"
                )

        return slot_released


# Global instance
campaign_call_dispatcher = CampaignCallDispatcher()
