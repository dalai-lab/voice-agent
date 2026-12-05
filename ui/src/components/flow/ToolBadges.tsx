"use client";

import { useCallback, useEffect, useState } from "react";

import { useWorkflow } from "@/app/workflow/[workflowId]/contexts/WorkflowContext";
import type { ToolResponse } from "@/client/types.gen";
import { Badge } from "@/components/ui/badge";

interface ToolBadgesProps {
    toolUuids: string[];
    onStaleUuidsDetected?: (staleUuids: string[]) => void;
    mcpToolFilters?: Record<string, string[]>;
}

export function ToolBadges({ toolUuids, onStaleUuidsDetected, mcpToolFilters }: ToolBadgesProps) {
    const { tools } = useWorkflow();
    const [selectedTools, setSelectedTools] = useState<ToolResponse[]>([]);

    const processTools = useCallback((toolsData: ToolResponse[]) => {
        const filtered = toolsData.filter(tool => toolUuids.includes(tool.tool_uuid));
        setSelectedTools(filtered);

        // Detect stale UUIDs - this only runs when we have loaded data (not undefined)
        if (onStaleUuidsDetected) {
            const validUuids = new Set(toolsData.map(tool => tool.tool_uuid));
            const staleUuids = toolUuids.filter(uuid => !validUuids.has(uuid));
            if (staleUuids.length > 0) {
                onStaleUuidsDetected(staleUuids);
            }
        }
    }, [toolUuids, onStaleUuidsDetected]);

    useEffect(() => {
        if (toolUuids.length > 0 && tools !== undefined) {
            processTools(tools);
        } else if (toolUuids.length === 0) {
            setSelectedTools([]);
        }
    }, [toolUuids, tools, processTools]);

    // Show loading while data hasn't loaded yet
    if (tools === undefined && toolUuids.length > 0) {
        return (
            <div className="flex flex-wrap gap-1">
                <Badge variant="outline" className="text-xs">
                    Loading...
                </Badge>
            </div>
        );
    }

    const badges: Array<{ key: string; label: string; isMcpFn?: boolean }> = [];
    for (const tool of selectedTools) {
        const isMcp = tool.category === "mcp";
        const enabledFns = isMcp ? (mcpToolFilters?.[tool.tool_uuid] ?? []) : [];
        if (isMcp && enabledFns.length > 0) {
            for (const fn of enabledFns) {
                badges.push({ key: `${tool.tool_uuid}-${fn}`, label: fn, isMcpFn: true });
            }
        } else {
            badges.push({ key: tool.tool_uuid, label: tool.name });
        }
    }

    const MAX_VISIBLE = 2;
    const visibleBadges = badges.slice(0, MAX_VISIBLE);
    const hiddenCount = badges.length - visibleBadges.length;

    return (
        <div className="flex flex-wrap items-center gap-1">
            {visibleBadges.map((b) => (
                <Badge
                    key={b.key}
                    variant="outline"
                    className="text-[10px] font-medium px-1.5 py-0 h-5 flex items-center gap-1 max-w-[140px] truncate"
                >
                    {b.isMcpFn && (
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />
                    )}
                    <span className="truncate">{b.label}</span>
                </Badge>
            ))}
            {hiddenCount > 0 && (
                <Badge
                    variant="secondary"
                    className="text-[10px] font-medium px-1.5 py-0 h-5 text-muted-foreground"
                >
                    +{hiddenCount} more
                </Badge>
            )}
        </div>
    );
}
