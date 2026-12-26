"""On-demand Redis-backed live call transcript streaming.

Zero-overhead when unwatched:
- Each call's LiveCallPublisher starts dormant (_watched=False) with zero Redis
  writes and zero background tasks.
- When a viewer opens an SSE stream, the worker's shared LiveStreamMultiplexer
  sends a `watch` control message, snapshots InMemoryLogsBuffer as `rtf-backlog`,
  and streams live interim (150ms coalesced) & final events until `unwatch` or
  `rtf-call-ended`.
"""

from __future__ import annotations

import asyncio
import base64
import json
import time
from collections.abc import Callable
from typing import Any

import redis.asyncio as aioredis
from loguru import logger

from api.constants import REDIS_URL

VIEWERS_KEY_PREFIX = "live_call"
VIEWER_LEASE_SECONDS = 45
MAX_VIEWERS_PER_RUN = 25
INTERIM_THROTTLE_SECONDS = 0.15
PUBLISHER_QUEUE_MAXSIZE = 256
VIEWER_QUEUE_MAXSIZE = 256

AUDIO_LISTENER_LEASE_SECONDS = 30
MAX_AUDIO_LISTENERS_PER_RUN = 10
AUDIO_PUBLISHER_QUEUE_MAXSIZE = 32
AUDIO_LISTENER_QUEUE_MAXSIZE = 48


def viewers_key(run_id: int) -> str:
    return f"{VIEWERS_KEY_PREFIX}:{run_id}:viewers"


def ctrl_channel(run_id: int) -> str:
    return f"{VIEWERS_KEY_PREFIX}:{run_id}:ctrl"


def data_channel(run_id: int) -> str:
    return f"{VIEWERS_KEY_PREFIX}:{run_id}:channel"


def audio_listeners_key(run_id: int) -> str:
    return f"{VIEWERS_KEY_PREFIX}:{run_id}:audio_listeners"


def audio_ctrl_channel(run_id: int) -> str:
    return f"{VIEWERS_KEY_PREFIX}:{run_id}:audio_ctrl"


def audio_data_channel(run_id: int) -> str:
    return f"{VIEWERS_KEY_PREFIX}:{run_id}:audio_data"


def _is_interim_event(event: dict[str, Any]) -> bool:
    etype = event.get("type")
    payload = event.get("payload") or {}
    # Only cumulative user STT interims should be throttled/dropped under load.
    # Streaming bot text chunks (rtf-bot-text streaming=True) are incremental
    # word deltas — dropping any chunk deletes words from the live transcript.
    if etype == "rtf-user-transcription" and payload.get("final") is False:
        return True
    return False


