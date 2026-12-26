"use client";

import { ArrowRight, ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown, Copy, Loader2, Megaphone, PanelRight, Pause, Pencil, Play, Plus, Search, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
    getCampaignsApiV1CampaignGet,
    pauseCampaignApiV1CampaignCampaignIdPausePost,
    resumeCampaignApiV1CampaignCampaignIdResumePost,
} from '@/client/sdk.gen';
import type { CampaignResponse, CampaignsResponse, WorkflowRunResponseSchema } from '@/client/types.gen';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useOptionalSidebar } from '@/components/ui/sidebar';
import { useOrganizationTimezone } from '@/hooks/useOrganizationTimezone';
import { useAuth } from '@/lib/auth';
import { buildCampaignsListTitle, useDocumentTitle } from '@/lib/pageTitle';
import { CampaignDetailSheet } from '@/components/campaigns/CampaignDetailSheet';
import { CampaignEditSheet } from '@/components/campaigns/CampaignEditSheet';
import { CampaignSplitPane } from '@/components/campaigns/CampaignSplitPane';
import { RunDetailSheet } from '@/components/workflow-runs/RunDetailSheet';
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
    useDocumentTitle(buildCampaignsListTitle(statusFilter));
    const [searchQuery, setSearchQuery] = useState('');
    const [sortBy, setSortBy] = useState<'newest' | 'active' | 'completion' | 'name'>('newest');
    const [dateRange, setDateRange] = useState<'all' | 'today' | '7d' | '30d'>('all');
    const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
    const [togglingId, setTogglingId] = useState<number | null>(null);
    const [inspectedCampaignId, setInspectedCampaignId] = useState<number | null>(null);
    const [editingCampaignId, setEditingCampaignId] = useState<number | null>(null);

    // Restore CampaignDetailSheet if returning via Back button to /campaigns#campaign=<id>
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const match = window.location.hash.match(/^#campaign=(\d+)$/);
        if (match) {
            const id = parseInt(match[1], 10);
            if (Number.isFinite(id)) {
                setInspectedCampaignId(id);
            }
        }
    }, []);
    const [inspectedRun, setInspectedRun] = useState<{ run: WorkflowRunResponseSchema; runs: WorkflowRunResponseSchema[] } | null>(null);
    const [splitView, setSplitView] = useState(true);
    const [splitMounted, setSplitMounted] = useState(true);
    const [splitOpenAnim, setSplitOpenAnim] = useState(true);
    const [splitCampaignId, setSplitCampaignId] = useState<number | null>(null);
    const [currentPage, setCurrentPage] = useState(1);
    const PAGE_SIZE = 15;

    useEffect(() => {
        if (splitView) {
            setSplitMounted(true);
            let raf2 = 0;
            const raf1 = requestAnimationFrame(() => {
                raf2 = requestAnimationFrame(() => {
                    setSplitOpenAnim(true);
                });
            });
            return () => {
                cancelAnimationFrame(raf1);
                if (raf2) cancelAnimationFrame(raf2);
            };
        } else {
            setSplitOpenAnim(false);
            const timer = setTimeout(() => setSplitMounted(false), 300);
            return () => clearTimeout(timer);
        }
    }, [splitView]);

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
        <div className="w-full px-4 sm:px-6 lg:px-10 py-5 min-h-[calc(100vh-2.75rem)] flex flex-col justify-between gap-3 bg-background text-foreground">
            <div className="flex-1 min-w-0">
                {/* Clean List Card + Auto-Dynamic Split Side Panel */}
                <div className="flex items-start">
                    <div className="flex-1 min-w-0 rounded-lg border border-border bg-card overflow-x-clip">
                        {isLoading ? (
                            <div className="divide-y divide-border/50">
                                {Array.from({ length: 8 }).map((_, i) => (
                                    <div key={i} className="px-4 py-3.5 flex items-center justify-between gap-4">
                                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                            <Skeleton className="h-3.5 w-3.5 rounded-sm shrink-0" />
                                            <Skeleton className="h-2 w-2 rounded-full shrink-0" />
                                            <div className="space-y-1.5 flex-1 max-w-[260px]">
                                                <Skeleton className="h-3.5 w-44" />
                                                <Skeleton className="h-3 w-32" />
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3 shrink-0">
                                            <div className="w-36 space-y-1.5 hidden sm:block">
                                                <Skeleton className="h-3 w-20 ml-auto" />
                                                <Skeleton className="h-1 w-full rounded-full" />
                                            </div>
                                            <Skeleton className="h-7 w-7 rounded-lg" />
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : campaigns.length === 0 ? (
                            <div className="flex items-start gap-4 p-4">
                                {/* Left: Campaigns List Skeletal Preview + Create CTA */}
                                <div className="flex-1 min-w-0 relative overflow-hidden rounded-lg border border-border bg-card min-h-[calc(100vh-140px)] flex flex-col">
                                    <div
                                        aria-hidden="true"
                                        className="w-full flex-1 divide-y divide-border opacity-35 pointer-events-none select-none"
                                    >
                                        {[
                                            { name: "Clinic Follow-up Outreach", pct: 78, status: "Running", dot: "bg-orange-500", count: "390 / 500" },
                                            { name: "Appointment Reminders — Dec", pct: 100, status: "Completed", dot: "bg-emerald-500", count: "240 / 240" },
                                            { name: "Reactivation Lead Blast", pct: 45, status: "Paused", dot: "bg-amber-500", count: "90 / 200" },
                                            { name: "Inbound Missed Call Callback", pct: 62, status: "Running", dot: "bg-orange-500", count: "124 / 200" },
                                            { name: "Feedback & NPS Survey", pct: 100, status: "Completed", dot: "bg-emerald-500", count: "150 / 150" },
                                            { name: "Annual Checkup Reminders", pct: 34, status: "Running", dot: "bg-orange-500", count: "68 / 200" },
                                            { name: "VIP Demo Follow-ups", pct: 100, status: "Completed", dot: "bg-emerald-500", count: "85 / 85" },
                                            { name: "Renewal Outreach — Q4", pct: 12, status: "Paused", dot: "bg-amber-500", count: "24 / 200" },
                                            { name: "New Patient Welcome Calls", pct: 90, status: "Running", dot: "bg-orange-500", count: "180 / 200" },
                                            { name: "Lab Report Notifications", pct: 100, status: "Completed", dot: "bg-emerald-500", count: "310 / 310" },
                                        ].map((row, idx) => (
                                            <div key={idx} className="px-5 py-4 flex items-center justify-between gap-4">
                                                <div className="min-w-0 space-y-1.5">
                                                    <div className="flex items-center gap-2.5">
                                                        <span className={`h-2 w-2 rounded-full ${row.dot}`} />
                                                        <span className="text-sm font-medium text-foreground/80">{row.name}</span>
                                                        <span className="text-[11px] rounded bg-muted px-1.5 py-0.5 text-muted-foreground">{row.status}</span>
                                                    </div>
                                                    <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                                                        <span>Voice Agent</span>
                                                        <span>·</span>
                                                        <span>Created today</span>
                                                    </div>
                                                </div>
                                                <div className="w-40 shrink-0 hidden sm:block space-y-1.5">
                                                    <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums">
                                                        <span>{row.count}</span>
                                                        <span>{row.pct}%</span>
                                                    </div>
                                                    <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                                                        <div className="h-full rounded-full bg-orange-500/70" style={{ width: `${row.pct}%` }} />
                                                    </div>
                                                </div>
                                            </div>
                                        ))}
                                    </div>

                                    <div className="absolute inset-0 bg-gradient-to-b from-background/55 via-background/80 to-background/95 backdrop-blur-[1px] flex items-center justify-center p-6">
                                        <div className="max-w-sm text-center space-y-3.5">
                                            <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-orange-500/25 bg-orange-500/10 text-orange-500 mx-auto">
                                                <Megaphone className="h-4.5 w-4.5" />
                                            </div>
                                            <div className="space-y-1">
                                                <h2 className="text-base sm:text-lg font-semibold tracking-tight text-foreground">
                                                    No campaigns yet
                                                </h2>
                                                <p className="text-xs text-muted-foreground leading-relaxed">
                                                    Upload a CSV contact list and let your AI voice agent dial, book, and retry leads automatically.
                                                </p>
                                            </div>
                                            <Button
                                                type="button"
                                                onClick={() => router.push('/campaigns/new')}
                                                className="h-8.5 px-4 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold cursor-pointer gap-1.5"
                                            >
                                                <Plus className="h-3.5 w-3.5" />
                                                Create Campaign
                                            </Button>
                                        </div>
                                    </div>
                                </div>

                                {/* Right: Independent Split Pane Empty Preview (only when Split is ON) */}
                                {splitView && (
                                    <aside className="hidden lg:flex lg:w-[400px] xl:w-[440px] shrink-0 h-[calc(100vh-140px)] rounded-xl border border-border bg-card flex-col overflow-hidden relative">
                                        <div
                                            aria-hidden="true"
                                            className="p-4 space-y-4 opacity-35 pointer-events-none select-none"
                                        >
                                            <div className="flex items-center justify-between pb-3 border-b border-border">
                                                <div className="space-y-1.5">
                                                    <div className="h-4 w-40 rounded bg-muted" />
                                                    <div className="h-2.5 w-28 rounded bg-muted/70" />
                                                </div>
                                                <div className="h-6 w-16 rounded-md bg-muted" />
                                            </div>
                                            <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                                                <div className="h-full w-3/4 rounded-full bg-orange-500/60" />
                                            </div>
                                            <div className="space-y-2.5 pt-2">
                                                {[1, 2, 3, 4, 5].map((i) => (
                                                    <div key={i} className="flex items-center justify-between py-2 border-b border-border/50">
                                                        <div className="space-y-1">
                                                            <div className="h-3 w-28 rounded bg-muted" />
                                                            <div className="h-2.5 w-20 rounded bg-muted/60" />
                                                        </div>
                                                        <div className="h-3 w-16 rounded bg-muted/80" />
                                                    </div>
                                                ))}
                                            </div>
                                        </div>

                                        <div className="absolute inset-0 bg-gradient-to-b from-background/50 via-background/80 to-background/95 backdrop-blur-[1px] flex items-center justify-center p-6 text-center">
                                            <div className="max-w-xs space-y-2">
                                                <p className="text-xs font-semibold text-foreground">
                                                    Campaign Inspector (Split View)
                                                </p>
                                                <p className="text-[11px] text-muted-foreground leading-relaxed">
                                                    Click any campaign on the left to inspect live dialing progress, call history, contact statuses, and export reports here.
                                                </p>
                                            </div>
                                        </div>
                                    </aside>
                                )}
                            </div>
                        ) : filteredCampaigns.length === 0 ? (
                            <div className="py-16 px-6 text-center space-y-2">
                                <Megaphone className="h-8 w-8 text-muted-foreground/40 mx-auto" />
                                <p className="text-sm font-medium text-foreground">
                                    No matching campaigns
                                </p>
                                <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                                    Try clearing your search or switching status tabs.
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
                                    const activeSplitId = splitCampaignId && paginatedCampaigns.some((c) => c.id === splitCampaignId) ? splitCampaignId : (paginatedCampaigns[0]?.id ?? null);
                                    const isSplitSelected = splitView && activeSplitId === campaign.id;
                                    const canTogglePause = campaign.state === 'running' || campaign.state === 'paused';
                                    const canEdit = ['created', 'running', 'paused'].includes(campaign.state);

                                    return (
                                        <div key={campaign.id} className="group transition-colors">
                                            {showDateHeader && (
                                                <div className="sticky top-0 z-10 bg-muted/95 backdrop-blur-xs border-b border-border/70 px-4 py-1.5 text-[11px] font-medium text-muted-foreground">
                                                    {dateLabel}
                                                </div>
                                            )}
                                            <div
                                                role="button"
                                                tabIndex={0}
                                                onClick={() => {
                                                    if (splitView) {
                                                        setSplitCampaignId(campaign.id);
                                                        return;
                                                    }
                                                    toggleExpand(campaign.id);
                                                }}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter' || e.key === ' ') {
                                                        e.preventDefault();
                                                        if (splitView) {
                                                            setSplitCampaignId(campaign.id);
                                                        } else {
                                                            toggleExpand(campaign.id);
                                                        }
                                                    }
                                                }}
                                                className={`px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3 transition-colors cursor-pointer ${isExpanded || isSplitSelected
                                                    ? 'bg-orange-500/12 hover:bg-orange-500/18 border-l-2 border-l-orange-500'
                                                    : 'hover:bg-muted/75 dark:hover:bg-muted/60'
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
                                                            className={`h-8 w-8 rounded-md border flex items-center justify-center transition-colors disabled:opacity-50 ${campaign.state === 'running'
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
                                                        className="h-7 w-7 rounded-lg bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 flex items-center justify-center text-white dark:text-white shadow-xs transition-colors cursor-pointer"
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
                                                                variant="ghost"
                                                                size="sm"
                                                                className="h-7 text-xs gap-1.5 bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 text-white dark:text-white hover:text-white shadow-xs cursor-pointer"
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
                    </div>

                    {splitMounted && (isLoading ? (
                        <div
                            className={`hidden xl:block shrink-0 sticky top-4 overflow-hidden transition-[width,opacity,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${splitOpenAnim
                                ? 'xl:w-[450px] 2xl:w-[500px] ml-4 opacity-100'
                                : 'w-0 xl:w-0 2xl:w-0 ml-0 opacity-0 pointer-events-none'
                                }`}
                        >
                            <aside className="flex w-full xl:w-[450px] 2xl:w-[500px] h-[calc(100vh-90px)] rounded-xl border border-border bg-card flex-col overflow-hidden shadow-xs">
                                <div className="shrink-0 px-4 py-3 border-b border-border bg-muted/20 flex items-center justify-between">
                                    <div className="space-y-1.5">
                                        <Skeleton className="h-4 w-40" />
                                        <Skeleton className="h-3 w-48" />
                                    </div>
                                    <Skeleton className="h-7 w-16 rounded-md" />
                                </div>
                                <div className="shrink-0 px-4 py-3 border-b border-border space-y-3">
                                    <Skeleton className="h-2 w-full rounded-full" />
                                    <div className="grid grid-cols-4 gap-2">
                                        <Skeleton className="h-11 rounded-lg" />
                                        <Skeleton className="h-11 rounded-lg" />
                                        <Skeleton className="h-11 rounded-lg" />
                                        <Skeleton className="h-11 rounded-lg" />
                                    </div>
                                </div>
                                <div className="flex-1 p-4 space-y-3">
                                    {Array.from({ length: 6 }).map((_, i) => (
                                        <Skeleton key={i} className="h-10 w-full rounded-lg" />
                                    ))}
                                </div>
                            </aside>
                        </div>
                    ) : (() => {
                        const idx = paginatedCampaigns.findIndex((c) => c.id === splitCampaignId);
                        const activeIdx = idx >= 0 ? idx : 0;
                        const activeSplitCampaign = paginatedCampaigns[activeIdx] || null;
                        if (!activeSplitCampaign) return null;
                        return (
                            <div
                                className={`hidden xl:block shrink-0 sticky top-4 overflow-hidden transition-[width,opacity,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${splitOpenAnim
                                    ? 'xl:w-[450px] 2xl:w-[500px] ml-4 opacity-100'
                                    : 'w-0 xl:w-0 2xl:w-0 ml-0 opacity-0 pointer-events-none'
                                    }`}
                            >
                                <CampaignSplitPane
                                    campaign={activeSplitCampaign}
                                    canPrev={activeIdx > 0}
                                    canNext={activeIdx < paginatedCampaigns.length - 1}
                                    onStep={(dir) => {
                                        const next = paginatedCampaigns[activeIdx + dir];
                                        if (next) setSplitCampaignId(next.id);
                                    }}
                                    onOpenFull={(id) => setInspectedCampaignId(id)}
                                    onEdit={(id) => setEditingCampaignId(id)}
                                    onClone={(id) => router.push(`/campaigns/new?cloneFrom=${id}`)}
                                    onTogglePause={(c) => void handleTogglePause({ stopPropagation: () => { } } as React.MouseEvent, c)}
                                    togglingPause={togglingId === activeSplitCampaign.id}
                                    onSelectRun={(run, runs) => setInspectedRun({ run, runs })}
                                    onClose={() => setSplitView(false)}
                                />
                            </div>
                        );
                    })())}
                </div>
            </div>

            {/* Floating Bottom Command Bar (Tabs + Search + Date/Sort + Pagination + Split + New Campaign) */}
            <div className="mt-auto sticky bottom-4 z-30 flex justify-center pointer-events-none pt-1">
                <div className="pointer-events-auto max-w-full rounded-xl border border-border bg-card/95 ring-1 ring-black/5 shadow-[0_14px_38px_-6px_rgba(15,23,42,0.22),0_4px_12px_-2px_rgba(15,23,42,0.08)] dark:border-zinc-700/90 dark:bg-zinc-900/95 dark:ring-white/10 dark:shadow-[0_18px_50px_rgba(0,0,0,0.85)] backdrop-blur-md px-2 py-1.5 flex flex-wrap items-center justify-center gap-1.5">
                    <div className="flex items-center gap-0.5 rounded-lg bg-muted/70 p-0.5 border border-border/60 overflow-x-auto">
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
                                    className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-md text-[11px] transition-all cursor-pointer whitespace-nowrap ${active
                                        ? 'bg-orange-500 text-white font-semibold shadow-xs'
                                        : 'text-muted-foreground hover:text-foreground hover:bg-background/60 font-medium'
                                        }`}
                                >
                                    <span>{tab.label}</span>
                                    <span className={`text-[10px] tabular-nums ${active ? 'text-white/85 font-medium' : 'text-muted-foreground/80'}`}>
                                        {tab.count}
                                    </span>
                                </button>
                            );
                        })}
                    </div>

                    <div className="relative w-32 sm:w-36">
                        <Search className="h-3 w-3 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search..."
                            className="w-full h-7 pl-6.5 pr-6 rounded-lg border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20"
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => setSearchQuery('')}
                                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                            >
                                <X className="h-3 w-3" />
                            </button>
                        )}
                    </div>

                    <div className="relative">
                        <select
                            value={dateRange}
                            onChange={(e) => setDateRange(e.target.value as 'all' | 'today' | '7d' | '30d')}
                            aria-label="Filter by date range"
                            className="h-7 pl-2 pr-6 rounded-lg border border-border bg-background text-xs text-foreground focus:outline-none cursor-pointer appearance-none"
                        >
                            <option value="all">All Time</option>
                            <option value="today">Today</option>
                            <option value="7d">7 Days</option>
                            <option value="30d">30 Days</option>
                        </select>
                        <ChevronDown className="h-3 w-3 text-muted-foreground absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>

                    <div className="relative">
                        <select
                            value={sortBy}
                            onChange={(e) => setSortBy(e.target.value as 'newest' | 'active' | 'completion' | 'name')}
                            aria-label="Sort campaigns"
                            className="h-7 pl-2 pr-6 rounded-lg border border-border bg-background text-xs text-foreground focus:outline-none cursor-pointer appearance-none"
                        >
                            <option value="newest">Newest</option>
                            <option value="active">Active</option>
                            <option value="completion">Completion %</option>
                            <option value="name">Name</option>
                        </select>
                        <ChevronDown className="h-3 w-3 text-muted-foreground absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>

                    <div className="flex items-center gap-1.5 pl-1.5 border-l border-border/80">
                        {paginatedCampaigns.length > 0 && !splitView && (
                            <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                onClick={handleToggleExpandAll}
                                className="h-7 w-7 rounded-lg shrink-0 cursor-pointer"
                                title={allVisibleExpanded ? 'Collapse all rows' : 'Expand all rows'}
                            >
                                <ChevronsUpDown className="h-3.5 w-3.5" />
                            </Button>
                        )}
                        {totalPages > 1 && (
                            <div className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-background px-1 h-7 text-xs text-muted-foreground">
                                <button
                                    type="button"
                                    disabled={safePage <= 1}
                                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                                    className="inline-flex items-center justify-center h-5 w-5 rounded-md hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer"
                                    title="Previous page"
                                >
                                    <ChevronLeft className="h-3.5 w-3.5" />
                                </button>
                                <span className="px-1.5 text-[11px] tabular-nums font-medium text-foreground/85">
                                    {safePage} / {totalPages}
                                </span>
                                <button
                                    type="button"
                                    disabled={safePage >= totalPages}
                                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                                    className="inline-flex items-center justify-center h-5 w-5 rounded-md hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer"
                                    title="Next page"
                                >
                                    <ChevronRight className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        )}
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                                setSplitView((prev) => {
                                    const next = !prev;
                                    if (next && !splitCampaignId && paginatedCampaigns.length > 0) {
                                        setSplitCampaignId(paginatedCampaigns[0].id);
                                    }
                                    return next;
                                });
                            }}
                            className={`hidden xl:inline-flex h-7 px-2.5 rounded-lg text-xs font-medium gap-1.5 transition-colors cursor-pointer ${splitView
                                ? 'border-orange-500/50 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                                : 'border-border bg-background hover:bg-muted/60 text-muted-foreground hover:text-foreground'
                                }`}
                            title="Toggle wide-screen split preview"
                        >
                            <PanelRight className="h-3.5 w-3.5" />
                            <span>Split</span>
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            onClick={() => router.push('/campaigns/new')}
                            className="h-7 px-2.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold cursor-pointer gap-1"
                        >
                            <Plus className="h-3.5 w-3.5" />
                            <span>New</span>
                        </Button>
                    </div>
                </div>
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
            <RunDetailSheet
                open={Boolean(inspectedRun)}
                onOpenChange={(next) => {
                    if (!next) setInspectedRun(null);
                }}
                run={inspectedRun?.run ?? null}
                runs={inspectedRun?.runs ?? []}
                onSelectRun={(r) => setInspectedRun((prev) => (prev ? { ...prev, run: r } : null))}
            />
        </div>
    );
}
