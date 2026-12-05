"use client";

import { ArrowRight, Megaphone, Plus, Search, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { getCampaignsApiV1CampaignGet } from '@/client/sdk.gen';
import type { CampaignsResponse } from '@/client/types.gen';
import { Button } from '@/components/ui/button';
import { useOrganizationTimezone } from '@/hooks/useOrganizationTimezone';
import { useAuth } from '@/lib/auth';
import { formatDate } from '@/lib/dateTime';

const STATUS_STYLE: Record<string, { label: string; dot: string; pill: string }> = {
    created: {
        label: 'Draft',
        dot: 'bg-zinc-400',
        pill: 'border-border bg-muted/40 text-muted-foreground',
    },
    syncing: {
        label: 'Preparing',
        dot: 'bg-orange-500 animate-pulse',
        pill: 'border-orange-500/25 bg-orange-500/10 text-orange-600 dark:text-orange-400',
    },
    running: {
        label: 'Running',
        dot: 'bg-orange-500 animate-pulse',
        pill: 'border-orange-500/25 bg-orange-500/10 text-orange-600 dark:text-orange-400',
    },
    paused: {
        label: 'Paused',
        dot: 'bg-amber-500',
        pill: 'border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-400',
    },
    completed: {
        label: 'Completed',
        dot: 'bg-emerald-500',
        pill: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    },
    failed: {
        label: 'Failed',
        dot: 'bg-rose-500',
        pill: 'border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400',
    },
};

export default function CampaignsPage() {
    const { user, getAccessToken, redirectToLogin, loading } = useAuth();
    const organizationTimezone = useOrganizationTimezone();
    const router = useRouter();

    const [campaignsData, setCampaignsData] = useState<CampaignsResponse | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused' | 'completed' | 'draft'>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [currentPage, setCurrentPage] = useState(1);
    const PAGE_SIZE = 15;

    useEffect(() => {
        if (!loading && !user) {
            redirectToLogin();
        }
    }, [loading, user, redirectToLogin]);

    const fetchCampaigns = useCallback(async (silent = false) => {
        if (!user) return;
        if (!silent) setIsLoading(true);
        try {
            const accessToken = await getAccessToken();
            const response = await getCampaignsApiV1CampaignGet({
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                },
            });

            if (response.data) {
                setCampaignsData(response.data);
            }
        } catch (error) {
            console.error('Failed to fetch campaigns:', error);
        } finally {
            if (!silent) setIsLoading(false);
        }
    }, [user, getAccessToken]);

    useEffect(() => {
        if (loading || !user) return;
        fetchCampaigns();
    }, [loading, user, fetchCampaigns]);

    useEffect(() => {
        const hasActive = campaignsData?.campaigns.some(
            (c) => c.state === 'running' || c.state === 'syncing'
        );
        if (!hasActive) return;

        const interval = setInterval(() => {
            fetchCampaigns(true);
        }, 4000);
        const totalPages = Math.max(1, Math.ceil(filteredCampaigns.length / PAGE_SIZE));
    const safePage = Math.min(currentPage, totalPages);
    const paginatedCampaigns = useMemo(() => {
        const start = (safePage - 1) * PAGE_SIZE;
        return filteredCampaigns.slice(start, start + PAGE_SIZE);
    }, [filteredCampaigns, safePage]);

    useEffect(() => {
        setCurrentPage(1);
    }, [searchQuery, statusFilter]);

    return () => clearInterval(interval);
    }, [campaignsData, fetchCampaigns]);

    const campaigns = campaignsData?.campaigns ?? [];

    const stats = useMemo(() => {
        const total = campaigns.length;
        const active = campaigns.filter((c) => c.state === 'running' || c.state === 'syncing').length;
        const paused = campaigns.filter((c) => c.state === 'paused').length;
        const completed = campaigns.filter((c) => c.state === 'completed').length;
        const draft = campaigns.filter((c) => c.state === 'created').length;
        return { total, active, paused, completed, draft };
    }, [campaigns]);

    const filteredCampaigns = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return campaigns.filter((c) => {
            if (statusFilter === 'active' && c.state !== 'running' && c.state !== 'syncing') return false;
            if (statusFilter === 'paused' && c.state !== 'paused') return false;
            if (statusFilter === 'completed' && c.state !== 'completed') return false;
            if (statusFilter === 'draft' && c.state !== 'created') return false;
            if (
                q &&
                !c.name.toLowerCase().includes(q) &&
                !(c.workflow_name ?? '').toLowerCase().includes(q)
            ) {
                return false;
            }
            return true;
        });
    }, [campaigns, statusFilter, searchQuery]);

    const totalPages = Math.max(1, Math.ceil(filteredCampaigns.length / PAGE_SIZE));
    const safePage = Math.min(currentPage, totalPages);
    const paginatedCampaigns = useMemo(() => {
        const start = (safePage - 1) * PAGE_SIZE;
        return filteredCampaigns.slice(start, start + PAGE_SIZE);
    }, [filteredCampaigns, safePage]);

    useEffect(() => {
        setCurrentPage(1);
    }, [searchQuery, statusFilter]);

    return (
        <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 bg-background text-foreground">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-5">
                <div className="space-y-1">
                    <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                        Campaigns
                    </h1>
                    <p className="text-xs text-muted-foreground">
                        Launch and monitor outbound calling campaigns for your voice agents.
                    </p>
                </div>
                <Button
                    onClick={() => router.push('/campaigns/new')}
                    className="h-9 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-medium cursor-pointer self-start sm:self-auto"
                >
                    <Plus className="h-3.5 w-3.5 mr-1.5" />
                    New Campaign
                </Button>
            </div>

            {/* Unified KPI Strip */}
            <div className="grid grid-cols-3 divide-x divide-border rounded-lg border border-border bg-card">
                <div className="p-4 space-y-1">
                    <span className="text-xs text-muted-foreground">Total campaigns</span>
                    <p className="text-xl font-semibold tabular-nums text-foreground">{stats.total}</p>
                </div>
                <div className="p-4 space-y-1">
                    <span className="text-xs text-muted-foreground">Active</span>
                    <p className="text-xl font-semibold tabular-nums text-foreground">{stats.active}</p>
                </div>
                <div className="p-4 space-y-1">
                    <span className="text-xs text-muted-foreground">Completed</span>
                    <p className="text-xl font-semibold tabular-nums text-foreground">{stats.completed}</p>
                </div>
            </div>

            {/* Filter Tabs & Search */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="border-b border-border flex items-center gap-6 overflow-x-auto overflow-y-hidden">
                    {(
                        [
                            { id: 'all', label: 'All', count: stats.total },
                            { id: 'active', label: 'Active', count: stats.active },
                            { id: 'paused', label: 'Paused', count: stats.paused },
                            { id: 'completed', label: 'Completed', count: stats.completed },
                            { id: 'draft', label: 'Draft', count: stats.draft },
                        ] as const
                    ).map((tab) => {
                        const active = statusFilter === tab.id;
                        const totalPages = Math.max(1, Math.ceil(filteredCampaigns.length / PAGE_SIZE));
    const safePage = Math.min(currentPage, totalPages);
    const paginatedCampaigns = useMemo(() => {
        const start = (safePage - 1) * PAGE_SIZE;
        return filteredCampaigns.slice(start, start + PAGE_SIZE);
    }, [filteredCampaigns, safePage]);

    useEffect(() => {
        setCurrentPage(1);
    }, [searchQuery, statusFilter]);

    return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => setStatusFilter(tab.id)}
                                className={`pb-2.5 text-xs font-medium whitespace-nowrap transition-colors border-b-2 -mb-px flex items-center gap-1.5 cursor-pointer ${active
                                        ? 'border-orange-500 text-foreground'
                                        : 'border-transparent text-muted-foreground hover:text-foreground'
                                    }`}
                            >
                                {tab.label}
                                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                                    {tab.count}
                                </span>
                            </button>
                        );
                    })}
                </div>

                <div className="relative w-full sm:w-64">
                    <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search campaigns..."
                        className="w-full h-9 pl-8 pr-8 rounded-lg border border-border bg-card text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20"
                    />
                    {searchQuery && (
                        <button
                            type="button"
                            onClick={() => setSearchQuery('')}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    )}
                </div>
            </div>

            {/* Clean List Card */}
            <div className="rounded-lg border border-border bg-card overflow-hidden">
                {isLoading ? (
                    <div className="p-5 space-y-3">
                        {Array.from({ length: 5 }).map((_, i) => (
                            <div key={i} className="h-14 rounded bg-muted/60 animate-pulse" />
                        ))}
                    </div>
                ) : filteredCampaigns.length === 0 ? (
                    <div className="py-16 px-6 text-center space-y-2">
                        <Megaphone className="h-8 w-8 text-muted-foreground/40 mx-auto" />
                        <p className="text-sm font-medium text-foreground">
                            {campaigns.length === 0 ? 'No campaigns yet' : 'No matching campaigns'}
                        </p>
                        <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                            {campaigns.length === 0
                                ? 'Create your first outbound campaign to start reaching customers automatically.'
                                : 'Try clearing your search or switching status tabs.'}
                        </p>
                    </div>
                ) : (
                    <div className="divide-y divide-border">
                        {paginatedCampaigns.map((campaign) => {
                            const activeCount = campaign.active_count ?? 0;
                            const totalContacts = campaign.total_rows ?? 0;
                            const completedContacts =
                                campaign.connected_leads_count ?? campaign.completed_calls_count ?? 0;
                            const rawFailedContacts =
                                campaign.unreached_leads_count ?? campaign.failed_rows ?? 0;
                            const failedContacts =
                                totalContacts > 0
                                    ? Math.min(rawFailedContacts, Math.max(0, totalContacts - completedContacts))
                                    : rawFailedContacts;
                            const retriesCount = campaign.retry_attempts_count ?? 0;
                            const scheduledRetriesCount = campaign.scheduled_retries_count ?? 0;
                            const resolvedContacts = Math.min(
                                totalContacts,
                                completedContacts + failedContacts
                            );
                            const totalDials = Math.max(
                                campaign.executed_count ?? 0,
                                (campaign.completed_calls_count ?? 0) +
                                (campaign.failed_calls_count ?? 0) +
                                (campaign.unanswered_calls_count ?? 0) +
                                activeCount
                            );
                            const contactPercent =
                                totalContacts > 0
                                    ? Math.min(100, Math.round((resolvedContacts / totalContacts) * 100))
                                    : totalDials > 0
                                        ? Math.min(100, Math.round(((campaign.executed_count ?? 0) / totalDials) * 100))
                                        : 0;

                            const statusInfo = STATUS_STYLE[campaign.state] ?? {
                                label: campaign.state,
                                dot: 'bg-zinc-400',
                                pill: 'border-border bg-muted/40 text-muted-foreground',
                            };

                            return (
                                <div
                                    key={campaign.id}
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => router.push(`/campaigns/${campaign.id}`)}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            router.push(`/campaigns/${campaign.id}`);
                                        }
                                    }}
                                    className="group px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-muted/30 transition-colors cursor-pointer"
                                >
                                    {/* Left: Status Dot + Campaign + Agent + Date */}
                                    <div className="min-w-0 flex-1 flex items-start gap-3">
                                        <span className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${statusInfo.dot}`} title={statusInfo.label} />
                                        <div className="min-w-0 space-y-0.5">
                                            <div className="flex items-center gap-2">
                                                <span className="text-sm font-medium text-foreground truncate">
                                                    {campaign.name}
                                                </span>
                                                <span className="text-[11px] text-muted-foreground shrink-0">
                                                    {statusInfo.label}
                                                </span>
                                            </div>
                                            <p className="text-xs text-muted-foreground truncate">
                                                {campaign.workflow_name} · {formatDate(campaign.created_at, organizationTimezone)}
                                            </p>
                                        </div>
                                    </div>

                                    {/* Right: Minimal Progress + Arrow */}
                                    <div className="flex items-center gap-5 shrink-0">
                                        <div className="w-full md:w-52 space-y-1.5">
                                            <div className="flex items-center justify-between text-xs tabular-nums">
                                                <span className="text-foreground font-medium">
                                                    {totalContacts > 0
                                                        ? `${resolvedContacts} / ${totalContacts}`
                                                        : `${campaign.executed_count ?? 0} / ${totalDials}`}
                                                </span>
                                                <span className="text-muted-foreground">
                                                    {contactPercent}%
                                                </span>
                                            </div>
                                            <div className="w-full bg-muted h-1 rounded-full overflow-hidden">
                                                <div
                                                    className="bg-orange-500 h-full rounded-full transition-all duration-300"
                                                    style={{ width: `${contactPercent}%` }}
                                                />
                                            </div>
                                        </div>

                                        <ArrowRight className="h-4 w-4 text-muted-foreground/60 group-hover:text-foreground group-hover:translate-x-0.5 transition-all hidden md:block" />
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
                {filteredCampaigns.length > PAGE_SIZE && (
                    <div className="flex items-center justify-between border-t border-border px-5 py-3 text-xs text-muted-foreground">
                        <span className="tabular-nums">
                            Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredCampaigns.length)} of {filteredCampaigns.length}
                        </span>
                        <div className="flex items-center gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={safePage <= 1}
                                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                                className="h-7 px-2.5 text-xs"
                            >
                                Previous
                            </Button>
                            <span className="tabular-nums text-[11px]">
                                Page {safePage} of {totalPages}
                            </span>
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={safePage >= totalPages}
                                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                                className="h-7 px-2.5 text-xs"
                            >
                                Next
                            </Button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
