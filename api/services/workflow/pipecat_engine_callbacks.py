"""Callback factory helpers for :pyclass:`~api.services.workflow.pipecat_engine.PipecatEngine`.

Each helper takes a :class:`PipecatEngine` instance and returns an async
callback function suitable for passing to the various pipeline processors.
Separating these helpers into their own module keeps
``pipecat_engine.py`` focused on high-level engine orchestration logic while
encapsulating the callback implementations here for easier maintenance and
unit-testing.
"""

from __future__ import annotations

import asyncio
import re
from typing import TYPE_CHECKING

from loguru import logger
from pipecat.frames.frames import (
    CancelFrame,
    LLMMessagesAppendFrame,
)
from pipecat.utils.enums import EndTaskReason

if TYPE_CHECKING:
    from api.services.workflow.pipecat_engine import PipecatEngine


# ---------------------------------------------------------------------------
# User-idle handling
# ---------------------------------------------------------------------------


class UserIdleHandler:
    """Helper class to manage user idle retry logic with state."""

    WATCHDOG_DELAY_SECONDS = 12.0

    def __init__(self, engine: PipecatEngine):
        self._engine = engine
        self._retry_count = 0
        self._disconnecting = False
        self._disarmed = False
        self._force_end_task: asyncio.Task | None = None
        self._lock = asyncio.Lock()

    def cleanup(self):
        """Cancel any pending force-disconnect watchdog task."""
        if self._force_end_task and not self._force_end_task.done():
            self._force_end_task.cancel()
        self._force_end_task = None

    def disarm(self):
        """Permanently disarm user-idle prompts (e.g. during voicemail beep wait)."""
        self._disarmed = True

    def reset(self):
        """Reset the retry count when user becomes active."""
        if self._disconnecting or getattr(self._engine, "_call_disposed", False):
            return
        self._retry_count = 0

    async def _force_cancel_task(self, reason: str):
        """Force-terminate a stuck pipeline task when graceful EndFrame fails."""
        if not getattr(self._engine, "_call_disposed", False):
            try:
                await self._engine.end_call_with_reason(reason, abort_immediately=True)
            except Exception as exc:
                logger.warning(f"Failed end_call_with_reason during force cancel: {exc}")
            return

        task = getattr(self._engine, "task", None)
        if not task:
            return
        has_finished = getattr(task, "has_finished", None)
        if callable(has_finished) and has_finished():
            return

        try:
            await task.queue_frame(CancelFrame(reason=reason))
            cancel_fn = getattr(task, "cancel", None)
            if callable(cancel_fn) and not (callable(has_finished) and has_finished()):
                await cancel_fn()
        except Exception as exc:
            logger.warning(f"Failed to force-cancel pipeline task: {exc}")

    async def _watchdog_force_cancel(self, delay_seconds: float, reason: str):
        """Safety net that force-cancels the task if EndFrame fails to close it."""
        try:
            await asyncio.sleep(delay_seconds)
            task = getattr(self._engine, "task", None)
            if not task:
                return
            has_finished = getattr(task, "has_finished", None)
            if callable(has_finished) and has_finished():
                return
            logger.warning(
                f"User idle EndFrame did not finish within {delay_seconds}s; force-cancelling task"
            )
            await self._force_cancel_task(reason)
        except asyncio.CancelledError:
            return
        except Exception as exc:
            logger.warning(f"User idle watchdog error: {exc}")

    async def handle_idle(self, aggregator):
        """Handle user idle event with escalating prompts and bounded teardown."""
        reason = EndTaskReason.USER_IDLE_MAX_DURATION_EXCEEDED.value

        async with self._lock:
            if self._disarmed:
                return
            if self._disconnecting or getattr(self._engine, "_call_disposed", False):
                logger.debug(
                    "user_idle fired while call is already disconnecting; escalating to force cancel"
                )
                await self._force_cancel_task(reason)
                return

            self._retry_count += 1
            logger.debug(f"Handling user_idle, attempt: {self._retry_count}")

            if self._retry_count == 1:
                message = {
                    "role": "user",
                    "content": "The user has been quiet. Politely and briefly ask if they're still there in the language that the user has been speaking so far.",
                }
                await aggregator.push_frame(LLMMessagesAppendFrame([message], run_llm=True))
                return

            self._disconnecting = True
            if not self._force_end_task or self._force_end_task.done():
                self._force_end_task = asyncio.create_task(
                    self._watchdog_force_cancel(self.WATCHDOG_DELAY_SECONDS, reason)
                )

        message = {
            "role": "user",
            "content": "The user has been quiet. We will be disconnecting the call now. Wish them a good day in the language that the user has been speaking so far.",
        }
        try:
            await aggregator.push_frame(LLMMessagesAppendFrame([message], run_llm=True))
        except Exception as exc:
            logger.warning(f"Failed to push idle goodbye frame: {exc}")

        await self._engine.end_call_with_reason(reason)


