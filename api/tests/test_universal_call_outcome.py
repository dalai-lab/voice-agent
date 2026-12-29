from datetime import UTC, datetime
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from api.services.reports.run_report import build_run_report_csv
from api.services.workflow.call_outcome import (
    apply_call_outcome_to_gathered_context,
    canonicalize_disposition,
    evaluate_call_outcome,
    expand_disposition_filter_codes,
    resolve_canonical_outcome,
)
from api.services.workflow.post_call_intelligence import (
    extract_missing_terminal_node_variables,
)


def _make_run(
    *,
    gathered_context=None,
    rtf_events=None,
    wf_configs=None,
):
    return SimpleNamespace(
        id=42,
        campaign_id=1,
        workflow_id=10,
        definition_id=100,
        created_at=datetime(2026, 12, 8, 12, 0, tzinfo=UTC),
        initial_context={"phone_number": "+919999999999"},
        gathered_context=gathered_context or {},
        logs={"realtime_feedback_events": rtf_events or []},
        usage_info={"call_duration_seconds": 45},
        cost_info={},
        public_access_token="tok-42",
        definition=SimpleNamespace(workflow_configurations=wf_configs or {}),
        workflow=SimpleNamespace(organization_id=1, workflow_configurations=wf_configs or {}),
    )


def _rtf(role: str, text: str):
    return {
        "type": "rtf-user-transcription" if role == "user" else "rtf-bot-text",
        "payload": {"text": text, "final": True} if role == "user" else {"text": text},
        "timestamp": 1700000000,
    }


@pytest.mark.asyncio
async def test_evaluate_call_outcome_skips_telephony_non_connected():
    run = _make_run(gathered_context={"mapped_call_disposition": "busy"})
    with patch("api.services.workflow.call_outcome.create_qa_llm_service") as mock_llm:
        res = await evaluate_call_outcome(run, {})
    mock_llm.assert_not_called()
    assert res["call_outcome"] == "busy"
    assert res["goal_achieved"] is False


@pytest.mark.asyncio
async def test_evaluate_call_outcome_zero_user_speech_returns_failed():
    run = _make_run(
        gathered_context={"mapped_call_disposition": "user_hangup", "termination_reason": "customer_hung_up"},
        rtf_events=[_rtf("assistant", "Hello, this is Riya.")],
    )
    with patch("api.services.workflow.call_outcome.create_qa_llm_service") as mock_llm:
        res = await evaluate_call_outcome(run, {})
    mock_llm.assert_not_called()
    assert res["call_outcome"] == "no_speech"
    assert res["goal_achieved"] is False


@pytest.mark.asyncio
async def test_evaluate_call_outcome_auto_and_custom_modes():
    wf_def = {
        "nodes": [
            {"type": "globalNode", "data": {"name": "Global", "prompt": "GLOBAL_IGNORE"}},
            {"type": "agentNode", "data": {"name": "Availability", "prompt": "Confirm delivery slot."}},
        ]
    }
    fake_llm = MagicMock()
    fake_llm.run_inference_with_usage = AsyncMock(
        return_value=(
            '{"call_outcome": "completed", "goal_achieved": true, "outcome_reason": "Caller confirmed slot."}',
            {"prompt_tokens": 100, "completion_tokens": 20},
        )
    )

    run_auto = _make_run(
        gathered_context={"mapped_call_disposition": "user_hangup", "termination_reason": "customer_hung_up"},
        rtf_events=[_rtf("assistant", "Will you receive today?"), _rtf("user", "Yes, I will.")],
    )
    with patch(
        "api.services.workflow.call_outcome.create_qa_llm_service",
        AsyncMock(return_value=(fake_llm, "gpt-4.1-mini")),
    ):
        res_auto = await evaluate_call_outcome(run_auto, wf_def)

    assert res_auto["call_outcome"] == "completed"
    assert res_auto["goal_achieved"] is True
    sent_msg = fake_llm.run_inference_with_usage.call_args[0][0].messages[0]["content"]
    assert "Availability" in sent_msg
    assert "GLOBAL_IGNORE" not in sent_msg

    run_custom = _make_run(
        gathered_context={"mapped_call_disposition": "user_hangup", "termination_reason": "customer_hung_up"},
        rtf_events=[_rtf("assistant", "Will you receive today?"), _rtf("user", "Yes, I will.")],
        wf_configs={"call_outcome_mode": "custom", "call_outcome_prompt": "CUSTOM_RULE_ONLY"},
    )
    with patch(
        "api.services.workflow.call_outcome.create_qa_llm_service",
        AsyncMock(return_value=(fake_llm, "gpt-4.1-mini")),
    ):
        await evaluate_call_outcome(run_custom, wf_def)
    custom_msg = fake_llm.run_inference_with_usage.call_args[0][0].messages[0]["content"]
    assert "CUSTOM_RULE_ONLY" in custom_msg


