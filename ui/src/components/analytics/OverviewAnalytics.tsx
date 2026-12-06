"use client";

import { useEffect, useState } from "react";
import {
    Bar,
    BarChart,
    CartesianGrid,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import { ArrowRight, CheckCircle2, Clock, Megaphone, Phone, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DispositionChart } from "@/components/analytics/BusinessCharts";
import { useRealtimeWallet } from "@/hooks/useRealtimeWallet";

import {
    getCampaignsApiV1CampaignGet,
    getDailyReportApiV1OrganizationsReportsDailyGet,
    getDailyUsageBreakdownApiV1OrganizationsUsageDailyBreakdownGet,
    getUsageHistoryApiV1OrganizationsUsageRunsGet,
} from "@/client/sdk.gen";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { useAuth } from "@/lib/auth";
import {
    formatContactOrigin,
    getDispositionBadge,
} from "@/lib/dispositionLabels";

function VolumeTooltip({ active, payload, label }: any) {
    if (!active || !payload?.length) return null;
    return (
        <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-sm text-xs">
            <p className="font-medium text-foreground mb-1">{label}</p>
            <p className="text-foreground tabular-nums">
                {payload[0].value.toLocaleString()} calls
            </p>
        </div>
    );
}

export function OverviewAnalytics() {
    const { isAuthenticated } = useAuth();
    const router = useRouter();
    const wallet = useRealtimeWallet();

    const [timeRange, setTimeRange] = useState<'today' | '7d' | '30d'>('7d');
    const [kpiData, setKpiData] = useState<{
        calls: number;
        answerRate: number;
        avgDurationLabel: string;
    }>({ calls: 0, answerRate: 0, avgDurationLabel: "0s" });
    const [dailyData, setDailyData] = useState<Array<{ date: string; Calls: number }>>([]);
    const [dispositionData, setDispositionData] = useState<Array<{ disposition: string; count: number; percentage: number }>>([]);
    const [recentRuns, setRecentRuns] = useState<any[]>([]);
    const [activeCampaigns, setActiveCampaigns] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [rangeLoading, setRangeLoading] = useState(false);

    useEffect(() => {
        if (!isAuthenticated) return;
        let cancelled = false;

        async function fetchAnalytics() {
            try {
                if (recentRuns.length === 0 && dailyData.length === 0) setLoading(true);
                else setRangeLoading(true);

                const daysCount = timeRange === 'today' ? 1 : timeRange === '7d' ? 7 : 30;
                const dateStrings: string[] = [];
                for (let i = 0; i < daysCount; i++) {
                    const d = new Date();
                    d.setDate(d.getDate() - i);
                    dateStrings.push(d.toISOString().slice(0, 10));
                }

                const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
                const [campaignSettled, dailySettled, usageSettled, ...reportSettleds] =
                    await Promise.allSettled([
                        getCampaignsApiV1CampaignGet(),
                        getDailyUsageBreakdownApiV1OrganizationsUsageDailyBreakdownGet({ query: { days: daysCount } }),
                        getUsageHistoryApiV1OrganizationsUsageRunsGet({ query: { limit: 10 } }),
                        ...dateStrings.slice(0, timeRange === '30d' ? 14 : daysCount).map((dateStr) =>
                            getDailyReportApiV1OrganizationsReportsDailyGet({ query: { date: dateStr, timezone: tz } })
                        ),
                    ]);

                if (cancelled) return;

                if (campaignSettled.status === "fulfilled" && campaignSettled.value.data) {
                    const cd = campaignSettled.value.data as any;
                    const campaigns = cd.campaigns || cd || [];
                    setActiveCampaigns(campaigns.slice(0, 4));
                }

                let totalCalls = 0;
                let totalMinutes = 0;
                if (dailySettled.status === "fulfilled" && dailySettled.value.data?.breakdown) {
                    const nextDailyData = dailySettled.value.data.breakdown
                        .map((day) => {
                            totalCalls += day.call_count || 0;
                            totalMinutes += day.minutes || 0;
                            return {
                                date: new Date(day.date).toLocaleDateString(undefined, {
                                    month: "short",
                                    day: "numeric",
                                }),
                                Calls: day.call_count || 0,
                            };
                        })
                        .reverse();
                    setDailyData(nextDailyData);
                }

                const dispAgg = new Map<string, number>();
                let totalDispCount = 0;
                let missedCount = 0;
                for (const rs of reportSettleds) {
                    if (rs.status === "fulfilled" && rs.value.data?.disposition_distribution) {
                        for (const item of rs.value.data.disposition_distribution as Array<{ disposition?: string; count?: number }>) {
                            const key = String(item.disposition || "unknown");
                            const cnt = Number(item.count || 0);
                            dispAgg.set(key, (dispAgg.get(key) ?? 0) + cnt);
                            totalDispCount += cnt;
                            const dLower = key.toLowerCase();
                            if (
                                dLower.includes("no_answer") ||
                                dLower.includes("no answer") ||
                                dLower.includes("unanswered") ||
                                dLower.includes("busy") ||
                                dLower.includes("failed") ||
                                dLower.includes("voicemail")
                            ) {
                                missedCount += cnt;
                            }
                        }
                    }
                }

                const nextDisp = Array.from(dispAgg.entries())
                    .map(([disposition, count]) => ({
                        disposition,
                        count,
                        percentage: totalDispCount > 0 ? (count / totalDispCount) * 100 : 0,
                    }))
                    .sort((a, b) => b.count - a.count);
                setDispositionData(nextDisp);

                const usageRes = usageSettled.status === "fulfilled" ? usageSettled.value : null;
                if (usageRes?.data) {
                    const ud = usageRes.data as any;
                    const runs = ud.runs || ud || [];
                    setRecentRuns(runs);
                }

                const answerRate = totalDispCount > 0
                    ? Math.round(((totalDispCount - missedCount) / totalDispCount) * 100)
                    : 0;
                const avgSecs = totalCalls > 0 ? Math.round((totalMinutes * 60) / totalCalls) : 0;
                const avgMin = Math.floor(avgSecs / 60);
                const avgRem = avgSecs % 60;

                setKpiData({
                    calls: totalCalls,
                    answerRate,
                    avgDurationLabel: avgMin > 0 ? `${avgMin}m ${avgRem}s` : `${avgRem}s`,
                });
            } catch (error) {
                console.error("Failed to fetch analytics:", error);
            } finally {
                if (!cancelled) {
                    setLoading(false);
                    setRangeLoading(false);
                }
            }
        }

        fetchAnalytics();
        return () => {
            cancelled = true;
        };
    }, [isAuthenticated, timeRange]);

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

    const walletMinsLeft = wallet.balancePaise != null ? Math.max(0, Math.floor((wallet.balancePaise / 100) / 6)) : 0;

    return (
        <div className="space-y-6">
            {/* Time Range Toggle */}
            <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Business Snapshot</span>
                <div className="inline-flex items-center rounded-lg border border-border bg-card p-0.5">
                    {(
                        [
                            { id: 'today', label: 'Today' },
                            { id: '7d', label: '7D' },
                            { id: '30d', label: '30D' },
                        ] as const
                    ).map((opt) => (
                        <button
                            key={opt.id}
                            type="button"
                            onClick={() => setTimeRange(opt.id)}
                            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                                timeRange === opt.id
                                    ? 'bg-orange-500 text-white'
                                    : 'text-muted-foreground hover:text-foreground'
                            }`}
                        >
                            {opt.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* Unified 4-KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border rounded-lg border border-border bg-card">
                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Calls Handled</span>
                        <Phone className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                        {kpiData.calls.toLocaleString()}
                    </p>
                </div>

                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Answer Rate</span>
                        <CheckCircle2 className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                        {kpiData.answerRate}%
                    </p>
                </div>

                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Avg. Duration</span>
                        <Clock className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                        {kpiData.avgDurationLabel}
                    </p>
                </div>

                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Wallet Balance</span>
                        <Wallet className="w-3.5 h-3.5 text-orange-500" />
                    </div>
                    <div className="flex items-baseline gap-2">
                        <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                            {wallet.currency}{wallet.balanceRupees}
                        </p>
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                            ~{walletMinsLeft.toLocaleString()}m left
                        </span>
                    </div>
                </div>
            </div>

            {/* Charts Grid (2 core business charts) */}
            <div className={`grid grid-cols-1 lg:grid-cols-2 gap-5 transition-opacity ${rangeLoading ? "opacity-60" : ""}`}>
                <div className="rounded-lg border border-border bg-card p-5 flex flex-col">
                    <div className="flex items-center justify-between mb-4">
                        <div>
                            <h3 className="text-sm font-medium text-foreground">Call Volume</h3>
                            <p className="text-xs text-muted-foreground mt-0.5">
                                {timeRange === 'today' ? 'Today' : timeRange === '7d' ? 'Last 7 days' : 'Last 30 days'}
                            </p>
                        </div>
                        <span className="text-xs text-muted-foreground tabular-nums">
                            {kpiData.calls.toLocaleString()} calls
                        </span>
                    </div>
                    {dailyData.length === 0 ? (
                        <div className="flex-1 min-h-[220px] flex items-center justify-center text-xs text-muted-foreground">
                            No call volume data for this period
                        </div>
                    ) : (
                        <div className="h-[220px] w-full">
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={dailyData} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                                    <XAxis
                                        dataKey="date"
                                        tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                                        axisLine={false}
                                        tickLine={false}
                                    />
                                    <YAxis
                                        allowDecimals={false}
                                        tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                                        axisLine={false}
                                        tickLine={false}
                                    />
                                    <Tooltip content={<VolumeTooltip />} wrapperStyle={{ zIndex: 50 }} />
                                    <Bar dataKey="Calls" fill="#f97316" radius={[3, 3, 0, 0]} maxBarSize={28} />
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    )}
                </div>
                <DispositionChart data={dispositionData} />
            </div>

            {/* Bottom Activity & Campaigns Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                {/* Recent Call Activity */}
                <div className="lg:col-span-2 rounded-lg border border-border bg-card overflow-hidden flex flex-col h-full">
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
                                    {recentRuns.slice(0, 6).map((run) => {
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
                                        const runId = run.id || run.run_id;

                                        return (
                                            <TableRow
                                                key={runId}
                                                onClick={() => {
                                                    if (run.workflow_id && runId) {
                                                        router.push(`/workflow/${run.workflow_id}/run/${runId}`);
                                                    }
                                                }}
                                                className="hover:bg-muted/30 cursor-pointer"
                                            >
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
                <div className="rounded-lg border border-border bg-card overflow-hidden flex flex-col h-full">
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