class LiveStreamMultiplexer:
    """Worker-wide single Redis Pub/Sub multiplexer for live call streams."""

    def __init__(self, redis_url: str = REDIS_URL):
        self._redis_url = redis_url
        self._pool: aioredis.ConnectionPool | None = None
        self._redis: aioredis.Redis | None = None
        self._pubsub: aioredis.client.PubSub | None = None
        self._reader_task: asyncio.Task | None = None
        self._lock = asyncio.Lock()

        # Channel -> set of local viewer queues (for data_channel)
        self._viewer_queues: dict[str, set[asyncio.Queue[dict[str, Any]]]] = {}
        # Channel -> control callback (for ctrl_channel)
        self._ctrl_handlers: dict[str, Callable[[dict[str, Any]], None]] = {}

    async def _get_redis(self) -> aioredis.Redis:
        if self._redis is None:
            self._pool = aioredis.ConnectionPool.from_url(
                self._redis_url,
                max_connections=32,
                decode_responses=True,
            )
            self._redis = aioredis.Redis(connection_pool=self._pool)
        return self._redis

    async def _ensure_reader(self) -> aioredis.client.PubSub:
        if self._pubsub is None:
            redis = await self._get_redis()
            self._pubsub = redis.pubsub(ignore_subscribe_messages=True)
        if self._reader_task is None or self._reader_task.done():
            self._reader_task = asyncio.create_task(self._reader_loop())
        return self._pubsub

    async def _reader_loop(self) -> None:
        backoff = 0.25
        while True:
            try:
                if self._pubsub is None:
                    redis = await self._get_redis()
                    self._pubsub = redis.pubsub(ignore_subscribe_messages=True)
                    channels = list(self._viewer_queues.keys()) + list(
                        self._ctrl_handlers.keys()
                    )
                    if channels:
                        await self._pubsub.subscribe(*channels)

                if getattr(self._pubsub, "connection", None) is None:
                    await asyncio.sleep(0.05)
                    continue

                msg = await self._pubsub.get_message(timeout=1.0)
                if msg is None:
                    if (
                        not self._viewer_queues
                        and not self._ctrl_handlers
                    ):
                        await asyncio.sleep(0.1)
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

                ctrl_cb = self._ctrl_handlers.get(channel)
                if ctrl_cb is not None:
                    try:
                        ctrl_cb(parsed)
                    except Exception as exc:
                        logger.debug(f"[live-stream] ctrl callback error: {exc}")
                    continue

                queues = self._viewer_queues.get(channel)
                if queues:
                    is_interim = _is_interim_event(parsed)
                    for q in list(queues):
                        if q.full():
                            if is_interim:
                                continue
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
                logger.warning(f"[live-stream] PubSub reader error, reconnecting: {exc}")
                try:
                    if self._pubsub is not None:
                        await self._pubsub.close()
                except Exception:
                    pass
                self._pubsub = None
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 5.0)

    async def register_ctrl(
        self, run_id: int, callback: Callable[[dict[str, Any]], None]
    ) -> None:
        channel = ctrl_channel(run_id)
        async with self._lock:
            self._ctrl_handlers[channel] = callback
            try:
                if self._pubsub is None:
                    redis = await self._get_redis()
                    self._pubsub = redis.pubsub(ignore_subscribe_messages=True)
                await self._pubsub.subscribe(channel)
                await self._ensure_reader()
            except Exception as exc:
                logger.debug(f"[live-stream] ctrl subscribe failed (fail-open): {exc}")

    async def register_audio_ctrl(
        self, run_id: int, callback: Callable[[dict[str, Any]], None]
    ) -> None:
        channel = audio_ctrl_channel(run_id)
        async with self._lock:
            self._ctrl_handlers[channel] = callback
            try:
                if self._pubsub is None:
                    redis = await self._get_redis()
                    self._pubsub = redis.pubsub(ignore_subscribe_messages=True)
                await self._pubsub.subscribe(channel)
                await self._ensure_reader()
            except Exception as exc:
                logger.debug(f"[live-audio] ctrl subscribe failed (fail-open): {exc}")

    async def unregister_audio_ctrl(self, run_id: int) -> None:
        channel = audio_ctrl_channel(run_id)
        async with self._lock:
            self._ctrl_handlers.pop(channel, None)
            if self._pubsub is not None:
                try:
                    await self._pubsub.unsubscribe(channel)
                except Exception:
                    pass

    async def subscribe_audio_listener(self, run_id: int) -> asyncio.Queue[dict[str, Any]]:
        channel = audio_data_channel(run_id)
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=AUDIO_LISTENER_QUEUE_MAXSIZE)
        async with self._lock:
            first_local = channel not in self._viewer_queues
            self._viewer_queues.setdefault(channel, set()).add(q)
            if first_local:
                if self._pubsub is None:
                    redis = await self._get_redis()
                    self._pubsub = redis.pubsub(ignore_subscribe_messages=True)
                await self._pubsub.subscribe(channel)
                await self._ensure_reader()
        return q

    async def unsubscribe_audio_listener(
        self, run_id: int, q: asyncio.Queue[dict[str, Any]]
    ) -> None:
        channel = audio_data_channel(run_id)
        async with self._lock:
            queues = self._viewer_queues.get(channel)
            if queues:
                queues.discard(q)
                if not queues:
                    self._viewer_queues.pop(channel, None)
                    if self._pubsub is not None:
                        try:
                            await self._pubsub.unsubscribe(channel)
                        except Exception:
                            pass

    async def publish_audio_data(self, run_id: int, payload: dict[str, Any]) -> None:
        try:
            redis = await self._get_redis()
            await redis.publish(audio_data_channel(run_id), json.dumps(payload))
        except Exception as exc:
            logger.debug(f"[live-audio] publish_audio_data failed (fail-open): {exc}")

    async def publish_audio_ctrl(self, run_id: int, action: str) -> None:
        try:
            redis = await self._get_redis()
            await redis.publish(audio_ctrl_channel(run_id), json.dumps({"action": action}))
        except Exception as exc:
            logger.debug(f"[live-audio] publish_audio_ctrl failed (fail-open): {exc}")

    async def acquire_audio_listener_slot(self, run_id: int) -> tuple[bool, int]:
        try:
            redis = await self._get_redis()
            key = audio_listeners_key(run_id)
            count = await redis.incr(key)
            await redis.expire(key, AUDIO_LISTENER_LEASE_SECONDS)
            if count > MAX_AUDIO_LISTENERS_PER_RUN:
                await redis.decr(key)
                return False, count
            return True, count
        except Exception as exc:
            logger.debug(f"[live-audio] acquire_audio_listener_slot error: {exc}")
            return True, 1

    async def refresh_audio_listener_lease(self, run_id: int) -> None:
        try:
            redis = await self._get_redis()
            await redis.expire(audio_listeners_key(run_id), AUDIO_LISTENER_LEASE_SECONDS)
        except Exception:
            pass

    async def release_audio_listener_slot(self, run_id: int) -> int:
        try:
            redis = await self._get_redis()
            key = audio_listeners_key(run_id)
            remaining = await redis.decr(key)
            if remaining <= 0:
                await redis.delete(key)
                return 0
            return remaining
        except Exception:
            return 0

    async def unregister_ctrl(self, run_id: int) -> None:
        channel = ctrl_channel(run_id)
        async with self._lock:
            self._ctrl_handlers.pop(channel, None)
            if self._pubsub is not None:
                try:
                    await self._pubsub.unsubscribe(channel)
                except Exception:
                    pass

    async def subscribe_viewer(self, run_id: int) -> asyncio.Queue[dict[str, Any]]:
        channel = data_channel(run_id)
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=VIEWER_QUEUE_MAXSIZE)
        async with self._lock:
            first_local = channel not in self._viewer_queues
            self._viewer_queues.setdefault(channel, set()).add(q)
            if first_local:
                if self._pubsub is None:
                    redis = await self._get_redis()
                    self._pubsub = redis.pubsub(ignore_subscribe_messages=True)
                await self._pubsub.subscribe(channel)
                await self._ensure_reader()
        return q

    async def unsubscribe_viewer(
        self, run_id: int, q: asyncio.Queue[dict[str, Any]]
    ) -> None:
        channel = data_channel(run_id)
        async with self._lock:
            queues = self._viewer_queues.get(channel)
            if queues:
                queues.discard(q)
                if not queues:
                    self._viewer_queues.pop(channel, None)
                    if self._pubsub is not None:
                        try:
                            await self._pubsub.unsubscribe(channel)
                        except Exception:
                            pass

    async def publish_data(self, run_id: int, payload: dict[str, Any]) -> None:
        try:
            redis = await self._get_redis()
            await redis.publish(data_channel(run_id), json.dumps(payload))
        except Exception as exc:
            logger.debug(f"[live-stream] publish_data failed (fail-open): {exc}")

    async def publish_ctrl(self, run_id: int, action: str) -> None:
        try:
            redis = await self._get_redis()
            await redis.publish(ctrl_channel(run_id), json.dumps({"action": action}))
        except Exception as exc:
            logger.debug(f"[live-stream] publish_ctrl failed (fail-open): {exc}")

    async def has_active_viewers(self, run_id: int) -> bool:
        """Check whether at least one SSE viewer is already waiting for this call."""
        try:
            redis = await self._get_redis()
            val = await redis.get(viewers_key(run_id))
            return int(val or 0) > 0
        except Exception:
            return False

    async def acquire_viewer_slot(self, run_id: int) -> tuple[bool, int]:
        """Increment viewer count atomically and enforce MAX_VIEWERS_PER_RUN."""
        try:
            redis = await self._get_redis()
            key = viewers_key(run_id)
            count = await redis.incr(key)
            await redis.expire(key, VIEWER_LEASE_SECONDS)
            if count > MAX_VIEWERS_PER_RUN:
                await redis.decr(key)
                return False, count
            return True, count
        except Exception as exc:
            logger.debug(f"[live-stream] acquire_viewer_slot error: {exc}")
            return True, 1

    async def refresh_viewer_lease(self, run_id: int) -> None:
        try:
            redis = await self._get_redis()
            await redis.expire(viewers_key(run_id), VIEWER_LEASE_SECONDS)
        except Exception:
            pass

    async def release_viewer_slot(self, run_id: int) -> int:
        try:
            redis = await self._get_redis()
            key = viewers_key(run_id)
            remaining = await redis.decr(key)
            if remaining <= 0:
                await redis.delete(key)
                return 0
            return remaining
        except Exception:
            return 0


