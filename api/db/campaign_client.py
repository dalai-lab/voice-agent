from collections import namedtuple
import json
from datetime import UTC, datetime, timedelta
from typing import Any

from loguru import logger
from sqlalchemy import Float, String, and_, case, cast, func, or_, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.future import select

from api.db.base_client import BaseDBClient
from api.db.filters import apply_workflow_run_filters, get_workflow_run_order_clause
from api.db.models import CampaignModel, QueuedRunModel, WorkflowRunModel
from api.schemas.workflow import WorkflowRunResponseSchema
from api.services.workflow.run_usage_response import build_workflow_run_payload

FAILED_CALL_DISPOSITIONS = (
    "failed",
    "error",
    "canceled",
    "cancelled",
    "quota_exhausted",
)
UNANSWERED_CALL_DISPOSITIONS = (
    "busy",
    "no-answer",
    "no_answer",
    "unanswered",
    "voicemail",
    "voicemail_detected",
    "rejected",
    "timeout",
)
NON_CONNECTED_CALL_DISPOSITIONS = (
    FAILED_CALL_DISPOSITIONS + UNANSWERED_CALL_DISPOSITIONS
)

ReportRunRow = namedtuple(
    "ReportRunRow",
    [
        "id",
        "workflow_id",
        "definition_id",
        "campaign_id",
        "created_at",
        "initial_context",
        "gathered_context",
        "cost_info",
        "usage_info",
        "public_access_token",
    ],
)


SUPPRESSED_CAMPAIGN_LOG_EVENTS = frozenset(
    {
        "lead_retry_scheduled",
        "lead_retries_exhausted",
        "carrier_call_failed",
        "call_dispatch_failed",
    }
)