@pytest.mark.asyncio
async def test_evaluate_call_outcome_llm_error_falls_back_safely():
    fake_llm = MagicMock()
    fake_llm.run_inference_with_usage = AsyncMock(side_effect=RuntimeError("boom"))

    run_partial = _make_run(
        gathered_context={"mapped_call_disposition": "user_hangup", "termination_reason": "customer_hung_up"},
        rtf_events=[_rtf("assistant", "Hi"), _rtf("user", "Hello")],
    )
    with patch(
        "api.services.workflow.call_outcome.create_qa_llm_service",
        AsyncMock(return_value=(fake_llm, "gpt-4.1-mini")),
    ):
        res = await evaluate_call_outcome(run_partial, {})
    assert res["call_outcome"] == "partial"


def test_apply_call_outcome_protects_xfer_and_syncs_normal():
    normal = apply_call_outcome_to_gathered_context(
        {"mapped_call_disposition": "user_hangup"},
        {"call_outcome": "completed", "goal_achieved": True, "outcome_reason": "Done"},
    )
    assert normal["call_outcome"] == "completed"
    assert normal["mapped_call_disposition"] == "completed"

    xfer = apply_call_outcome_to_gathered_context(
        {"mapped_call_disposition": "XFER"},
        {"call_outcome": "completed", "goal_achieved": True, "outcome_reason": "Transferred"},
    )
    assert xfer["call_outcome"] == "completed"
    assert "mapped_call_disposition" not in xfer


def test_build_run_report_csv_supports_new_and_old_calls():
    old_run = _make_run(gathered_context={"mapped_call_disposition": "user_hangup"})
    new_run = _make_run(
        gathered_context={
            "mapped_call_disposition": "completed",
            "call_outcome": "completed",
            "termination_reason": "customer_hung_up",
            "goal_achieved": True,
        }
    )
    csv_text = build_run_report_csv([new_run, old_run]).getvalue()
    assert "Termination Reason" in csv_text
    assert "Goal Achieved" in csv_text
    assert "customer_hung_up" in csv_text
    assert "user_hangup" in csv_text


def test_canonicalize_and_resolve_canonical_outcome():
    assert canonicalize_disposition("voicemail_detected") == "voicemail"
    assert canonicalize_disposition("no-answer") == "no_answer"
    assert canonicalize_disposition("XFER") == "transferred"
    assert canonicalize_disposition("transfer_call") == "transferred"
    assert canonicalize_disposition("user_qualified") == "user_qualified"

    # Protected XFER must not be masked by call_outcome="completed"
    assert (
        resolve_canonical_outcome(
            {"mapped_call_disposition": "XFER", "call_outcome": "completed"}
        )
        == "transferred"
    )
    # Protected DNC must not be masked
    assert (
        resolve_canonical_outcome(
            {"mapped_call_disposition": "DNC", "call_outcome": "completed"}
        )
        == "dnc"
    )
    # Legacy voicemail_detected resolves to canonical voicemail
    assert (
        resolve_canonical_outcome({"mapped_call_disposition": "voicemail_detected"})
        == "voicemail"
    )
    # Normal call resolves call_outcome
    assert (
        resolve_canonical_outcome(
            {"mapped_call_disposition": "partial", "call_outcome": "partial"}
        )
        == "partial"
    )


def test_expand_disposition_filter_codes_includes_legacy_synonyms():
    voicemail_codes = expand_disposition_filter_codes(["voicemail"])
    assert "voicemail" in voicemail_codes
    assert "voicemail_detected" in voicemail_codes

    no_answer_codes = expand_disposition_filter_codes(["no_answer"])
    assert "no_answer" in no_answer_codes
    assert "no-answer" in no_answer_codes

    xfer_codes = expand_disposition_filter_codes(["transferred"])
    assert "transferred" in xfer_codes
    assert "XFER" in xfer_codes
    assert "transfer_call" in xfer_codes


