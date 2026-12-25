"use client";

import { ArrowRight, ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown, Copy, Loader2, Megaphone, Pause, Pencil, Play, Plus, Search, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

import {
    getCampaignsApiV1CampaignGet,
    pauseCampaignApiV1CampaignCampaignIdPausePost,
    resumeCampaignApiV1CampaignCampaignIdResumePost,
} from '@/client/sdk.gen';
import type { CampaignsResponse } from '@/client/types.gen';
import { Button } from '@/components/ui/button';
import { useOrganizationTimezone } from '@/hooks/useOrganizationTimezone';
import { useAuth } from '@/lib/auth';
import { CampaignDetailSheet } from '@/components/campaigns/CampaignDetailSheet';
import { CampaignEditSheet } from '@/components/campaigns/CampaignEditSheet';
import { getSwrCache, setSwrCache } from '@/lib/swrCache';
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

    const cachedCampaigns = getSwrCache<CampaignsResponse>('campaigns_list_v1');
    const [campaignsData, setCampaignsData] = useState<CampaignsResponse | null>(cachedCampaigns);
    const [isLoading, setIsLoading] = useState(!cachedCampaigns);
    const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused' | 'completed' | 'draft'>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [sortBy, setSortBy] = useState<'newest' | 'active' | 'completion' | 'name'>('newest');
    const [dateRange, setDateRange] = useState<'all' | 'today' | '7d' | '30d'>('all');
    const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
    const [togglingId, setTogglingId] = useState<number | null>(null);
    const [inspectedCampaignId, setInspectedCampaignId] = useState<number | null>(null);
    const [editingCampaignId, setEditingCampaignId] = useState<number | null>(null);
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
                setSwrCache('campaigns_list_v1', response.data);
            }
        } catch (error) {
            console.error('Failed to fetch campaigns:', error);
        } finally {
            if (!silent) setIsLoading(false);
        }
    }, [user, getAccessToken]);

    useEffect(() => {
        if (loading || !user) return;
        fetchCampaigns(Boolean(getSwrCache<CampaignsResponse>('campaigns_list_v1')));
    }, [loading, user, fetchCampaigns]);

    useEffect(() => {
        const hasActive = campaignsData?.campaigns.some(
            (c) => c.state === 'running' || c.state === 'syncing'
        );
        if (!hasActive) return;

        const interval = setInterval(() => {
            fetchCampaigns(true);
        }, 4000);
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

    const toggleExpand = useCallback((id: number) => {
        setExpandedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    const handleTogglePause = useCallback(async (
        e: React.MouseEvent,
        campaign: CampaignsResponse['campaigns'][number]
    ) => {
        e.stopPropagation();
        if (togglingId === campaign.id) return;
        setTogglingId(campaign.id);
        try {
            const accessToken = await getAccessToken();
            const isRunning = campaign.state === 'running';
            const res = isRunning
                ? await pauseCampaignApiV1CampaignCampaignIdPausePost({
                    path: { campaign_id: campaign.id },
                    headers: { Authorization: `Bearer ${accessToken}` },
                })
                : await resumeCampaignApiV1CampaignCampaignIdResumePost({
                    path: { campaign_id: campaign.id },
                    headers: { Authorization: `Bearer ${accessToken}` },
                });

            if (res.error) {
                toast.error(isRunning ? 'Failed to pause campaign' : 'Failed to resume campaign');
            } else {
                toast.success(isRunning ? 'Campaign paused' : 'Campaign resumed');
                await fetchCampaigns(true);
            }
        } catch {
            toast.error('Failed to update campaign status');
        } finally {
            setTogglingId(null);
        }
    }, [togglingId, getAccessToken, fetchCampaigns]);

    const filteredCampaigns = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        const now = Date.now();
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);

        const filtered = campaigns.filter((c) => {
            if (statusFilter === 'active' && c.state !== 'running' && c.state !== 'syncing') return false;
            if (statusFilter === 'paused' && c.state !== 'paused') return false;
            if (statusFilter === 'completed' && c.state !== 'completed') return false;
            if (statusFilter === 'draft' && c.state !== 'created') return false;
            if (dateRange !== 'all') {
                const createdMs = new Date(c.created_at).getTime();
                if (dateRange === 'today' && createdMs < startOfToday.getTime()) return false;
                if (dateRange === '7d' && createdMs < now - 7 * 86400_000) return false;
                if (dateRange === '30d' && createdMs < now - 30 * 86400_000) return false;
            }
            if (
                q &&
                !c.name.toLowerCase().includes(q) &&
                !(c.workflow_name ?? '').toLowerCase().includes(q)
            ) {
                return false;
            }
            return true;
        });

        const getCompletion = (c: CampaignsResponse['campaigns'][number]) => {
            const total = c.total_rows ?? 0;
            if (total <= 0) return 0;
            const resolved = (c.connected_leads_count ?? c.completed_calls_count ?? 0) + (c.unreached_leads_count ?? c.failed_rows ?? 0);
            return Math.min(100, Math.round((resolved / total) * 100));
        };

        return [...filtered].sort((a, b) => {
            if (sortBy === 'name') return a.name.localeCompare(b.name);
            if (sortBy === 'completion') return getCompletion(b) - getCompletion(a);
            if (sortBy === 'active') {
                const aActive = (a.state === 'running' || a.state === 'syncing' ? 1 : 0);
                const bActive = (b.state === 'running' || b.state === 'syncing' ? 1 : 0);
                if (bActive !== aActive) return bActive - aActive;
                return (b.active_count ?? 0) - (a.active_count ?? 0);
            }
            return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        });
    }, [campaigns, statusFilter, searchQuery, sortBy, dateRange]);

    const totalPages = Math.max(1, Math.ceil(filteredCampaigns.length / PAGE_SIZE));
    const safePage = Math.min(currentPage, totalPages);
    const paginatedCampaigns = useMemo(() => {
        const start = (safePage - 1) * PAGE_SIZE;
        return filteredCampaigns.slice(start, start + PAGE_SIZE);
    }, [filteredCampaigns, safePage]);

    const allVisibleExpanded = paginatedCampaigns.length > 0 && paginatedCampaigns.every((c) => expandedIds.has(c.id));

    const handleToggleExpandAll = useCallback(() => {
        setExpandedIds((prev) => {
            const next = new Set(prev);
            if (allVisibleExpanded) {
                paginatedCampaigns.forEach((c) => next.delete(c.id));
            } else {
                paginatedCampaigns.forEach((c) => next.add(c.id));
            }
            return next;
        });
    }, [allVisibleExpanded, paginatedCampaigns]);

    useEffect(() => {
        setCurrentPage(1);
    }, [searchQuery, statusFilter, dateRange, sortBy]);

    return (
        <div className="w-full px-4 sm:px-6 lg:px-10 py-5 space-y-4 bg-background text-foreground">
            {/* Compact Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                    <Megaphone className="h-4 w-4 text-orange-500 shrink-0" />
                    <h1 className="text-lg font-semibold tracking-tight text-foreground">
                        Campaigns
                    </h1>
                </div>
                <Button
                    size="sm"
                    onClick={() => router.push('/campaigns/new')}
                    className="h-8 px-3 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-medium cursor-pointer"
                >
                    <Plus className="h-3.5 w-3.5 mr-1.5" />
                    New Campaign
                </Button>
            </div>

            {/* Filter Tabs & Search */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-0">
                <div className="flex items-center gap-5 overflow-x-auto overflow-y-hidden">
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

                <div className="flex items-center gap-1.5 w-full sm:w-auto shrink-0">
                    <div className="relative flex-1 sm:w-44">
                        <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search..."
                            className="w-full h-8 pl-8 pr-7 rounded-lg border border-border bg-card text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20"
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => setSearchQuery('')}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        )}
                    </div>

                    <div className="relative">
                        <select
                            value={dateRange}
                            onChange={(e) => setDateRange(e.target.value as 'all' | 'today' | '7d' | '30d')}
                            aria-label="Filter by date range"
                            className="h-8 pl-2.5 pr-7 rounded-lg border border-border bg-card text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20 cursor-pointer appearance-none"
                        >
                            <option value="all">All Time</option>
                            <option value="today">Today</option>
                            <option value="7d">7 Days</option>
                            <option value="30d">30 Days</option>
                        </select>
                        <ChevronDown className="h-3 w-3 text-muted-foreground absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>

                    <div className="relative">
                        <select
                            value={sortBy}
                            onChange={(e) => setSortBy(e.target.value as 'newest' | 'active' | 'completion' | 'name')}
                            aria-label="Sort campaigns"
                            className="h-8 pl-2.5 pr-7 rounded-lg border border-border bg-card text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20 cursor-pointer appearance-none"
                        >
                            <option value="newest">Newest</option>
                            <option value="active">Active</option>
                            <option value="completion">Completion %</option>
                            <option value="name">Name</option>
                        </select>
                        <ChevronDown className="h-3 w-3 text-muted-foreground absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>

                    {paginatedCampaigns.length > 0 && (
                        <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            onClick={handleToggleExpandAll}
                            className="h-8 w-8 rounded-lg shrink-0"
                            title={allVisibleExpanded ? 'Collapse all rows' : 'Expand all rows'}
                            aria-label={allVisibleExpanded ? 'Collapse all rows' : 'Expand all rows'}
                        >
                            <ChevronsUpDown className="h-3.5 w-3.5" />
                        </Button>
                    )}
                    {totalPages > 1 && (
                        <div className="hidden sm:inline-flex items-center rounded-lg border border-border bg-card px-1 h-8 text-xs text-muted-foreground">
                            <Button
                                size="icon"
                                variant="ghost"
                                className="h-6 w-6 cursor-pointer"
                                disabled={safePage <= 1}
                                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                                title="Previous page"
                            >
                                <ChevronLeft className="h-3.5 w-3.5" />
                            </Button>
                            <span className="px-1.5 text-[11px] tabular-nums">
                                {safePage} / {totalPages}
                            </span>
                            <Button
                                size="icon"
                                variant="ghost"
                                className="h-6 w-6 cursor-pointer"
                                disabled={safePage >= totalPages}
                                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                                title="Next page"
                            >
                                <ChevronRight className="h-3.5 w-3.5" />
                            </Button>
                        </div>
                    )}
                </div>
            </div>

            {/* Clean List Card (single natural page scroll) */}
            <div className="rounded-lg border border-border bg-card overflow-x-clip">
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
                        {paginatedCampaigns.map((campaign, idx) => {
                            const dateLabel = formatDate(campaign.created_at, organizationTimezone);
                            const prevDateLabel = idx > 0
                                ? formatDate(paginatedCampaigns[idx - 1].created_at, organizationTimezone)
                                : null;
                            const showDateHeader = idx === 0 || dateLabel !== prevDateLabel;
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

                            const isExpanded = expandedIds.has(campaign.id);
                            const canTogglePause = campaign.state === 'running' || campaign.state === 'paused';
                            const canEdit = ['created', 'running', 'paused'].includes(campaign.state);

                            return (
                                <div key={campaign.id} className="group transition-colors">
                                    {showDateHeader && (
                                        <div className="sticky top-0 z-10 bg-muted/95 backdrop-blur-xs border-b border-border/70 px-5 py-1.5 text-[11px] font-medium text-muted-foreground">
                                            {dateLabel}
                                        </div>
                                    )}
                                    <div
                                        role="button"
                                        tabIndex={0}
                                        onClick={() => toggleExpand(campaign.id)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter' || e.key === ' ') {
                                                e.preventDefault();
                                                toggleExpand(campaign.id);
                                            }
                                        }}
                                        className={`px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 transition-colors cursor-pointer ${isExpanded
                                            ? 'bg-orange-500/10 border-l-2 border-l-orange-500'
                                            : 'hover:bg-muted/30'
                                            }`}
                                    >
                                        {/* Left: Chevron + Status Dot + Campaign + Agent + Date */}
                                        <div className="min-w-0 flex-1 flex items-start gap-2.5">
                                            <ChevronDown
                                                className={`mt-1 h-4 w-4 text-muted-foreground shrink-0 transition-transform duration-200 ${isExpanded ? 'rotate-180 text-foreground' : ''
                                                    }`}
                                            />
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

                                        {/* Right: Progress + Inline Actions + Open */}
                                        <div className="flex items-center gap-3 shrink-0">
                                            <div className="w-full md:w-44 space-y-1.5">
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

                                            {canTogglePause ? (
                                                <button
                                                    type="button"
                                                    onClick={(e) => handleTogglePause(e, campaign)}
                                                    disabled={togglingId === campaign.id}
                                                    title={campaign.state === 'running' ? 'Pause campaign' : 'Resume campaign'}
                                                    className={`h-8 w-8 rounded-md border flex items-center justify-center transition-colors disabled:opacity-50 ${
                                                        campaign.state === 'running'
                                                            ? 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20'
                                                            : 'border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400 hover:bg-orange-500/20'
                                                    }`}
                                                >
                                                    {togglingId === campaign.id ? (
                                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                    ) : campaign.state === 'running' ? (
                                                        <Pause className="h-3.5 w-3.5" />
                                                    ) : (
                                                        <Play className="h-3.5 w-3.5" />
                                                    )}
                                                </button>
                                            ) : (
                                                <div className="h-8 w-8 shrink-0" aria-hidden="true" />
                                            )}

                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    router.push(`/campaigns/new?cloneFrom=${campaign.id}`);
                                                }}
                                                title="Clone campaign"
                                                className="h-8 w-8 rounded-md border border-border bg-background hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors"
                                            >
                                                <Copy className="h-3.5 w-3.5" />
                                            </button>

                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setInspectedCampaignId(campaign.id);
                                                }}
                                                title="Open campaign details"
                                                className="h-8 w-8 rounded-md hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors"
                                            >
                                                <ArrowRight className="h-4 w-4" />
                                            </button>
                                        </div>
                                    </div>

                                    {isExpanded && (
                                        <div className="px-5 pb-4 pt-1 bg-muted/20 border-t border-border/60 space-y-3">
                                            {totalContacts > 0 && (() => {
                                                const connectedPct = Math.round((completedContacts / totalContacts) * 100);
                                                const activePct = Math.round((Math.min(activeCount, Math.max(0, totalContacts - resolvedContacts)) / totalContacts) * 100);
                                                const retriesPct = Math.round((Math.min(scheduledRetriesCount, Math.max(0, totalContacts - resolvedContacts - activeCount)) / totalContacts) * 100);
                                                const failedPct = Math.round((failedContacts / totalContacts) * 100);
                                                return (
                                                    <div className="pt-2 space-y-1.5">
                                                        <div className="h-3.5 w-full rounded-lg border border-border/60 bg-muted/70 p-0.5 overflow-hidden flex gap-0.5">
                                                            {connectedPct > 0 && (
                                                                <div
                                                                    className="h-full rounded-[5px] bg-emerald-500 transition-all duration-300"
                                                                    style={{ width: `${connectedPct}%` }}
                                                                    title={`Connected: ${completedContacts}`}
                                                                />
                                                            )}
                                                            {activePct > 0 && (
                                                                <div
                                                                    className="h-full rounded-[5px] bg-sky-500 animate-[pulse_3s_ease-in-out_infinite] transition-all duration-300"
                                                                    style={{ width: `${activePct}%` }}
                                                                    title={`In-Flight: ${activeCount}`}
                                                                />
                                                            )}
                                                            {retriesPct > 0 && (
                                                                <div
                                                                    className="h-full rounded-[5px] bg-amber-500 transition-all duration-300"
                                                                    style={{ width: `${retriesPct}%` }}
                                                                    title={`Retries Queued: ${scheduledRetriesCount}`}
                                                                />
                                                            )}
                                                            {failedPct > 0 && (
                                                                <div
                                                                    className="h-full rounded-[5px] bg-rose-500 transition-all duration-300"
                                                                    style={{ width: `${failedPct}%` }}
                                                                    title={`Unreached / Failed: ${failedContacts}`}
                                                                />
                                                            )}
                                                        </div>
                                                    </div>
                                                );
                                            })()}

                                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                                                <div className="rounded-md border border-border/70 bg-card px-3 py-2">
                                                    <div className="text-[11px] text-muted-foreground">Connected</div>
                                                    <div className="text-sm font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                                                        {completedContacts}
                                                    </div>
                                                </div>
                                                <div className="rounded-md border border-border/70 bg-card px-3 py-2">
                                                    <div className="text-[11px] text-muted-foreground">In-Flight Now</div>
                                                    <div className="text-sm font-semibold tabular-nums text-sky-600 dark:text-sky-400">
                                                        {activeCount}
                                                    </div>
                                                </div>
                                                <div className="rounded-md border border-border/70 bg-card px-3 py-2">
                                                    <div className="text-[11px] text-muted-foreground">Retries</div>
                                                    <div className="text-sm font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                                                        {retriesCount}
                                                        {scheduledRetriesCount > 0 && (
                                                            <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
                                                                ({scheduledRetriesCount} queued)
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                                <div className="rounded-md border border-border/70 bg-card px-3 py-2">
                                                    <div className="text-[11px] text-muted-foreground">Unreached / Failed</div>
                                                    <div className="text-sm font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                                                        {failedContacts}
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground pt-1">
                                                <div className="flex flex-wrap items-center gap-4 tabular-nums">
                                                    <span>Total Dials: <strong className="text-foreground font-medium">{totalDials}</strong></span>
                                                    <span>Answered: <strong className="text-foreground font-medium">{campaign.completed_calls_count ?? 0}</strong></span>
                                                    <span>Unanswered: <strong className="text-foreground font-medium">{campaign.unanswered_calls_count ?? 0}</strong></span>
                                                    <span>Failed Calls: <strong className="text-foreground font-medium">{campaign.failed_calls_count ?? 0}</strong></span>
                                                </div>

                                                <div className="flex items-center gap-2">
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        className="h-7 text-xs gap-1.5"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            router.push(`/campaigns/new?cloneFrom=${campaign.id}`);
                                                        }}
                                                    >
                                                        <Copy className="h-3 w-3" />
                                                        Clone
                                                    </Button>
                                                    {canEdit && (
                                                        <Button
                                                            variant="outline"
                                                            size="sm"
                                                            className="h-7 text-xs gap-1.5"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setEditingCampaignId(campaign.id);
                                                            }}
                                                        >
                                                            <Pencil className="h-3 w-3" />
                                                            Edit
                                                        </Button>
                                                    )}
                                                    <Button
                                                        variant="default"
                                                        size="sm"
                                                        className="h-7 text-xs gap-1.5"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setInspectedCampaignId(campaign.id);
                                                        }}
                                                    >
                                                        View Details
                                                        <ArrowRight className="h-3 w-3" />
                                                    </Button>
                                                </div>
                                            </div>
                                        </div>
                                    )}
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
            <CampaignDetailSheet
                open={Boolean(inspectedCampaignId)}
                onOpenChange={(next) => {
                    if (!next) setInspectedCampaignId(null);
                }}
                campaignId={inspectedCampaignId}
            />
            <CampaignEditSheet
                open={Boolean(editingCampaignId)}
                onOpenChange={(next) => {
                    if (!next) setEditingCampaignId(null);
                }}
                campaignId={editingCampaignId}
                onSaved={() => void fetchCampaigns(true)}
            />
        </div>
    );
}
