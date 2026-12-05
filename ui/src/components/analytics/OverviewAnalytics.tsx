"use client";

import { useEffect, useState } from "react";
import {
    Area,
    AreaChart,
    CartesianGrid,
    Cell,
    Pie,
    PieChart,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import { ArrowRight, Bot, CheckCircle2, Clock, Megaphone, Phone, PhoneForwarded } from "lucide-react";
import Link from "next/link";

import {
    getCampaignsApiV1CampaignGet,
    getCurrentPeriodUsageApiV1OrganizationsUsageCurrentPeriodGet,
    getDailyUsageBreakdownApiV1OrganizationsUsageDailyBreakdownGet,
    getUsageHistoryApiV1OrganizationsUsageRunsGet,
    getWorkflowsSummaryApiV1WorkflowSummaryGet,
} from "@/client/sdk.gen";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { useUserConfig } from "@/context/UserConfigContext";
import { useAuth } from "@/lib/auth";
import {
    formatContactOrigin,
    formatDispositionLabel,
    getDispositionBadge,
    getDispositionColor,
} from "@/lib/dispositionLabels";

function VolumeTooltip({ active, payload, label }: any) {
    if (!active || !payload?.length) return null;
    return (
        <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-sm text-xs">
            <p className="font-medium text-foreground">{label}</p>
            <p className="text-muted-foreground tabular-nums mt-0.5">
                {Number(payload[0].value).toLocaleString()} calls
            </p>
        </div>
    );
}

function OutcomeTooltip({ active, payload }: any) {
    if (!active || !payload?.length) return null;
    const item = payload[0].payload;
    return (
        <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-sm text-xs">
            <p className="font-medium text-foreground">{item.name}</p>
            <p className="text-muted-foreground tabular-nums mt-0.5">
                {item.value.toLocaleString()} calls
            </p>
        </div>
    );
}

let cachedOverview: {
    kpiData: any;
    dailyData: any[];
    dispositionData: any[];
    recentRuns: any[];
    activeCampaigns: any[];
} | null = null;

export function OverviewAnalytics() {
    const { isAuthenticated } = useAuth();
    const { organizationPricing } = useUserConfig();

    const [kpiData, setKpiData] = useState<{
        duration: number;
        calls: number;
        avgDuration: number;
        activeAgents: number;
        transferRate: number;
        resolutionRate: number;
        talkTimeFormatted: string;
    } | null>(() => cachedOverview?.kpiData ?? null);

    const [dailyData, setDailyData] = useState<any[]>(() => cachedOverview?.dailyData ?? []);
    const [dispositionData, setDispositionData] = useState<any[]>(() => cachedOverview?.dispositionData ?? []);
    const [recentRuns, setRecentRuns] = useState<any[]>(() => cachedOverview?.recentRuns ?? []);
    const [activeCampaigns, setActiveCampaigns] = useState<any[]>(() => cachedOverview?.activeCampaigns ?? []);
    const [loading, setLoading] = useState(() => !cachedOverview);

    useEffect(() => {
        if (!isAuthenticated) return;

        async function fetchAnalytics() {
            try {
                if (!cachedOverview) setLoading(true);

                const [summarySettled, campaignSettled, periodSettled, dailySettled, usageSettled] =
                    await Promise.allSettled([
                        getWorkflowsSummaryApiV1WorkflowSummaryGet(),
                        getCampaignsApiV1CampaignGet(),
                        getCurrentPeriodUsageApiV1OrganizationsUsageCurrentPeriodGet(),
                        getDailyUsageBreakdownApiV1OrganizationsUsageDailyBreakdownGet({ query: { days: 14 } }),
                        getUsageHistoryApiV1OrganizationsUsageRunsGet({ query: { limit: 50 } }),
                    ]);

                let activeAgentsCount = 0;
                if (summarySettled.status === "fulfilled" && summarySettled.value.data) {
                    const sd = summarySettled.value.data as any;
                    activeAgentsCount = sd.active_count ?? sd.total_count ?? 0;
                }

                let nextCampaigns: any[] = [];
                if (campaignSettled.status === "fulfilled" && campaignSettled.value.data) {
                    const cd = campaignSettled.value.data as any;
                    const campaigns = cd.campaigns || cd || [];
                    nextCampaigns = campaigns.slice(0, 4);
                    setActiveCampaigns(nextCampaigns);
                }

                const period = periodSettled.status === "fulfilled" ? periodSettled.value.data : undefined;

                let totalCallsFromDaily = 0;
                let hasDailyData = false;
                let nextDailyData: any[] = [];
                if (dailySettled.status === "fulfilled" && dailySettled.value.data?.breakdown) {
                    const formattedDaily = dailySettled.value.data.breakdown
                        .map((day) => {
                            totalCallsFromDaily += day.call_count || 0;
                            return {
                                date: new Date(day.date).toLocaleDateString(undefined, {
                                    month: "short",
                                    day: "numeric",
                                }),
                                Calls: day.call_count,
                                Minutes: Math.round(day.minutes * 10) / 10,
                            };
                        })
                        .reverse();
                    hasDailyData = formattedDaily.length > 0;
                    nextDailyData = formattedDaily;
                    setDailyData(formattedDaily);
                }

                const usageRes = usageSettled.status === "fulfilled" ? usageSettled.value : null;

                if (usageRes?.data) {
                    const runs = usageRes.data.runs || [];
                    const totalCount = usageRes.data.total_count || runs.length;
                    setRecentRuns(runs.slice(0, 6));

                    if (!hasDailyData && runs.length > 0) {
                        const dailyMap: Record<string, { calls: number; minutes: number }> = {};
                        runs.forEach((r) => {
                            if (r.created_at) {
                                const dStr = new Date(r.created_at).toLocaleDateString(undefined, {
                                    month: "short",
                                    day: "numeric",
                                });
                                if (!dailyMap[dStr]) dailyMap[dStr] = { calls: 0, minutes: 0 };
                                dailyMap[dStr].calls += 1;
                                dailyMap[dStr].minutes += (r.call_duration_seconds || 0) / 60;
                            }
                        });
                        const fallbackDaily = Object.entries(dailyMap).map(([date, stats]) => ({
                            date,
                            Calls: stats.calls,
                            Minutes: Math.round(stats.minutes * 10) / 10,
                        }));
                        nextDailyData = fallbackDaily;
                        setDailyData(fallbackDaily);
                    }

                    let runsDuration = 0;
                    let xferCount = 0;
                    let productiveCount = 0;

                    const str = (val: any) => (val ? String(val).toLowerCase() : "");

                    runs.forEach((r) => {
                        runsDuration += r.call_duration_seconds || 0;
                        const disp = str(
                            (r.gathered_context as any)?.mapped_call_disposition || (r as any).disposition || ""
                        );

                        if (disp === "xfer" || disp === "transfer_call" || disp === "call_transferred") {
                            xferCount++;
                        }

                        if (
                            [
                                "transfer_call",
                                "xfer",
                                "call_transferred",
                                "end_call_tool",
                                "user_qualified",
                                "completed",
                                "answered",
                            ].includes(disp)
                        ) {
                            productiveCount++;
                        }
                    });

                    const duration = period?.used_dograh_tokens || period?.total_duration_seconds || 0 || runsDuration;
                    const calls = Math.max(totalCallsFromDaily, totalCount);
                    const transferRate = calls > 0 ? (xferCount / Math.min(runs.length, calls)) * 100 : 0;
                    const resolutionRate = runs.length > 0 ? (productiveCount / runs.length) * 100 : 0;

                    const talkTimeFormatted =
                        duration >= 3600 ? `${(duration / 3600).toFixed(1)}h` : `${Math.floor(duration / 60)}m`;

                    const nextKpi = {
                        duration,
                        calls,
                        avgDuration: duration > 0 && calls > 0 ? duration / calls : 0,
                        activeAgents: activeAgentsCount,
                        transferRate: Math.round(transferRate * 10) / 10,
                        resolutionRate: Math.round(resolutionRate * 10) / 10,
                        talkTimeFormatted,
                    };
                    setKpiData(nextKpi);

                    const dispMap: Record<string, number> = {};
                    runs.forEach((run) => {
                        const rawDisp = (run.gathered_context as any)?.mapped_call_disposition || "completed";
                        const formattedLabel = formatDispositionLabel(rawDisp);
                        dispMap[formattedLabel] = (dispMap[formattedLabel] || 0) + 1;
                    });

                    const nextDisp = Object.entries(dispMap)
                        .map(([name, value]) => ({ name, value }))
                        .sort((a, b) => b.value - a.value)
                        .slice(0, 5);
                    setDispositionData(nextDisp);

                    cachedOverview = {
                        kpiData: nextKpi,
                        dailyData: nextDailyData,
                        dispositionData: nextDisp,
                        recentRuns: runs.slice(0, 6),
                        activeCampaigns: nextCampaigns,
                    };
                }
            } catch (error) {
                console.error("Failed to fetch analytics:", error);
            } finally {
                setLoading(false);
            }
        }

        fetchAnalytics();
    }, [isAuthenticated, organizationPricing]);

    if (loading) {
        return (
            <div className="space-y-6">
                <div className="h-24 rounded-lg border border-border bg-card animate-pulse" />
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    <div className="h-72 rounded-lg border border-border bg-card animate-pulse" />
                    <div className="h-72 rounded-lg border border-border bg-card animate-pulse" />
                </div>
                <div className="h-72 rounded-lg border border-border bg-card animate-pulse" />
            </div>
        );
    }

    const totalOutcomes = dispositionData.reduce((acc, d) => acc + d.value, 0) || 1;

    return (
        <div className="space-y-6">
            {/* Unified Business SaaS KPI Bar */}
            <div className="grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-border rounded-lg border border-border bg-card">
                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Total calls</span>
                        <Phone className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                        {(kpiData?.calls || 0).toLocaleString()}
                    </p>
                </div>

                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Talk time</span>
                        <Clock className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                        {kpiData?.talkTimeFormatted || "0m"}
                    </p>
                </div>

                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Resolution rate</span>
                        <CheckCircle2 className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                        {kpiData?.resolutionRate || 0}%
                    </p>
                </div>

                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Transfer rate</span>
                        <PhoneForwarded className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                        {kpiData?.transferRate || 0}%
                    </p>
                </div>

                <div className="p-4 sm:p-5 space-y-1.5 col-span-2 lg:col-span-1">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Active agents</span>
                        <Bot className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                        {kpiData?.activeAgents || 0}
                    </p>
                </div>
            </div>

            {/* Charts Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* Call Volume Area Chart */}
                <div className="rounded-lg border border-border bg-card p-5 space-y-4">
                    <div className="flex items-center justify-between">
                        <div>
                            <h3 className="text-sm font-medium text-foreground">Call Volume</h3>
                            <p className="text-xs text-muted-foreground">Daily call activity</p>
                        </div>
                        <span className="text-xs text-muted-foreground">Last 14 days</span>
                    </div>

                    <div className="h-52 w-full">
                        {dailyData.length > 0 ? (
                            <ResponsiveContainer width="100%" height="100%">
                                <AreaChart data={dailyData} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                                    <defs>
                                        <linearGradient id="callTrendGradient" x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="0%" stopColor="#f97316" stopOpacity={0.22} />
                                            <stop offset="100%" stopColor="#f97316" stopOpacity={0.0} />
                                        </linearGradient>
                                    </defs>
                                    <CartesianGrid
                                        strokeDasharray="3 3"
                                        vertical={false}
                                        stroke="currentColor"
                                        className="text-border"
                                    />
                                    <XAxis
                                        dataKey="date"
                                        minTickGap={24}
                                        tick={{ fontSize: 11, fill: "#71717a" }}
                                        tickLine={false}
                                        axisLine={false}
                                    />
                                    <YAxis
                                        tick={{ fontSize: 11, fill: "#71717a" }}
                                        tickLine={false}
                                        axisLine={false}
                                        allowDecimals={false}
                                    />
                                    <Tooltip content={<VolumeTooltip />} wrapperStyle={{ zIndex: 50 }} />
                                    <Area
                                        type="monotone"
                                        dataKey="Calls"
                                        stroke="#f97316"
                                        strokeWidth={2}
                                        fillOpacity={1}
                                        fill="url(#callTrendGradient)"
                                        activeDot={{ r: 4, fill: "#f97316", stroke: "var(--card)", strokeWidth: 2 }}
                                    />
                                </AreaChart>
                            </ResponsiveContainer>
                        ) : (
                            <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
                                No call volume recorded yet
                            </div>
                        )}
                    </div>
                </div>

                {/* Call Outcomes Donut Chart */}
                <div className="rounded-lg border border-border bg-card p-5 space-y-4">
                    <div className="flex items-center justify-between">
                        <div>
                            <h3 className="text-sm font-medium text-foreground">Call Outcomes</h3>
                            <p className="text-xs text-muted-foreground">Latest 50 calls</p>
                        </div>
                        <span className="text-xs text-muted-foreground tabular-nums">
                            {dispositionData.length > 0 ? `${totalOutcomes.toLocaleString()} calls` : "—"}
                        </span>
                    </div>

                    {dispositionData.length > 0 ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 items-center gap-6">
                            <div className="relative h-52 w-full">
                                <ResponsiveContainer width="100%" height="100%">
                                    <PieChart>
                                        <Pie
                                            data={dispositionData}
                                            dataKey="value"
                                            nameKey="name"
                                            cx="50%"
                                            cy="50%"
                                            innerRadius="66%"
                                            outerRadius="90%"
                                            paddingAngle={3}
                                            cornerRadius={4}
                                            stroke="none"
                                        >
                                            {dispositionData.map((entry, index) => (
                                                <Cell key={`cell-${index}`} fill={getDispositionColor(entry.name)} />
                                            ))}
                                        </Pie>
                                        <Tooltip content={<OutcomeTooltip />} wrapperStyle={{ zIndex: 50 }} />
                                    </PieChart>
                                </ResponsiveContainer>
                                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                                    <span className="text-2xl font-semibold tabular-nums text-foreground">
                                        {totalOutcomes.toLocaleString()}
                                    </span>
                                    <span className="text-[11px] text-muted-foreground">Calls</span>
                                </div>
                            </div>

                            <div className="space-y-2.5 max-h-52 overflow-y-auto pr-1">
                                {dispositionData.map((entry) => {
                                    const pct = (entry.value / totalOutcomes) * 100;
                                    const color = getDispositionColor(entry.name);
                                    return (
                                        <div key={entry.name} className="space-y-1">
                                            <div className="flex items-center justify-between text-xs gap-2">
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <span
                                                        className="h-2 w-2 rounded-full shrink-0"
                                                        style={{ backgroundColor: color }}
                                                    />
                                                    <span className="text-foreground truncate">{entry.name}</span>
                                                </div>
                                                <span className="text-muted-foreground tabular-nums shrink-0">
                                                    {entry.value} ({pct.toFixed(0)}%)
                                                </span>
                                            </div>
                                            <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
                                                <div
                                                    className="h-full rounded-full transition-all"
                                                    style={{
                                                        width: `${Math.min(100, Math.max(2, pct))}%`,
                                                        backgroundColor: color,
                                                    }}
                                                />
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    ) : (
                        <div className="h-52 flex items-center justify-center text-xs text-muted-foreground">
                            No call outcome data yet
                        </div>
                    )}
                </div>
            </div>

            {/* Bottom Activity & Campaigns Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
                {/* Recent Call Activity */}
                <div className="lg:col-span-2 rounded-lg border border-border bg-card overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-border flex items-center justify-between">
                        <span className="text-sm font-medium text-foreground">Recent Call Activity</span>
                        <Link
                            href="/runs"
                            className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
                        >
                            View all <ArrowRight className="w-3 h-3" />
                        </Link>
                    </div>

                    {recentRuns.length > 0 ? (
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow className="bg-muted/30 hover:bg-muted/30">
                                        <TableHead className="text-xs font-medium text-muted-foreground pl-5">
                                            Phone / Contact
                                        </TableHead>
                                        <TableHead className="text-xs font-medium text-muted-foreground">
                                            Outcome
                                        </TableHead>
                                        <TableHead className="text-xs font-medium text-muted-foreground text-right">
                                            Duration
                                        </TableHead>
                                        <TableHead className="text-xs font-medium text-muted-foreground text-right pr-5">
                                            Time
                                        </TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {recentRuns.map((run) => {
                                        const rawPhone =
                                            (run.gathered_context as any)?.customer_phone_number ||
                                            (run.initial_context as any)?.phone_number ||
                                            "Direct Web";
                                        const phone = formatContactOrigin(rawPhone);
                                        const rawDisp =
                                            (run.gathered_context as any)?.mapped_call_disposition || "completed";
                                        const { label: dispLabel, dotClass } = getDispositionBadge(rawDisp);
                                        const duration = run.call_duration_seconds
                                            ? `${Math.floor(run.call_duration_seconds)}s`
                                            : "0s";
                                        const dateStr = run.created_at
                                            ? new Date(run.created_at).toLocaleTimeString([], {
                                                  hour: "2-digit",
                                                  minute: "2-digit",
                                              })
                                            : "Recently";

                                        return (
                                            <TableRow key={run.id || run.run_id} className="hover:bg-muted/30">
                                                <TableCell className="pl-5 py-2.5 text-xs font-medium text-foreground tabular-nums">
                                                    {phone}
                                                </TableCell>
                                                <TableCell className="py-2.5">
                                                    <span className="inline-flex items-center gap-2 text-xs text-foreground/90">
                                                        <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${dotClass}`} />
                                                        {dispLabel}
                                                    </span>
                                                </TableCell>
                                                <TableCell className="py-2.5 text-right text-xs tabular-nums text-muted-foreground">
                                                    {duration}
                                                </TableCell>
                                                <TableCell className="py-2.5 pr-5 text-right text-xs tabular-nums text-muted-foreground">
                                                    {dateStr}
                                                </TableCell>
                                            </TableRow>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        </div>
                    ) : (
                        <div className="py-12 px-6 text-center space-y-1">
                            <p className="text-sm font-medium text-foreground">No recent calls recorded</p>
                            <p className="text-xs text-muted-foreground">
                                Calls will appear here automatically when your voice agents handle traffic.
                            </p>
                        </div>
                    )}
                </div>

                {/* Outbound Campaigns */}
                <div className="rounded-lg border border-border bg-card overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-border flex items-center justify-between">
                        <span className="text-sm font-medium text-foreground">Campaigns</span>
                        <Link
                            href="/campaigns"
                            className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
                        >
                            View all <ArrowRight className="w-3 h-3" />
                        </Link>
                    </div>

                    {activeCampaigns.length > 0 ? (
                        <div className="divide-y divide-border">
                            {activeCampaigns.map((camp: any) => {
                                const total = camp.total_rows || 0;
                                const done = camp.completed_calls_count || camp.executed_count || 0;
                                const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

                                return (
                                    <Link
                                        key={camp.id}
                                        href={`/campaigns/${camp.id}`}
                                        className="block px-5 py-3.5 space-y-2 hover:bg-muted/30 transition-colors"
                                    >
                                        <div className="flex items-center justify-between gap-2 text-xs">
                                            <span className="font-medium text-foreground truncate">{camp.name}</span>
                                            <span className="text-muted-foreground tabular-nums shrink-0">{pct}%</span>
                                        </div>
                                        <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
                                            <div
                                                className="h-full rounded-full bg-orange-500 transition-all"
                                                style={{ width: `${pct}%` }}
                                            />
                                        </div>
                                    </Link>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="py-12 px-6 text-center space-y-2">
                            <Megaphone className="h-6 w-6 text-muted-foreground/40 mx-auto" />
                            <p className="text-xs text-muted-foreground">No campaigns created yet</p>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
