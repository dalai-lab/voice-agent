"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { getCampaignRunsApiV1CampaignCampaignIdRunsGet } from "@/client/sdk.gen";
import type { CampaignResponse } from "@/client/types.gen";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { useAuth } from "@/lib/auth";
import {
    formatDispositionLabel,
    getDispositionColor,
    getDispositionPriority,
    mergeDispositionSlices,
    resolveCanonicalOutcome,
} from "@/lib/dispositionLabels";
import { PeakHoursChart } from "@/components/analytics/BusinessCharts";
import { ExtractionAndQaAnalytics } from "@/components/analytics/ExtractionAndQaAnalytics";
import { Skeleton } from "@/components/ui/skeleton";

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
    showContactOutcomes?: boolean;
}

function resolveRunDisposition(run: any): string {
    return resolveCanonicalOutcome(run?.gathered_context, run?.disposition) || "Unknown";
}

function getContactKey(run: any): string {
    const rawPhone = String(
        run?.initial_context?.phone_number ??
        run?.initial_context?.phone ??
        run?.phone_number ??
        ""
    ).trim();
    const digits = rawPhone.replace(/\D/g, "");
    if (digits.length >= 10) return `phone:${digits.slice(-10)}`;
    if (rawPhone) return `raw:${rawPhone}`;
    if (run?.queued_run_id != null) return `queued:${run.queued_run_id}`;
    return `run:${run?.id ?? Math.random()}`;
}

function deduplicateRunsByContact(runs: any[]): any[] {
    const bestByContact = new Map<string, any>();
    for (const run of runs) {
        const key = getContactKey(run);
        const existing = bestByContact.get(key);
        if (!existing) {
            bestByContact.set(key, run);
            continue;
        }
        const curPrio = getDispositionPriority(resolveRunDisposition(run));
        const prevPrio = getDispositionPriority(resolveRunDisposition(existing));
        if (curPrio > prevPrio) {
            bestByContact.set(key, run);
            continue;
        }
        if (curPrio === prevPrio) {
            const curTs = run?.created_at ? new Date(run.created_at).getTime() : 0;
            const prevTs = existing?.created_at ? new Date(existing.created_at).getTime() : 0;
            if (curTs > prevTs || (curTs === prevTs && Number(run?.id ?? 0) > Number(existing?.id ?? 0))) {
                bestByContact.set(key, run);
            }
        }
    }
    return Array.from(bestByContact.values());
}

