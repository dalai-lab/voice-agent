"use client";

import { ExternalLink, Folder, RefreshCw, Search } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { getToolFolder, renderToolIcon } from "@/app/tools/config";
import { useWorkflowOptional } from "@/app/workflow/[workflowId]/contexts/WorkflowContext";
import type { ToolResponse } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TOOLS_INTRODUCTION_DOC_URL } from "@/constants/documentation";

import { type McpDiscoveredTool, refreshMcpTools } from "./mcpRefresh";

interface ToolSelectorProps {
    value: string[];
    onChange: (uuids: string[]) => void;
    tools: ToolResponse[];
    disabled?: boolean;
    label?: string;
    description?: string;
    showLabel?: boolean;
    mcpToolFilters?: Record<string, string[]>;
    onMcpToolFiltersChange?: (next: Record<string, string[]>) => void;
}

function isMcp(tool: ToolResponse): boolean {
    return tool.category === "mcp";
}

function discoveredOf(tool: ToolResponse): McpDiscoveredTool[] {
    const def = (tool.definition ?? {}) as {
        config?: { discovered_tools?: McpDiscoveredTool[] };
    };
    return def.config?.discovered_tools ?? [];
}

function withDiscoveredTools(
    tool: ToolResponse,
    discoveredTools: McpDiscoveredTool[],
): ToolResponse {
    const definition =
        tool.definition && typeof tool.definition === "object"
            ? tool.definition
            : {};
    const config =
        "config" in definition &&
        definition.config &&
        typeof definition.config === "object"
            ? definition.config
            : {};

    return {
        ...tool,
        definition: {
            ...definition,
            config: {
                ...config,
                discovered_tools: discoveredTools,
            },
        },
    };
}

