"""Shared campaign calling-hours evaluation helper."""

from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from loguru import logger


def is_within_campaign_schedule(
    campaign: Any, *, now_dt: datetime | None = None
) -> bool:
    """Return True if the current time falls within the campaign's schedule windows.

    Returns True (allow scheduling) when:
    - No ``schedule_config`` in ``orchestrator_metadata``
    - ``schedule_config.enabled`` is False
    - ``schedule_config.slots`` is empty
    - ``schedule_config.timezone`` is invalid (fails open with warning)
    - Current local wall-clock time matches a same-day or overnight slot
    """
    metadata = getattr(campaign, "orchestrator_metadata", None)
    if not metadata:
        return True

    schedule_config = metadata.get("schedule_config")
    if not schedule_config or not schedule_config.get("enabled", False):
        return True

    slots = schedule_config.get("slots")
    if not slots:
        return True

    timezone_str = schedule_config.get("timezone", "UTC")
    try:
        tz = ZoneInfo(timezone_str)
    except (KeyError, Exception):
        campaign_id = getattr(campaign, "id", "unknown")
        logger.warning(
            f"campaign_id: {campaign_id} - Invalid timezone '{timezone_str}' in schedule_config, "
            "failing open (allowing scheduling)"
        )
        return True

    now = now_dt.astimezone(tz) if now_dt is not None else datetime.now(tz)
    current_day = now.weekday()  # 0=Monday .. 6=Sunday
    prev_day = (current_day - 1) % 7
    current_time = now.strftime("%H:%M")

    for slot in slots:
        day = slot.get("day_of_week")
        start = slot.get("start_time", "")
        end = slot.get("end_time", "")
        if not start or not end or start == end:
            continue

        if start < end:
            if day == current_day and start <= current_time < end:
                return True
        else:
            # Overnight slot spanning midnight (e.g. 22:00 to 02:00)
            if day == current_day and current_time >= start:
                return True
            if day == prev_day and current_time < end:
                return True

    return False
