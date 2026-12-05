from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
import json
import pytest
from fastapi import HTTPException

from api.routes.workflow import get_customer_workflow_overview


@pytest.mark.asyncio
async def test_customer_overview_sanitizes_prompts_and_secrets():
    fake_workflow = SimpleNamespace(
        id=135,
        name="Kropex Tata Motors",
        status="active",
        created_at=datetime(2026, 12, 4, tzinfo=timezone.utc),
        released_definition=SimpleNamespace(
            workflow_json={
                "nodes": [
                    {
                        "id": "1",
                        "type": "globalNode",
                        "data": {"name": "Global", "prompt": "SECRET_SYSTEM_PROMPT"},
                    },
                    {
                        "id": "2",
                        "type": "startCall",
                        "data": {"name": "Greeting", "prompt": "SECRET_GREETING_PROMPT"},
                    },
                    {
                        "id": "3",
                        "type": "agentNode",
                        "data": {
                            "name": "Test Drive",
                            "prompt": "SECRET_NODE_PROMPT",
                            "tool_uuids": ["tool-1"],
                            "document_uuids": ["doc-1"],
                        },
                    },
                ],
                "edges": [
                    {
                        "id": "e1",
                        "source": "2",
                        "target": "3",
                        "data": {"label": "book drive"},
                    }
                ],
            }
        ),
    )
    fake_runs = [
        SimpleNamespace(
            is_completed=True,
            cost_info={"call_duration_seconds": 120},
            created_at=datetime(2026, 12, 5, tzinfo=timezone.utc),
        )
    ]
    user = SimpleNamespace(id=1, selected_organization_id=99)

    with (
        patch("api.routes.workflow.db_client.get_workflow", AsyncMock(return_value=fake_workflow)),
        patch("api.routes.workflow.db_client.get_workflow_runs_by_workflow_id", AsyncMock(return_value=(fake_runs, 1))),
    ):
        res = await get_customer_workflow_overview(135, user=user)

    serialized = json.dumps(res)
    assert "SECRET_" not in serialized
    assert "tool-1" not in serialized
    assert "doc-1" not in serialized
    assert len(res["nodes"]) == 2  # globalNode excluded
    assert res["nodes"][0]["label"] == "Greeting"
    assert res["metrics"]["total_calls"] == 1
    assert res["metrics"]["total_minutes"] == 2.0
    assert "Knowledge Base" in res["capabilities"]
    assert "Automated Actions & Integrations" in res["capabilities"]


@pytest.mark.asyncio
async def test_customer_overview_not_found():
    user = SimpleNamespace(id=1, selected_organization_id=99)
    with patch("api.routes.workflow.db_client.get_workflow", AsyncMock(return_value=None)):
        with pytest.raises(HTTPException) as exc:
            await get_customer_workflow_overview(999, user=user)
    assert exc.value.status_code == 404
