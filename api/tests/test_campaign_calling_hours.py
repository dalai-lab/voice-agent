from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from zoneinfo import ZoneInfo

import pytest
from pydantic import ValidationError

from api.routes.campaign import TimeSlotRequest
from api.services.campaign.campaign_call_dispatcher import CampaignCallDispatcher
from api.services.campaign.schedule import is_within_campaign_schedule
from api.tasks.campaign_tasks import process_campaign_batch


def _campaign_with_schedule(
    *,
    enabled: bool = True,
    timezone: str = "Asia/Kolkata",
    slots: list[dict] | None = None,
    state: str = "running",
):
    return SimpleNamespace(
        id=42,
        organization_id=8,
        workflow_id=1,
        telephony_configuration_id=7,
        rate_limit_per_second=10,
        state=state,
        orchestrator_metadata={
            "schedule_config": {
                "enabled": enabled,
                "timezone": timezone,
                "slots": slots if slots is not None else [],
            }
        },
    )


class TestScheduleHelper:
    def test_daytime_slot_inside_and_outside(self):
        campaign = _campaign_with_schedule(
            slots=[{"day_of_week": 0, "start_time": "09:00", "end_time": "21:00"}]
        )
        ist = ZoneInfo("Asia/Kolkata")
        # Monday 2026-12-07 10:00 IST -> inside
        assert is_within_campaign_schedule(
            campaign, now_dt=datetime(2026, 12, 7, 10, 0, tzinfo=ist)
        )
        # Monday 2026-12-07 21:00 IST -> outside (end_time exclusive)
        assert not is_within_campaign_schedule(
            campaign, now_dt=datetime(2026, 12, 7, 21, 0, tzinfo=ist)
        )
        # Tuesday 2026-12-08 10:00 IST -> outside
        assert not is_within_campaign_schedule(
            campaign, now_dt=datetime(2026, 12, 8, 10, 0, tzinfo=ist)
        )

    def test_overnight_slot_wraps_midnight_including_sunday_to_monday(self):
        # Sunday (6) 22:00 -> 02:00 Monday (0)
        campaign = _campaign_with_schedule(
            timezone="UTC",
            slots=[{"day_of_week": 6, "start_time": "22:00", "end_time": "02:00"}],
        )
        # Sunday 2026-12-06 23:30 UTC -> inside
        assert is_within_campaign_schedule(
            campaign, now_dt=datetime(2026, 12, 6, 23, 30, tzinfo=UTC)
        )
        # Monday 2026-12-07 01:30 UTC -> still inside via prev_day wraparound
        assert is_within_campaign_schedule(
            campaign, now_dt=datetime(2026, 12, 7, 1, 30, tzinfo=UTC)
        )
        # Monday 2026-12-07 02:00 UTC -> outside
        assert not is_within_campaign_schedule(
            campaign, now_dt=datetime(2026, 12, 7, 2, 0, tzinfo=UTC)
        )


class TestTimeSlotValidation:
    def test_rejects_invalid_hh_mm(self):
        with pytest.raises(ValidationError):
            TimeSlotRequest(day_of_week=0, start_time="25:00", end_time="21:00")
        with pytest.raises(ValidationError):
            TimeSlotRequest(day_of_week=0, start_time="09:60", end_time="21:00")
        with pytest.raises(ValidationError):
            TimeSlotRequest(day_of_week=0, start_time="09:00", end_time="24:00")

        valid = TimeSlotRequest(day_of_week=0, start_time="09:00", end_time="21:00")
        assert valid.start_time == "09:00"
        assert valid.end_time == "21:00"


class TestMidBatchAndPreClaimScheduleGuards:
    @pytest.mark.asyncio
    async def test_process_campaign_batch_skips_when_outside_schedule(self):
        campaign = _campaign_with_schedule(
            slots=[{"day_of_week": 0, "start_time": "09:00", "end_time": "21:00"}]
        )
        with (
            patch("api.tasks.campaign_tasks.db_client") as mock_db,
            patch(
                "api.tasks.campaign_tasks.is_within_campaign_schedule",
                return_value=False,
            ),
            patch(
                "api.tasks.campaign_tasks.campaign_call_dispatcher"
            ) as mock_dispatcher,
        ):
            mock_db.get_campaign_by_id = AsyncMock(return_value=campaign)
            mock_dispatcher.process_batch = AsyncMock()

            await process_campaign_batch({}, campaign_id=42, batch_size=10)

            mock_dispatcher.process_batch.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_dispatch_batch_returns_remaining_claims_when_window_closes_mid_batch(self):
        dispatcher = CampaignCallDispatcher()
        campaign = _campaign_with_schedule(
            slots=[{"day_of_week": 0, "start_time": "09:00", "end_time": "21:00"}]
        )
        queued_runs = [
            SimpleNamespace(id=101, retry_count=0, context_variables={}),
            SimpleNamespace(id=102, retry_count=0, context_variables={}),
        ]

        with (
            patch("api.services.campaign.campaign_call_dispatcher.db_client") as mock_db,
            patch(
                "api.services.campaign.campaign_call_dispatcher.call_concurrency"
            ) as mock_cc,
            patch(
                "api.services.campaign.campaign_call_dispatcher.rate_limiter"
            ) as mock_rl,
            patch.object(
                dispatcher,
                "get_provider_for_campaign",
                AsyncMock(return_value=SimpleNamespace(from_numbers=["+911234567890"])),
            ),
            patch.object(dispatcher, "apply_rate_limit", AsyncMock()),
            patch.object(dispatcher, "acquire_concurrent_slot", AsyncMock(return_value=MagicMock())),
            patch.object(
                dispatcher,
                "dispatch_call",
                AsyncMock(return_value=SimpleNamespace(id=9001)),
            ),
            patch(
                "api.services.campaign.campaign_call_dispatcher.is_within_campaign_schedule",
                side_effect=[True, False],
            ),
        ):
            mock_db.get_campaign_by_id = AsyncMock(return_value=campaign)
            mock_db.claim_queued_runs_for_processing = AsyncMock(return_value=queued_runs)
            mock_db.update_queued_run = AsyncMock()
            mock_db.increment_campaign_processed_rows = AsyncMock()
            mock_db.return_processing_queued_runs_without_workflow = AsyncMock(
                return_value=1
            )
            mock_cc.check_slots_available = AsyncMock(return_value=True)
            mock_rl.initialize_from_number_pool = AsyncMock(return_value=True)

            processed = await dispatcher.process_batch(campaign_id=42, batch_size=2)

            assert processed == 1
            mock_db.return_processing_queued_runs_without_workflow.assert_awaited_once_with(
                [102]
            )
