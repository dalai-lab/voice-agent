import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from pipecat.frames.frames import CancelFrame
from api.services.workflow.pipecat_engine_callbacks import UserIdleHandler


def _make_engine(call_disposed: bool = False, finished: bool = False):
    task = MagicMock()
    task.has_finished = MagicMock(return_value=finished)
    task.queue_frame = AsyncMock()
    task.cancel = AsyncMock()

    engine = SimpleNamespace(
        _call_disposed=call_disposed,
        task=task,
        end_call_with_reason=AsyncMock(),
    )
    return engine


@pytest.mark.asyncio
async def test_attempt_1_asks_and_does_not_disconnect():
    engine = _make_engine()
    handler = UserIdleHandler(engine)
    aggregator = MagicMock()
    aggregator.push_frame = AsyncMock()

    await handler.handle_idle(aggregator)

    assert handler._retry_count == 1
    assert handler._disconnecting is False
    aggregator.push_frame.assert_awaited_once()
    engine.end_call_with_reason.assert_not_awaited()
    handler.cleanup()


@pytest.mark.asyncio
async def test_attempt_2_and_attempt_3_never_loop_goodbye():
    engine = _make_engine()
    handler = UserIdleHandler(engine)
    aggregator = MagicMock()
    aggregator.push_frame = AsyncMock()

    # Attempt 1: prompt
    await handler.handle_idle(aggregator)
    # Attempt 2: goodbye + end_call_with_reason
    await handler.handle_idle(aggregator)
    assert handler._disconnecting is True
    assert aggregator.push_frame.await_count == 2
    assert engine.end_call_with_reason.await_count == 1

    # Simulate EndFrame stuck while _call_disposed is True
    engine._call_disposed = True
    await handler.handle_idle(aggregator)
    await handler.handle_idle(aggregator)

    # Attempt 3 & 4 must NOT push another goodbye message
    assert aggregator.push_frame.await_count == 2
    # Must escalate to CancelFrame + task.cancel()
    assert engine.task.queue_frame.await_count >= 2
    queued_frame = engine.task.queue_frame.call_args_list[0].args[0]
    assert isinstance(queued_frame, CancelFrame)
    assert engine.task.cancel.await_count >= 2
    handler.cleanup()


@pytest.mark.asyncio
async def test_reset_ignored_when_disconnecting_or_disposed():
    engine = _make_engine()
    handler = UserIdleHandler(engine)
    aggregator = MagicMock()
    aggregator.push_frame = AsyncMock()

    await handler.handle_idle(aggregator)
    await handler.handle_idle(aggregator)
    assert handler._retry_count == 2

    # Late user noise triggers reset() during teardown
    handler.reset()
    assert handler._retry_count == 2

    # Separate handler when engine already disposed
    engine2 = _make_engine(call_disposed=True)
    handler2 = UserIdleHandler(engine2)
    handler2._retry_count = 1
    handler2.reset()
    assert handler2._retry_count == 1
    handler.cleanup()


@pytest.mark.asyncio
async def test_push_frame_failure_still_calls_end_call_with_reason():
    engine = _make_engine()
    handler = UserIdleHandler(engine)
    aggregator = MagicMock()
    aggregator.push_frame = AsyncMock(side_effect=[None, RuntimeError("pipeline stalled")])

    await handler.handle_idle(aggregator)
    await handler.handle_idle(aggregator)

    assert handler._disconnecting is True
    engine.end_call_with_reason.assert_awaited_once()
    handler.cleanup()


@pytest.mark.asyncio
async def test_watchdog_skips_when_task_already_finished():
    engine = _make_engine(call_disposed=True, finished=True)
    handler = UserIdleHandler(engine)

    await handler._watchdog_force_cancel(0.01, "user_idle_max_duration_exceeded")

    engine.task.queue_frame.assert_not_awaited()
    engine.task.cancel.assert_not_awaited()


@pytest.mark.asyncio
async def test_watchdog_force_cancels_when_task_still_running():
    engine = _make_engine(call_disposed=True, finished=False)
    handler = UserIdleHandler(engine)

    await handler._watchdog_force_cancel(0.01, "user_idle_max_duration_exceeded")

    engine.task.queue_frame.assert_awaited_once()
    queued_frame = engine.task.queue_frame.call_args.args[0]
    assert isinstance(queued_frame, CancelFrame)
    engine.task.cancel.assert_awaited_once()
