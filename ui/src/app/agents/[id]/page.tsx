"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { client } from "@/client/client.gen";
import { WorkflowRunResponseSchema } from "@/client/types.gen";
import { WorkflowRunsTable } from "@/components/workflow-runs";
import { useAuth } from "@/lib/auth";
import { buildAgentTitle, useDocumentTitle } from "@/lib/pageTitle";
import { PhoneCall } from "lucide-react";
import { ToolLogoBadge } from "@/components/workflow/conversation/toolVisuals";
import { PhoneCallDialog } from "@/app/workflow/[workflowId]/components/PhoneCallDialog";
import { CallVolumeChart, PeakHoursChart } from "@/components/analytics/BusinessCharts";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { fetchUsageByRuns, formatInrFromPaise, type UsageByRunsResult } from "@/lib/usageCost";
import { useOrganizationTimezone } from "@/hooks/useOrganizationTimezone";

interface SafeNode {
    id: string;
    type: string;
    label: string;
    tools?: Array<{ name?: string; icon?: string; icon_color?: string; category?: string }>;
}

interface SafeEdge {
    id: string;
    source: string;
    target: string;
    label: string;
}

interface CustomerAgentOverview {
    id: number;
    name: string;
    status: string;
    created_at: string | null;
    metrics: {
        total_calls: number;
        completed_calls: number;
        total_minutes: number;
        last_call_at: string | null;
    };
    capabilities: string[];
    nodes: SafeNode[];
    edges: SafeEdge[];
}