_multiplexer: LiveStreamMultiplexer | None = None


def get_live_stream_multiplexer() -> LiveStreamMultiplexer:
    global _multiplexer
    if _multiplexer is None:
        _multiplexer = LiveStreamMultiplexer()
    return _multiplexer


class LiveCallPublisher:
    """Dormant-by-default per-call live event publisher.

    Does zero Redis I/O until a viewer triggers `watch`.
    """

    def __init__(
        self,
        workflow_run_id: int,
        get_backlog_fn: Callable[[], list[dict[str, Any]]],
        multiplexer: LiveStreamMultiplexer | None = None,
    ):
        self._run_id = workflow_run_id
        self._get_backlog_fn = get_backlog_fn
        self._mux = multiplexer or get_live_stream_multiplexer()
        self._watched = False
        self._closed = False
        self._seq = 0
        self._queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue(
            maxsize=PUBLISHER_QUEUE_MAXSIZE
        )
        self._drain_task: asyncio.Task | None = None
        self._last_interim_ts: dict[str, float] = {}

    @property
    def is_watched(self) -> bool:
        return self._watched and not self._closed

    async def start(self) -> None:
        await self._mux.register_ctrl(self._run_id, self._on_ctrl)
        if await self._mux.has_active_viewers(self._run_id):
            self._on_ctrl({"action": "watch"})

    def _on_ctrl(self, msg: dict[str, Any]) -> None:
        if self._closed:
            return
        action = msg.get("action")
        if action == "watch":
            self._watched = True
            self._ensure_drain_task()
            snapshot = self._get_backlog_fn()
            self._seq += 1
            self._enqueue_priority(
                {
                    "type": "rtf-backlog",
                    "seq": self._seq,
                    "events": snapshot,
                }
            )
        elif action == "unwatch":
            self._watched = False

    def _ensure_drain_task(self) -> None:
        if self._drain_task is None or self._drain_task.done():
            self._drain_task = asyncio.create_task(self._drain_loop())

    async def _drain_loop(self) -> None:
        try:
            while True:
                item = await self._queue.get()
                if item is None:
                    return
                await self._mux.publish_data(self._run_id, item)
        except asyncio.CancelledError:
            return
        except Exception as exc:
            logger.debug(f"[live-stream] drain loop error: {exc}")

    def _enqueue_priority(self, item: dict[str, Any]) -> None:
        if self._queue.full():
            # Evict one item to guarantee critical/backlog/call_ended delivery
            try:
                self._queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            self._queue.put_nowait(item)
        except asyncio.QueueFull:
            pass

    def publish(self, event: dict[str, Any]) -> None:
        """Non-blocking publish called from observer/engine hot path."""
        if not self._watched or self._closed:
            return

        is_interim = _is_interim_event(event)
        if is_interim:
            etype = str(event.get("type") or "interim")
            now = time.monotonic()
            last = self._last_interim_ts.get(etype, 0.0)
            if now - last < INTERIM_THROTTLE_SECONDS:
                return
            self._last_interim_ts[etype] = now
            if self._queue.full():
                return

        self._seq += 1
        envelope = {**event, "seq": self._seq}
        if is_interim:
            try:
                self._queue.put_nowait(envelope)
            except asyncio.QueueFull:
                pass
        else:
            self._enqueue_priority(envelope)

    def publish_call_ending(self) -> None:
        """Immediately notify live viewers that teardown has begun (non-blocking)."""
        if not self._watched or self._closed:
            return
        self._seq += 1
        self._enqueue_priority({"type": "rtf-call-ending", "seq": self._seq})

    async def close(self, *, emit_call_ended: bool = True) -> None:
        if self._closed:
            return
        self._closed = True
        try:
            if emit_call_ended and self._watched:
                self._seq += 1
                self._enqueue_priority({"type": "rtf-call-ended", "seq": self._seq})
            if self._drain_task is not None and not self._drain_task.done():
                try:
                    self._queue.put_nowait(None)
                except asyncio.QueueFull:
                    try:
                        self._queue.get_nowait()
                        self._queue.put_nowait(None)
                    except Exception:
                        pass
                try:
                    await asyncio.wait_for(self._drain_task, timeout=1.5)
                except (asyncio.TimeoutError, Exception):
                    self._drain_task.cancel()
        finally:
            self._watched = False
            await self._mux.unregister_ctrl(self._run_id)