@pytest.mark.asyncio
async def test_extract_missing_terminal_node_variables_skips_when_already_present():
    wf_def = {
        "nodes": [
            {
                "id": "7",
                "type": "endCall",
                "data": {
                    "name": "5. End",
                    "extraction_enabled": True,
                    "extraction_variables": [{"name": "city", "type": "string", "prompt": "City"}],
                },
            }
        ]
    }
    run = _make_run(
        gathered_context={
            "call_outcome": "completed",
            "nodes_visited": ["5. End"],
            "extracted_variables": {"city": "Hyderabad"},
        },
        rtf_events=[_rtf("user", "I live in Hyderabad")],
    )
    with patch("api.services.workflow.post_call_intelligence.create_qa_llm_service") as mock_llm:
        res = await extract_missing_terminal_node_variables(run, wf_def)
    mock_llm.assert_not_called()
    assert res is None


@pytest.mark.asyncio
async def test_extract_missing_terminal_node_variables_extracts_when_missing():
    wf_def = {
        "nodes": [
            {
                "id": "7",
                "type": "endCall",
                "data": {
                    "name": "5. End",
                    "extraction_enabled": True,
                    "extraction_prompt": "Extract details",
                    "extraction_variables": [
                        {"name": "city", "type": "string", "prompt": "City"},
                        {"name": "track", "type": "string", "prompt": "IT or non_it"},
                    ],
                },
            }
        ]
    }
    run = _make_run(
        gathered_context={
            "call_outcome": "completed",
            "nodes_visited": ["1. Open", "5. End"],
            "extracted_variables": {"triggered_by": "api"},
        },
        rtf_events=[
            _rtf("assistant", "Which city are you in?"),
            _rtf("user", "Rourkela, non-IT"),
        ],
    )
    fake_llm = MagicMock()
    fake_llm.run_inference_with_usage = AsyncMock(
        return_value=('{"city": "Rourkela", "track": "non_it"}', SimpleNamespace(prompt_tokens=10, completion_tokens=5, total_tokens=15))
    )
    with patch(
        "api.services.workflow.post_call_intelligence.create_qa_llm_service",
        new=AsyncMock(return_value=(fake_llm, "gpt-4.1-mini")),
    ):
        res = await extract_missing_terminal_node_variables(run, wf_def)
    assert res is not None
    assert res["extracted"] == {"city": "Rourkela", "track": "non_it"}
    assert res["_token_usage"]["total_tokens"] == 15


@pytest.mark.asyncio
async def test_evaluate_call_outcome_user_qualified_timeout_falls_back_completed():
    fake_llm = MagicMock()
    fake_llm.run_inference_with_usage = AsyncMock(side_effect=asyncio.TimeoutError())

    run = _make_run(
        gathered_context={
            "mapped_call_disposition": "user_qualified",
            "termination_reason": "user_qualified",
        },
        rtf_events=[_rtf("assistant", "Thank you for your time."), _rtf("user", "Okay, thank you.")],
    )
    with (
        patch(
            "api.services.workflow.call_outcome.create_qa_llm_service",
            AsyncMock(return_value=(fake_llm, "gpt-4.1-mini")),
        ),
        patch("api.services.workflow.qa.llm_config.asyncio.sleep", AsyncMock()),
    ):
        res = await evaluate_call_outcome(run, {})

    assert res["call_outcome"] == "completed"
    assert res["goal_achieved"] is True
    assert "TimeoutError" in res["outcome_reason"]
    assert fake_llm.run_inference_with_usage.await_count == 2


@pytest.mark.asyncio
async def test_evaluate_call_outcome_agent_ended_falls_back_completed():
    fake_llm = MagicMock()
    fake_llm.run_inference_with_usage = AsyncMock(side_effect=RuntimeError("boom"))

    run = _make_run(
        gathered_context={"termination_reason": "agent_ended"},
        rtf_events=[_rtf("assistant", "Goodbye."), _rtf("user", "Bye.")],
    )
    with patch(
        "api.services.workflow.call_outcome.create_qa_llm_service",
        AsyncMock(return_value=(fake_llm, "gpt-4.1-mini")),
    ):
        res = await evaluate_call_outcome(run, {})

    assert res["call_outcome"] == "completed"
    assert res["goal_achieved"] is True
    assert "RuntimeError" in res["outcome_reason"]
    assert fake_llm.run_inference_with_usage.await_count == 1


