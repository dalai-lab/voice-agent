"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { getCampaignRunsApiV1CampaignCampaignIdRunsGet } from "@/client/sdk.gen";
import type { CampaignResponse } from "@/client/types.gen";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { useAuth } from "@/lib/auth";
import { formatDispositionLabel, getDispositionColor } from "@/lib/dispositionLabels";
import { PeakHoursChart } from "@/components/analytics/BusinessCharts";
import { ExtractionAndQaAnalytics } from "@/components/analytics/ExtractionAndQaAnalytics";

const PALETTE = [
    "#f97316", // orange-500 (Talkar accent)
    "#3b82f6", // blue-500
    "#10b981", // emerald-500
    "#f59e0b", // amber-500
    "#8b5cf6", // violet-500
    "#a1a1aa", // zinc-400
];

interface CampaignAnalyticsProps {
    campaignId: number;
    campaign?: CampaignResponse | null;
}

function formatDuration(seconds: number): string {
    if (!seconds || seconds <= 0) return "0s";
    const m = Math.floor(seconds / 60);
    const s = Math.round(seconds % 60);
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function CustomTooltip({ active, payload }: any) {
    if (!active || !payload?.length) return null;
    const item = payload[0].payload;
    return (
        <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-sm text-xs">
            <p className="font-medium text-foreground">{item.label}</p>
            <p className="text-muted-foreground tabular-nums mt-0.5">
                {item.value.toLocaleString()} calls ({item.percentage.toFixed(1)}%)
            </p>
        </div>
    );
}

export function CampaignAnalytics({ campaignId, campaign }: CampaignAnalyticsProps) {
    const { isAuthenticated } = useAuth();
    const { orgContext } = useOrgConfig();
    const [loading, setLoading] = useState(true);
    const [runs, setRuns] = useState<any[]>([]);
    const [costStats, setCostStats] = useState<{
        total_spend_paise: number;
        charged_runs_count: number;
        avg_cost_paise_per_run: number;
    } | null>(null);
    const isFetchingRef = useRef(false);

    const campaignState = campaign?.state;

    const fetchRuns = useCallback(
        async (silent = false) => {
            if (isFetchingRef.current) return;
            isFetchingRef.current = true;
            try {
                if (!silent) setLoading(true);
                const firstRes = await getCampaignRunsApiV1CampaignCampaignIdRunsGet({
                    path: { campaign_id: campaignId },
                    query: { page: 1, limit: 100 },
                });

                const firstRuns = firstRes.data?.runs ?? [];
                const totalPages = firstRes.data?.total_pages ?? 1;
                let allRuns = [...firstRuns];

                if (totalPages > 1) {
                    const maxPages = Math.min(totalPages, 50);
                    for (let start = 2; start <= maxPages; start += 5) {
                        const pagePromises = [];
                        for (let p = start; p < start + 5 && p <= maxPages; p++) {
                            pagePromises.push(
                                getCampaignRunsApiV1CampaignCampaignIdRunsGet({
                                    path: { campaign_id: campaignId },
                                    query: { page: p, limit: 100 },
                                })
                            );
                        }
                        const pageResults = await Promise.all(pagePromises);
                        for (const pageRes of pageResults) {
                            if (pageRes.data?.runs) {
                                allRuns = allRuns.concat(pageRes.data.runs);
                            }
                        }
                    }
                }

                setRuns(allRuns);
            } catch (error) {
                console.error("Failed to fetch campaign runs for analytics", error);
            } finally {
                isFetchingRef.current = false;
                if (!silent) setLoading(false);
            }
        },
        [campaignId]
    );

    useEffect(() => {
        if (!isAuthenticated) return;
        fetchRuns(false);
    }, [isAuthenticated, campaignId, fetchRuns]);

    useEffect(() => {
        const orgId = (campaign as any)?.organization_id ?? orgContext?.organization_id;
        const runIds = runs.map((r: any) => Number(r.id)).filter((id) => Number.isFinite(id) && id > 0);
        if (!orgId || runIds.length === 0) return;

        let cancelled = false;
        (async () => {
            try {
                const costRes = await fetch("/api/talkar/billing/usage/by-runs", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ dograh_org_id: Number(orgId), run_ids: runIds }),
                });
                if (!cancelled && costRes.ok) {
                    const costData = await costRes.json();
                    setCostStats(costData);
                }
            } catch {
                // Ignore cost fetch errors gracefully
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [campaign, orgContext?.organization_id, runs]);

    useEffect(() => {
        if (!isAuthenticated || campaignState !== "running") return;
        const interval = setInterval(() => {
            fetchRuns(true);
        }, 4000);
        return () => clearInterval(interval);
    }, [isAuthenticated, campaignId, campaignState, fetchRuns]);

    const { kpis, dispositionData } = useMemo(() => {
        let totalDuration = 0;
        let sampleCallsWithDuration = 0;
        let sampleCompletedCalls = 0;
        const dispMap: Record<string, number> = {};

        runs.forEach((run) => {
            const duration =
                (run as any).duration_seconds ??
                (run as any).usage_info?.call_duration_seconds ??
                (run as any).cost_info?.call_duration_seconds ??
                (run as any).call_duration_seconds ??
                0;
            const durNum = Number(duration) || 0;
            totalDuration += durNum;
            if (durNum > 0) sampleCallsWithDuration++;

            const disp =
                (run as any).disposition ||
                (run.gathered_context as any)?.mapped_call_disposition ||
                (run.gathered_context as any)?.call_disposition ||
                "Unknown";

            dispMap[disp] = (dispMap[disp] || 0) + 1;

            if (run.state === "completed" || run.is_completed) {
                sampleCompletedCalls++;
            }
        });

        const totalRunsCount = runs.length || 1;
        const sortedDispositions = Object.entries(dispMap)
            .map(([name, value]) => ({
                name,
                label: formatDispositionLabel(name),
                value,
                percentage: (value / totalRunsCount) * 100,
                color: getDispositionColor(name),
            }))
            .sort((a, b) => b.value - a.value);

        const totalCalls = Math.max(campaign?.executed_count ?? 0, runs.length);
        const completedCalls = campaign?.completed_calls_count ?? sampleCompletedCalls;
        const completionRate = totalCalls > 0 ? Math.round((completedCalls / totalCalls) * 100) : 0;
        const durationDivisor =
            sampleCallsWithDuration > 0 ? sampleCallsWithDuration : runs.length > 0 ? runs.length : 1;
        const avgDuration =
            (campaign as any)?.avg_connected_duration_seconds ??
            (runs.length > 0 ? Math.round(totalDuration / durationDivisor) : 0);

        return {
            kpis: {
                totalCalls,
                avgDuration,
                completionRate,
            },
            dispositionData: sortedDispositions,
        };
    }, [runs, campaign]);

    if (loading) {
        return (
            <div className="space-y-4">
                <div className="h-24 rounded-lg border border-border bg-card animate-pulse" />
                <div className="h-64 rounded-lg border border-border bg-card animate-pulse" />
            </div>
        );
    }

    return (
        <div className="space-y-4">
            {/* Unified KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border rounded-lg border border-border bg-card">
                <div className="p-4 space-y-1">
                    <span className="text-xs text-muted-foreground">Total calls</span>
                    <p className="text-xl font-semibold tabular-nums text-foreground">
                        {kpis.totalCalls.toLocaleString()}
                    </p>
                </div>
                <div className="p-4 space-y-1">
                    <span className="text-xs text-muted-foreground">Avg. call duration</span>
                    <p className="text-xl font-semibold tabular-nums text-foreground">
                        {formatDuration(kpis.avgDuration)}
                    </p>
                </div>
                <div className="p-4 space-y-1">
                    <span className="text-xs text-muted-foreground">Completion rate</span>
                    <p className="text-xl font-semibold tabular-nums text-foreground">
                        {kpis.completionRate}%
                    </p>
                </div>
                <div className="p-4 space-y-1">
                    <span className="text-xs text-muted-foreground">Campaign spend</span>
                    <p className="text-xl font-semibold tabular-nums text-foreground">
                        {costStats
                            ? `₹${(costStats.total_spend_paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                            : "—"}
                    </p>
                    {costStats && costStats.charged_runs_count > 0 && (
                        <p className="text-[11px] text-muted-foreground tabular-nums">
                            ₹{(costStats.avg_cost_paise_per_run / 100).toFixed(2)}/call
                            {(campaign?.connected_leads_count ?? 0) > 0 &&
                                ` · ₹${(costStats.total_spend_paise / 100 / (campaign?.connected_leads_count ?? 1)).toFixed(2)}/connected`}
                        </p>
                    )}
                </div>
            </div>

            {/* Call Outcomes Donut + Breakdown */}
            <div className="rounded-lg border border-border bg-card p-5 space-y-4">
                <div className="flex items-center justify-between">
                    <div>
                        <h3 className="text-sm font-medium text-foreground">Call Outcomes</h3>
                        <p className="text-xs text-muted-foreground">
                            Breakdown across {runs.length.toLocaleString()} recorded calls
                        </p>
                    </div>
                </div>

                {dispositionData.length === 0 ? (
                    <div className="h-48 flex items-center justify-center text-xs text-muted-foreground">
                        No call outcome data recorded yet
                    </div>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 items-center gap-6">
                        <div className="relative h-52 w-full">
                            <ResponsiveContainer width="100%" height="100%">
                                <PieChart>
                                    <Pie
                                        data={dispositionData}
                                        dataKey="value"
                                        nameKey="label"
                                        cx="50%"
                                        cy="50%"
                                        innerRadius="66%"
                                        outerRadius="90%"
                                        paddingAngle={3}
                                        cornerRadius={4}
                                        stroke="none"
                                    >
                                        {dispositionData.map((entry, index) => (
                                            <Cell key={`cell-${index}`} fill={entry.color} />
                                        ))}
                                    </Pie>
                                    <Tooltip content={<CustomTooltip />} wrapperStyle={{ zIndex: 50 }} />
                                </PieChart>
                            </ResponsiveContainer>
                            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                                <span className="text-2xl font-semibold tabular-nums text-foreground">
                                    {runs.length.toLocaleString()}
                                </span>
                                <span className="text-[11px] text-muted-foreground">Calls</span>
                            </div>
                        </div>

                        <div className="space-y-2.5 max-h-52 overflow-y-auto pr-1">
                            {dispositionData.map((item) => (
                                <div key={item.name} className="space-y-1">
                                    <div className="flex items-center justify-between text-xs gap-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span
                                                className="h-2 w-2 rounded-full shrink-0"
                                                style={{ backgroundColor: item.color }}
                                            />
                                            <span className="text-foreground truncate">{item.label}</span>
                                        </div>
                                        <span className="text-muted-foreground tabular-nums shrink-0">
                                            {item.value} ({item.percentage.toFixed(0)}%)
                                        </span>
                                    </div>
                                    <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
                                        <div
                                            className="h-full rounded-full transition-all"
                                            style={{
                                                width: `${Math.min(100, Math.max(2, item.percentage))}%`,
                                                backgroundColor: item.color,
                                            }}
                                        />
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>

            {/* Peak Pickup Hours */}
            <PeakHoursChart runs={runs as any} />

            {/* Extraction Variables & Post-Call Intelligence / QA */}
            <ExtractionAndQaAnalytics runs={runs} />
        </div>
    );
}
