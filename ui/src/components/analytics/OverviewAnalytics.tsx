"use client";

import { useEffect, useState } from "react";
import {
    Area,
    AreaChart,
    CartesianGrid,
    Cell,
    Legend,
    Pie,
    PieChart,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis
} from "recharts";
import { Phone, Clock, Bot, ArrowRight, Megaphone, PhoneForwarded, CheckCircle2, TrendingUp } from "lucide-react";
import Link from "next/link";

import {
    getCampaignsApiV1CampaignGet,
    getCurrentPeriodUsageApiV1OrganizationsUsageCurrentPeriodGet,
    getDailyUsageBreakdownApiV1OrganizationsUsageDailyBreakdownGet,
    getUsageHistoryApiV1OrganizationsUsageRunsGet,
    getWorkflowsSummaryApiV1WorkflowSummaryGet,
} from "@/client/sdk.gen";
import { useUserConfig } from "@/context/UserConfigContext";
import { useAuth } from "@/lib/auth";
import { formatDispositionLabel, getDispositionBadge, formatContactOrigin } from "@/lib/dispositionLabels";

const CHART_COLORS = [
    '#3b82f6', // blue
    '#10b981', // emerald
    '#f59e0b', // amber
    '#8b5cf6', // purple
    '#64748b', // slate
];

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
    } | null>(null);

    const [dailyData, setDailyData] = useState<any[]>([]);
    const [dispositionData, setDispositionData] = useState<any[]>([]);
    const [recentRuns, setRecentRuns] = useState<any[]>([]);
    const [activeCampaigns, setActiveCampaigns] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        if (!isAuthenticated) return;

        async function fetchAnalytics() {
            try {
                setLoading(true);

                // Run all 5 dashboard queries in parallel instead of sequentially
                const [summarySettled, campaignSettled, periodSettled, dailySettled, usageSettled] = await Promise.allSettled([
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

                if (campaignSettled.status === "fulfilled" && campaignSettled.value.data) {
                    const cd = campaignSettled.value.data as any;
                    const campaigns = cd.campaigns || cd || [];
                    setActiveCampaigns(campaigns.slice(0, 3));
                }

                const period = periodSettled.status === "fulfilled" ? periodSettled.value.data : undefined;

                let totalCallsFromDaily = 0;
                let hasDailyData = false;
                if (dailySettled.status === "fulfilled" && dailySettled.value.data?.breakdown) {
                    const formattedDaily = dailySettled.value.data.breakdown.map(day => {
                        totalCallsFromDaily += day.call_count || 0;
                        return {
                            date: new Date(day.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
                            Calls: day.call_count,
                            Minutes: Math.round(day.minutes * 10) / 10
                        };
                    }).reverse();
                    hasDailyData = formattedDaily.length > 0;
                    setDailyData(formattedDaily);
                }

                const usageRes = usageSettled.status === "fulfilled" ? usageSettled.value : null;

                if (usageRes?.data) {
                    const runs = usageRes.data.runs || [];
                    const totalCount = usageRes.data.total_count || runs.length;
                    setRecentRuns(runs.slice(0, 5));

                    // Fallback: If daily usage endpoint was empty or errored, aggregate daily trend from runs
                    if (!hasDailyData && runs.length > 0) {
                        const dailyMap: Record<string, { calls: number; minutes: number }> = {};
                        runs.forEach(r => {
                            if (r.created_at) {
                                const dStr = new Date(r.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
                                if (!dailyMap[dStr]) dailyMap[dStr] = { calls: 0, minutes: 0 };
                                dailyMap[dStr].calls += 1;
                                dailyMap[dStr].minutes += (r.call_duration_seconds || 0) / 60;
                            }
                        });
                        const fallbackDaily = Object.entries(dailyMap).map(([date, stats]) => ({
                            date,
                            Calls: stats.calls,
                            Minutes: Math.round(stats.minutes * 10) / 10
                        }));
                        setDailyData(fallbackDaily);
                    }

                    let runsDuration = 0;
                    let xferCount = 0;
                    let productiveCount = 0;

                    const str = (val: any) => (val ? String(val).toLowerCase() : "");

                    runs.forEach(r => {
                        runsDuration += r.call_duration_seconds || 0;
                        const disp = str((r.gathered_context as any)?.mapped_call_disposition || (r as any).disposition || "");

                        if (disp === "xfer" || disp === "transfer_call" || disp === "call_transferred") {
                            xferCount++;
                        }

                        if (["transfer_call", "xfer", "call_transferred", "end_call_tool", "user_qualified", "completed", "answered"].includes(disp)) {
                            productiveCount++;
                        }
                    });

                    const duration = (period?.used_dograh_tokens || period?.total_duration_seconds || 0) || runsDuration;
                    const calls = Math.max(totalCallsFromDaily, totalCount);
                    const transferRate = calls > 0 ? (xferCount / Math.min(runs.length, calls)) * 100 : 0;
                    const resolutionRate = runs.length > 0 ? (productiveCount / runs.length) * 100 : 0;

                    let talkTimeFormatted = "0m";
                    if (duration >= 3600) {
                        talkTimeFormatted = `${(duration / 3600).toFixed(1)}h`;
                    } else {
                        talkTimeFormatted = `${Math.floor(duration / 60)}m`;
                    }

                    setKpiData({
                        duration,
                        calls,
                        avgDuration: duration > 0 && calls > 0 ? duration / calls : 0,
                        activeAgents: activeAgentsCount,
                        transferRate: Math.round(transferRate * 10) / 10,
                        resolutionRate: Math.round(resolutionRate * 10) / 10,
                        talkTimeFormatted,
                    });

                    const dispMap: Record<string, number> = {};
                    runs.forEach(run => {
                        const rawDisp = (run.gathered_context as any)?.mapped_call_disposition || "completed";
                        const formattedLabel = formatDispositionLabel(rawDisp);
                        dispMap[formattedLabel] = (dispMap[formattedLabel] || 0) + 1;
                    });

                    const formattedDisp = Object.entries(dispMap)
                        .map(([name, value]) => ({ name, value }))
                        .sort((a, b) => b.value - a.value)
                        .slice(0, 5);

                    setDispositionData(formattedDisp);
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
            <div className="h-44 flex items-center justify-center rounded-lg border border-border/40 bg-card/30 text-muted-foreground text-xs font-medium">
                <Clock className="w-4 h-4 mr-2 animate-spin text-muted-foreground" />
                Loading operational metrics...
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {/* Unified Business SaaS KPI Bar */}
            <div className="grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-border rounded-lg border border-border bg-card">
                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                        <span>Total calls</span>
                        <Phone className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">{kpiData?.calls || 0}</p>
                </div>

                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                        <span>Talk time</span>
                        <Clock className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">{kpiData?.talkTimeFormatted || "0m"}</p>
                </div>

                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                        <span>Resolution rate</span>
                        <CheckCircle2 className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">{kpiData?.resolutionRate || 0}%</p>
                </div>

                <div className="p-4 sm:p-5 space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                        <span>Transfer rate</span>
                        <PhoneForwarded className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">{kpiData?.transferRate || 0}%</p>
                </div>

                <div className="p-4 sm:p-5 space-y-1.5 col-span-2 lg:col-span-1">
                    <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                        <span>Active agents</span>
                        <Bot className="w-3.5 h-3.5 text-muted-foreground/60" />
                    </div>
                    <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">{kpiData?.activeAgents || 0}</p>
                </div>
            </div>

            {/* Charts Section - Clean & Minimalist */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* 14-Day Call Activity Trend Chart */}
                <div className="p-5 rounded-lg border border-border/50 bg-card shadow-2xs space-y-4">
                    <div className="flex items-center justify-between border-b border-border/30 pb-3">
                        <h3 className="text-xs font-semibold text-foreground">
                            Call volume
                        </h3>
                        <span className="text-xs text-muted-foreground">Last 14 days</span>
                    </div>
                    <div className="h-44 flex items-center justify-center">
                        {dailyData.length > 0 ? (
                            <ResponsiveContainer width="100%" height="100%">
                                <AreaChart data={dailyData} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
                                    <defs>
                                        <linearGradient id="callTrendGradient" x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="0%" stopColor="#3b82f6" stopOpacity={0.18} />
                                            <stop offset="100%" stopColor="#3b82f6" stopOpacity={0.0} />
                                        </linearGradient>
                                    </defs>
                                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" opacity={0.5} />
                                    <XAxis dataKey="date" minTickGap={24} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} tickLine={false} axisLine={false} />
                                    <YAxis tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} tickLine={false} axisLine={false} />
                                    <Tooltip
                                        cursor={{ stroke: 'var(--border)', strokeWidth: 1 }}
                                        contentStyle={{
                                            backgroundColor: 'var(--popover)',
                                            borderColor: 'var(--border)',
                                            borderRadius: '6px',
                                            fontSize: '12px',
                                            color: 'var(--popover-foreground)',
                                            boxShadow: '0 2px 8px rgba(0, 0, 0, 0.08)'
                                        }}
                                        itemStyle={{ color: 'var(--popover-foreground)' }}
                                        labelStyle={{ color: 'var(--popover-foreground)' }}
                                    />
                                    <Area
                                        type="monotone"
                                        dataKey="Calls"
                                        stroke="#3b82f6"
                                        strokeWidth={2}
                                        fillOpacity={1}
                                        fill="url(#callTrendGradient)"
                                        activeDot={{ r: 4, fill: '#3b82f6', stroke: 'var(--card)', strokeWidth: 2 }}
                                    />
                                </AreaChart>
                            </ResponsiveContainer>
                        ) : (
                            <div className="text-center space-y-1">
                                <Clock className="w-4 h-4 mx-auto text-muted-foreground/50" />
                                <p className="text-xs font-medium text-foreground">No call trend data available</p>
                                <p className="text-[11px] text-muted-foreground">Daily activity trends will appear as calls occur.</p>
                            </div>
                        )}
                    </div>
                </div>

                {/* Modern Donut + Ranked Outcomes Breakdown */}
                {dispositionData.length > 0 ? (() => {
                    const totalOutcomes = dispositionData.reduce((acc, d) => acc + d.value, 0) || 1;
                    return (
                        <div className="p-5 rounded-lg border border-border bg-card space-y-4">
                            <div className="flex items-center justify-between border-b border-border/50 pb-3">
                                <h3 className="text-xs font-semibold text-foreground">
                                    Call outcomes
                                </h3>
                                <span className="text-xs text-muted-foreground tabular-nums">
                                    {totalOutcomes} total
                                </span>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                                <div className="h-44 relative flex items-center justify-center">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <PieChart>
                                            <Pie
                                                data={dispositionData}
                                                cx="50%"
                                                cy="50%"
                                                innerRadius={52}
                                                outerRadius={68}
                                                paddingAngle={4}
                                                cornerRadius={6}
                                                dataKey="value"
                                                stroke="none"
                                            >
                                                {dispositionData.map((entry, index) => (
                                                    <Cell key={`cell-${index}`} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                                                ))}
                                            </Pie>
                                            <Tooltip
                                                contentStyle={{
                                                    backgroundColor: 'var(--popover)',
                                                    borderColor: 'var(--border)',
                                                    borderRadius: '6px',
                                                    fontSize: '12px',
                                                    color: 'var(--popover-foreground)',
                                                    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.08)'
                                                }}
                                                itemStyle={{ color: 'var(--popover-foreground)' }}
                                                labelStyle={{ color: 'var(--popover-foreground)' }}
                                            />
                                        </PieChart>
                                    </ResponsiveContainer>
                                    <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                                        <span className="text-xl font-semibold tabular-nums text-foreground">{totalOutcomes}</span>
                                        <span className="text-[11px] text-muted-foreground">calls</span>
                                    </div>
                                </div>

                                <div className="space-y-2.5">
                                    {dispositionData.map((entry, index) => {
                                        const pct = Math.round((entry.value / totalOutcomes) * 100);
                                        return (
                                            <div key={entry.name} className="flex items-center justify-between text-xs">
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <span
                                                        className="w-2 h-2 rounded-full shrink-0"
                                                        style={{ backgroundColor: CHART_COLORS[index % CHART_COLORS.length] }}
                                                    />
                                                    <span className="text-foreground truncate">{entry.name}</span>
                                                </div>
                                                <div className="flex items-center gap-2.5 shrink-0 tabular-nums">
                                                    <span className="font-medium text-foreground">{entry.value}</span>
                                                    <span className="text-muted-foreground w-8 text-right">{pct}%</span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                    );
                })() : (
                    <div className="p-5 rounded-lg border border-border/50 bg-card shadow-2xs flex flex-col items-center justify-center text-center space-y-1.5 py-12">
                        <Phone className="w-5 h-5 text-muted-foreground/40" />
                        <p className="text-xs font-medium text-foreground">No call outcomes recorded yet</p>
                        <p className="text-[11px] text-muted-foreground">Initiate calls to view live outcome distributions.</p>
                    </div>
                )}
            </div>

            {/* Recent Activity Table & Queues */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                {/* Recent Call Activity Table */}
                <div className="lg:col-span-2 p-5 rounded-lg border border-border/50 bg-card shadow-2xs space-y-4">
                    <div className="flex items-center justify-between border-b border-border/30 pb-3">
                        <h3 className="text-xs font-semibold text-foreground tracking-wide flex items-center gap-2">
                            <Phone className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            Recent Call Activity
                        </h3>
                        <Link href="/runs" className="text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">
                            View all calls <ArrowRight className="w-3 h-3" />
                        </Link>
                    </div>

                    {recentRuns.length > 0 ? (
                        <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                                <thead>
                                    <tr className="border-b border-border/40 text-muted-foreground font-semibold text-[10px] uppercase tracking-wider">
                                        <th className="pb-2.5 px-2">Phone / Contact</th>
                                        <th className="pb-2.5 px-2">Disposition</th>
                                        <th className="pb-2.5 px-2">Duration</th>
                                        <th className="pb-2.5 px-2">Time</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border/30">
                                    {recentRuns.map((run) => {
                                        const rawPhone = (run.gathered_context as any)?.customer_phone_number || (run.initial_context as any)?.phone_number || "Direct Web";
                                        const phone = formatContactOrigin(rawPhone);
                                        const rawDisp = (run.gathered_context as any)?.mapped_call_disposition || "completed";
                                        const { label: dispLabel, className: dispClass } = getDispositionBadge(rawDisp);
                                        const duration = run.call_duration_seconds ? `${Math.floor(run.call_duration_seconds)}s` : "0s";
                                        const dateStr = run.created_at ? new Date(run.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : "Recently";

                                        return (
                                            <tr key={run.id || run.run_id} className="hover:bg-muted/20 transition-colors">
                                                <td className="py-2.5 px-2 font-medium text-foreground">{phone}</td>
                                                <td className="py-2.5 px-2">
                                                    <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-medium border ${dispClass}`}>
                                                        {dispLabel}
                                                    </span>
                                                </td>
                                                <td className="py-2.5 px-2 text-muted-foreground">{duration}</td>
                                                <td className="py-2.5 px-2 text-muted-foreground text-[11px]">{dateStr}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <div className="flex flex-col items-center justify-center text-center space-y-1.5 py-12">
                            <Clock className="w-5 h-5 text-muted-foreground/40" />
                            <p className="text-xs font-medium text-foreground">No recent calls recorded</p>
                            <p className="text-[11px] text-muted-foreground">Calls will show up here automatically when agents interact with customers.</p>
                        </div>
                    )}
                </div>

                {/* Right Column: Outbound Campaigns */}
                <div className="space-y-4">
                    {/* Active Campaigns Progress */}
                    <div className="p-5 rounded-lg border border-border/50 bg-card shadow-2xs space-y-4">
                        <div className="flex items-center justify-between border-b border-border/30 pb-3">
                            <h3 className="text-xs font-semibold text-foreground tracking-wide flex items-center gap-2">
                                <Megaphone className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                                Outbound Campaigns
                            </h3>
                            <Link href="/campaigns" className="text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">
                                Manage <ArrowRight className="w-3 h-3" />
                            </Link>
                        </div>

                        {activeCampaigns.length > 0 ? (
                            <div className="space-y-2.5">
                                {activeCampaigns.map((camp: any) => {
                                    const total = camp.total_contacts || camp.contacts_count || 1;
                                    const dialed = camp.dialed_count || camp.completed_count || 0;
                                    const pct = Math.min(100, Math.round((dialed / total) * 100));

                                    return (
                                        <Link
                                            key={camp.id || camp.campaign_id}
                                            href={`/campaigns/${camp.id || camp.campaign_id}`}
                                            className="p-3 rounded-lg border border-border/40 bg-muted/20 hover:bg-muted/40 transition-colors space-y-2 block group"
                                        >
                                            <div className="flex items-center justify-between">
                                                <span className="text-xs font-medium text-foreground group-hover:underline truncate">{camp.name || "Campaign"}</span>
                                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-muted text-muted-foreground border border-border/40 capitalize">
                                                    {camp.status || "active"}
                                                </span>
                                            </div>
                                            <div className="space-y-1">
                                                <div className="flex justify-between text-[11px] text-muted-foreground">
                                                    <span>Progress ({dialed}/{total})</span>
                                                    <span>{pct}%</span>
                                                </div>
                                                <div className="w-full h-1 bg-muted rounded-full overflow-hidden">
                                                    <div className="h-full bg-primary rounded-full transition-all duration-300" style={{ width: `${pct}%` }} />
                                                </div>
                                            </div>
                                        </Link>
                                    );
                                })}
                            </div>
                        ) : (
                            <p className="text-[11px] text-muted-foreground text-center py-4">No active campaigns running.</p>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