export function ToolSelector({
    value,
    onChange,
    tools,
    disabled = false,
    label = "Tools",
    description = "Select tools that the agent can use during the conversation.",
    showLabel = true,
    mcpToolFilters = {},
    onMcpToolFiltersChange = () => {},
}: ToolSelectorProps) {
    const workflow = useWorkflowOptional();
    const activeTools = tools.filter((t) => t.status === "active");
    const httpTools = activeTools.filter((t) => !isMcp(t));
    const mcpTools = activeTools.filter(isMcp);

    const [refreshing, setRefreshing] = useState<Record<string, boolean>>({});
    const [refreshError, setRefreshError] = useState<Record<string, string>>({});
    const [searchQuery, setSearchQuery] = useState("");
    const [selectedFolder, setSelectedFolder] = useState<string>("__all__");

    const folders = useMemo(() => {
        const set = new Set<string>();
        for (const t of activeTools) {
            const f = getToolFolder(t.definition);
            if (f) set.add(f);
        }
        return Array.from(set).sort((a, b) => a.localeCompare(b));
    }, [activeTools]);

    const matchesToolFilter = (tool: ToolResponse) => {
        const folder = getToolFolder(tool.definition);
        if (selectedFolder === "__uncategorized__" && folder) return false;
        if (
            selectedFolder !== "__all__" &&
            selectedFolder !== "__uncategorized__" &&
            folder !== selectedFolder
        ) {
            return false;
        }
        const q = searchQuery.trim().toLowerCase();
        if (!q) return true;
        return (
            tool.name.toLowerCase().includes(q) ||
            Boolean(tool.description?.toLowerCase().includes(q)) ||
            Boolean(folder?.toLowerCase().includes(q))
        );
    };

    const filteredHttpTools = useMemo(
        () => httpTools.filter(matchesToolFilter),
        [httpTools, searchQuery, selectedFolder]
    );
    const filteredMcpTools = useMemo(
        () => mcpTools.filter(matchesToolFilter),
        [mcpTools, searchQuery, selectedFolder]
    );

    const httpHandleToggle = (toolUuid: string, checked: boolean) => {
        if (checked) onChange([...value, toolUuid]);
        else onChange(value.filter((id) => id !== toolUuid));
    };

    const mcpFnToggle = (toolUuid: string, fnName: string, checked: boolean) => {
        const current = mcpToolFilters[toolUuid] ?? [];
        const nextFns = checked
            ? Array.from(new Set([...current, fnName]))
            : current.filter((n) => n !== fnName);

        const nextFilters = { ...mcpToolFilters };
        if (nextFns.length > 0) nextFilters[toolUuid] = nextFns;
        else delete nextFilters[toolUuid];
        onMcpToolFiltersChange(nextFilters);

        const hasUuid = value.includes(toolUuid);
        if (nextFns.length > 0 && !hasUuid) onChange([...value, toolUuid]);
        else if (nextFns.length === 0 && hasUuid)
            onChange(value.filter((id) => id !== toolUuid));
    };

    const doRefresh = async (toolUuid: string) => {
        setRefreshing((r) => ({ ...r, [toolUuid]: true }));
        setRefreshError((e) => {
            const n = { ...e };
            delete n[toolUuid];
            return n;
        });
        const res = await refreshMcpTools(toolUuid);
        setRefreshing((r) => ({ ...r, [toolUuid]: false }));
        if (res.error && res.discovered_tools.length === 0) {
            setRefreshError((e) => ({ ...e, [toolUuid]: res.error as string }));
            return;
        }
        workflow?.updateTool?.(toolUuid, (tool) =>
            withDiscoveredTools(tool, res.discovered_tools),
        );
    };

    const selectedCount =
        httpTools.filter((t) => value.includes(t.tool_uuid)).length +
        mcpTools.reduce(
            (acc, t) => acc + (mcpToolFilters[t.tool_uuid]?.length ?? 0),
            0,
        );

    return (
        <div className="grid gap-2">
            {showLabel && (
                <>
                    <Label>{label}</Label>
                    {description && (
                        <Label className="text-xs text-muted-foreground">
                            {description}{" "}
                            <a
                                href={TOOLS_INTRODUCTION_DOC_URL}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="underline"
                            >
                                Learn more
                            </a>
                        </Label>
                    )}
                </>
            )}

            {activeTools.length === 0 ? (
                <div className="p-4 border rounded-md text-center">
                    <p className="text-sm text-muted-foreground mb-2">
                        No tools available.
                    </p>
                    <Button variant="outline" size="sm" asChild>
                        <Link href="/tools" target="_blank">
                            <ExternalLink className="h-4 w-4 mr-2" />
                            Create a Tool
                        </Link>
                    </Button>
                </div>
            ) : (
                <div className="space-y-2.5">
                    <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                        <Input
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search tools or folders..."
                            className="h-8 pl-8 text-xs bg-background"
                        />
                    </div>

                    {folders.length > 0 && (
                        <div className="flex items-center gap-1.5 flex-wrap">
                            <button
                                type="button"
                                onClick={() => setSelectedFolder("__all__")}
                                className={`px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                                    selectedFolder === "__all__"
                                        ? "border-orange-500 bg-orange-500/10 text-orange-500"
                                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                                }`}
                            >
                                All
                            </button>
                            {folders.map((f) => (
                                <button
                                    key={f}
                                    type="button"
                                    onClick={() => setSelectedFolder(f)}
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                                        selectedFolder === f
                                            ? "border-orange-500 bg-orange-500/10 text-orange-500"
                                            : "border-border bg-background text-muted-foreground hover:text-foreground"
                                    }`}
                                >
                                    <Folder className="h-2.5 w-2.5" />
                                    {f}
                                </button>
                            ))}
                            <button
                                type="button"
                                onClick={() => setSelectedFolder("__uncategorized__")}
                                className={`px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                                    selectedFolder === "__uncategorized__"
                                        ? "border-orange-500 bg-orange-500/10 text-orange-500"
                                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                                }`}
                            >
                                Uncategorized
                            </button>
                        </div>
                    )}

                <Tabs defaultValue="http">
                    <TabsList>
                        <TabsTrigger value="http">
                            HTTP &amp; Tools ({filteredHttpTools.length})
                        </TabsTrigger>
                        <TabsTrigger value="mcp">
                            MCP ({filteredMcpTools.length})
                        </TabsTrigger>
                    </TabsList>

                    <TabsContent value="http">
                        <div className="border rounded-md divide-y max-h-72 overflow-y-auto">
                            {filteredHttpTools.length === 0 && (
                                <div className="p-3 text-xs text-muted-foreground text-center">
                                    No matching HTTP/native tools.
                                </div>
                            )}
                            {filteredHttpTools.map((tool) => {
                                const isSelected = value.includes(tool.tool_uuid);
                                const folder = getToolFolder(tool.definition);
                                return (
                                    <label
                                        key={tool.tool_uuid}
                                        className={`flex items-center gap-3 p-2.5 cursor-pointer hover:bg-muted/50 ${
                                            disabled ? "opacity-50 cursor-not-allowed" : ""
                                        }`}
                                    >
                                        <Checkbox
                                            checked={isSelected}
                                            disabled={disabled}
                                            onCheckedChange={(c) =>
                                                httpHandleToggle(tool.tool_uuid, c === true)
                                            }
                                        />
                                        <div
                                            className="w-6 h-6 rounded flex items-center justify-center shrink-0"
                                            style={{
                                                backgroundColor: `${tool.icon_color || "#3B82F6"}18`,
                                                color: tool.icon_color || "#3B82F6",
                                            }}
                                        >
                                            {renderToolIcon(tool.icon || tool.category, "h-3.5 w-3.5")}
                                        </div>
                                        <div className="flex flex-col min-w-0 flex-1">
                                            <div className="flex items-center gap-1.5 min-w-0">
                                                <span className="text-xs font-medium truncate">
                                                    {tool.name}
                                                </span>
                                                {folder && (
                                                    <span className="rounded bg-muted px-1.5 py-0.5 text-[9px] font-medium text-muted-foreground shrink-0">
                                                        {folder}
                                                    </span>
                                                )}
                                            </div>
                                            {tool.description && (
                                                <span className="text-[11px] text-muted-foreground line-clamp-1">
                                                    {tool.description}
                                                </span>
                                            )}
                                        </div>
                                    </label>
                                );
                            })}
                        </div>
                    </TabsContent>

                    <TabsContent value="mcp">
                        <div className="border rounded-md divide-y max-h-72 overflow-y-auto">
                            {filteredMcpTools.length === 0 && (
                                <div className="p-3 text-xs text-muted-foreground text-center">
                                    No matching MCP tools.
                                </div>
                            )}
                            {filteredMcpTools.map((tool) => {
                                const fns = discoveredOf(tool);
                                const selected = mcpToolFilters[tool.tool_uuid] ?? [];
                                const busy = !!refreshing[tool.tool_uuid];
                                const err = refreshError[tool.tool_uuid];
                                return (
                                    <details key={tool.tool_uuid} className="p-3">
                                        <summary className="flex items-center gap-3 cursor-pointer list-none">
                                            <div
                                                className="w-6 h-6 rounded flex items-center justify-center shrink-0"
                                                style={{
                                                    backgroundColor: tool.icon_color || "#8B5CF6",
                                                }}
                                            >
                                                {renderToolIcon(tool.category, "h-3 w-3 text-white")}
                                            </div>
                                            <div className="flex flex-col min-w-0 flex-1">
                                                <span className="text-sm font-medium truncate">
                                                    {tool.name}
                                                </span>
                                                {tool.description && (
                                                    <span className="text-xs text-muted-foreground break-words">
                                                        {tool.description}
                                                    </span>
                                                )}
                                            </div>
                                            <span className="text-xs text-muted-foreground shrink-0">
                                                {selected.length}/{fns.length} tools
                                            </span>
                                        </summary>

                                        <div className="mt-3 pl-9 grid gap-2">
                                            <div>
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    disabled={busy}
                                                    onClick={() => doRefresh(tool.tool_uuid)}
                                                >
                                                    <RefreshCw
                                                        className={`h-3 w-3 mr-2 ${busy ? "animate-spin" : ""}`}
                                                    />
                                                    Refresh tools
                                                </Button>
                                            </div>
                                            {err && (
                                                <p className="text-xs text-destructive">{err}</p>
                                            )}
                                            {fns.length === 0 && !err && (
                                                <p className="text-xs text-muted-foreground">
                                                    No tools discovered - Refresh.
                                                </p>
                                            )}
                                            {fns.map((fn) => {
                                                const checked = selected.includes(fn.name);
                                                return (
                                                    <label
                                                        key={fn.name}
                                                        className="flex items-start gap-3 cursor-pointer"
                                                    >
                                                        <Checkbox
                                                            checked={checked}
                                                            disabled={disabled}
                                                            onCheckedChange={(c) =>
                                                                mcpFnToggle(tool.tool_uuid, fn.name, c === true)
                                                            }
                                                        />
                                                        <div className="flex flex-col min-w-0 flex-1">
                                                            <span className="text-sm font-medium">
                                                                {fn.name}
                                                            </span>
                                                            {fn.description && (
                                                                <span className="text-xs text-muted-foreground break-words">
                                                                    {fn.description}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </label>
                                                );
                                            })}
                                            {selected
                                                .filter((n) => !fns.some((f) => f.name === n))
                                                .map((n) => (
                                                    <label
                                                        key={`stale-${n}`}
                                                        className="flex items-start gap-3 cursor-pointer opacity-60"
                                                    >
                                                        <Checkbox
                                                            checked
                                                            disabled={disabled}
                                                            onCheckedChange={() =>
                                                                mcpFnToggle(tool.tool_uuid, n, false)
                                                            }
                                                        />
                                                        <span className="text-sm line-through">
                                                            {n} (unavailable)
                                                        </span>
                                                    </label>
                                                ))}
                                        </div>
                                    </details>
                                );
                            })}
                        </div>
                    </TabsContent>

                    <div className="mt-2 p-2 bg-muted/30 rounded-md">
                        <Link
                            href="/tools"
                            target="_blank"
                            className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
                        >
                            <ExternalLink className="h-4 w-4" />
                            Manage Tools
                        </Link>
                    </div>
                </Tabs>
                </div>
            )}

            {selectedCount > 0 && (
                <p className="text-xs text-muted-foreground">
                    {selectedCount} tool{selectedCount !== 1 ? "s" : ""} selected
                </p>
            )}
        </div>
    );
}
