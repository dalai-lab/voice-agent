"use client";

import React, { useMemo, useState } from "react";
import { GitBranch } from "lucide-react";
import { ToolLogoBadge } from "./toolVisuals";

export interface FlowNodeTool {
    name?: string;
    label?: string;
    icon?: string;
    icon_color?: string;
    category?: string;
}

export interface FlowNode {
    id: string;
    type: string;
    label?: string;
    name?: string;
    prompt_preview?: string;
    tools?: FlowNodeTool[];
}

export interface FlowEdge {
    id: string;
    source: string;
    target: string;
    label?: string;
}

interface CallFlowSyncCardProps {
    nodes: FlowNode[];
    edges: FlowEdge[];
    activeNodeId?: string | null;
    activeNodeName?: string | null;
    visitedNodeIds?: Set<string>;
    visitedNodeNames?: Set<string>;
    nodeStartTimes?: Map<string, number>;
    calledToolNames?: Set<string>;
    onSeekToNode?: (seconds: number) => void;
}

export function CallFlowSyncCard({
    nodes,
    edges,
    activeNodeId,
    activeNodeName,
    visitedNodeIds,
    visitedNodeNames,
    nodeStartTimes,
    calledToolNames,
    onSeekToNode,
}: CallFlowSyncCardProps) {
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

    const orderedNodes = useMemo(() => {
        if (!nodes.length) return [];
        const adj = new Map<string, string[]>();
        for (const e of edges) {
            if (!adj.has(e.source)) adj.set(e.source, []);
            adj.get(e.source)!.push(e.target);
        }
        const start = nodes.find((n) => n.type === "startCall") ?? nodes[0];
        const visited = new Set<string>();
        const ordered: FlowNode[] = [];
        const queue = [start.id];
        const byId = new Map(nodes.map((n) => [n.id, n]));
        while (queue.length > 0) {
            const id = queue.shift()!;
            if (visited.has(id)) continue;
            visited.add(id);
            const node = byId.get(id);
            if (node) ordered.push(node);
            for (const next of adj.get(id) ?? []) {
                if (!visited.has(next)) queue.push(next);
            }
        }
        for (const n of nodes) {
            if (!visited.has(n.id)) ordered.push(n);
        }
        return ordered;
    }, [nodes, edges]);

    if (orderedNodes.length === 0) return null;

    const startNodes = orderedNodes.filter((n) => n.type === "startCall");
    const endNodes = orderedNodes.filter((n) => n.type === "endCall" || n.type === "webhook");
    const midNodes = orderedNodes.filter(
        (n) => n.type !== "startCall" && n.type !== "endCall" && n.type !== "webhook"
    );
    const midChunks: FlowNode[][] = [];
    for (let i = 0; i < midNodes.length; i += 2) {
        midChunks.push(midNodes.slice(i, i + 2));
    }
    const columns: FlowNode[][] = [startNodes, ...midChunks, endNodes].filter((c) => c.length > 0);

    const COL_W = 200;
    const COL_GAP = 56;
    const ROW_H = 74;
    const ROW_GAP = 16;
    const PAD_X = 20;
    const PAD_Y = 20;

    const maxRows = Math.max(1, ...columns.map((c) => c.length));
    const svgW = PAD_X * 2 + columns.length * COL_W + Math.max(0, columns.length - 1) * COL_GAP;
    const svgH = PAD_Y * 2 + maxRows * ROW_H + Math.max(0, maxRows - 1) * ROW_GAP;

    const posMap = new Map<string, { x: number; y: number }>();
    columns.forEach((col, cIdx) => {
        const colHeight = col.length * ROW_H + Math.max(0, col.length - 1) * ROW_GAP;
        const offsetY = (svgH - colHeight) / 2;
        col.forEach((node, rIdx) => {
            posMap.set(node.id, {
                x: PAD_X + cIdx * (COL_W + COL_GAP),
                y: offsetY + rIdx * (ROW_H + ROW_GAP),
            });
        });
    });

    const getNodeTitle = (node: FlowNode) => node.label || node.name || node.type || "Stage";

    const isNodeActive = (node: FlowNode) => {
        if (activeNodeId && node.id === activeNodeId) return true;
        const title = node.label || node.name;
        if (activeNodeName && title && title.toLowerCase() === activeNodeName.toLowerCase()) return true;
        return false;
    };

    const isNodeVisited = (node: FlowNode) => {
        if (visitedNodeIds?.has(node.id)) return true;
        const title = node.label || node.name;
        if (title && visitedNodeNames?.has(title.toLowerCase())) return true;
        return false;
    };

    const getNodeSeekTime = (node: FlowNode) => {
        if (!nodeStartTimes) return undefined;
        const title = node.label || node.name;
        return nodeStartTimes.get(node.id) ?? (title ? nodeStartTimes.get(title.toLowerCase()) : undefined);
    };

    return (
        <div className="rounded-lg border border-border bg-card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-border">
                <div className="flex items-center gap-2">
                    <GitBranch className="h-3.5 w-3.5 text-orange-500" />
                    <h2 className="text-sm font-medium text-foreground">Conversation Flow</h2>
                    {activeNodeName && (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-orange-500/10 border border-orange-500/30 px-2 py-0.5 text-[11px] font-medium text-orange-500">
                            <span className="h-1.5 w-1.5 rounded-full bg-orange-500 animate-pulse" />
                            {activeNodeName}
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full bg-orange-500" />
                        Active
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full bg-emerald-500" />
                        Visited
                    </span>
                </div>
            </div>

            <div className="overflow-x-auto bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:18px_18px]">
                <div className="relative" style={{ width: svgW, height: svgH, minWidth: "100%" }}>
                    <svg width={svgW} height={svgH} className="absolute inset-0 pointer-events-none">
                        <defs>
                            <marker
                                id="run-flow-arrow"
                                viewBox="0 0 10 10"
                                refX="8"
                                refY="5"
                                markerWidth="5"
                                markerHeight="5"
                                orient="auto-start-reverse"
                            >
                                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="var(--muted-foreground)" opacity="0.55" />
                            </marker>
                            <marker
                                id="run-flow-arrow-visited"
                                viewBox="0 0 10 10"
                                refX="8"
                                refY="5"
                                markerWidth="5"
                                markerHeight="5"
                                orient="auto-start-reverse"
                            >
                                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#10b981" opacity="0.9" />
                            </marker>
                            <marker
                                id="run-flow-arrow-active"
                                viewBox="0 0 10 10"
                                refX="8"
                                refY="5"
                                markerWidth="5"
                                markerHeight="5"
                                orient="auto-start-reverse"
                            >
                                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#f97316" />
                            </marker>
                        </defs>
                        {Array.from(
                            new Map(edges.map((e) => [`${e.source}->${e.target}`, e])).values()
                        ).map((edge, idx) => {
                            const from = posMap.get(edge.source);
                            const to = posMap.get(edge.target);
                            if (!from || !to) return null;
                            const x1 = from.x + COL_W;
                            const y1 = from.y + ROW_H / 2;
                            const x2 = to.x;
                            const y2 = to.y + ROW_H / 2;
                            const spansMultipleCols = Math.abs(x2 - x1) > COL_W + COL_GAP;
                            const dx = Math.max(28, Math.abs(x2 - x1) * 0.5);
                            const d = spansMultipleCols
                                ? `M ${x1} ${y1} C ${x1 + dx} ${y1 - 52}, ${x2 - dx} ${y2 - 52}, ${x2} ${y2}`
                                : `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                            const sourceNode = orderedNodes.find((n) => n.id === edge.source);
                            const targetNode = orderedNodes.find((n) => n.id === edge.target);
                            const isVisitedEdge =
                                Boolean(sourceNode && isNodeVisited(sourceNode)) &&
                                Boolean(targetNode && isNodeVisited(targetNode));
                            const isActiveEdge =
                                hoveredNodeId === edge.source ||
                                hoveredNodeId === edge.target ||
                                (targetNode ? isNodeActive(targetNode) : false);

                            const stroke = isActiveEdge
                                ? "#f97316"
                                : isVisitedEdge
                                  ? "#10b981"
                                  : "var(--border)";
                            const marker = isActiveEdge
                                ? "url(#run-flow-arrow-active)"
                                : isVisitedEdge
                                  ? "url(#run-flow-arrow-visited)"
                                  : "url(#run-flow-arrow)";

                            return (
                                <path
                                    key={`${edge.id || `${edge.source}-${edge.target}`}-${idx}`}
                                    d={d}
                                    fill="none"
                                    stroke={stroke}
                                    strokeWidth={isActiveEdge ? "2.25" : isVisitedEdge ? "2" : "1.5"}
                                    strokeDasharray={!isActiveEdge && !isVisitedEdge ? "4 4" : undefined}
                                    opacity={isActiveEdge ? 1 : isVisitedEdge ? 0.85 : 0.4}
                                    className="transition-all duration-200"
                                    markerEnd={marker}
                                />
                            );
                        })}
                    </svg>

                    {orderedNodes.map((node) => {
                        const pos = posMap.get(node.id);
                        if (!pos) return null;
                        const active = isNodeActive(node);
                        const visited = isNodeVisited(node);
                        const seekTime = getNodeSeekTime(node);
                        const clickable = Boolean(onSeekToNode && seekTime !== undefined);

                        const dotColor = active
                            ? "bg-orange-500 animate-pulse"
                            : visited
                              ? "bg-emerald-500"
                              : "bg-zinc-400/60";

                        return (
                            <div
                                key={node.id}
                                onMouseEnter={() => setHoveredNodeId(node.id)}
                                onMouseLeave={() => setHoveredNodeId(null)}
                                onClick={() => {
                                    if (clickable && seekTime !== undefined) {
                                        onSeekToNode?.(seekTime);
                                    }
                                }}
                                style={{ left: pos.x, top: pos.y, width: COL_W, height: ROW_H }}
                                title={clickable ? "Click to jump audio to this stage" : getNodeTitle(node)}
                                className={`absolute z-10 rounded-lg border px-3 py-2.5 flex flex-col justify-center gap-1 transition-all duration-200 ${
                                    clickable ? "cursor-pointer" : ""
                                } ${
                                    active
                                        ? "border-orange-500 bg-orange-50 dark:bg-zinc-900 ring-2 ring-orange-500/30 shadow-sm"
                                        : visited
                                          ? "border-emerald-500/40 bg-card hover:border-orange-500/40"
                                          : "border-border bg-card text-muted-foreground hover:border-border/80"
                                }`}
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <span className={`h-2 w-2 rounded-full shrink-0 ${dotColor}`} />
                                    <span className="text-xs font-medium text-foreground truncate">
                                        {getNodeTitle(node)}
                                    </span>
                                </div>
                                {node.prompt_preview && (
                                    <p className="text-[10px] text-muted-foreground truncate">
                                        {node.prompt_preview}
                                    </p>
                                )}
                                {node.tools && node.tools.length > 0 && (
                                    <div className="flex items-center gap-1 pt-0.5">
                                        {node.tools.slice(0, 4).map((tool, tIdx) => {
                                            const rawName = tool.name || tool.label || "";
                                            const isCalled = Boolean(
                                                calledToolNames &&
                                                (calledToolNames.has(rawName) || calledToolNames.has(rawName.toLowerCase()))
                                            );
                                            const label = tool.label || tool.name || "Tool";
                                            return (
                                                <span
                                                    key={`${node.id}-tool-${tIdx}`}
                                                    title={`${label} · ${isCalled ? "Called" : "Available"}`}
                                                    className={`relative inline-flex ${isCalled ? "ring-1 ring-emerald-500/60 rounded" : "opacity-75"}`}
                                                >
                                                    <ToolLogoBadge
                                                        name={label}
                                                        icon={tool.icon}
                                                        iconColor={tool.icon_color}
                                                        category={tool.category}
                                                        size="xs"
                                                    />
                                                </span>
                                            );
                                        })}
                                        {node.tools.length > 4 && (
                                            <span className="rounded bg-muted px-1 py-0.5 text-[9px] font-medium text-muted-foreground">
                                                +{node.tools.length - 4}
                                            </span>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}
