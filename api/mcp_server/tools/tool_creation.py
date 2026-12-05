"""MCP tool for creating reusable Talkar tools."""

from __future__ import annotations

from typing import Any

from pydantic import ValidationError as PydanticValidationError

from api.db import db_client
from api.mcp_server.auth import authenticate_mcp_request
from api.mcp_server.tracing import traced_tool
from api.schemas.tool import CreateToolRequest, UpdateToolRequest
from api.services.tool_management import (
    ToolManagementError,
    create_tool_for_user,
    update_tool_for_user,
)


def _error_result(code: str, message: str, **extra: Any) -> dict[str, Any]:
    return {"created": False, "error_code": code, "error": message, **extra}


@traced_tool
async def create_tool(request: CreateToolRequest) -> dict[str, Any]:
    """Create a reusable tool the agent can invoke during calls.

    The request schema is the same `CreateToolRequest` used by the REST API
    and generated SDKs. Use it to create HTTP API, end-call, transfer-call,
    calculator, or MCP-server tools. For authenticated HTTP or MCP tools,
    reference an existing `credential_uuid` from `list_credentials`; users
    create credential secrets in the UI, and this flow only stores the UUID
    reference. For MCP tools, the server best-effort discovers the remote
    tool catalog and caches it in `definition.config.discovered_tools`.

    On success, returns `created: true` and the new `tool_uuid`; use that
    UUID in workflow node `tool_uuids`. On failure, returns `created: false`,
    a machine-readable `error_code`, and a human-readable `error`. Possible
    `error_code` values:
    - `validation_error` — the request failed schema validation.
    - `credential_not_found` — a supplied credential_uuid is not in this
      organization; ask the user to create/select it in the UI first.
    - `organization_required` — the API key user has no selected organization.
    - `create_failed` — unexpected persistence or backend failure; retry once,
      then surface the error.
    """
    user = await authenticate_mcp_request()

    try:
        parsed_request = CreateToolRequest.model_validate(request)
    except PydanticValidationError as e:
        return _error_result("validation_error", str(e))

    try:
        tool = await create_tool_for_user(parsed_request, user, source="mcp")
    except ToolManagementError as e:
        return _error_result(e.error_code, e.message)
    except Exception as e:  # noqa: BLE001
        return _error_result("create_failed", str(e))

    return {
        "created": True,
        "tool_uuid": tool.tool_uuid,
        "name": tool.name,
        "category": tool.category,
        "status": tool.status,
        "definition": tool.definition,
    }


@traced_tool
async def get_tool(tool_uuid: str) -> dict[str, Any]:
    """Fetch full details and definition for an existing reusable tool.

    Use this before calling `update_tool` so you can inspect the current
    `definition` (URL, method, headers, body_template, parameters,
    preset_parameters, credential_uuid, folder, or MCP config/tool_folders)
    and preserve any fields you do not intend to change.
    """
    user = await authenticate_mcp_request()
    if not user.selected_organization_id:
        return {
            "found": False,
            "error_code": "organization_required",
            "error": "No organization selected for the user",
        }

    tool = await db_client.get_tool_by_uuid(
        tool_uuid,
        user.selected_organization_id,
        include_archived=True,
    )
    if not tool:
        return {
            "found": False,
            "error_code": "tool_not_found",
            "error": "Tool not found",
        }

    return {
        "found": True,
        "tool_uuid": tool.tool_uuid,
        "name": tool.name,
        "description": tool.description or "",
        "category": tool.category,
        "status": tool.status,
        "icon": tool.icon,
        "icon_color": tool.icon_color,
        "definition": tool.definition,
    }


@traced_tool
async def update_tool(tool_uuid: str, request: UpdateToolRequest) -> dict[str, Any]:
    """Update an existing reusable tool's metadata, full definition, or folder.

    Mirrors `PUT /api/v1/tools/{tool_uuid}` (`UpdateToolRequest`). Call
    `get_tool(tool_uuid)` first when modifying `definition` so existing
    parameters, headers, or URLs are preserved. Supports:
    - Top-level metadata: `name`, `description`, `icon`, `icon_color`, `status`
      (`active` or `archived`).
    - Full `definition` updates: HTTP API (`url`, `method`, `headers`,
      `body_template`, `parameters`, `preset_parameters`, `credential_uuid`,
      `timeout_ms`, `customMessage`), Transfer/End Call configs, Calculator/Wait,
      and MCP Server (`url`, `credential_uuid`, `tools_filter`, `tool_folders`,
      timeouts).
    - Folder organization: set `definition.folder` to organize any tool into a
      UI folder, or `definition.config.tool_folders` (`{"mcp_tool": "Folder"}`)
      to assign individual MCP server tools to folders.

    On success, returns `updated: true` and the updated tool record.
    On failure, returns `updated: false`, `error_code`, and `error`.
    """
    user = await authenticate_mcp_request()

    try:
        parsed_request = UpdateToolRequest.model_validate(request)
    except PydanticValidationError as e:
        return {"updated": False, "error_code": "validation_error", "error": str(e)}

    try:
        tool = await update_tool_for_user(tool_uuid, parsed_request, user)
    except ToolManagementError as e:
        return {"updated": False, "error_code": e.error_code, "error": e.message}
    except Exception as e:  # noqa: BLE001
        return {"updated": False, "error_code": "update_failed", "error": str(e)}

    return {
        "updated": True,
        "tool_uuid": tool.tool_uuid,
        "name": tool.name,
        "description": tool.description or "",
        "category": tool.category,
        "status": tool.status,
        "icon": tool.icon,
        "icon_color": tool.icon_color,
        "definition": tool.definition,
    }