def create_user_idle_handler(engine: PipecatEngine) -> UserIdleHandler:
    """Return a UserIdleHandler that manages user-idle timeouts with state."""
    return UserIdleHandler(engine)


# ---------------------------------------------------------------------------
# Max-duration handling
# ---------------------------------------------------------------------------


def create_max_duration_callback(engine: PipecatEngine):
    """Return a callback that cancels the task when the hard call limit is exceeded."""

    async def handle_max_duration():
        logger.debug("Max call duration exceeded. Terminating call")
        await engine.end_call_with_reason(
            EndTaskReason.CALL_DURATION_EXCEEDED.value,
            abort_immediately=True,
        )

    return handle_max_duration


# ---------------------------------------------------------------------------
# Generation-started handling
# ---------------------------------------------------------------------------


def create_generation_started_callback(engine: PipecatEngine):
    """Return a callback that resets flags at the start of each LLM generation."""

    async def handle_generation_started():
        logger.debug("LLM generation started in callback processor")
        # Clear reference text from previous generation
        engine._current_llm_generation_reference_text = ""

    return handle_generation_started


def create_aggregation_correction_callback(engine: PipecatEngine):
    """Create a callback that uses engine's reference text to correct corrupted aggregation."""

    def correct_corrupted_aggregation(ref: str, corrupted: str) -> str:
        """Correct corrupted text by aligning it with reference text.

        This is a pure function that doesn't depend on engine instance.
        """
        # 1) Safety check: if ref (minus spaces) is shorter than corrupted, bail out
        # also if corrupted is less than 10 characters, lets also return that since most likely
        # Elevenlabs returned the right alignment
        alnum_corr = "".join(ch for ch in corrupted if ch.isalnum())
        alnum_ref = "".join(ch for ch in ref if ch.isalnum())

        if corrupted in ref or len(alnum_ref) < len(alnum_corr) or len(alnum_corr) < 10:
            return corrupted

        logger.debug(
            f"In correct_corrupted_aggregation: ref: {ref} corrupted: {corrupted}"
        )

        # 2) Find where in `ref` we should start aligning.
        #    We take the first N (N=10) characters of `corrupted`
        #    and look for all their occurrences in `ref`.
        #    We pick the *last* one
        prefix = corrupted[:10]

        # find all start‐indices of that prefix in ref
        starts = [m.start() for m in re.finditer(re.escape(prefix), ref)]
        start_idx = starts[-1] if starts else 0

        # 3) Now run the same two‑pointer scan from start_idx
        i, j = start_idx, 0
        out_chars = []
        while i < len(ref) and j < len(corrupted):
            r_ch, c_ch = ref[i], corrupted[j]
            if r_ch == c_ch:
                out_chars.append(r_ch)
                i += 1
                j += 1

            elif c_ch == " ":
                # extra space in corrupted → skip it
                j += 1

            elif r_ch == " " or r_ch in ".,;:!?":
                # missing structural char in corrupted → emit from ref
                out_chars.append(r_ch)
                i += 1

            else:
                # letter mismatch → best‑effort copy from ref
                out_chars.append(r_ch)
                i += 1
                j += 1

        # 4) A final check - the final created output should be exactly
        # as corrupted sentence sans whitespace.
        alnum_out = "".join([ch for ch in out_chars if ch.isalnum()])
        if alnum_out != alnum_corr:
            return corrupted

        # 5) Join and return exactly what we built
        return "".join(out_chars)

    def correct_aggregation(corrupted: str) -> str:
        reference = engine._current_llm_generation_reference_text

        if not reference:
            return corrupted

        # Apply the correction algorithm
        corrected = correct_corrupted_aggregation(reference, corrupted)
        return corrected

    return correct_aggregation