class LiveAudioPublisher:
    """Dormant-by-default per-call live PCM audio publisher (opt-in Listen Live).

    Zero hot-path cost when nobody is listening. When `start_audio` arrives,
    enables the read-only AudioBufferProcessor tap and emits an `audio_format`
    anchor with `start_offset_ms` for 1:1 transcript sync.
    """

    def __init__(
        self,
        workflow_run_id: int,
        sample_rate: int,
        set_tap_fn: Callable[[Callable[[bytes], None] | None], None],
        get_offset_ms_fn: Callable[[], int | None],
        multiplexer: LiveStreamMultiplexer | None = None,
    ):
        self._run_id = workflow_run_id
        self._sample_rate = sample_rate
        self._set_tap_fn = set_tap_fn
        self._get_offset_ms_fn = get_offset_ms_fn
        self._mux = multiplexer or get_live_stream_multiplexer()
        self._watched = False
        self._closed = False
        self._seq = 0
        self._queue: asyncio.Queue[bytes | dict[str, Any] | None] = asyncio.Queue(
            maxsize=AUDIO_PUBLISHER_QUEUE_MAXSIZE
        )
        self._drain_task: asyncio.Task | None = None

    @property
    def is_watched(self) -> bool:
        return self._watched and not self._closed

    async def start(self) -> None:
        await self._mux.register_audio_ctrl(self._run_id, self._on_ctrl)

    def _on_ctrl(self, msg: dict[str, Any]) -> None:
        if self._closed:
            return
        action = msg.get("action")
        if action == "start_audio":
            self._watched = True
            self._ensure_drain_task()
            start_offset_ms = self._get_offset_ms_fn() or 0
            self._seq += 1
            self._enqueue_control(
                {
                    "type": "audio_format",
                    "seq": self._seq,
                    "sample_rate": self._sample_rate,
                    "channels": 1,
                    "start_offset_ms": start_offset_ms,
                }
            )
            self._set_tap_fn(self.enqueue_pcm)
        elif action == "stop_audio":
            self._watched = False
            self._set_tap_fn(None)

    def _ensure_drain_task(self) -> None:
        if self._drain_task is None or self._drain_task.done():
            self._drain_task = asyncio.create_task(self._drain_loop())

    async def _drain_loop(self) -> None:
        try:
            while True:
                item = await self._queue.get()
                if item is None:
                    return
                if isinstance(item, bytes):
                    self._seq += 1
                    payload = {
                        "type": "audio_chunk",
                        "seq": self._seq,
                        "pcm_b64": base64.b64encode(item).decode("ascii"),
                    }
                    await self._mux.publish_audio_data(self._run_id, payload)
                else:
                    await self._mux.publish_audio_data(self._run_id, item)
        except asyncio.CancelledError:
            return
        except Exception as exc:
            logger.debug(f"[live-audio] drain loop error: {exc}")

    def _enqueue_control(self, item: dict[str, Any]) -> None:
        if self._queue.full():
            try:
                self._queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            self._queue.put_nowait(item)
        except asyncio.QueueFull:
            pass

    def enqueue_pcm(self, pcm_bytes: bytes) -> None:
        """Non-blocking callback invoked from AudioBufferProcessor."""
        if not self._watched or self._closed or not pcm_bytes:
            return
        if self._queue.full():
            try:
                self._queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            self._queue.put_nowait(pcm_bytes)
        except asyncio.QueueFull:
            pass

    async def close(self, *, emit_call_ended: bool = True) -> None:
        if self._closed:
            return
        self._closed = True
        self._set_tap_fn(None)
        try:
            if emit_call_ended and self._watched:
                self._seq += 1
                self._enqueue_control({"type": "call_ended", "seq": self._seq})
            if self._drain_task is not None and not self._drain_task.done():
                try:
                    self._queue.put_nowait(None)
                except asyncio.QueueFull:
                    try:
                        self._queue.get_nowait()
                        self._queue.put_nowait(None)
                    except Exception:
                        pass
                try:
                    await asyncio.wait_for(self._drain_task, timeout=1.0)
                except (asyncio.TimeoutError, Exception):
                    self._drain_task.cancel()
        finally:
            self._watched = False
            await self._mux.unregister_audio_ctrl(self._run_id)