class CampaignClient(BaseDBClient):
    async def create_campaign(
        self,
        name: str,
        workflow_id: int,
        source_type: str,
        source_id: str,
        user_id: int,
        organization_id: int,
        retry_config: dict | None = None,
        max_concurrency: int | None = None,
        schedule_config: dict | None = None,
        circuit_breaker: dict | None = None,
        telephony_configuration_id: int | None = None,
    ) -> CampaignModel:
        """Create a new campaign"""
        async with self.async_session() as session:
            # Build orchestrator_metadata with max_concurrency if provided
            orchestrator_metadata = {}
            if max_concurrency is not None:
                orchestrator_metadata["max_concurrency"] = max_concurrency
            if schedule_config is not None:
                orchestrator_metadata["schedule_config"] = schedule_config
            if circuit_breaker is not None:
                orchestrator_metadata["circuit_breaker"] = circuit_breaker

            campaign = CampaignModel(
                name=name,
                workflow_id=workflow_id,
                source_type=source_type,
                source_id=source_id,
                created_by=user_id,
                organization_id=organization_id,
                retry_config=(
                    retry_config
                    if retry_config
                    else CampaignModel.retry_config.default.arg
                ),
                orchestrator_metadata=orchestrator_metadata,
                telephony_configuration_id=telephony_configuration_id,
            )
            session.add(campaign)
            try:
                await session.commit()
            except Exception as e:
                await session.rollback()
                raise e
            await session.refresh(campaign)
            return campaign

    async def get_campaigns(
        self,
        organization_id: int,
    ) -> list[CampaignModel]:
        """Get all campaigns for organization"""
        async with self.async_session() as session:
            query = (
                select(CampaignModel)
                .where(CampaignModel.organization_id == organization_id)
                .order_by(CampaignModel.created_at.desc())
            )

            result = await session.execute(query)
            return list(result.scalars().all())

    async def get_latest_campaign(
        self,
        organization_id: int,
    ) -> CampaignModel | None:
        """Get the most recently created campaign for an organization"""
        async with self.async_session() as session:
            query = (
                select(CampaignModel)
                .where(CampaignModel.organization_id == organization_id)
                .order_by(CampaignModel.created_at.desc())
                .limit(1)
            )
            result = await session.execute(query)
            return result.scalars().first()

    async def get_campaign(
        self,
        campaign_id: int,
        organization_id: int,
    ) -> CampaignModel | None:
        """Get single campaign by ID, ensuring organization access"""
        async with self.async_session() as session:
            query = select(CampaignModel).where(
                CampaignModel.id == campaign_id,
                CampaignModel.organization_id == organization_id,
            )
            result = await session.execute(query)
            return result.scalar_one_or_none()

    async def update_campaign_state(
        self,
        campaign_id: int,
        state: str,
        organization_id: int,
    ) -> CampaignModel:
        """Update campaign state (start/pause/resume)"""
        async with self.async_session() as session:
            query = select(CampaignModel).where(
                CampaignModel.id == campaign_id,
                CampaignModel.organization_id == organization_id,
            )
            result = await session.execute(query)
            campaign = result.scalar_one_or_none()

            if not campaign:
                raise ValueError(f"Campaign {campaign_id} not found")

            campaign.state = state
            if state == "running" and not campaign.started_at:
                campaign.started_at = datetime.now(UTC)
            elif state in ["completed", "failed", "cancelled"]:
                campaign.completed_at = datetime.now(UTC)

            try:
                await session.commit()
            except Exception as e:
                await session.rollback()
                raise e
            await session.refresh(campaign)
            return campaign

    async def delete_campaign(
        self,
        campaign_id: int,
        organization_id: int,
    ) -> bool:
        """Delete a campaign and cascade its queued runs."""
        async with self.async_session() as session:
            query = select(CampaignModel).where(
                CampaignModel.id == campaign_id,
                CampaignModel.organization_id == organization_id,
            )
            result = await session.execute(query)
            campaign = result.scalar_one_or_none()
            if not campaign:
                return False

            await session.delete(campaign)
            try:
                await session.commit()
            except Exception as e:
                await session.rollback()
                raise e
            return True

    async def get_campaign_runs(
        self,
        campaign_id: int,
        organization_id: int,
    ) -> list[WorkflowRunModel]:
        """Get workflow runs for a campaign"""
        async with self.async_session() as session:
            # First verify campaign belongs to organization
            campaign_query = select(CampaignModel).where(
                CampaignModel.id == campaign_id,
                CampaignModel.organization_id == organization_id,
            )
            campaign_result = await session.execute(campaign_query)
            campaign = campaign_result.scalar_one_or_none()

            if not campaign:
                raise ValueError(f"Campaign {campaign_id} not found")

            query = (
                select(WorkflowRunModel)
                .where(WorkflowRunModel.campaign_id == campaign_id)
                .order_by(WorkflowRunModel.created_at.desc())
            )

            result = await session.execute(query)
            return list(result.scalars().all())

    async def get_active_runs_count_for_campaign(
        self, campaign_id: int, since: datetime | None = None
    ) -> int:
        """Count workflow runs for a campaign that are currently in progress (is_completed is False)."""
        async with self.async_session() as session:
            conditions = [
                WorkflowRunModel.campaign_id == campaign_id,
                WorkflowRunModel.is_completed.is_(False),
            ]
            if since is not None:
                conditions.append(WorkflowRunModel.created_at >= since)
            query = select(func.count(WorkflowRunModel.id)).where(*conditions)
            result = await session.execute(query)
            return int(result.scalar() or 0)

    async def get_campaign_runs_paginated(
        self,
        campaign_id: int,
        organization_id: int,
        limit: int = 50,
        offset: int = 0,
        filters: list[dict[str, Any]] | None = None,
        sort_by: str | None = None,
        sort_order: str | None = "desc",
        latest_per_lead: bool = False,
    ) -> tuple[list[WorkflowRunResponseSchema], int]:
        """Get workflow runs for a campaign with pagination, filters and sorting"""
        async with self.async_session() as session:
            # First verify campaign belongs to organization
            campaign_query = select(CampaignModel).where(
                CampaignModel.id == campaign_id,
                CampaignModel.organization_id == organization_id,
            )
            campaign_result = await session.execute(campaign_query)
            campaign = campaign_result.scalar_one_or_none()

            if not campaign:
                raise ValueError(f"Campaign {campaign_id} not found")

            # Build base query
            base_query = select(WorkflowRunModel).where(
                WorkflowRunModel.campaign_id == campaign_id
            )

            # Apply filters
            base_query = apply_workflow_run_filters(base_query, filters)

            if latest_per_lead:
                wf_disp = func.coalesce(
                    WorkflowRunModel.gathered_context.op("->>")(
                        "mapped_call_disposition"
                    ),
                    WorkflowRunModel.gathered_context.op("->>")("call_outcome"),
                    WorkflowRunModel.gathered_context.op("->>")("call_disposition"),
                )
                is_connected_expr = case(
                    (
                        and_(
                            WorkflowRunModel.is_completed.is_(True),
                            or_(
                                wf_disp.is_(None),
                                wf_disp.notin_(NON_CONNECTED_CALL_DISPOSITIONS),
                            ),
                        ),
                        1,
                    ),
                    else_=0,
                )
                lead_key_expr = func.coalesce(
                    func.nullif(
                        WorkflowRunModel.initial_context.op("->>")("source_uuid"),
                        "",
                    ),
                    func.nullif(
                        WorkflowRunModel.initial_context.op("->>")("phone_number"),
                        "",
                    ),
                    cast(WorkflowRunModel.id, String),
                )
                ranked_subq = base_query.add_columns(
                    func.row_number()
                    .over(
                        partition_by=lead_key_expr,
                        order_by=(
                            is_connected_expr.desc(),
                            WorkflowRunModel.is_completed.desc(),
                            WorkflowRunModel.created_at.desc(),
                            WorkflowRunModel.id.desc(),
                        ),
                    )
                    .label("_lead_rn")
                ).subquery()
                base_query = select(WorkflowRunModel).where(
                    WorkflowRunModel.id.in_(
                        select(ranked_subq.c.id).where(ranked_subq.c._lead_rn == 1)
                    )
                )

            # Count total with filters
            count_query = base_query.with_only_columns(func.count(WorkflowRunModel.id))
            count_result = await session.execute(count_query)
            total_count = count_result.scalar()

            # Get paginated results with filters and sorting
            order_clause = get_workflow_run_order_clause(sort_by, sort_order)
            result = await session.execute(
                base_query.order_by(order_clause).limit(limit).offset(offset)
            )

            runs = [
                WorkflowRunResponseSchema.model_validate(build_workflow_run_payload(run))
                for run in result.scalars().all()
            ]
            return runs, total_count

    async def create_redial_campaign(
        self,
        parent_campaign: CampaignModel,
        new_name: str,
        retry_config: dict | None,
        queued_runs_data: list[dict],
    ) -> CampaignModel:
        """Atomically create a redial child campaign, seed its queued_runs, and
        link the parent.

        - The child inherits `workflow_id`, `source_type`, `source_id`,
          `created_by`, `organization_id`, and orchestrator settings
          (`max_concurrency`, `schedule_config`, `circuit_breaker`) from the
          parent. `parent_campaign_id` is stored in the child's
          orchestrator_metadata.
        - `queued_runs_data` should be pre-built dicts with campaign_id set to 0
          (will be replaced once the child id is known).
        - Parent's orchestrator_metadata gets `redialed_campaign_id` set.
        - All inserts/updates happen in a single transaction.
        """
        async with self.async_session() as session:
            parent_meta = dict(parent_campaign.orchestrator_metadata or {})
            if parent_meta.get("redialed_campaign_id"):
                raise ValueError(
                    f"Campaign {parent_campaign.id} has already been redialed"
                )

            child_meta = {
                k: v
                for k, v in parent_meta.items()
                if k in ("max_concurrency", "schedule_config", "circuit_breaker")
            }
            child_meta["parent_campaign_id"] = parent_campaign.id

            child = CampaignModel(
                name=new_name,
                workflow_id=parent_campaign.workflow_id,
                source_type=parent_campaign.source_type,
                source_id=parent_campaign.source_id,
                created_by=parent_campaign.created_by,
                organization_id=parent_campaign.organization_id,
                telephony_configuration_id=parent_campaign.telephony_configuration_id,
                retry_config=(
                    retry_config
                    if retry_config
                    else CampaignModel.retry_config.default.arg
                ),
                orchestrator_metadata=child_meta,
                rate_limit_per_second=parent_campaign.rate_limit_per_second,
                total_rows=len(queued_runs_data),
                source_sync_status="completed",
            )
            session.add(child)
            await session.flush()  # assign child.id

            for data in queued_runs_data:
                data["campaign_id"] = child.id
            session.add_all([QueuedRunModel(**data) for data in queued_runs_data])

            parent_meta["redialed_campaign_id"] = child.id
            parent_stmt = select(CampaignModel).where(
                CampaignModel.id == parent_campaign.id
            )
            parent_result = await session.execute(parent_stmt)
            parent_row = parent_result.scalar_one()
            parent_row.orchestrator_metadata = parent_meta
            parent_row.updated_at = datetime.now(UTC)

            try:
                await session.commit()
            except Exception as e:
                await session.rollback()
                raise e
            await session.refresh(child)
            return child

    async def get_redial_candidates(
        self,
        campaign_id: int,
        include_voicemail: bool,
        include_no_answer: bool,
        include_busy: bool,
        include_failed: bool = True,
    ) -> list[dict]:
        """Return root context_variables for subscribers whose LATEST
        workflow_run or queued_run indicates the call should be redialed.

        A subscriber (identified by `source_uuid`) is a redial candidate iff
        the latest workflow_run (by created_at) or latest queued_run for that
        source_uuid matches any of the selected failure reasons or failed status.
        Uses the root queued_run (retry_count=0) for the original context.
        """
        tag_clauses = []
        if include_voicemail:
            tag_clauses.append(
                "(lr.gathered_context IS NOT NULL AND ((lr.gathered_context::jsonb -> 'call_tags') @> '[\"voicemail_detected\"]'::jsonb OR lr.gathered_context::jsonb ->> 'answered_by' LIKE 'machine_%') AND COALESCE((lr.gathered_context::jsonb ->> 'voicemail_message_left')::boolean, false) = false)"
            )
        if include_no_answer:
            tag_clauses.append(
                "(lr.gathered_context IS NOT NULL AND (lr.gathered_context::jsonb -> 'call_tags') @> '[\"telephony_no-answer\"]'::jsonb)"
            )
        if include_busy:
            tag_clauses.append(
                "(lr.gathered_context IS NOT NULL AND (lr.gathered_context::jsonb -> 'call_tags') @> '[\"telephony_busy\"]'::jsonb)"
            )
        if include_failed:
            tag_clauses.append(
                "("
                "(lr.gathered_context IS NOT NULL AND ("
                "(lr.gathered_context::jsonb -> 'call_tags') @> '[\"telephony_failed\"]'::jsonb "
                "OR (lr.gathered_context::jsonb -> 'call_tags') @> '[\"call_dispatch_failed\"]'::jsonb"
                ")) "
                "OR lq.latest_queued_state = 'failed'"
                ")"
            )

        if not tag_clauses:
            return []

        tag_filter = " OR ".join(tag_clauses)
        # Retries create new queued_runs with suffixed source_uuids linked via
        # parent_queued_run_id, so group by the ROOT queued_run using a
        # recursive walk and pick the latest workflow_run across the tree.
        sql = text(f"""
            WITH RECURSIVE run_tree AS (
                SELECT id AS root_id, id AS run_id
                FROM queued_runs
                WHERE campaign_id = :cid
                  AND parent_queued_run_id IS NULL
                UNION ALL
                SELECT rt.root_id, q.id
                FROM run_tree rt
                JOIN queued_runs q ON q.parent_queued_run_id = rt.run_id
                WHERE q.campaign_id = :cid
            ),
            latest_queued_per_root AS (
                SELECT DISTINCT ON (rt.root_id)
                    rt.root_id,
                    q.state AS latest_queued_state
                FROM run_tree rt
                JOIN queued_runs q ON q.id = rt.run_id
                ORDER BY rt.root_id, q.created_at DESC, q.id DESC
            ),
            latest_run_per_root AS (
                SELECT DISTINCT ON (rt.root_id)
                    rt.root_id,
                    wr.gathered_context
                FROM run_tree rt
                JOIN workflow_runs wr
                  ON wr.queued_run_id = rt.run_id
                 AND wr.campaign_id = :cid
                ORDER BY rt.root_id, wr.created_at DESC
            )
            SELECT q0.source_uuid, q0.context_variables
            FROM queued_runs q0
            JOIN latest_queued_per_root lq ON lq.root_id = q0.id
            LEFT JOIN latest_run_per_root lr ON lr.root_id = q0.id
            WHERE q0.campaign_id = :cid
              AND ({tag_filter})
            """)

        async with self.async_session() as session:
            result = await session.execute(sql, {"cid": campaign_id})
            return [
                {"source_uuid": row[0], "context_variables": row[1]}
                for row in result.all()
            ]

    async def get_campaign_by_id(self, campaign_id: int) -> CampaignModel | None:
        """Get campaign by ID without organization check (for internal use)"""
        async with self.async_session() as session:
            query = select(CampaignModel).where(CampaignModel.id == campaign_id)
            result = await session.execute(query)
            return result.scalar_one_or_none()

    async def update_campaign(self, campaign_id: int, **kwargs) -> CampaignModel:
        """Update campaign with arbitrary fields"""
        async with self.async_session() as session:
            query = select(CampaignModel).where(CampaignModel.id == campaign_id)
            result = await session.execute(query)
            campaign = result.scalar_one_or_none()

            if not campaign:
                raise ValueError(f"Campaign {campaign_id} not found")

            # Update fields
            for key, value in kwargs.items():
                if hasattr(campaign, key):
                    setattr(campaign, key, value)

            campaign.updated_at = datetime.now(UTC)

            try:
                await session.commit()
            except Exception as e:
                await session.rollback()
                raise e
            await session.refresh(campaign)
            return campaign

    async def increment_campaign_failed_rows(self, campaign_id: int) -> None:
        """Atomically increment failed_rows for a campaign in PostgreSQL."""
        async with self.async_session() as session:
            stmt = (
                update(CampaignModel)
                .where(CampaignModel.id == campaign_id)
                .values(
                    failed_rows=CampaignModel.failed_rows + 1,
                    updated_at=datetime.now(UTC),
                )
            )
            await session.execute(stmt)
            await session.commit()

    async def increment_campaign_processed_rows(self, campaign_id: int) -> None:
        """Atomically increment processed_rows for a campaign in PostgreSQL."""
        async with self.async_session() as session:
            stmt = (
                update(CampaignModel)
                .where(CampaignModel.id == campaign_id)
                .values(
                    processed_rows=CampaignModel.processed_rows + 1,
                    updated_at=datetime.now(UTC),
                )
            )
            await session.execute(stmt)
            await session.commit()

    async def append_campaign_log(
        self,
        campaign_id: int,
        level: str,
        event: str,
        message: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        """Append a timestamped entry to the campaign's logs JSON array.
        
        Per-lead transient dial outcomes (e.g. retries, individual carrier rejections)
        are suppressed so the campaign-level activity stream remains high-signal.
        """
        if event in SUPPRESSED_CAMPAIGN_LOG_EVENTS:
            return

        entry: dict[str, Any] = {
            "ts": datetime.now(UTC).isoformat(),
            "level": level,
            "event": event,
            "message": message,
        }
        if details:
            entry["details"] = details

        try:
            async with self.async_session() as session:
                await session.execute(
                    text(
                        "UPDATE campaigns "
                        "SET logs = ("
                        "    SELECT COALESCE(jsonb_agg(elem ORDER BY elem->>'ts' ASC), '[]'::jsonb) "
                        "    FROM ("
                        "        SELECT elem FROM jsonb_array_elements(COALESCE(logs::jsonb, '[]'::jsonb) || CAST(:entry AS jsonb)) AS elem "
                        "        ORDER BY elem->>'ts' DESC "
                        "        LIMIT 100 "
                        "    ) sub "
                        ")::json, "
                        "    updated_at = :now "
                        "WHERE id = :campaign_id"
                    ),
                    {
                        "entry": json.dumps([entry]),
                        "now": datetime.now(UTC),
                        "campaign_id": campaign_id,
                    },
                )
                try:
                    await session.commit()
                except Exception:
                    await session.rollback()
                    raise
        except Exception as e:
            logger.error(
                f"Failed to append campaign log for campaign {campaign_id} (event={event}): {e}"
            )

    async def increment_campaign_metadata_counter(
        self, campaign_id: int, key: str
    ) -> int:
        """Atomically increment an integer field in campaign orchestrator_metadata."""
        async with self.async_session() as session:
            result = await session.execute(
                text(
                    "UPDATE campaigns "
                    "SET orchestrator_metadata = ("
                    "        COALESCE(orchestrator_metadata::jsonb, '{}'::jsonb) "
                    "        || jsonb_build_object("
                    "            :key, "
                    "            COALESCE((orchestrator_metadata::jsonb ->> :key)::int, 0) + 1"
                    "        )"
                    "    )::json, "
                    "    updated_at = :now "
                    "WHERE id = :campaign_id "
                    "RETURNING (orchestrator_metadata::jsonb ->> :key)::int"
                ),
                {
                    "campaign_id": campaign_id,
                    "key": key,
                    "now": datetime.now(UTC),
                },
            )
            attempt = result.scalar_one()
            try:
                await session.commit()
            except Exception:
                await session.rollback()
                raise
            return attempt

    async def reset_campaign_metadata_counter(self, campaign_id: int, key: str) -> None:
        """Remove a counter field from campaign orchestrator_metadata."""
        async with self.async_session() as session:
            await session.execute(
                text(
                    "UPDATE campaigns "
                    "SET orchestrator_metadata = ("
                    "        COALESCE(orchestrator_metadata::jsonb, '{}'::jsonb) - :key"
                    "    )::json, "
                    "    updated_at = :now "
                    "WHERE id = :campaign_id"
                ),
                {
                    "campaign_id": campaign_id,
                    "key": key,
                    "now": datetime.now(UTC),
                },
            )
            try:
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    # QueuedRun methods
    async def bulk_create_queued_runs(
        self, queued_runs_data: list[dict], batch_size: int = 2000
    ) -> None:
        """Bulk create queued runs in chunks using PostgreSQL ON CONFLICT DO NOTHING."""
        if not queued_runs_data:
            return

        async with self.async_session() as session:
            try:
                for i in range(0, len(queued_runs_data), batch_size):
                    chunk = queued_runs_data[i : i + batch_size]
                    stmt = insert(QueuedRunModel).values(chunk).on_conflict_do_nothing(
                        index_elements=["campaign_id", "source_uuid", "retry_count"]
                    )
                    await session.execute(stmt)
                    await session.commit()
            except Exception as e:
                await session.rollback()
                raise e

    async def update_queued_run(self, queued_run_id: int, **kwargs) -> QueuedRunModel:
        """Update queued run"""
        async with self.async_session() as session:
            query = select(QueuedRunModel).where(QueuedRunModel.id == queued_run_id)
            result = await session.execute(query)
            queued_run = result.scalar_one_or_none()

            if not queued_run:
                raise ValueError(f"QueuedRun {queued_run_id} not found")

            # Update fields
            for key, value in kwargs.items():
                if hasattr(queued_run, key):
                    setattr(queued_run, key, value)

            try:
                await session.commit()
            except Exception as e:
                await session.rollback()
                raise e
            await session.refresh(queued_run)
            return queued_run

    async def cancel_pending_queued_runs(self, campaign_id: int) -> int:
        """Cancel all pending or queued runs for a campaign."""
        async with self.async_session() as session:
            stmt = (
                update(QueuedRunModel)
                .where(
                    QueuedRunModel.campaign_id == campaign_id,
                    QueuedRunModel.state.in_(["queued", "processing"]),
                )
                .values(state="cancelled")
            )
            result = await session.execute(stmt)
            try:
                await session.commit()
            except Exception as e:
                await session.rollback()
                raise e
            return result.rowcount

    async def return_processing_queued_runs_without_workflow(
        self, queued_run_ids: list[int]
    ) -> int:
        """Return claimed queued_runs to queued if no workflow was created for them."""
        if not queued_run_ids:
            return 0

        workflow_exists = (
            select(WorkflowRunModel.id)
            .where(WorkflowRunModel.queued_run_id == QueuedRunModel.id)
            .exists()
        )
        async with self.async_session() as session:
            result = await session.execute(
                update(QueuedRunModel)
                .where(
                    QueuedRunModel.id.in_(queued_run_ids),
                    QueuedRunModel.state == "processing",
                    ~workflow_exists,
                )
                .values(state="queued", processed_at=None)
            )
            try:
                await session.commit()
            except Exception:
                await session.rollback()
                raise
            return result.rowcount or 0

    async def cleanup_stuck_processing_queued_runs(
        self,
        threshold_seconds: int = 300,
        campaign_id: int | None = None,
    ) -> int:
        """Reset stuck processing queued runs back to queued (or mark as processed if workflow exists).

        Runs can get stuck in 'processing' state if an ARQ worker crashes, gets killed,
        encounters network disruptions, or suffers an unhandled exception before
        creating a workflow run or returning unprocessed claims.
        """
        cutoff = datetime.now(UTC) - timedelta(seconds=threshold_seconds)
        stuck_filter = [
            QueuedRunModel.state == "processing",
            or_(
                QueuedRunModel.processed_at < cutoff,
                QueuedRunModel.processed_at.is_(None),
            ),
        ]
        if campaign_id is not None:
            stuck_filter.append(QueuedRunModel.campaign_id == campaign_id)

        workflow_exists = (
            select(WorkflowRunModel.id)
            .where(WorkflowRunModel.queued_run_id == QueuedRunModel.id)
            .exists()
        )

        async with self.async_session() as session:
            # 1. Runs that actually had a WorkflowRun created: mark as processed to prevent double-dialing
            res_processed = await session.execute(
                update(QueuedRunModel)
                .where(
                    *stuck_filter,
                    workflow_exists,
                )
                .values(state="processed", processed_at=datetime.now(UTC))
            )

            # 2. Runs without a WorkflowRun: reset back to queued so they can be processed
            res_queued = await session.execute(
                update(QueuedRunModel)
                .where(
                    *stuck_filter,
                    ~workflow_exists,
                )
                .values(state="queued", processed_at=None)
            )

            try:
                await session.commit()
            except Exception:
                await session.rollback()
                raise

            reverted = res_queued.rowcount or 0
            marked_processed = res_processed.rowcount or 0
            total_cleaned = reverted + marked_processed
            if total_cleaned > 0:
                logger.warning(
                    f"Cleaned up {total_cleaned} stuck processing queued runs "
                    f"(reverted_to_queued={reverted}, marked_processed={marked_processed}, "
                    f"campaign_id={campaign_id})"
                )
            return total_cleaned

    async def count_queued_runs(
        self, campaign_id: int, state: str | None = None
    ) -> int:
        """Count queued runs, optionally filtered by state"""
        async with self.async_session() as session:
            query = select(func.count(QueuedRunModel.id)).where(
                QueuedRunModel.campaign_id == campaign_id
            )
            if state:
                query = query.where(QueuedRunModel.state == state)

            result = await session.execute(query)
            return result.scalar() or 0

    async def get_queued_runs_stats_for_campaigns(
        self, campaign_ids: list[int]
    ) -> dict[int, dict[str, int]]:
        """Return comprehensive queue stats for given campaigns:
        total (all queued runs created), executed (completed/failed/cancelled),
        active (processing in flight), pending (queued to dial right now),
        scheduled_retries (queued with future scheduled_for),
        and retry_attempts (runs where retry_count > 0).
        """
        if not campaign_ids:
            return {}
        now = datetime.now(UTC)
        async with self.async_session() as session:
            is_scheduled = case((QueuedRunModel.scheduled_for > now, 1), else_=0)
            is_retry = case((QueuedRunModel.retry_count > 0, 1), else_=0)
            query = (
                select(
                    QueuedRunModel.campaign_id,
                    QueuedRunModel.state,
                    is_scheduled.label("is_scheduled"),
                    is_retry.label("is_retry"),
                    func.count(QueuedRunModel.id),
                )
                .where(QueuedRunModel.campaign_id.in_(campaign_ids))
                .group_by(
                    QueuedRunModel.campaign_id,
                    QueuedRunModel.state,
                    is_scheduled,
                    is_retry,
                )
            )
            result = await session.execute(query)
            stats: dict[int, dict[str, int]] = {
                cid: {
                    "total": 0,
                    "executed": 0,
                    "active": 0,
                    "pending": 0,
                    "scheduled_retries": 0,
                    "retry_attempts": 0,
                    "completed_calls": 0,
                    "failed_calls": 0,
                    "unanswered_calls": 0,
                    "total_duration_seconds": 0,
                    "avg_connected_duration_seconds": 0,
                }
                for cid in campaign_ids
            }
            failed_queued: dict[int, int] = {cid: 0 for cid in campaign_ids}
            wf_failed_map: dict[int, int] = {cid: 0 for cid in campaign_ids}
            for campaign_id, state, is_sched, is_ret, count in result.all():
                stats[campaign_id]["total"] += count
                if is_ret:
                    stats[campaign_id]["retry_attempts"] += count
                if state in ("processed", "cancelled", "failed"):
                    stats[campaign_id]["executed"] += count
                if state == "failed":
                    failed_queued[campaign_id] += count
                elif state == "queued":
                    if is_sched:
                        stats[campaign_id]["scheduled_retries"] += count
                    else:
                        stats[campaign_id]["pending"] += count

            # Ground-truth call outcome aggregates from workflow runs
            try:
                wf_disp = func.coalesce(
                    WorkflowRunModel.gathered_context.op("->>")(
                        "mapped_call_disposition"
                    ),
                    WorkflowRunModel.gathered_context.op("->>")("call_outcome"),
                    WorkflowRunModel.gathered_context.op("->>")("call_disposition"),
                )
                wf_query = (
                    select(
                        WorkflowRunModel.campaign_id,
                        func.count(
                            case(
                                (WorkflowRunModel.is_completed.is_(False), 1),
                                else_=None,
                            )
                        ).label("active_calls"),
                        func.count(
                            case(
                                (wf_disp.in_(FAILED_CALL_DISPOSITIONS), 1),
                                else_=None,
                            )
                        ).label("failed_calls"),
                        func.count(
                            case(
                                (wf_disp.in_(UNANSWERED_CALL_DISPOSITIONS), 1),
                                else_=None,
                            )
                        ).label("unanswered_calls"),
                        func.count(
                            case(
                                (
                                    and_(
                                        WorkflowRunModel.is_completed.is_(True),
                                        or_(
                                            wf_disp.is_(None),
                                            wf_disp.notin_(
                                                NON_CONNECTED_CALL_DISPOSITIONS
                                            ),
                                        ),
                                    ),
                                    1,
                                ),
                                else_=None,
                            )
                        ).label("completed_calls"),
                    )
                    .where(WorkflowRunModel.campaign_id.in_(campaign_ids))
                    .group_by(WorkflowRunModel.campaign_id)
                )
                wf_result = await session.execute(wf_query)
                for row in wf_result.all():
                    cid, act_calls, f_calls, u_calls, c_calls = row[:5]
                    if cid in stats:
                        wf_f = f_calls or 0
                        wf_u = u_calls or 0
                        wf_c = c_calls or 0
                        wf_executed = wf_f + wf_u + wf_c
                        # Only add QueuedRun failures that have no WorkflowRun representation
                        # (preflight failures), never double-counting retry-exhausted runs.
                        orphaned_failed_fallback = min(
                            failed_queued.get(cid, 0),
                            max(0, stats[cid]["executed"] - wf_executed),
                        )
                        stats[cid]["active"] = act_calls or 0
                        wf_failed_map[cid] = wf_f
                        stats[cid]["failed_calls"] = wf_f + orphaned_failed_fallback
                        stats[cid]["unanswered_calls"] = wf_u
                        stats[cid]["completed_calls"] = wf_c
            except Exception as e:
                logger.warning(f"Failed to query workflow run stats for campaigns: {e}")

            # Supplemental lead-level & exact duration reconciliation
            try:
                wf_disp = func.coalesce(
                    WorkflowRunModel.gathered_context.op("->>")(
                        "mapped_call_disposition"
                    ),
                    WorkflowRunModel.gathered_context.op("->>")("call_outcome"),
                    WorkflowRunModel.gathered_context.op("->>")("call_disposition"),
                )
                subq_wf_qids = select(WorkflowRunModel.queued_run_id).where(
                    WorkflowRunModel.campaign_id.in_(campaign_ids),
                    WorkflowRunModel.queued_run_id.is_not(None),
                )
                subq_child_parents = select(QueuedRunModel.parent_queued_run_id).where(
                    QueuedRunModel.campaign_id.in_(campaign_ids),
                    QueuedRunModel.parent_queued_run_id.is_not(None),
                )
                orphaned_q = (
                    select(QueuedRunModel.campaign_id, func.count(QueuedRunModel.id))
                    .where(
                        QueuedRunModel.campaign_id.in_(campaign_ids),
                        QueuedRunModel.state == "failed",
                        QueuedRunModel.id.not_in(subq_wf_qids),
                        QueuedRunModel.id.not_in(subq_child_parents),
                    )
                    .group_by(QueuedRunModel.campaign_id)
                )
                orphaned_res = await session.execute(orphaned_q)
                orphaned_map = {cid: (cnt or 0) for cid, cnt in orphaned_res.all()}
                for cid in campaign_ids:
                    if cid in stats:
                        stats[cid]["failed_calls"] = wf_failed_map.get(
                            cid, 0
                        ) + orphaned_map.get(cid, 0)

                # Lead-level aggregation deduplicated by root lead (collapse retry
                # suffixes like `_retry_1` / `_retry_1_retry_2` into one unique lead)
                root_source_uuid = func.regexp_replace(
                    QueuedRunModel.source_uuid,
                    r"(_retry_[0-9]+)+$",
                    "",
                ).label("root_source_uuid")
                lead_subq = (
                    select(
                        QueuedRunModel.campaign_id.label("campaign_id"),
                        root_source_uuid,
                        func.max(
                            case(
                                (
                                    and_(
                                        WorkflowRunModel.is_completed.is_(True),
                                        or_(
                                            wf_disp.is_(None),
                                            wf_disp.notin_(
                                                NON_CONNECTED_CALL_DISPOSITIONS
                                            ),
                                        ),
                                    ),
                                    1,
                                ),
                                else_=0,
                            )
                        ).label("lead_connected"),
                        func.max(
                            case(
                                (
                                    or_(
                                        QueuedRunModel.state.in_(
                                            ["queued", "processing"]
                                        ),
                                        WorkflowRunModel.is_completed.is_(False),
                                    ),
                                    1,
                                ),
                                else_=0,
                            )
                        ).label("lead_pending"),
                        func.max(
                            case(
                                (
                                    or_(
                                        QueuedRunModel.state.in_(
                                            ["processed", "failed", "cancelled"]
                                        ),
                                        WorkflowRunModel.id.is_not(None),
                                    ),
                                    1,
                                ),
                                else_=0,
                            )
                        ).label("lead_attempted"),
                    )
                    .select_from(QueuedRunModel)
                    .outerjoin(
                        WorkflowRunModel,
                        WorkflowRunModel.queued_run_id == QueuedRunModel.id,
                    )
                    .where(QueuedRunModel.campaign_id.in_(campaign_ids))
                    .group_by(QueuedRunModel.campaign_id, root_source_uuid)
                    .subquery()
                )
                lead_agg_q = select(
                    lead_subq.c.campaign_id,
                    func.coalesce(func.sum(lead_subq.c.lead_connected), 0),
                    func.coalesce(
                        func.sum(
                            case(
                                (
                                    and_(
                                        lead_subq.c.lead_connected == 0,
                                        lead_subq.c.lead_pending == 0,
                                        lead_subq.c.lead_attempted == 1,
                                    ),
                                    1,
                                ),
                                else_=0,
                            )
                        ),
                        0,
                    ),
                    func.coalesce(func.sum(lead_subq.c.lead_attempted), 0),
                ).group_by(lead_subq.c.campaign_id)
                lead_res = await session.execute(lead_agg_q)
                for cid, c_leads, u_leads, p_leads in lead_res.all():
                    if cid in stats:
                        stats[cid]["connected_leads"] = int(c_leads or 0)
                        stats[cid]["unreached_leads"] = int(u_leads or 0)
                        stats[cid]["processed_leads"] = int(p_leads or 0)

                # Duration totals from WorkflowRunModel (usage_info or cost_info)
                dur_text_expr = func.coalesce(
                    func.nullif(
                        WorkflowRunModel.usage_info.op("->>")("call_duration_seconds"),
                        "",
                    ),
                    func.nullif(
                        WorkflowRunModel.cost_info.op("->>")("call_duration_seconds"),
                        "",
                    ),
                )
                dur_num_expr = case(
                    (
                        dur_text_expr.op("~")(r"^[0-9]+(\.[0-9]+)?$"),
                        cast(dur_text_expr, Float),
                    ),
                    else_=0.0,
                )
                dur_q = (
                    select(
                        WorkflowRunModel.campaign_id,
                        func.coalesce(func.sum(dur_num_expr), 0.0),
                        func.count(case((dur_num_expr > 0, 1), else_=None)),
                    )
                    .where(WorkflowRunModel.campaign_id.in_(campaign_ids))
                    .group_by(WorkflowRunModel.campaign_id)
                )
                dur_res = await session.execute(dur_q)
                for cid, sum_dur, dur_cnt in dur_res.all():
                    if cid in stats:
                        tot_dur = int(round(float(sum_dur or 0)))
                        stats[cid]["total_duration_seconds"] = tot_dur
                        divisor = int(dur_cnt or 0) or stats[cid]["completed_calls"]
                        stats[cid]["avg_connected_duration_seconds"] = (
                            int(round(tot_dur / divisor)) if divisor > 0 else 0
                        )
            except Exception as e:
                logger.debug(
                    f"Supplemental lead/duration campaign stats skipped or unavailable: {e}"
                )

            return stats

    async def get_workflow_runs_by_campaign(
        self, campaign_id: int
    ) -> list[WorkflowRunModel]:
        """Get all workflow runs for a campaign (internal use)"""
        async with self.async_session() as session:
            query = (
                select(WorkflowRunModel)
                .where(WorkflowRunModel.campaign_id == campaign_id)
                .order_by(WorkflowRunModel.created_at)
            )
            result = await session.execute(query)
            return list(result.scalars().all())

    async def get_completed_runs_for_report(
        self,
        *,
        campaign_id: int | None = None,
        workflow_id: int | None = None,
        start_date: datetime | None = None,
        end_date: datetime | None = None,
    ) -> list:
        """Get completed workflow runs for a run report CSV.

        Scope the query by exactly one of campaign_id or workflow_id.
        Returns rows with only the columns needed for report generation.
        """
        if (campaign_id is None) == (workflow_id is None):
            raise ValueError("Provide exactly one of campaign_id or workflow_id")

        async with self.async_session() as session:
            conditions = [
                WorkflowRunModel.is_completed.is_(True),
            ]
            if campaign_id is not None:
                conditions.append(WorkflowRunModel.campaign_id == campaign_id)
            if workflow_id is not None:
                conditions.append(WorkflowRunModel.workflow_id == workflow_id)
            if start_date is not None:
                conditions.append(WorkflowRunModel.created_at >= start_date)
            if end_date is not None:
                conditions.append(WorkflowRunModel.created_at <= end_date)

            query = (
                select(
                    WorkflowRunModel.id,
                    WorkflowRunModel.workflow_id,
                    WorkflowRunModel.definition_id,
                    WorkflowRunModel.campaign_id,
                    WorkflowRunModel.created_at,
                    WorkflowRunModel.initial_context,
                    WorkflowRunModel.gathered_context,
                    WorkflowRunModel.cost_info,
                    WorkflowRunModel.usage_info,
                    WorkflowRunModel.public_access_token,
                )
                .where(*conditions)
                .order_by(WorkflowRunModel.created_at.desc())
            )
            result = await session.execute(query)
            runs = list(result.all())

            # When querying for a campaign report, also include pre-flight failed queued runs
            # that have no associated workflow run (e.g. pool exhausted, format invalid)
            if campaign_id is not None:
                campaign = await session.get(CampaignModel, campaign_id)
                wf_id = campaign.workflow_id if campaign else None

                subq_wf = select(WorkflowRunModel.queued_run_id).where(
                    WorkflowRunModel.campaign_id == campaign_id,
                    WorkflowRunModel.queued_run_id.is_not(None),
                )
                subq_child = select(QueuedRunModel.parent_queued_run_id).where(
                    QueuedRunModel.campaign_id == campaign_id,
                    QueuedRunModel.parent_queued_run_id.is_not(None),
                )

                queued_conditions = [
                    QueuedRunModel.campaign_id == campaign_id,
                    QueuedRunModel.state == "failed",
                    QueuedRunModel.id.not_in(subq_wf),
                    QueuedRunModel.id.not_in(subq_child),
                ]
                if start_date is not None:
                    queued_conditions.append(QueuedRunModel.created_at >= start_date)
                if end_date is not None:
                    queued_conditions.append(QueuedRunModel.created_at <= end_date)

                queued_query = (
                    select(QueuedRunModel)
                    .where(*queued_conditions)
                    .order_by(QueuedRunModel.created_at.desc())
                )
                queued_result = await session.execute(queued_query)
                orphaned_queued = queued_result.scalars().all()

                for q in orphaned_queued:
                    reason = q.retry_reason or "preflight_failed"
                    initial_ctx = q.context_variables or {}
                    extracted = {k: v for k, v in initial_ctx.items() if k != "phone_number"}
                    call_tags = ["preflight_failed"]
                    if reason != "preflight_failed":
                        call_tags.append(reason)
                    failed_row = ReportRunRow(
                        id=None,
                        workflow_id=wf_id,
                        definition_id=None,
                        campaign_id=q.campaign_id,
                        created_at=q.processed_at or q.created_at,
                        initial_context=initial_ctx,
                        gathered_context={
                            "mapped_call_disposition": "failed",
                            "call_tags": call_tags,
                            "extracted_variables": extracted,
                        },
                        cost_info={},
                        usage_info={"call_duration_seconds": 0},
                        public_access_token=None,
                    )
                    runs.append(failed_row)

                runs.sort(
                    key=lambda r: r.created_at or datetime.min.replace(tzinfo=UTC),
                    reverse=True,
                )

            return runs

    async def create_queued_run(
        self,
        campaign_id: int,
        source_uuid: str,
        context_variables: dict,
        state: str = "queued",
        retry_count: int = 0,
        parent_queued_run_id: int | None = None,
        scheduled_for: datetime | None = None,
        retry_reason: str | None = None,
    ) -> QueuedRunModel:
        """Create a single queued run with retry support"""
        async with self.async_session() as session:
            queued_run = QueuedRunModel(
                campaign_id=campaign_id,
                source_uuid=source_uuid,
                context_variables=context_variables,
                state=state,
                retry_count=retry_count,
                parent_queued_run_id=parent_queued_run_id,
                scheduled_for=scheduled_for,
                retry_reason=retry_reason,
            )
            session.add(queued_run)
            try:
                await session.commit()
            except Exception as e:
                await session.rollback()
                raise e
            await session.refresh(queued_run)
            return queued_run

    async def get_queued_run_by_id(
        self, queued_run_id: int
    ) -> QueuedRunModel | None:
        """Get a queued run by ID"""
        async with self.async_session() as session:
            query = select(QueuedRunModel).where(QueuedRunModel.id == queued_run_id)
            result = await session.execute(query)
            return result.scalar_one_or_none()

    async def get_queued_run_by_source_uuid(
        self, campaign_id: int, source_uuid: str
    ) -> QueuedRunModel | None:
        """Get a queued run by campaign_id and unique source_uuid"""
        async with self.async_session() as session:
            query = select(QueuedRunModel).where(
                QueuedRunModel.campaign_id == campaign_id,
                QueuedRunModel.source_uuid == source_uuid,
            )
            result = await session.execute(query)
            return result.scalar_one_or_none()

    async def get_campaigns_by_status(self, statuses: list[str]) -> list[CampaignModel]:
        """Get campaigns by status"""
        async with self.async_session() as session:
            query = (
                select(CampaignModel)
                .where(CampaignModel.state.in_(statuses))
                .order_by(CampaignModel.created_at.desc())
            )
            result = await session.execute(query)
            return list(result.scalars().all())

    async def get_queued_runs_count(self, campaign_id: int, states: list[str], non_scheduled_only: bool = False) -> int:
        """Get count of queued runs for a campaign in specified states"""
        async with self.async_session() as session:
            query = select(func.count(QueuedRunModel.id)).where(
                QueuedRunModel.campaign_id == campaign_id,
                QueuedRunModel.state.in_(states),
            )
            if non_scheduled_only:
                query = query.where(QueuedRunModel.scheduled_for.is_(None))
            result = await session.execute(query)
            return result.scalar() or 0

    async def get_scheduled_runs_count(
        self,
        campaign_id: int,
        scheduled_before: datetime | None = None,
        scheduled_after: datetime | None = None,
        retry_reason: str | None = None,
    ) -> int:
        """Get count of scheduled runs for a campaign"""
        async with self.async_session() as session:
            conditions = [
                QueuedRunModel.campaign_id == campaign_id,
                QueuedRunModel.scheduled_for.isnot(None),
                QueuedRunModel.state == "queued",
            ]

            if scheduled_before:
                conditions.append(QueuedRunModel.scheduled_for <= scheduled_before)
            if scheduled_after:
                conditions.append(QueuedRunModel.scheduled_for > scheduled_after)
            if retry_reason is not None:
                conditions.append(QueuedRunModel.retry_reason == retry_reason)

            query = select(func.count(QueuedRunModel.id)).where(*conditions)
            result = await session.execute(query)
            return result.scalar() or 0

    async def claim_queued_runs_for_processing(
        self,
        campaign_id: int,
        scheduled_before: datetime,
        limit: int = 10,
    ) -> list[QueuedRunModel]:
        """
        Atomically claim queued runs for processing using SELECT FOR UPDATE SKIP LOCKED.

        This method is thread-safe - multiple workers can call it concurrently without
        processing the same runs. It:
        1. Prioritizes scheduled retries that are due
        2. Falls back to regular queued runs if more slots available
        3. Locks selected rows and marks them as 'processing' atomically

        Returns: List of claimed QueuedRunModel objects
        """
        async with self.async_session() as session:
            claimed_runs = []

            # First, get scheduled retries that are due (with lock)
            scheduled_query = (
                select(QueuedRunModel)
                .where(
                    QueuedRunModel.campaign_id == campaign_id,
                    QueuedRunModel.state == "queued",
                    QueuedRunModel.scheduled_for.isnot(None),
                    QueuedRunModel.scheduled_for <= scheduled_before,
                )
            )

            scheduled_query = (
                scheduled_query
                .order_by(QueuedRunModel.scheduled_for)
                .limit(limit)
                .with_for_update(skip_locked=True)
            )

            scheduled_result = await session.execute(scheduled_query)
            scheduled_runs = list(scheduled_result.scalars().all())

            now = datetime.now(UTC)
            # Mark scheduled runs as processing
            for run in scheduled_runs:
                run.state = "processing"
                run.processed_at = now
                claimed_runs.append(run)

            remaining_slots = limit - len(scheduled_runs)

            # Then get regular queued runs if we have remaining slots
            if remaining_slots > 0:
                regular_query = (
                    select(QueuedRunModel)
                    .where(
                        QueuedRunModel.campaign_id == campaign_id,
                        QueuedRunModel.state == "queued",
                        QueuedRunModel.scheduled_for.is_(None),
                    )
                    .order_by(QueuedRunModel.id.asc())
                    .limit(remaining_slots)
                    .with_for_update(skip_locked=True)
                )

                regular_result = await session.execute(regular_query)
                regular_runs = list(regular_result.scalars().all())

                # Mark regular runs as processing
                for run in regular_runs:
                    run.state = "processing"
                    run.processed_at = now
                    claimed_runs.append(run)

            # Commit the state changes
            try:
                await session.commit()
            except Exception as e:
                await session.rollback()
                raise e

            # Refresh to get updated state
            for run in claimed_runs:
                await session.refresh(run)

            return claimed_runs