function formatDuration(seconds: number): string {
    if (!seconds || seconds <= 0) return "0s";
    const m = Math.floor(seconds / 60);
    const s = Math.round(seconds % 60);
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function CustomTooltip({ active, payload, unitLabel = "calls" }: any) {
    if (!active || !payload?.length) return null;
    const item = payload[0].payload;
    return (
        <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-sm text-xs">
            <p className="font-medium text-foreground">{item.label}</p>
            <p className="text-muted-foreground tabular-nums mt-0.5">
                {item.value.toLocaleString()} {unitLabel} ({item.percentage.toFixed(1)}%)
            </p>
        </div>
    );
}

export function CampaignAnalytics({
    campaignId,
    campaign,
    showContactOutcomes = false,
}: CampaignAnalyticsProps) {
    const { isAuthenticated } = useAuth();
    const { orgContext } = useOrgConfig();
    const [loading, setLoading] = useState(true);
    const [runs, setRuns] = useState<any[]>([]);
    const [outcomeScope, setOutcomeScope] = useState<"calls" | "contacts">("calls");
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

    const { kpis, dispositionData, contactDispositionData, uniqueContactsCount } = useMemo(() => {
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

            const disp = resolveRunDisposition(run);
            dispMap[disp] = (dispMap[disp] || 0) + 1;

            if (run.state === "completed" || run.is_completed) {
                sampleCompletedCalls++;
            }
        });

        const sortedDispositions = mergeDispositionSlices(
            Object.entries(dispMap).map(([disposition, count]) => ({ disposition, count })),
        ).map((item) => ({
            name: item.disposition,
            label: formatDispositionLabel(item.disposition),
            value: item.count,
            percentage: item.percentage,
            color: getDispositionColor(item.disposition),
        }));

        const contactRuns = showContactOutcomes ? deduplicateRunsByContact(runs) : [];
        const contactDispMap: Record<string, number> = {};
        contactRuns.forEach((run) => {
            const disp = resolveRunDisposition(run);
            contactDispMap[disp] = (contactDispMap[disp] || 0) + 1;
        });
        const sortedContactDispositions = mergeDispositionSlices(
            Object.entries(contactDispMap).map(([disposition, count]) => ({ disposition, count })),
        ).map((item) => ({
            name: item.disposition,
            label: formatDispositionLabel(item.disposition),
            value: item.count,
            percentage: item.percentage,
            color: getDispositionColor(item.disposition),
        }));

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
            contactDispositionData: sortedContactDispositions,
            uniqueContactsCount: contactRuns.length,
        };
    }, [runs, campaign, showContactOutcomes]);

    const activeOutcomeScope = showContactOutcomes ? outcomeScope : "calls";
    const activeDispositionData =
        activeOutcomeScope === "contacts" ? contactDispositionData : dispositionData;
    const activeTotalCount =
        activeOutcomeScope === "contacts" ? uniqueContactsCount : runs.length;

    if (loading) {
        return (
            <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border rounded-lg border border-border bg-card">
                    {[1, 2, 3, 4].map((i) => (
                        <div key={i} className="p-4 space-y-2">
                            <Skeleton className="h-3 w-20" />
                            <Skeleton className="h-6 w-16" />
                            <Skeleton className="h-2.5 w-24" />
                        </div>
                    ))}
                </div>
                <div className="rounded-lg border border-border bg-card p-4 space-y-3">
                    <div className="flex items-center justify-between">
                        <Skeleton className="h-4 w-32" />
                        <Skeleton className="h-7 w-28 rounded-md" />
                    </div>
                    {[1, 2, 3, 4, 5].map((i) => (
                        <div key={i} className="space-y-1.5">
                            <div className="flex justify-between">
                                <Skeleton className="h-3 w-28" />
                                <Skeleton className="h-3 w-12" />
                            </div>
                            <Skeleton className="h-2 w-full rounded-full" />
                        </div>
                    ))}
                </div>
                <div className="rounded-lg border border-border bg-card p-4 space-y-3">
                    <Skeleton className="h-4 w-44" />
                    <div className="h-32 flex items-end gap-2 pt-2">
                        {[40, 65, 90, 55, 75, 45, 30, 60, 80, 50, 35, 25].map((h, i) => (
                            <Skeleton key={i} className="flex-1 rounded-t-sm" style={{ height: `${h}%` }} />
                        ))}
                    </div>
                </div>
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
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h3 className="text-sm font-medium text-foreground">
                            {activeOutcomeScope === "contacts" ? "Contact Outcomes" : "Call Outcomes"}
                        </h3>
                        <p className="text-xs text-muted-foreground">
                            {activeOutcomeScope === "contacts"
                                ? `Breakdown across ${uniqueContactsCount.toLocaleString()} unique contacts`
                                : `Breakdown across ${runs.length.toLocaleString()} recorded calls`}
                        </p>
                    </div>
                    {showContactOutcomes && (
                        <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-xs">
                            <button
                                type="button"
                                onClick={() => setOutcomeScope("calls")}
                                className={`px-2.5 py-1 rounded-sm font-medium transition-colors ${
                                    activeOutcomeScope === "calls"
                                        ? "bg-background text-foreground shadow-xs"
                                        : "text-muted-foreground hover:text-foreground"
                                }`}
                            >
                                All Calls
                            </button>
                            <button
                                type="button"
                                onClick={() => setOutcomeScope("contacts")}
                                className={`px-2.5 py-1 rounded-sm font-medium transition-colors ${
                                    activeOutcomeScope === "contacts"
                                        ? "bg-background text-foreground shadow-xs"
                                        : "text-muted-foreground hover:text-foreground"
                                }`}
                            >
                                Unique Contacts
                            </button>
                        </div>
                    )}
                </div>

                {activeDispositionData.length === 0 ? (
                    <div className="h-48 flex items-center justify-center text-xs text-muted-foreground">
                        No call outcome data recorded yet
                    </div>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 items-center gap-6">
                        <div className="relative h-52 w-full">
                            <ResponsiveContainer width="100%" height="100%">
                                <PieChart>
                                    <Pie
                                        data={activeDispositionData}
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
                                        {activeDispositionData.map((entry, index) => (
                                            <Cell key={`cell-${index}`} fill={entry.color} />
                                        ))}
                                    </Pie>
                                    <Tooltip
                                        content={
                                            <CustomTooltip
                                                unitLabel={activeOutcomeScope === "contacts" ? "contacts" : "calls"}
                                            />
                                        }
                                        wrapperStyle={{ zIndex: 50 }}
                                    />
                                </PieChart>
                            </ResponsiveContainer>
                            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                                <span className="text-2xl font-semibold tabular-nums text-foreground">
                                    {activeTotalCount.toLocaleString()}
                                </span>
                                <span className="text-[11px] text-muted-foreground">
                                    {activeOutcomeScope === "contacts" ? "Contacts" : "Calls"}
                                </span>
                            </div>
                        </div>

                        <div className="space-y-2.5 max-h-52 overflow-y-auto pr-1">
                            {activeDispositionData.map((item) => (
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