@pytest.mark.asyncio
async def test_evaluate_call_outcome_incomplete_reason_overrides_end_node():
    wf_def = {
        "nodes": [
            {"id": "6", "type": "endCall", "data": {"name": "End Call - Completed"}},
        ]
    }
    fake_llm = MagicMock()
    fake_llm.run_inference_with_usage = AsyncMock(side_effect=RuntimeError("boom"))

    for reason in ("customer_hung_up", "user_hangup"):
        run = _make_run(
            gathered_context={
                "termination_reason": reason,
                "nodes_visited": ["Start", "End Call - Completed"],
            },
            rtf_events=[_rtf("assistant", "Hi"), _rtf("user", "Hello")],
        )
        with patch(
            "api.services.workflow.call_outcome.create_qa_llm_service",
            AsyncMock(return_value=(fake_llm, "gpt-4.1-mini")),
        ):
            res = await evaluate_call_outcome(run, wf_def)
        assert res["call_outcome"] == "partial"
        assert res["goal_achieved"] is False


@pytest.mark.asyncio
async def test_evaluate_call_outcome_unknown_reason_uses_reached_end_node():
    wf_def = {
        "nodes": [
            {"id": "6", "type": "endCall", "data": {"name": "End Call - Completed"}},
        ]
    }
    fake_llm = MagicMock()
    fake_llm.run_inference_with_usage = AsyncMock(side_effect=RuntimeError("boom"))

    run = _make_run(
        gathered_context={"nodes_visited": ["Start", "End Call - Completed"]},
        rtf_events=[_rtf("assistant", "Bye"), _rtf("user", "Thanks")],
    )
    with patch(
        "api.services.workflow.call_outcome.create_qa_llm_service",
        AsyncMock(return_value=(fake_llm, "gpt-4.1-mini")),
    ):
        res = await evaluate_call_outcome(run, wf_def)

    assert res["call_outcome"] == "completed"
    assert res["goal_achieved"] is True


@pytest.mark.asyncio
async def test_evaluate_call_outcome_retries_transient_timeout_and_succeeds():
    fake_llm = MagicMock()
    fake_llm.run_inference_with_usage = AsyncMock(
        side_effect=[
            asyncio.TimeoutError(),
            (
                '{"call_outcome": "completed", "goal_achieved": true, "outcome_reason": "Finished."}',
                {"prompt_tokens": 50, "completion_tokens": 10},
            ),
        ]
    )

    run = _make_run(
        gathered_context={"termination_reason": "user_qualified"},
        rtf_events=[_rtf("assistant", "Thanks"), _rtf("user", "Bye")],
    )
    with (
        patch(
            "api.services.workflow.call_outcome.create_qa_llm_service",
            AsyncMock(return_value=(fake_llm, "gpt-4.1-mini")),
        ),
        patch("api.services.workflow.qa.llm_config.asyncio.sleep", AsyncMock()),
    ):
        res = await evaluate_call_outcome(run, {})

    assert res["call_outcome"] == "completed"
    assert res["goal_achieved"] is True
    assert res["outcome_reason"] == "Finished."
    assert fake_llm.run_inference_with_usage.await_count == 2


@pytest.mark.asyncio
async def test_evaluate_call_outcome_propagates_cancelled_error():
    fake_llm = MagicMock()
    fake_llm.run_inference_with_usage = AsyncMock(side_effect=asyncio.CancelledError())

    run = _make_run(
        gathered_context={"termination_reason": "user_qualified"},
        rtf_events=[_rtf("assistant", "Thanks"), _rtf("user", "Bye")],
    )
    with patch(
        "api.services.workflow.call_outcome.create_qa_llm_service",
        AsyncMock(return_value=(fake_llm, "gpt-4.1-mini")),
    ):
        with pytest.raises(asyncio.CancelledError):
            await evaluate_call_outcome(run, {})