export default function CustomerAgentDetailPage() {
    const params = useParams();
    const router = useRouter();
    const { isAuthenticated } = useAuth();
    const organizationTimezone = useOrganizationTimezone();
    const agentId = Number(params.id);

    const [agent, setAgent] = useState<CustomerAgentOverview | null>(null);
    useDocumentTitle(buildAgentTitle({ agentId, name: agent?.name }));
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [isPhoneCallOpen, setIsPhoneCallOpen] = useState(false);
    const [overviewLoading, setOverviewLoading] = useState(true);
    const [overviewError, setOverviewError] = useState<string | null>(null);

    const [runs, setRuns] = useState<WorkflowRunResponseSchema[]>([]);
    const [usageCost, setUsageCost] = useState<UsageByRunsResult | null>(null);
    const { orgContext } = useOrgConfig();
    const [runsLoading, setRunsLoading] = useState(true);
    const [runsError, setRunsError] = useState<string | null>(null);
    const [currentPage, setCurrentPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [totalCount, setTotalCount] = useState(0);
    const [sortBy, setSortBy] = useState<string | null>(null);
    const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
    const [activeTab, setActiveTab] = useState<"all" | "completed" | "in_progress" | "telephony" | "web">("all");

    useEffect(() => {
        if (!isAuthenticated || !agentId) return;
        let cancelled = false;

        async function loadOverview() {
            try {
                setOverviewLoading(true);
                const res = await client.get<CustomerAgentOverview>({
                    url: `/api/v1/workflow/${agentId}/customer-overview`,
                });
                if (!cancelled && res.data) {
                    setAgent(res.data);
                }
            } catch (err: any) {
                if (!cancelled) {
                    setOverviewError(err?.message || "Failed to load agent overview");
                }
            } finally {
                if (!cancelled) setOverviewLoading(false);
            }
        }

        loadOverview();
        return () => {
            cancelled = true;
        };
    }, [isAuthenticated, agentId]);

    const fetchAgentRuns = useCallback(
        async (page: number, isBackground = false) => {
            if (!isAuthenticated || !agentId) return;
            try {
                if (!isBackground) setRunsLoading(true);
                const res = await client.get<{
                    runs: WorkflowRunResponseSchema[];
                    total_pages: number;
                    total_count: number;
                    page: number;
                }>({
                    url: `/api/v1/workflow/${agentId}/runs`,
                    query: {
                        page,
                        limit: 25,
                        ...(sortBy && { sort_by: sortBy === 'cost' ? 'duration' : sortBy }),
                        ...(sortBy && { sort_order: sortOrder }),
                    },
                });
                if (res.data) {
                    const payload = res.data as {
                        runs?: WorkflowRunResponseSchema[];
                        total_pages?: number;
                        total_count?: number;
                    };
                    setRuns(payload.runs || []);
                    setTotalPages(payload.total_pages || 1);
                    setTotalCount(payload.total_count || 0);
                }
            } catch (err: any) {
                setRunsError(err?.message || "Failed to load call history");
            } finally {
                if (!isBackground) setRunsLoading(false);
            }
        },
        [isAuthenticated, agentId, sortBy, sortOrder]
    );

    const handleSort = useCallback((field: string) => {
        setCurrentPage(1);
        if (sortBy === field) {
            if (sortOrder === 'desc') {
                setSortOrder('asc');
            } else {
                setSortBy(null);
                setSortOrder('desc');
            }
        } else {
            setSortBy(field);
            setSortOrder('desc');
        }
    }, [sortBy, sortOrder]);

    useEffect(() => {
        fetchAgentRuns(currentPage);
    }, [fetchAgentRuns, currentPage]);

    useEffect(() => {
        const orgId = orgContext?.organization_id;
        const runIds = runs.map((r) => r.id).filter((id) => Number.isFinite(id) && id > 0);
        if (!orgId || runIds.length === 0) {
            setUsageCost(null);
            return;
        }
        let cancelled = false;
        fetchUsageByRuns(orgId, runIds).then((res) => {
            if (!cancelled) setUsageCost(res);
        });
        return () => {
            cancelled = true;
        };
    }, [orgContext?.organization_id, runs]);

    // Order nodes cleanly in BFS order starting from startCall
    const orderedNodes = useMemo(() => {
        if (!agent?.nodes?.length) return [];
        const byId = new Map(agent.nodes.map((n) => [n.id, n]));
        const adj = new Map<string, SafeEdge[]>();
        for (const e of agent.edges || []) {
            if (!adj.has(e.source)) adj.set(e.source, []);
            adj.get(e.source)!.push(e);
        }
        const start = agent.nodes.find((n) => n.type === "startCall") || agent.nodes[0];
        const visited = new Set<string>();
        const queue: string[] = start ? [start.id] : [];
        const result: SafeNode[] = [];

        while (queue.length > 0) {
            const id = queue.shift()!;
            if (visited.has(id)) continue;
            visited.add(id);
            const node = byId.get(id);
            if (node) result.push(node);
            for (const edge of adj.get(id) || []) {
                if (!visited.has(edge.target)) queue.push(edge.target);
            }
        }
        for (const n of agent.nodes) {
            if (!visited.has(n.id)) result.push(n);
        }
        return result;
    }, [agent]);

    const edgesBySource = useMemo(() => {
        const map = new Map<string, Array<{ targetLabel: string; edgeLabel: string }>>();
        if (!agent) return map;
        const nodeMap = new Map(agent.nodes.map((n) => [n.id, n.label]));
        for (const e of agent.edges || []) {
            const targetLabel = nodeMap.get(e.target);
            if (!targetLabel) continue;
            if (!map.has(e.source)) map.set(e.source, []);
            map.get(e.source)!.push({
                targetLabel,
                edgeLabel: e.label || targetLabel,
            });
        }
        return map;
    }, [agent]);

    if (overviewLoading) {
        return (
            <div className="w-full px-4 sm:px-6 lg:px-10 py-8 space-y-6">
                <div className="h-12 w-64 rounded-lg bg-muted/50 animate-pulse" />
                <div className="h-24 rounded-lg border border-border bg-muted/30 animate-pulse" />
                <div className="h-56 rounded-lg border border-border bg-muted/30 animate-pulse" />
            </div>
        );
    }

    if (overviewError || !agent) {
        return (
            <div className="w-full px-4 sm:px-6 lg:px-10 py-8">
                <div className="rounded-lg border border-destructive/20 bg-destructive/10 p-4 text-xs font-medium text-destructive">
                    {overviewError || "Agent not found"}
                </div>
            </div>
        );
    }

    const isActive = agent.status === "active";

    return (
        <div className="w-full px-4 sm:px-6 lg:px-10 py-8 space-y-8 bg-background text-foreground">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-5">
                <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <button
                            type="button"
                            onClick={() => (typeof window !== "undefined" && window.history.length > 1 ? router.back() : router.push("/agents"))}
                            className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted transition-colors cursor-pointer"
                        >
                            ← Back
                        </button>
                        <Link href="/agents" className="hover:text-foreground transition-colors">
                            Voice Agents
                        </Link>
                        <span>/</span>
                        <span className="truncate text-foreground font-medium">{agent.name}</span>
                    </div>
                    <div className="flex items-center gap-3">
                        <h1 className="text-xl font-semibold tracking-tight text-foreground truncate">
                            {agent.name}
                        </h1>
                        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground shrink-0">
                            <span className={`h-1.5 w-1.5 rounded-full ${isActive ? "bg-emerald-500" : "bg-zinc-400"}`} />
                            {isActive ? "Active" : "Setup in progress"}
                        </span>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={() => setIsPhoneCallOpen(true)}
                    className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-orange-500 px-3.5 py-2 text-xs font-medium text-white hover:bg-orange-600 transition-colors cursor-pointer"
                >
                    <PhoneCall className="h-3.5 w-3.5" />
                    Make a Call
                </button>
            </div>

            {/* Unified Metrics Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border rounded-lg border border-border bg-card">
                <div className="p-4 space-y-1">
                    <span className="text-xs text-muted-foreground">Total calls</span>
                    <p className="text-xl font-semibold tabular-nums text-foreground">
                        {agent.metrics.total_calls.toLocaleString()}
                    </p>
                </div>
                <div className="p-4 space-y-1">
                    <span className="text-xs text-muted-foreground">Completed (recent)</span>
                    <p className="text-xl font-semibold tabular-nums text-foreground">
                        {agent.metrics.completed_calls.toLocaleString()}
                    </p>
                </div>
                <div className="p-4 space-y-1">
                    <span className="text-xs text-muted-foreground">Talk minutes</span>
                    <p className="text-xl font-semibold tabular-nums text-foreground">
                        {agent.metrics.total_minutes}m
                    </p>
                </div>
                <div className="p-4 space-y-1">
                    <span className="text-xs text-muted-foreground">Last call</span>
                    <p className="text-sm font-medium tabular-nums text-foreground truncate pt-1">
                        {agent.metrics.last_call_at
                            ? new Date(agent.metrics.last_call_at).toLocaleString(undefined, {
                                  timeZone: organizationTimezone || undefined,
                                  month: "short",
                                  day: "numeric",
                                  hour: "2-digit",
                                  minute: "2-digit",
                              })
                            : "—"}
                    </p>
                </div>
            </div>

            {/* Capabilities */}
            {agent.capabilities.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                    {agent.capabilities.map((cap) => (
                        <span
                            key={cap}
                            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground/90"
                        >
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                            {cap}
                        </span>
                    ))}
                </div>
            )}

            {/* Read-Only Graphical Conversation Flow (Modern SaaS Node Graph) */}
            <div className="space-y-3">
                <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold text-muted-foreground">
                        Conversation Architecture ({orderedNodes.length} {orderedNodes.length === 1 ? "stage" : "stages"})
                    </h2>
                    <div className="flex items-center gap-4 text-[11px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-emerald-500" />
                            Start
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-blue-500" />
                            Stage
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-zinc-400" />
                            End
                        </span>
                    </div>
                </div>

                {orderedNodes.length === 0 ? (
                    <div className="rounded-lg border border-border bg-card p-6 text-xs text-muted-foreground">
                        Conversation stages will appear here once published.
                    </div>
                ) : (() => {
                    // Clean multi-column SaaS flow: Start -> Middle Stages (max 2 per column) -> End / Post-Call
                    const startNodes = orderedNodes.filter((n) => n.type === "startCall");
                    const endNodes = orderedNodes.filter((n) => n.type === "endCall" || n.type === "webhook");
                    const midNodes = orderedNodes.filter((n) => n.type !== "startCall" && n.type !== "endCall" && n.type !== "webhook");
                    const midChunks: SafeNode[][] = [];
                    for (let i = 0; i < midNodes.length; i += 2) {
                        midChunks.push(midNodes.slice(i, i + 2));
                    }
                    const columns: SafeNode[][] = [startNodes, ...midChunks, endNodes].filter((c) => c.length > 0);

                    const COL_W = 240;
                    const COL_GAP = 72;
                    const ROW_H = 88;
                    const ROW_GAP = 20;
                    const PAD_X = 28;
                    const PAD_Y = 28;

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

                    return (
                        <div className="rounded-lg border border-border bg-card overflow-x-auto bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:18px_18px]">
                            <div className="relative" style={{ width: svgW, height: svgH, minWidth: "100%" }}>
                                {/* SVG Bezier Connectors */}
                                <svg
                                    width={svgW}
                                    height={svgH}
                                    className="absolute inset-0 pointer-events-none"
                                >
                                    <defs>
                                        <marker
                                            id="flow-arrow"
                                            viewBox="0 0 10 10"
                                            refX="8"
                                            refY="5"
                                            markerWidth="5"
                                            markerHeight="5"
                                            orient="auto-start-reverse"
                                        >
                                            <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="var(--muted-foreground)" opacity="0.55" />
                                        </marker>
                                    </defs>
                                    {(agent.edges || []).map((edge, idx) => {
                                        const from = posMap.get(edge.source);
                                        const to = posMap.get(edge.target);
                                        if (!from || !to) return null;
                                        const x1 = from.x + COL_W;
                                        const y1 = from.y + ROW_H / 2;
                                        const x2 = to.x;
                                        const y2 = to.y + ROW_H / 2;
                                        const dx = Math.max(36, Math.abs(x2 - x1) * 0.5);
                                        const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                                        const isHighlighted = hoveredNodeId === edge.source || hoveredNodeId === edge.target;
                                        const opacity = hoveredNodeId ? (isHighlighted ? 0.9 : 0.08) : 0.28;
                                        return (
                                            <path
                                                key={`${edge.id || `${edge.source}-${edge.target}`}-${idx}`}
                                                d={d}
                                                fill="none"
                                                stroke={isHighlighted ? "#f97316" : "var(--border)"}
                                                strokeWidth={isHighlighted ? "2" : "1.5"}
                                                opacity={opacity}
                                                className="transition-all duration-150"
                                                markerEnd="url(#flow-arrow)"
                                            />
                                        );
                                    })}
                                </svg>

                                {/* Positioned SaaS Node Cards */}
                                {orderedNodes.map((node) => {
                                    const pos = posMap.get(node.id);
                                    if (!pos) return null;
                                    const isStart = node.type === "startCall";
                                    const isEnd = node.type === "endCall";
                                    const outgoing = edgesBySource.get(node.id) || [];
                                    const isDimmed =
                                        hoveredNodeId !== null &&
                                        hoveredNodeId !== node.id &&
                                        !(agent.edges || []).some(
                                            (e) =>
                                                (e.source === hoveredNodeId && e.target === node.id) ||
                                                (e.target === hoveredNodeId && e.source === node.id)
                                        );
                                    return (
                                        <div
                                            key={node.id}
                                            onMouseEnter={() => setHoveredNodeId(node.id)}
                                            onMouseLeave={() => setHoveredNodeId(null)}
                                            style={{
                                                left: pos.x,
                                                top: pos.y,
                                                width: COL_W,
                                                height: ROW_H,
                                            }}
                                            className={`absolute rounded-lg border bg-background/95 backdrop-blur-xs p-3.5 shadow-2xs flex flex-col justify-between transition-all duration-150 ${
                                                hoveredNodeId === node.id
                                                    ? "border-orange-500/60 ring-1 ring-orange-500/20"
                                                    : "border-border"
                                            } ${isDimmed ? "opacity-45" : "opacity-100"}`}
                                        >
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                                                    <span
                                                        className={`h-2 w-2 rounded-full ${
                                                            isStart
                                                                ? "bg-emerald-500"
                                                                : isEnd
                                                                ? "bg-zinc-400"
                                                                : "bg-blue-500"
                                                        }`}
                                                    />
                                                    {isStart ? "Start" : isEnd ? "End" : "Stage"}
                                                </span>
                                                {node.tools && node.tools.length > 0 && (
                                                    <div className="flex items-center gap-1">
                                                        {node.tools.slice(0, 4).map((tool, tIdx) => (
                                                            <ToolLogoBadge
                                                                key={`${node.id}-tool-${tIdx}`}
                                                                name={tool.name}
                                                                icon={tool.icon}
                                                                iconColor={tool.icon_color}
                                                                category={tool.category}
                                                                size="xs"
                                                            />
                                                        ))}
                                                        {node.tools.length > 4 && (
                                                            <span className="rounded bg-muted px-1 py-0.5 text-[9px] font-medium text-muted-foreground">
                                                                +{node.tools.length - 4}
                                                            </span>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                            <p className="text-[13px] font-semibold text-foreground truncate" title={node.label}>
                                                {node.label}
                                            </p>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    );
                })()}
            </div>

            {/* Agent Analytics (derived from recent calls) */}
            {runs.length > 0 && (
                <div className="space-y-3">
                    {usageCost && (
                        <div className="rounded-lg border border-border bg-card px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                            <span className="text-muted-foreground">
                                Recent {runs.length} calls billed spend
                            </span>
                            <div className="flex items-center gap-4 tabular-nums">
                                <span className="font-semibold text-foreground">
                                    Total: {formatInrFromPaise(usageCost.total_spend_paise)}
                                </span>
                                {usageCost.charged_runs_count > 0 && (
                                    <span className="text-muted-foreground">
                                        Avg: {formatInrFromPaise(usageCost.avg_cost_paise_per_run)}/call
                                    </span>
                                )}
                            </div>
                        </div>
                    )}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                        <CallVolumeChart runs={runs as any} perRunPaise={usageCost?.per_run_paise ?? null} />
                        <PeakHoursChart runs={runs as any} />
                    </div>
                </div>
            )}

            {/* Call History for This Agent */}
            <WorkflowRunsTable
                workflowId={agentId}
                runs={runs}
                loading={runsLoading}
                error={runsError}
                currentPage={currentPage}
                totalPages={totalPages}
                totalCount={totalCount}
                onPageChange={setCurrentPage}
                onReload={() => fetchAgentRuns(currentPage)}
                availableAttributes={[]}
                activeFilters={[]}
                onFiltersChange={() => {}}
                onApplyFilters={() => {}}
                onClearFilters={() => {}}
                isExecutingFilters={false}
                hasAppliedFilters={false}
                showFilters={false}
                isAdmin={false}
                sortBy={sortBy}
                sortOrder={sortOrder}
                onSort={handleSort}
                title="Agent Call History"
                subtitle={`Calls handled by ${agent.name}`}
            />

            <PhoneCallDialog
                open={isPhoneCallOpen}
                onOpenChange={setIsPhoneCallOpen}
                workflowId={Number(agentId)}
                user={{ id: "" }}
            />
        </div>
    );
}
