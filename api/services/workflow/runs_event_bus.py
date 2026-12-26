"""On-demand org-scoped Redis PubSub event bus for /runs live refresh.

- Zero DB queries when no /runs tab is open (fire-and-forget Redis PUBLISH).
- One shared Redis PubSub connection per worker process, fanned out to any
  connected SSE tabs for that organization.
- Reuses REDIS_URL from api.constants.
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import redis.asyncio as aioredis
from loguru import logger

from api.constants import REDIS_URL

_CHANNEL_PREFIX = "org:"
_CHANNEL_SUFFIX = ":runs-events"


def org_runs_channel(organization_id: int) -> str:
    return f"{_CHANNEL_PREFIX}{int(organization_id)}{_CHANNEL_SUFFIX}"


class OrgRunsEventMultiplexer:
    """Per-worker Redis PubSub fan-out for org-level workflow run lifecycle events."""

    def __init__(self, redis_url: str = REDIS_URL) -> None:
        self._redis_url = redis_url
        self._redis: aioredis.Redis | None = None
        self._pubsub: aioredis.client.PubSub | None = None
        self._lock = asyncio.Lock()
        self._viewer_queues: dict[str, set[asyncio.Queue[dict[str, Any]]]] = {}
        self._reader_task: asyncio.Task[None] | None = None
        self._workflow_org_cache: dict[int, int] = {}

    def get_cached_org_id(self, workflow_id: int) -> int | None:
        return self._workflow_org_cache.get(int(workflow_id))

    def cache_workflow_org(self, workflow_id: int, organization_id: int) -> None:
        if len(self._workflow_org_cache) > 10_000:
            self._workflow_org_cache.clear()
        self._workflow_org_cache[int(workflow_id)] = int(organization_id)

    async def _get_redis(self) -> aioredis.Redis:
        if self._redis is None:
            self._redis = aioredis.from_url(self._redis_url, decode_responses=True)
        return self._redis

    def _ensure_reader_started(self) -> None:
        if self._reader_task is None or self._reader_task.done():
            self._reader_task = asyncio.create_task(self._reader_loop())

    async def _reader_loop(self) -> None:
        backoff = 0.25
        while True:
            try:
                if self._pubsub is None:
                    redis = await self._get_redis()
                    self._pubsub = redis.pubsub(ignore_subscribe_messages=True)
                    channels = list(self._viewer_queues.keys())
                    if channels:
                        await self._pubsub.subscribe(*channels)

                if not self._viewer_queues or getattr(self._pubsub, "connection", None) is None:
                    await asyncio.sleep(0.15)
                    continue

                msg = await self._pubsub.get_message(timeout=1.0)
                if msg is None:
                    continue

                backoff = 0.25
                if msg.get("type") != "message":
                    continue
                channel = msg.get("channel")
                raw_data = msg.get("data")
                if not channel or not raw_data:
                    continue
                try:
                    parsed = json.loads(raw_data)
                except Exception:
                    continue

                queues = self._viewer_queues.get(channel)
                if queues:
                    for q in list(queues):
                        if q.full():
                            try:
                                q.get_nowait()
                            except asyncio.QueueEmpty:
                                pass
                        try:
                            q.put_nowait(parsed)
                        except asyncio.QueueFull:
                            pass
            except asyncio.CancelledError:
                return
            except Exception as exc:
                logger.warning(f"[runs-events] PubSub reader error, reconnecting: {exc}")
                try:
                    if self._pubsub is not None:
                        await self._pubsub.close()
                except Exception:
                    pass
                self._pubsub = None
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 5.0)

    async def subscribe(self, organization_id: int) -> asyncio.Queue[dict[str, Any]]:
        channel = org_runs_channel(organization_id)
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=32)
        async with self._lock:
            is_first = channel not in self._viewer_queues
            self._viewer_queues.setdefault(channel, set()).add(queue)
            if is_first and self._pubsub is not None:
                try:
                    await self._pubsub.subscribe(channel)
                except Exception as exc:
                    logger.debug(f"[runs-events] subscribe failed: {exc}")
            self._ensure_reader_started()
        return queue

    async def unsubscribe(
        self, organization_id: int, queue: asyncio.Queue[dict[str, Any]]
    ) -> None:
        channel = org_runs_channel(organization_id)
        async with self._lock:
            queues = self._viewer_queues.get(channel)
            if not queues:
                return
            queues.discard(queue)
            if not queues:
                self._viewer_queues.pop(channel, None)
                if self._pubsub is not None:
                    try:
                        await self._pubsub.unsubscribe(channel)
                    except Exception:
                        pass

    async def publish(
        self, organization_id: int, event_type: str, run_id: int
    ) -> None:
        try:
            redis = await self._get_redis()
            payload = json.dumps(
                {
                    "type": event_type,
                    "run_id": int(run_id),
                    "ts": int(time.time() * 1000),
                },
                separators=(",", ":"),
            )
            await redis.publish(org_runs_channel(organization_id), payload)
        except Exception as exc:
            logger.debug(f"[runs-events] publish failed: {exc}")


_multiplexer: OrgRunsEventMultiplexer | None = None


def get_org_runs_event_bus() -> OrgRunsEventMultiplexer:
    global _multiplexer
    if _multiplexer is None:
        _multiplexer = OrgRunsEventMultiplexer()
    return _multiplexer


def schedule_org_run_event(
    organization_id: int | None, event_type: str, run_id: int
) -> None:
    """Fire-and-forget publish on the running event loop (safe in any async context)."""
    if not organization_id or not run_id:
        return
    try:
        loop = asyncio.get_running_loop()
        loop.create_task(
            get_org_runs_event_bus().publish(organization_id, event_type, run_id)
        )
    except RuntimeError:
        pass
