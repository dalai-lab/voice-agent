from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

from api.routes.internal import RotateProviderKeyRequest, rotate_provider_key


def _make_session(org_rows, wf_rows, def_rows):
    session = AsyncMock()

    def _result(items):
        res = MagicMock()
        res.scalars.return_value.all.return_value = items
        return res

    session.execute = AsyncMock(
        side_effect=[_result(org_rows), _result(wf_rows), _result(def_rows)]
    )
    session.commit = AsyncMock()
    return session


@pytest.mark.asyncio
async def test_rotate_provider_key_preserves_models_plans_and_other_providers():
    org_row = SimpleNamespace(
        value={
            "version": 2,
            "mode": "byok",
            "byok": {
                "mode": "pipeline",
                "pipeline": {
                    "llm": {"provider": "sarvam", "model": "sarvam-105b", "api_key": "sk_sarvam_keep"},
                    "extraction_llm": {"provider": "openai", "model": "gpt-4.1-mini", "api_key": "sk-old-1"},
                    "tts": {"provider": "smallest", "model": "lightning_v3.1_pro", "api_key": "sm-old-1"},
                },
            },
        }
    )
    wf_row = SimpleNamespace(
        workflow_configurations={
            "model_overrides": {
                "llm": {"provider": "openai", "model": "gpt-4o", "api_key": "sk-old-1"},
                "extraction_llm": {"model": "gpt-4.1", "api_key": "sk-old-1"},
            },
            "model_configuration_v2_override": {
                "byok": {
                    "pipeline": {
                        "extraction_llm": {"provider": "openai", "model": "gpt-5", "api_key": "sk-byok-custom"},
                    },
                    "realtime": {"provider": "openai", "model": "gpt-realtime", "api_key": "sk-old-1"},
                }
            },
            "voicemail_detection": {"enabled": True, "provider": "openai", "model": "gpt-4.1", "api_key": "sk-old-1"},
        },
        workflow_definition={
            "nodes": [
                {
                    "type": "qa",
                    "data": {
                        "qa_use_workflow_llm": False,
                        "qa_provider": "openai",
                        "qa_model": "gpt-4.1-mini",
                        "qa_api_key": "sk-old-1",
                    },
                }
            ]
        },
    )
    def_row = SimpleNamespace(
        workflow_configurations={
            "model_overrides": {
                "tts": {"provider": "smallest", "model": "lightning_v3.1_pro", "api_key": "sm-old-1"},
            }
        },
        workflow_json=None,
    )

    session = _make_session([org_row], [wf_row], [def_row])

    @asynccontextmanager
    async def _ctx():
        yield session

    with (
        patch("api.routes.internal.db_client.async_session", _ctx),
        patch("api.routes.internal.flag_modified") as mock_flag,
    ):
        res = await rotate_provider_key(
            RotateProviderKeyRequest(
                provider="openai",
                new_api_key="sk-new-999",
                old_api_key="sk-old-1",
                replace_all_for_provider=False,
                dry_run=False,
            )
        )
    assert mock_flag.call_count == 3

    assert res["orgs_updated"] == 1
    assert res["workflows_updated"] == 1
    assert res["definitions_updated"] == 0
    assert res["slots_updated"] == 6
    assert res["slots_skipped_other_key"] == 1

    # Non-OpenAI keys and all models preserved
    assert org_row.value["byok"]["pipeline"]["llm"]["api_key"] == "sk_sarvam_keep"
    assert org_row.value["byok"]["pipeline"]["extraction_llm"]["api_key"] == "sk-new-999"
    assert org_row.value["byok"]["pipeline"]["extraction_llm"]["model"] == "gpt-4.1-mini"
    assert org_row.value["byok"]["pipeline"]["tts"]["api_key"] == "sm-old-1"

    # Workflow overrides & QA node updated; custom BYOK preserved
    assert wf_row.workflow_configurations["model_overrides"]["llm"]["api_key"] == "sk-new-999"
    assert wf_row.workflow_configurations["model_overrides"]["llm"]["model"] == "gpt-4o"
    assert wf_row.workflow_configurations["model_overrides"]["extraction_llm"]["api_key"] == "sk-new-999"
    assert wf_row.workflow_configurations["model_configuration_v2_override"]["byok"]["pipeline"]["extraction_llm"]["api_key"] == "sk-byok-custom"
    assert wf_row.workflow_configurations["model_configuration_v2_override"]["byok"]["realtime"]["api_key"] == "sk-new-999"
    assert wf_row.workflow_configurations["voicemail_detection"]["api_key"] == "sk-new-999"
    assert wf_row.workflow_definition["nodes"][0]["data"]["qa_api_key"] == "sk-new-999"
    session.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_rotate_provider_key_dry_run_and_smallest_alias_and_masked_rejection():
    with pytest.raises(HTTPException) as exc:
        await rotate_provider_key(
            RotateProviderKeyRequest(
                provider="openai",
                new_api_key="sk-...1234",
                replace_all_for_provider=True,
                dry_run=True,
            )
        )
    assert exc.value.status_code == 400

    org_row = SimpleNamespace(
        value={
            "byok": {
                "pipeline": {
                    "tts": {"provider": "smallest", "model": "lightning_v3.1_pro", "api_key": "sm-old"},
                }
            }
        }
    )
    wf_inherited = SimpleNamespace(
        workflow_configurations={
            "model_overrides": {
                "tts": {"provider": "smallest", "model": "lightning_v3.1_pro"},
            }
        },
        workflow_definition=None,
    )
    session = _make_session([org_row], [wf_inherited], [])

    @asynccontextmanager
    async def _ctx():
        yield session

    with patch("api.routes.internal.db_client.async_session", _ctx):
        res = await rotate_provider_key(
            RotateProviderKeyRequest(
                provider="smallest_ai",
                new_api_key="sm-new",
                replace_all_for_provider=True,
                dry_run=True,
            )
        )

    assert res["provider"] == "smallest"
    assert res["dry_run"] is True
    assert res["orgs_updated"] == 1
    assert res["workflows_updated"] == 0
    assert res["slots_updated"] == 1
    assert "api_key" not in wf_inherited.workflow_configurations["model_overrides"]["tts"]
    # Dry run does not mutate or commit
    assert org_row.value["byok"]["pipeline"]["tts"]["api_key"] == "sm-old"
    session.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_rotate_provider_key_handles_list_api_keys():
    org_row = SimpleNamespace(
        value={
            "byok": {
                "pipeline": {
                    "llm": {"provider": "openai", "model": "gpt-4.1-mini", "api_key": ["sk-old-1", "sk-keep-2"]},
                    "extraction_llm": {"provider": "openai", "model": "gpt-4.1-mini", "api_key": ["sk-old-1"]},
                }
            }
        }
    )
    session = _make_session([org_row], [], [])

    @asynccontextmanager
    async def _ctx():
        yield session

    with (
        patch("api.routes.internal.db_client.async_session", _ctx),
        patch("api.routes.internal.flag_modified"),
    ):
        res = await rotate_provider_key(
            RotateProviderKeyRequest(
                provider="openai",
                new_api_key="sk-new-999",
                old_api_key="sk-old-1",
                replace_all_for_provider=False,
                dry_run=False,
            )
        )

    assert res["orgs_updated"] == 1
    assert res["slots_updated"] == 2
    assert org_row.value["byok"]["pipeline"]["llm"]["api_key"] == ["sk-new-999", "sk-keep-2"]
    assert org_row.value["byok"]["pipeline"]["extraction_llm"]["api_key"] == ["sk-new-999"]

    # Now replace_all_for_provider=True collapses list to [new_api_key]
    session2 = _make_session([org_row], [], [])

    @asynccontextmanager
    async def _ctx2():
        yield session2

    with (
        patch("api.routes.internal.db_client.async_session", _ctx2),
        patch("api.routes.internal.flag_modified"),
    ):
        res2 = await rotate_provider_key(
            RotateProviderKeyRequest(
                provider="openai",
                new_api_key="sk-final",
                replace_all_for_provider=True,
                dry_run=False,
            )
        )

    assert res2["slots_updated"] == 2
    assert org_row.value["byok"]["pipeline"]["llm"]["api_key"] == ["sk-final"]
    assert org_row.value["byok"]["pipeline"]["extraction_llm"]["api_key"] == ["sk-final"]
