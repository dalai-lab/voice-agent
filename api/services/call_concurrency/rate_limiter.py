import os
import time
import uuid
from dataclasses import dataclass
from typing import Any

import redis.asyncio as aioredis
from api.constants import REDIS_URL
from loguru import logger

# Fleet-wide mirror of every live slot ("<org_id>:<slot_id>", scored by acquire
# time), maintained by the acquire/release paths alongside the per-org sets so
# the autoscaling scrape (get_fleet_concurrent_count) is a single ZCOUNT instead
# of a keyspace scan. Deliberately outside the "concurrent_calls:" prefix so it
# can never collide with an org or scope counter key.
FLEET_CONCURRENT_KEY = "concurrent_calls_fleet"


@dataclass(frozen=True)
class ConcurrentSlotAcquisition:
    slot_id: str
    active_count: int


class RateLimiter:
    """Sliding window rate limiter to enforce strict per-second limits and concurrent call limits"""

    def __init__(self):
        self.redis_client: aioredis.Redis | None = None
        # Default to 2400 seconds (40 minutes) to provide a safe buffer beyond
        # max call duration (up to 1800s / 30 mins) while preventing premature slot eviction
        self.stale_call_timeout = int(
            os.getenv("STALE_CALL_TIMEOUT_SECONDS", "2400")
        )
        self.heartbeat_interval = int(
            os.getenv("SLOT_HEARTBEAT_INTERVAL_SECONDS", "10")
        )
        # Heartbeat-aware stale threshold: slots not refreshed within 120s are considered dead/crashed
        # (120s safely allows PSTN carrier ringing up to 60-90s before answer while quickly recovering crashed workers)
        self.heartbeat_stale_timeout = int(
            os.getenv("SLOT_HEARTBEAT_STALE_TIMEOUT_SECONDS", "120")
        )

    async def _get_redis(self) -> Any:
        """Get or create Redis connection"""
        if self.redis_client is None:
            self.redis_client = await aioredis.from_url(
                REDIS_URL, decode_responses=True
            )
        return self.redis_client

    async def acquire_token(
        self,
        organization_id: int,
        rate_limit: int = 1,
        *,
        scope_key: str | None = None,
    ) -> bool:
        """
        Enforces strict rate limit: max N calls per rolling second window
        Returns True if allowed, False if rate limited

        ``scope_key`` creates an isolated rate-limit bucket without touching
        organization concurrency counters or fleet-wide call metrics.
        """
        redis_client = await self._get_redis()

        key = f"rate_limit:{scope_key or organization_id}"
        now = time.time()
        window_start = now - 1.0  # 1 second sliding window

        # Lua script for atomic sliding window operation
        lua_script = """
        local key = KEYS[1]
        local now = tonumber(ARGV[1])
        local window_start = tonumber(ARGV[2])
        local max_requests = tonumber(ARGV[3])
        
        -- Remove timestamps older than window
        redis.call('ZREMRANGEBYSCORE', key, 0, window_start)
        
        -- Count requests in current window
        local current_requests = redis.call('ZCARD', key)
        
        if current_requests < max_requests then
            -- Add current timestamp
            redis.call('ZADD', key, now, now)
            redis.call('EXPIRE', key, 2)  -- Expire after 2 seconds
            return 1
        else
            return 0
        end
        """

        try:
            result = await redis_client.eval(
                lua_script, 1, key, now, window_start, rate_limit
            )
            return bool(result)
        except Exception as e:
            logger.error(f"Rate limiter error: {e}")
            # On error, be conservative and deny
            return False

    async def get_next_available_slot(
        self,
        organization_id: int,
        rate_limit: int = 1,
        *,
        scope_key: str | None = None,
    ) -> float:
        """
        Returns seconds until next available slot
        Useful for implementing retry with backoff
        """
        redis_client = await self._get_redis()

        key = f"rate_limit:{scope_key or organization_id}"

        try:
            # Get oldest timestamp in current window
            oldest = await redis_client.zrange(key, 0, 0, withscores=True)
            if not oldest:
                return 0.0  # Can call immediately

            oldest_time = oldest[0][1]
            next_available = oldest_time + 1.0  # 1 second after oldest
            wait_time = max(0, next_available - time.time())

            return wait_time
        except Exception as e:
            logger.error(f"Rate limiter get_next_available_slot error: {e}")
            return 1.0  # Default wait time on error

    async def try_acquire_concurrent_slot(
        self, organization_id: int, max_concurrent: int = 20
    ) -> str | None:
        """
        Try to acquire a concurrent call slot.
        Returns a unique slot_id if successful, None if limit reached.
        """
        acquisition = await self.try_acquire_concurrent_slot_details(
            organization_id, max_concurrent
        )
        return acquisition.slot_id if acquisition else None

    async def try_acquire_concurrent_slot_details(
        self,
        organization_id: int,
        max_concurrent: int = 20,
        *,
        scope_key: str | None = None,
        scope_max_concurrent: int | None = None,
    ) -> ConcurrentSlotAcquisition | None:
        """
        Try to acquire a concurrent call slot.
        Returns the slot_id and post-acquire active count if successful,
        or None if the limit is reached.

        When ``scope_key``/``scope_max_concurrent`` are provided, the slot is
        also registered in a secondary counter (``concurrent_calls:<scope_key>``,
        e.g. ``campaign:<id>``) and acquisition additionally requires that
        counter to be below ``scope_max_concurrent``. Both counters are
        updated atomically. The scope-scoped slot must be released with the
        same ``scope_key``.

        Every successful acquisition is also mirrored into the fleet-wide set
        (FLEET_CONCURRENT_KEY) in the same atomic script — see
        get_fleet_concurrent_count. Scope entries are not mirrored: a scoped
        call already has exactly one fleet member via its org slot.
        """
        redis_client = await self._get_redis()

        concurrent_key = f"concurrent_calls:{organization_id}"
        scope_concurrent_key = f"concurrent_calls:{scope_key}" if scope_key else ""
        now = time.time()
        stale_cutoff = now - self.heartbeat_stale_timeout

        # Lua script for atomic operation across the org counter and the
        # optional scope counter (empty scope key = org-only acquisition).
        lua_script = """
        local key = KEYS[1]
        local scope_key = KEYS[2]
        local fleet_key = KEYS[3]
        local now = tonumber(ARGV[1])
        local max_concurrent = tonumber(ARGV[2])
        local stale_cutoff = tonumber(ARGV[3])
        local slot_id = ARGV[4]
        local scope_max_concurrent = tonumber(ARGV[5])
        local fleet_member = ARGV[6]

        -- Remove stale entries (older than the stale-call timeout)
        redis.call('ZREMRANGEBYSCORE', key, 0, stale_cutoff)

        -- Get current count
        local current_count = redis.call('ZCARD', key)

        if current_count >= max_concurrent then
            return nil
        end

        if scope_key ~= '' then
            redis.call('ZREMRANGEBYSCORE', scope_key, 0, stale_cutoff)
            if redis.call('ZCARD', scope_key) >= scope_max_concurrent then
                return nil
            end
            redis.call('ZADD', scope_key, now, slot_id)
            redis.call('EXPIRE', scope_key, 3600)
        end

        redis.call('ZADD', key, now, slot_id)
        redis.call('EXPIRE', key, 3600)  -- Expire after 1 hour

        -- Mirror the slot into the fleet-wide set (autoscaling signal); stale
        -- members are pruned here since no other write path touches this key.
        redis.call('ZREMRANGEBYSCORE', fleet_key, 0, stale_cutoff)
        redis.call('ZADD', fleet_key, now, fleet_member)
        redis.call('EXPIRE', fleet_key, 3600)
        return {slot_id, current_count + 1}
        """

        # Generate unique slot ID (timestamp + random component)
        slot_id = f"{int(now * 1000)}_{uuid.uuid4().hex[:8]}"

        try:
            result = await redis_client.eval(
                lua_script,
                3,
                concurrent_key,
                scope_concurrent_key,
                FLEET_CONCURRENT_KEY,
                now,
                max_concurrent,
                stale_cutoff,
                slot_id,
                scope_max_concurrent if scope_max_concurrent is not None else 0,
                f"{organization_id}:{slot_id}",
            )
            if not result:
                return None

            acquired_slot_id, active_count = result
            return ConcurrentSlotAcquisition(
                slot_id=str(acquired_slot_id),
                active_count=int(active_count),
            )
        except Exception as e:
            logger.error(f"Concurrent limiter error: {e}")
            return None

    async def release_concurrent_slot(
        self,
        organization_id: int,
        slot_id: str,
        scope_key: str | None = None,
    ) -> bool | None:
        """
        Release a concurrent call slot (and its scope counter entry, if any).
        Returns True if the slot was released, False if it was already gone
        (released/stale-expired), or None on a Redis error — callers that
        track cleanup state should keep it around for retry when None.
        """
        if not slot_id:
            return False

        redis_client = await self._get_redis()
        concurrent_key = f"concurrent_calls:{organization_id}"
        scope_concurrent_key = f"concurrent_calls:{scope_key}" if scope_key else ""
        fleet_member = f"{organization_id}:{slot_id}"

        lua_script = """
        local key = KEYS[1]
        local scope_key = KEYS[2]
        local fleet_key = KEYS[3]
        local slot_id = ARGV[1]
        local fleet_member = ARGV[2]

        local removed = redis.call('ZREM', key, slot_id)
        local fleet_removed = redis.call('ZREM', fleet_key, fleet_member)

        local scope_removed = 0
        if scope_key ~= '' then
            scope_removed = redis.call('ZREM', scope_key, slot_id)
        end

        if removed == 1 or fleet_removed == 1 or scope_removed == 1 then
            return 1
        else
            return 0
        end
        """

        try:
            result = await redis_client.eval(
                lua_script,
                3,
                concurrent_key,
                scope_concurrent_key,
                FLEET_CONCURRENT_KEY,
                slot_id,
                fleet_member,
            )
            is_removed = result in (1, "1", b"1", True)
            if is_removed:
                logger.debug(
                    f"Released concurrent slot {slot_id} for org {organization_id}"
                )
            return is_removed
        except Exception as e:
            logger.error(f"Error releasing concurrent slot: {e}")
            return None

    async def refresh_concurrent_slot(
        self,
        organization_id: int,
        slot_id: str,
        *,
        scope_key: str | None = None,
        workflow_run_id: int | None = None,
    ) -> bool:
        """Refresh a concurrent call slot's timestamp score in Redis.

        Ensures active calls stay valid while allowing crashed / killed workers
        to be pruned within heartbeat_stale_timeout (60s).
        """
        if not slot_id:
            return False

        redis_client = await self._get_redis()
        concurrent_key = f"concurrent_calls:{organization_id}"
        scope_concurrent_key = f"concurrent_calls:{scope_key}" if scope_key else ""
        fleet_member = f"{organization_id}:{slot_id}"
        mapping_key = (
            f"workflow_slot_mapping:{workflow_run_id}" if workflow_run_id else ""
        )
        now = time.time()
        expire_seconds = self.stale_call_timeout

        lua_script = """
        local key = KEYS[1]
        local scope_key = KEYS[2]
        local fleet_key = KEYS[3]
        local mapping_key = KEYS[4]
        local now = tonumber(ARGV[1])
        local slot_id = ARGV[2]
        local fleet_member = ARGV[3]
        local expire_seconds = tonumber(ARGV[4])

        local score = redis.call('ZSCORE', key, slot_id)
        if not score then
            return 0
        end

        -- Update score to current time; XX ensures we only update existing members
        redis.call('ZADD', key, 'XX', now, slot_id)
        redis.call('EXPIRE', key, 3600)

        if fleet_key ~= '' then
            redis.call('ZADD', fleet_key, 'XX', now, fleet_member)
            redis.call('EXPIRE', fleet_key, 3600)
        end

        if scope_key ~= '' then
            redis.call('ZADD', scope_key, 'XX', now, slot_id)
            redis.call('EXPIRE', scope_key, 3600)
        end

        if mapping_key ~= '' and redis.call('EXISTS', mapping_key) == 1 then
            redis.call('EXPIRE', mapping_key, expire_seconds)
        end

        return 1
        """

        try:
            result = await redis_client.eval(
                lua_script,
                4,
                concurrent_key,
                scope_concurrent_key,
                FLEET_CONCURRENT_KEY,
                mapping_key,
                now,
                slot_id,
                fleet_member,
                expire_seconds,
            )
            return result in (1, "1", b"1", True)
        except Exception as e:
            logger.error(f"Error refreshing concurrent slot: {e}")
            return False

    async def get_concurrent_count(self, organization_id: int) -> int:
        """
        Get current number of active concurrent calls for an organization.
        Automatically cleans up stale entries.
        """
        redis_client = await self._get_redis()
        concurrent_key = f"concurrent_calls:{organization_id}"

        try:
            # Clean up stale entries first
            stale_cutoff = time.time() - self.heartbeat_stale_timeout
            await redis_client.zremrangebyscore(concurrent_key, 0, stale_cutoff)

            # Get current count
            count = await redis_client.zcard(concurrent_key)
            return count
        except Exception as e:
            logger.error(f"Error getting concurrent count: {e}")
            return 0

    async def get_live_slot_count(self, key_or_id: int | str) -> int | None:
        """Stale-aware count of active slots for an org or scope.

        Unlike ``get_concurrent_count`` this returns ``None`` on Redis errors
        rather than ``0`` so callers can distinguish "Redis is down" from
        "no active calls".  Atomically evicts stale heartbeat entries before
        counting so the pre-check in the campaign dispatcher is consistent with
        what the acquire Lua script would see.
        """
        try:
            redis_client = await self._get_redis()
            concurrent_key = f"concurrent_calls:{key_or_id}"
            stale_cutoff = time.time() - self.heartbeat_stale_timeout

            lua_script = """
            redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1])
            return redis.call('ZCARD', KEYS[1])
            """
            result = await redis_client.eval(lua_script, 1, concurrent_key, stale_cutoff)
            return int(result)
        except Exception as e:
            logger.warning(f"Redis error in get_live_slot_count for {key_or_id}: {e}")
            return None  # Explicitly None — not zero — so callers can fail open

    async def get_fleet_concurrent_count(self) -> int:
        """Total active calls across every org — the fleet-wide autoscaling signal.

        One ZCOUNT over FLEET_CONCURRENT_KEY, the fleet-wide mirror the
        acquire/release paths maintain alongside the per-org counters — no
        keyspace scan, no per-org fan-out, and scrape cost is independent of
        whatever else lives in this (shared) Redis. Counting by score (not
        ZCARD) excludes slots older than heartbeat_stale_timeout without writing, so
        an orphaned call can't keep the metric high and block scale-down,
        matching the org counters' stale semantics.

        Unlike the sibling methods, Redis errors are NOT swallowed here: for an
        autoscaling signal, 0 is the most aggressive scale-down instruction, so
        a failed read must surface as an error (the autoscale-metric endpoint
        turns it into a 503) rather than masquerade as an idle fleet.
        """
        redis_client = await self._get_redis()
        stale_cutoff = time.time() - self.heartbeat_stale_timeout
        return await redis_client.zcount(FLEET_CONCURRENT_KEY, stale_cutoff, "+inf")

    async def store_workflow_slot_mapping(
        self,
        workflow_run_id: int,
        organization_id: int,
        slot_id: str,
        ttl: int | None = None,
    ) -> bool:
        """
        Store the mapping between workflow_run_id and its concurrent slot.
        Used for cleanup when calls complete.
        """
        redis_client = await self._get_redis()
        mapping_key = f"workflow_slot_mapping:{workflow_run_id}"
        expire_seconds = ttl if ttl is not None else self.stale_call_timeout

        try:
            # Store as a hash with TTL
            await redis_client.hset(
                mapping_key, mapping={"org_id": organization_id, "slot_id": slot_id}
            )
            # Set expiry to match stale timeout
            await redis_client.expire(mapping_key, expire_seconds)
            return True
        except Exception as e:
            logger.error(f"Error storing workflow slot mapping: {e}")
            return False

    async def store_workflow_slot_mapping_if_absent(
        self,
        workflow_run_id: int,
        organization_id: int,
        slot_id: str,
        scope_key: str | None = None,
        ttl: int | None = None,
    ) -> bool:
        """
        Store the workflow_run_id -> concurrent slot mapping only if no mapping
        already exists. This prevents duplicate public/WebRTC starts for the
        same workflow run from overwriting the cleanup pointer.
        """
        redis_client = await self._get_redis()
        mapping_key = f"workflow_slot_mapping:{workflow_run_id}"
        expire_seconds = ttl if ttl is not None else self.stale_call_timeout

        lua_script = """
        local key = KEYS[1]
        local org_id = ARGV[1]
        local slot_id = ARGV[2]
        local ttl = tonumber(ARGV[3])
        local scope_key = ARGV[4]

        if redis.call('EXISTS', key) == 1 then
            return 0
        end

        redis.call('HSET', key, 'org_id', org_id, 'slot_id', slot_id)
        if scope_key ~= '' then
            redis.call('HSET', key, 'scope_key', scope_key)
        end
        redis.call('EXPIRE', key, ttl)
        return 1
        """

        try:
            stored = await redis_client.eval(
                lua_script,
                1,
                mapping_key,
                organization_id,
                slot_id,
                expire_seconds,
                scope_key or "",
            )
            return bool(stored)
        except Exception as e:
            logger.error(f"Error storing workflow slot mapping if absent: {e}")
            return None

    async def get_workflow_slot_mapping(
        self, workflow_run_id: int
    ) -> tuple[int, str, str | None] | None:
        """
        Get the concurrent slot mapping for a workflow run.
        Returns (organization_id, slot_id, scope_key) or None if not found;
        scope_key is None for slots acquired without a scope counter.
        """
        redis_client = await self._get_redis()
        mapping_key = f"workflow_slot_mapping:{workflow_run_id}"

        try:
            mapping = await redis_client.hgetall(mapping_key)
            if mapping and "org_id" in mapping and "slot_id" in mapping:
                return (
                    int(mapping["org_id"]),
                    mapping["slot_id"],
                    mapping.get("scope_key") or None,
                )
            return None
        except Exception as e:
            logger.error(f"Error getting workflow slot mapping: {e}")
            return None

    async def delete_workflow_slot_mapping(self, workflow_run_id: int) -> bool:
        """
        Delete the workflow slot mapping after releasing the slot.
        """
        redis_client = await self._get_redis()
        mapping_key = f"workflow_slot_mapping:{workflow_run_id}"

        try:
            deleted = await redis_client.delete(mapping_key)
            return bool(deleted)
        except Exception as e:
            logger.error(f"Error deleting workflow slot mapping: {e}")
            return False

    async def get_slot_position(
        self, organization_id: int, slot_id: str
    ) -> int | None:
        """Get the 1-based position (rank + 1) of a slot in the concurrency sorted set.

        Prunes stale calls first so expired slots do not inflate the position.
        Returns None if slot_id is not present or on Redis errors.
        """
        if not slot_id:
            return None

        redis_client = await self._get_redis()
        concurrent_key = f"concurrent_calls:{organization_id}"

        try:
            stale_cutoff = time.time() - self.heartbeat_stale_timeout
            await redis_client.zremrangebyscore(concurrent_key, 0, stale_cutoff)
            rank = await redis_client.zrank(concurrent_key, slot_id)
            if rank is not None:
                return rank + 1
            return None
        except Exception as e:
            logger.error(
                f"Error getting slot position for org {organization_id}, slot {slot_id}: {e}"
            )
            return None

    async def get_workflow_slot_position(
        self, workflow_run_id: int
    ) -> int | None:
        """Get the 1-based concurrency position for a workflow run's slot.

        Returns the position among active calls in the organization's concurrency group,
        or None if no live mapping/slot exists.
        """
        mapping = await self.get_workflow_slot_mapping(workflow_run_id)
        if not mapping:
            return None
        org_id, slot_id, _ = mapping
        return await self.get_slot_position(org_id, slot_id)

    # ======== FROM NUMBER POOL METHODS ========

    @staticmethod
    def _from_number_pool_key(
        organization_id: int, telephony_configuration_id: int | None
    ) -> str:
        return f"from_number_pool:{organization_id}:{telephony_configuration_id}"

    @staticmethod
    def _from_number_leases_key(
        organization_id: int, telephony_configuration_id: int | None
    ) -> str:
        return f"from_number_leases:{organization_id}:{telephony_configuration_id}"

    async def initialize_from_number_pool(
        self,
        organization_id: int,
        from_numbers: list[str],
        telephony_configuration_id: int | None,
    ) -> bool:
        """
        Atomically sync the registered from_number pool for an organization +
        telephony config. Adds new numbers with score 0 and removes numbers no
        longer configured, without touching active leases in from_number_leases.
        """
        if not from_numbers:
            return False

        redis_client = await self._get_redis()
        key = self._from_number_pool_key(organization_id, telephony_configuration_id)

        lua_script = """
        local key = KEYS[1]
        local desired = {}
        for i, num in ipairs(ARGV) do
            desired[num] = true
        end

        local existing = redis.call('ZRANGE', key, 0, -1)
        for i, member in ipairs(existing) do
            if not desired[member] then
                redis.call('ZREM', key, member)
            end
        end

        for i, num in ipairs(ARGV) do
            redis.call('ZADD', key, 'NX', 0, num)
        end
        redis.call('EXPIRE', key, 3600)
        return 1
        """

        try:
            await redis_client.eval(lua_script, 1, key, *from_numbers)
            return True
        except Exception as e:
            logger.error(f"Error initializing from_number pool: {e}")
            return False

    async def acquire_from_number_with_lease(
        self,
        organization_id: int,
        telephony_configuration_id: int | None,
        *,
        allow_shared: bool = True,
    ) -> tuple[str, str] | None:
        """
        Atomically acquire a from_number and unique lease_id from the
        (organization_id, telephony_configuration_id) pool using least-loaded
        selection. Reaps stale leases older than stale_call_timeout.
        """
        redis_client = await self._get_redis()
        pool_key = self._from_number_pool_key(organization_id, telephony_configuration_id)
        leases_key = self._from_number_leases_key(organization_id, telephony_configuration_id)
        now = time.time()
        stale_cutoff = now - self.stale_call_timeout
        lease_id = f"{int(now * 1000)}_{uuid.uuid4().hex[:8]}"

        lua_script = """
        local pool_key = KEYS[1]
        local leases_key = KEYS[2]
        local now = tonumber(ARGV[1])
        local stale_cutoff = tonumber(ARGV[2])
        local allow_shared = tonumber(ARGV[3]) == 1
        local lease_id = ARGV[4]

        redis.call('ZREMRANGEBYSCORE', leases_key, 0, stale_cutoff)

        local registered = redis.call('ZRANGE', pool_key, 0, -1)
        if #registered == 0 then
            return nil
        end

        local counts = {}
        for i, num in ipairs(registered) do
            counts[num] = 0
        end

        local active_leases = redis.call('ZRANGE', leases_key, 0, -1)
        for i, member in ipairs(active_leases) do
            local num = string.match(member, "^(.*)|([^|]+)$")
            if num and counts[num] ~= nil then
                counts[num] = counts[num] + 1
            end
        end

        local min_count = nil
        local candidates = {}
        for i, num in ipairs(registered) do
            local c = counts[num]
            if allow_shared or c == 0 then
                if min_count == nil or c < min_count then
                    min_count = c
                    candidates = {num}
                elseif c == min_count then
                    table.insert(candidates, num)
                end
            end
        end

        if #candidates == 0 then
            return nil
        end

        math.randomseed(math.floor((now % 100000) * 1000) + #active_leases)
        local chosen = candidates[math.random(#candidates)]
        redis.call('ZADD', leases_key, now, chosen .. '|' .. lease_id)
        redis.call('EXPIRE', leases_key, 3600)
        redis.call('EXPIRE', pool_key, 3600)
        return chosen
        """

        try:
            chosen = await redis_client.eval(
                lua_script,
                2,
                pool_key,
                leases_key,
                now,
                stale_cutoff,
                1 if allow_shared else 0,
                lease_id,
            )
            if chosen:
                logger.debug(
                    f"Acquired from_number {chosen} (lease={lease_id}) for org {organization_id}"
                )
                return (chosen, lease_id)
            return None
        except Exception as e:
            logger.error(f"Error acquiring from_number: {e}")
            return None

    async def acquire_from_number(
        self,
        organization_id: int,
        telephony_configuration_id: int | None,
        *,
        allow_shared: bool = False,
    ) -> str | None:
        """
        Atomically acquire an available from_number from the pool for the given
        (organization_id, telephony_configuration_id).
        """
        result = await self.acquire_from_number_with_lease(
            organization_id,
            telephony_configuration_id,
            allow_shared=allow_shared,
        )
        return result[0] if result else None

    async def acquire_specific_from_number(
        self,
        organization_id: int,
        telephony_configuration_id: int | None,
        preferred_number: str,
        *,
        allow_shared: bool = False,
        lease_id: str | None = None,
    ) -> bool:
        """
        Atomically attempt to acquire a specific from_number from the pool.
        Returns True if acquired successfully, False if not in pool (or in use
        when allow_shared=False).
        """
        redis_client = await self._get_redis()
        pool_key = self._from_number_pool_key(organization_id, telephony_configuration_id)
        leases_key = self._from_number_leases_key(organization_id, telephony_configuration_id)
        now = time.time()
        stale_cutoff = now - self.stale_call_timeout
        effective_lease_id = lease_id or f"{int(now * 1000)}_{uuid.uuid4().hex[:8]}"

        lua_script = """
        local pool_key = KEYS[1]
        local leases_key = KEYS[2]
        local now = tonumber(ARGV[1])
        local stale_cutoff = tonumber(ARGV[2])
        local preferred_number = ARGV[3]
        local allow_shared = tonumber(ARGV[4]) == 1
        local lease_id = ARGV[5]

        redis.call('ZREMRANGEBYSCORE', leases_key, 0, stale_cutoff)

        local score = redis.call('ZSCORE', pool_key, preferred_number)
        if not score then
            return 0
        end

        if not allow_shared then
            local active_leases = redis.call('ZRANGE', leases_key, 0, -1)
            for i, member in ipairs(active_leases) do
                local num = string.match(member, "^(.*)|([^|]+)$")
                if num == preferred_number then
                    return 0
                end
            end
        end

        redis.call('ZADD', leases_key, now, preferred_number .. '|' .. lease_id)
        redis.call('EXPIRE', leases_key, 3600)
        redis.call('EXPIRE', pool_key, 3600)
        return 1
        """

        try:
            result = await redis_client.eval(
                lua_script,
                2,
                pool_key,
                leases_key,
                now,
                stale_cutoff,
                preferred_number,
                1 if allow_shared else 0,
                effective_lease_id,
            )
            if result:
                logger.debug(
                    f"Acquired specific from_number {preferred_number} (lease={effective_lease_id}) for org {organization_id}"
                )
            return bool(result)
        except Exception as e:
            logger.error(f"Error acquiring specific from_number: {e}")
            return False

    async def release_from_number(
        self,
        organization_id: int,
        from_number: str,
        telephony_configuration_id: int | None,
        lease_id: str | None = None,
    ) -> bool:
        """
        Release a from_number lease back to its (org, telephony config) pool.
        When lease_id is provided, removal is idempotent for that specific call.
        """
        if not from_number:
            return False

        redis_client = await self._get_redis()
        leases_key = self._from_number_leases_key(organization_id, telephony_configuration_id)

        lua_script = """
        local leases_key = KEYS[1]
        local from_number = ARGV[1]
        local lease_id = ARGV[2]

        if lease_id ~= "" then
            local removed = redis.call('ZREM', leases_key, from_number .. '|' .. lease_id)
            return removed > 0 and 1 or 0
        end

        local active_leases = redis.call('ZRANGE', leases_key, 0, -1)
        for i, member in ipairs(active_leases) do
            local num = string.match(member, "^(.*)|([^|]+)$")
            if num == from_number then
                redis.call('ZREM', leases_key, member)
                return 1
            end
        end
        return 0
        """

        try:
            result = await redis_client.eval(
                lua_script, 1, leases_key, from_number, lease_id or ""
            )
            if result:
                logger.debug(
                    f"Released from_number {from_number} (lease={lease_id or 'any'}) for org {organization_id}"
                )
            return bool(result)
        except Exception as e:
            logger.error(f"Error releasing from_number: {e}")
            return False

    async def get_in_use_from_number_count(
        self, organization_id: int, telephony_configuration_id: int | None
    ) -> int:
        """
        Return the number of distinct from_numbers currently in use (non-stale)
        for the given (organization_id, telephony_configuration_id).
        """
        try:
            redis_client = await self._get_redis()
            leases_key = self._from_number_leases_key(
                organization_id, telephony_configuration_id
            )
            now = time.time()
            stale_cutoff = now - self.stale_call_timeout
            lua_script = """
            local leases_key = KEYS[1]
            local stale_cutoff = tonumber(ARGV[1])
            redis.call('ZREMRANGEBYSCORE', leases_key, 0, stale_cutoff)
            local active_leases = redis.call('ZRANGE', leases_key, 0, -1)
            local seen = {}
            local count = 0
            for i, member in ipairs(active_leases) do
                local num = string.match(member, "^(.*)|([^|]+)$")
                if num and not seen[num] then
                    seen[num] = true
                    count = count + 1
                end
            end
            return count
            """
            count = await redis_client.eval(lua_script, 1, leases_key, stale_cutoff)
            return int(count or 0)
        except Exception as e:
            logger.error(f"Error getting in-use from_number count: {e}")
            return 0

    async def get_total_from_number_count(
        self, organization_id: int, telephony_configuration_id: int | None
    ) -> int:
        """
        Return the total count of registered from_numbers in the pool
        for the given (organization_id, telephony_configuration_id).
        """
        try:
            redis_client = await self._get_redis()
            key = self._from_number_pool_key(organization_id, telephony_configuration_id)
            count = await redis_client.zcard(key)
            return int(count or 0)
        except Exception as e:
            logger.error(f"Error getting total from_number count: {e}")
            return 0

    async def store_workflow_from_number_mapping(
        self,
        workflow_run_id: int,
        organization_id: int,
        from_number: str,
        telephony_configuration_id: int | None,
        lease_id: str | None = None,
    ) -> bool:
        """
        Store the mapping between workflow_run_id and its from_number, plus
        the telephony_configuration_id and optional lease_id so cleanup can
        release the exact lease back to the correct pool.
        """
        redis_client = await self._get_redis()
        mapping_key = f"workflow_from_number:{workflow_run_id}"

        try:
            # Redis hashes can't store None — use empty string sentinel for legacy
            # campaigns whose telephony_configuration_id has not been backfilled.
            tcid_value = (
                "" if telephony_configuration_id is None else telephony_configuration_id
            )
            mapping_data: dict[str, Any] = {
                "org_id": organization_id,
                "from_number": from_number,
                "telephony_configuration_id": tcid_value,
            }
            if lease_id:
                mapping_data["lease_id"] = lease_id
            await redis_client.hset(mapping_key, mapping=mapping_data)
            await redis_client.expire(mapping_key, 1800)  # 30 min TTL
            return True
        except Exception as e:
            logger.error(f"Error storing workflow from_number mapping: {e}")
            return False

    async def get_workflow_from_number_lease(
        self, workflow_run_id: int
    ) -> str | None:
        """Return the stored lease_id for a workflow run, if present."""
        redis_client = await self._get_redis()
        mapping_key = f"workflow_from_number:{workflow_run_id}"

        try:
            lease_id = await redis_client.hget(mapping_key, "lease_id")
            return lease_id if lease_id else None
        except Exception as e:
            logger.error(f"Error getting workflow from_number lease: {e}")
            return None

    async def get_workflow_from_number_mapping(
        self, workflow_run_id: int
    ) -> tuple[int, str, int | None] | None:
        """
        Get the from_number mapping for a workflow run.
        Returns (organization_id, from_number, telephony_configuration_id) or
        None if not found. telephony_configuration_id is None for legacy entries.
        """
        redis_client = await self._get_redis()
        mapping_key = f"workflow_from_number:{workflow_run_id}"

        try:
            mapping = await redis_client.hgetall(mapping_key)
            if mapping and "org_id" in mapping and "from_number" in mapping:
                raw_tcid = mapping.get("telephony_configuration_id", "")
                tcid = int(raw_tcid) if raw_tcid not in (None, "") else None
                return (int(mapping["org_id"]), mapping["from_number"], tcid)
            return None
        except Exception as e:
            logger.error(f"Error getting workflow from_number mapping: {e}")
            return None

    async def delete_workflow_from_number_mapping(self, workflow_run_id: int) -> bool:
        """
        Delete the workflow from_number mapping after releasing the number.
        """
        redis_client = await self._get_redis()
        mapping_key = f"workflow_from_number:{workflow_run_id}"

        try:
            deleted = await redis_client.delete(mapping_key)
            return bool(deleted)
        except Exception as e:
            logger.error(f"Error deleting workflow from_number mapping: {e}")
            return False

    async def close(self):
        """Close Redis connection"""
        if self.redis_client:
            await self.redis_client.close()
            self.redis_client = None


# Global rate limiter instance
rate_limiter = RateLimiter()
