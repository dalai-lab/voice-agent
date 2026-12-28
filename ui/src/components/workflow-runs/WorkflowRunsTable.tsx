"use client";

import { useMemo } from "react";
import {
    ArrowDown,
    ArrowDownLeft,
    ArrowRight,
    ArrowUp,
    ArrowUpDown,
    ArrowUpRight,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Globe,
    HelpCircle,
    Loader2,
    PanelRight,
    Phone,
    PhoneCall,
    RefreshCw,
} from "lucide-react";
import { useRouter } from "next/navigation";
import React, { useEffect, useState } from "react";

import { WorkflowRunResponseSchema } from "@/client/types.gen";
import { CallTypeCell } from "@/components/CallTypeCell";
import { FilterBuilder } from "@/components/filters/FilterBuilder";
import { MediaPreviewButton, MediaPreviewDialog } from "@/components/MediaPreviewDialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { getActiveCallBadge, getDispositionBadge, formatContactOrigin, resolveCanonicalOutcome } from "@/lib/dispositionLabels";
import { isPostCallAnalyzing } from "@/lib/postCallStatus";
import { useOrganizationTimezone } from "@/hooks/useOrganizationTimezone";
import { formatDateTime } from "@/lib/dateTime";
import { ActiveFilter, FilterAttribute } from "@/types/filters";
import { RunUsagePills } from "@/components/RunUsagePills";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { useTalkarCustomer } from "@/context/TalkarCustomerContext";
import { fetchUsageByRuns, formatInrFromPaise } from "@/lib/usageCost";
import { prefetchRecordingUrls } from "@/lib/files";
import { getSwrCache, setSwrCache } from "@/lib/swrCache";
import { PciRowDrawer } from "./pci";
import { RunDetailSheet } from "./RunDetailSheet";
import { RunSplitPane } from "./RunSplitPane";
import { useOptionalSidebar } from "@/components/ui/sidebar";

export interface WorkflowRunsTableProps {
    // Data
    runs: WorkflowRunResponseSchema[];
    loading: boolean;
    error: string | null;

    // Pagination
    currentPage: number;
    totalPages: number;
    totalCount: number;
    onPageChange: (page: number) => void;

    // Filters
    availableAttributes: FilterAttribute[];
    activeFilters: ActiveFilter[];
    onFiltersChange: (filters: ActiveFilter[]) => void;
    onApplyFilters: () => void;
    onClearFilters: () => void;
    isExecutingFilters: boolean;
    hasAppliedFilters?: boolean;

    // Sorting
    sortBy?: string | null;
    sortOrder?: 'asc' | 'desc';
    onSort?: (field: string) => void;

    // Navigation & Actions
    workflowId?: number;

    // Reload & Auto-refresh
    onReload?: () => void;
    autoRefresh?: boolean;
    onAutoRefreshChange?: (enabled: boolean) => void;

    // Tab state (server-backed or client fallback)
    activeTab?: 'all' | 'completed' | 'in_progress' | 'telephony' | 'web';
    onTabChange?: (tab: 'all' | 'completed' | 'in_progress' | 'telephony' | 'web') => void;
    hideWebCallsTab?: boolean;

    // Optional customization
    title?: string;
    subtitle?: string;
    hideHeader?: boolean;
    showFilters?: boolean;
    emptyMessage?: string;
    onSplitChange?: (open: boolean) => void;
    extraDockSlot?: React.ReactNode;
    /**
     * Controls visibility of the Usage column.
     * Defaulted to false per design preference: HIDE USAGE COLUMN DONT REMOVE.
     */
    showUsageColumn?: boolean;
    /**
     * Admin override. If omitted, resolved automatically via talkar customer & admin bypass state.
     */
    isAdmin?: boolean;
    /**
     * Post-Call Intelligence schema configuration for dynamic column rendering.
     */
    postCallSchema?: Array<{ name: string; type?: string; description?: string }> | null;
    /**
     * Default view mode ('intelligence' | 'telephony').
     */
    defaultView?: 'intelligence' | 'telephony';
}

/**
 * Extracts the caller / from phone number.
 */
function getCallerNumber(run: WorkflowRunResponseSchema): string | null {
    const isOutbound = run.call_type === 'outbound';
    let val: any =
        (run as any).caller_number ||
        run.initial_context?.caller_number ||
        run.initial_context?.from_number ||
        (run as any).context_variables?.caller_number ||
        (run as any).context_variables?.from_number;

    if (!val && !isOutbound) {
        val =
            run.gathered_context?.customer_phone_number ||
            run.gathered_context?.caller_number ||
            (run as any).phone_number;
    }

    if (!val) {
        val = (run as any).phone_number;
    }

    return val && typeof val === 'string' && val.trim() ? val.trim() : null;
}

/**
 * Extracts the called / destination phone number.
 */
function getCalledNumber(run: WorkflowRunResponseSchema): string | null {
    const isOutbound = run.call_type === 'outbound';
    let val: any =
        (run as any).called_number ||
        run.initial_context?.called_number ||
        run.initial_context?.to_number ||
        (run as any).context_variables?.called_number ||
        (run as any).context_variables?.to_number;

    if (!val && isOutbound) {
        val =
            run.gathered_context?.customer_phone_number ||
            run.gathered_context?.called_number;
    }

    return val && typeof val === 'string' && val.trim() ? val.trim() : null;
}

/**
 * Resolves call duration in seconds across available fields.
 */
function getCallDuration(run: WorkflowRunResponseSchema): number | null {
    if (typeof run.cost_info?.call_duration_seconds === 'number') {
        return run.cost_info.call_duration_seconds;
    }
    if (typeof (run as any).call_duration_seconds === 'number') {
        return (run as any).call_duration_seconds;
    }
    if (typeof (run as any).duration === 'number') {
        return (run as any).duration;
    }
    return null;
}

/**
 * Clean human-readable duration format (e.g. 42s, 1m 15s).
 */
function formatCallDuration(seconds: number | null): string {
    if (seconds === null || isNaN(seconds)) return "—";
    if (seconds <= 0) return "00:00";
    const total = Math.round(seconds);
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function WorkflowRunsTable({
    runs,
    loading,
    error,
    currentPage,
    totalPages,
    totalCount,
    onPageChange,
    availableAttributes,
    activeFilters,
    onFiltersChange,
    onApplyFilters,
    onClearFilters,
    isExecutingFilters,
    hasAppliedFilters = false,
    sortBy,
    sortOrder = 'desc',
    onSort,
    workflowId,
    onReload,
    autoRefresh = true,
    onAutoRefreshChange,
    title = "Call History",
    subtitle,
    hideHeader = false,
    showFilters = true,
    emptyMessage = "No workflow runs found",
    activeTab: activeTabProp,
    onTabChange,
    hideWebCallsTab = false,
    showUsageColumn = false,
    isAdmin: isAdminProp,
    postCallSchema,
    defaultView,
    onSplitChange,
    extraDockSlot,
}: WorkflowRunsTableProps) {
    const router = useRouter();
    const [selectedRowId, setSelectedRowId] = useState<number | null>(null);
    const [internalActiveTab, setInternalActiveTab] = useState<'all' | 'completed' | 'in_progress' | 'telephony' | 'web'>('all');
    const activeTab = activeTabProp ?? internalActiveTab;

    const handleTabClick = (tabId: 'all' | 'completed' | 'in_progress' | 'telephony' | 'web') => {
        if (onTabChange) {
            onTabChange(tabId);
        } else {
            setInternalActiveTab(tabId);
        }
    };

    const [expandedRowIds, setExpandedRowIds] = useState<Set<number>>(new Set());
    const [inspectedRun, setInspectedRun] = useState<WorkflowRunResponseSchema | null>(null);
    const [splitView, setSplitView] = useState(true);
    const [splitMounted, setSplitMounted] = useState(true);
    const [splitOpenAnim, setSplitOpenAnim] = useState(true);
    const [splitRunId, setSplitRunId] = useState<number | null>(null);
    const [outcomeHelpOpen, setOutcomeHelpOpen] = useState(false);
    const outcomeHelpTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const [activeDateSection, setActiveDateSection] = useState<string | null>(null);
    const tableScrollRef = React.useRef<HTMLDivElement>(null);
    const organizationTimezone = useOrganizationTimezone();

    useEffect(() => {
        onSplitChange?.(splitView);
    }, [splitView, onSplitChange]);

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
        const updateStickyDate = () => {
            const container = tableScrollRef.current;
            if (!container) return;
            const headers = container.querySelectorAll<HTMLElement>('[data-date-section]');
            let current: string | null = null;
            headers.forEach((el) => {
                if (el.getBoundingClientRect().bottom <= 0) {
                    current = el.getAttribute('data-date-section');
                }
            });
            setActiveDateSection(current);
        };
        window.addEventListener('scroll', updateStickyDate, { passive: true, capture: true });
        updateStickyDate();
        return () => window.removeEventListener('scroll', updateStickyDate, { capture: true });
    }, [runs, activeTab]);

    const toggleRowExpand = (e: React.MouseEvent, runId: number) => {
        e.stopPropagation();
        setExpandedRowIds((prev) => {
            const next = new Set(prev);
            if (next.has(runId)) {
                next.delete(runId);
            } else {
                next.add(runId);
            }
            return next;
        });
    };

    // Determine admin status
    const { orgContext } = useOrgConfig();
    const [perRunPaise, setPerRunPaise] = useState<Record<string, number>>(
        () => getSwrCache<Record<string, number>>("runs_cost_v1") ?? {}
    );
    const [costReady, setCostReady] = useState<boolean>(
        () => Object.keys(getSwrCache<Record<string, number>>("runs_cost_v1") ?? {}).length > 0
    );
    const [costSortOrder, setCostSortOrder] = useState<'asc' | 'desc' | null>(null);
    const { isTalkarCustomer, isAdminBypass } = useTalkarCustomer();
    const isAdmin = typeof isAdminProp === 'boolean'
        ? isAdminProp
        : (isAdminBypass || (typeof window !== 'undefined' && document.cookie.includes('talkar_admin_bypass=true')) || (!isTalkarCustomer && !(typeof window !== 'undefined' && document.cookie.includes('talkar_customer=true'))));

    // Media preview dialog
    const mediaPreview = MediaPreviewDialog();

    const isWebCall = (run: WorkflowRunResponseSchema): boolean => {
        const mode = (run.mode || '').toLowerCase();
        return mode === 'web' || mode === 'webrtc' || mode === 'smallwebrtc';
    };

    // All records returned from server query are preserved
    const selectedAgentNames = useMemo(() => {
        const agentFilter = activeFilters.find((f) => f.attribute.id === "workflowId");
        const codes = (agentFilter?.value as { codes?: string[] } | undefined)?.codes;
        return codes && codes.length > 0 ? new Set(codes) : null;
    }, [activeFilters]);

    const visibleRuns = useMemo(() => {
        if (!selectedAgentNames) return runs;
        return runs.filter((run) => {
            const name = (run as any).workflow_name || `Agent #${run.workflow_id}`;
            return selectedAgentNames.has(name);
        });
    }, [runs, selectedAgentNames]);

    useEffect(() => {
        if (!splitView) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            const tag = (e.target as HTMLElement | null)?.tagName;
            if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
            if (visibleRuns.length === 0) return;
            e.preventDefault();
            const currIdx = visibleRuns.findIndex((r) => r.id === splitRunId);
            const nextIdx =
                e.key === "ArrowDown"
                    ? Math.min(visibleRuns.length - 1, currIdx < 0 ? 0 : currIdx + 1)
                    : Math.max(0, currIdx < 0 ? 0 : currIdx - 1);
            setSplitRunId(visibleRuns[nextIdx].id);
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [splitView, splitRunId, visibleRuns]);

    useEffect(() => {
        const orgId = orgContext?.organization_id;
        const runIds = visibleRuns.map((r) => r.id).filter((id) => Number.isFinite(id) && id > 0);
        if (!orgId || runIds.length === 0) {
            if (!loading && visibleRuns.length === 0) {
                setCostReady(true);
            }
            return;
        }

        let cancelled = false;
        fetchUsageByRuns(orgId, runIds)
            .then((res) => {
                if (!cancelled && res?.per_run_paise) {
                    setPerRunPaise((prev) => {
                        const merged = { ...prev, ...res.per_run_paise };
                        setSwrCache("runs_cost_v1", merged);
                        return merged;
                    });
                }
            })
            .finally(() => {
                if (!cancelled) setCostReady(true);
            });
        return () => {
            cancelled = true;
        };
    }, [orgContext?.organization_id, visibleRuns, loading]);

    const formatTimeOnly = (dateString: string) => {
        return new Date(dateString).toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
        });
    };

    const filteredRuns = React.useMemo(() => {
        const costFilter = activeFilters.find((f) => f.attribute.id === 'costRange');
        const costVal = costFilter?.value as { min?: number; max?: number } | undefined;

        let base = onTabChange
            ? visibleRuns
            : visibleRuns.filter((run) => {
                if (activeTab === 'completed') return run.is_completed;
                if (activeTab === 'in_progress') return !run.is_completed;
                if (activeTab === 'web') return isWebCall(run);
                if (activeTab === 'telephony') return !isWebCall(run);
                return true;
            });

        if (costVal && (costVal.min != null || costVal.max != null)) {
            base = base.filter((run) => {
                const rupees = (perRunPaise[String(run.id)] ?? 0) / 100;
                if (costVal.min != null && rupees < costVal.min) return false;
                if (costVal.max != null && rupees > costVal.max) return false;
                return true;
            });
        }

        const activeCostOrder = sortBy === 'cost' ? sortOrder : costSortOrder;
        if (activeCostOrder) {
            base = [...base].sort((a, b) => {
                const ca = perRunPaise[String(a.id)] ?? 0;
                const cb = perRunPaise[String(b.id)] ?? 0;
                return activeCostOrder === 'asc' ? ca - cb : cb - ca;
            });
        }

        return base;
    }, [visibleRuns, activeTab, onTabChange, activeFilters, perRunPaise, costSortOrder, sortBy, sortOrder]);

    const isFlatSorted = sortBy === 'duration' || sortBy === 'cost' || costSortOrder !== null;

    const formatDateAndTime = (dateString: string) => {
        const d = new Date(dateString);
        const datePart = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        const timePart = d.toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
        });
        return `${datePart} · ${timePart}`;
    };

    const groupedRuns = React.useMemo(() => {
        if (isFlatSorted) {
            return filteredRuns.length > 0 ? [{ dateSection: '', items: filteredRuns }] : [];
        }
        const groups: { dateSection: string; items: WorkflowRunResponseSchema[] }[] = [];
        const now = new Date();
        const todayStr = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
        const yest = new Date(now);
        yest.setDate(yest.getDate() - 1);
        const yestStr = `${yest.getFullYear()}-${yest.getMonth()}-${yest.getDate()}`;

        filteredRuns.forEach((run) => {
            const date = new Date(run.created_at);
            const dStr = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
            let section: string;
            if (dStr === todayStr) {
                section = `Today, ${date.toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' })}`;
            } else if (dStr === yestStr) {
                section = `Yesterday, ${date.toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' })}`;
            } else {
                section = date.toLocaleDateString('en-US', {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                });
            }

            const lastGroup = groups[groups.length - 1];
            if (lastGroup && lastGroup.dateSection === section) {
                lastGroup.items.push(run);
            } else {
                groups.push({ dateSection: section, items: [run] });
            }
        });
        return groups;
    }, [filteredRuns, isFlatSorted]);

    const handleRowClick = (runId: number, runWorkflowId: number) => {
        const clickedRun = visibleRuns.find((r) => r.id === runId);
        if (clickedRun && !getSwrCache(`run_detail_v1:${runId}`)) {
            setSwrCache(`run_detail_v1:${runId}`, clickedRun as unknown as Record<string, unknown>);
        }
        if (typeof window !== 'undefined') {
            try {
                sessionStorage.setItem(
                    'talkar_runs_snapshot',
                    JSON.stringify({
                        url: window.location.pathname + window.location.search,
                        scrollY: window.scrollY,
                        activeTab,
                        runs,
                        totalPages,
                        totalCount,
                        selectedRowId: runId,
                        savedAt: Date.now(),
                    })
                );
            } catch {
                // ignore storage quota errors
            }
        }
        router.push(`/workflow/${runWorkflowId}/run/${runId}`);
    };

    const rightDockControls = (
        <div className="flex items-center gap-1.5 pl-1.5 border-l border-border/80">
            {totalPages > 1 && (
                <div className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-background px-1 h-7 text-xs text-muted-foreground">
                    <button
                        type="button"
                        className="inline-flex items-center justify-center h-5 w-5 rounded-md hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer disabled:cursor-default transition-colors"
                        onClick={() => onPageChange(Math.max(1, currentPage - 1))}
                        disabled={currentPage <= 1 || loading}
                        title="Previous page"
                    >
                        <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span className="px-1.5 text-[11px] tabular-nums font-medium text-foreground/85">
                        {currentPage} / {totalPages}
                    </span>
                    <button
                        type="button"
                        className="inline-flex items-center justify-center h-5 w-5 rounded-md hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer disabled:cursor-default transition-colors"
                        onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
                        disabled={currentPage >= totalPages || loading}
                        title="Next page"
                    >
                        <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                </div>
            )}
            <Button
                variant="outline"
                size="sm"
                className={`hidden xl:inline-flex h-7 px-2.5 rounded-lg text-xs font-medium gap-1.5 transition-colors cursor-pointer ${splitView
                    ? 'border-orange-500/50 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                    : 'border-border bg-background hover:bg-muted/60 text-muted-foreground hover:text-foreground'
                    }`}
                onClick={() => {
                    setSplitView((prev) => {
                        const next = !prev;
                        if (next && !splitRunId && visibleRuns.length > 0) {
                            setSplitRunId(visibleRuns[0].id);
                        }
                        return next;
                    });
                }}
                title="Toggle wide-screen split preview"
            >
                <PanelRight className="h-3.5 w-3.5" />
                <span>Split</span>
            </Button>
            {onReload && (
                <Button
                    variant="outline"
                    size="sm"
                    className="group h-7 px-2.5 rounded-lg border-border bg-background hover:bg-muted/60 text-xs font-medium text-foreground/85 hover:text-foreground gap-1.5 transition-all cursor-pointer"
                    onClick={onReload}
                    disabled={loading}
                    title="Refresh Call Records"
                >
                    {loading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                    ) : (
                        <RefreshCw className="h-3.5 w-3.5 text-muted-foreground transition-transform duration-300 group-hover:rotate-45" />
                    )}
                    <span>{loading ? 'Refreshing' : 'Refresh'}</span>
                </Button>
            )}
            <div
                className="relative"
                onMouseEnter={() => {
                    if (outcomeHelpTimerRef.current) clearTimeout(outcomeHelpTimerRef.current);
                    setOutcomeHelpOpen(true);
                }}
                onMouseLeave={() => {
                    outcomeHelpTimerRef.current = setTimeout(() => setOutcomeHelpOpen(false), 120);
                }}
            >
                <button
                    type="button"
                    onClick={() => setOutcomeHelpOpen((prev) => !prev)}
                    aria-label="Call outcome labels guide"
                    className={`inline-flex items-center justify-center h-7 w-7 rounded-lg border transition-colors cursor-pointer ${outcomeHelpOpen
                        ? 'border-orange-500/50 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                        : 'border-border bg-background hover:bg-muted/60 text-muted-foreground hover:text-foreground'
                        }`}
                >
                    <HelpCircle className="h-3.5 w-3.5" />
                </button>
                {outcomeHelpOpen && (
                    <div className="absolute bottom-full right-0 mb-2.5 w-80 rounded-xl border border-border bg-popover/98 backdrop-blur-xl shadow-[0_16px_44px_-8px_rgba(0,0,0,0.22)] dark:shadow-[0_18px_50px_rgba(0,0,0,0.85)] p-3 text-left z-50 animate-in fade-in-0 zoom-in-95 duration-150">
                        <div className="flex items-center justify-between mb-2 pb-1.5 border-b border-border/70">
                            <span className="text-xs font-semibold text-foreground">Call Outcome Labels</span>
                            <span className="text-[10px] text-muted-foreground">Legend</span>
                        </div>
                        <div className="space-y-2 text-[11px]">
                            {[
                                { dot: 'bg-emerald-500', title: 'Call Completed / Transferred', desc: 'Call finished its goal, ended by agent, or transferred to a person.' },
                                { dot: 'bg-indigo-500', title: 'Partial / Incomplete', desc: 'Caller spoke and engaged, but hung up before completion.' },
                                { dot: 'bg-zinc-400', title: 'No Caller Speech', desc: 'Call connected, but the caller stayed silent or hung up immediately.' },
                                { dot: 'bg-amber-500', title: 'Ringing / Voicemail / Busy', desc: 'Waiting for pickup, or unanswered / voicemail.' },
                                { dot: 'bg-orange-500', title: 'On Call', desc: 'Live call answered and AI agent is speaking.' },
                                { dot: 'bg-rose-500', title: 'Call Failed / Error / DNC', desc: 'Dial failed, network/carrier error, or blocked by Do Not Call.' },
                            ].map((item) => (
                                <div key={item.title} className="flex items-start gap-2">
                                    <span className={`mt-1.5 h-1.5 w-1.5 rounded-full shrink-0 ${item.dot}`} />
                                    <div className="min-w-0">
                                        <div className="font-medium text-foreground leading-tight">{item.title}</div>
                                        <div className="text-muted-foreground leading-snug">{item.desc}</div>
                                    </div>
                                </div>
                            ))}
                        </div>
                        <div className="absolute -bottom-1.5 right-2.5 h-3 w-3 rotate-45 border-r border-b border-border bg-popover/98" />
                    </div>
                )}
            </div>
            {extraDockSlot}
        </div>
    );

    const dockTabs = (() => {
        const isPaginatedClientFallback = !onTabChange && totalCount !== undefined && totalCount > visibleRuns.length;
        return [
            {
                id: 'all' as const,
                label: 'All Calls',
                count: onTabChange
                    ? (activeTab === 'all' ? (totalCount ?? visibleRuns.length) : undefined)
                    : (totalCount ?? visibleRuns.length),
            },
            {
                id: 'completed' as const,
                label: 'Completed',
                count: onTabChange
                    ? (activeTab === 'completed' ? (totalCount ?? visibleRuns.filter(r => r.is_completed).length) : undefined)
                    : isPaginatedClientFallback ? undefined : visibleRuns.filter(r => r.is_completed).length,
            },
            {
                id: 'in_progress' as const,
                label: 'In Progress',
                count: onTabChange
                    ? (activeTab === 'in_progress' ? (totalCount ?? visibleRuns.filter(r => !r.is_completed).length) : undefined)
                    : isPaginatedClientFallback ? undefined : visibleRuns.filter(r => !r.is_completed).length,
            },
            ...(!hideWebCallsTab
                ? [
                    {
                        id: 'telephony' as const,
                        label: 'Telephony',
                        count: onTabChange
                            ? (activeTab === 'telephony' ? (totalCount ?? visibleRuns.filter(r => !isWebCall(r)).length) : undefined)
                            : isPaginatedClientFallback ? undefined : visibleRuns.filter(r => !isWebCall(r)).length,
                    },
                    {
                        id: 'web' as const,
                        label: 'Web Calls',
                        count: onTabChange
                            ? (activeTab === 'web' ? (totalCount ?? visibleRuns.filter(r => isWebCall(r)).length) : undefined)
                            : isPaginatedClientFallback ? undefined : visibleRuns.filter(r => isWebCall(r)).length,
                    },
                ]
                : []),
        ];
    })();

    const tabsStrip = (
        <div className="flex items-center gap-0.5 rounded-lg bg-muted/70 p-0.5 border border-border/60 overflow-x-auto mr-0.5">
            {dockTabs.map((tab) => {
                const isActive = activeTab === tab.id;
                const isTabBusy = isActive && (loading || isExecutingFilters);
                return (
                    <button
                        key={tab.id}
                        type="button"
                        onClick={() => handleTabClick(tab.id)}
                        className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-md text-[11px] transition-all cursor-pointer whitespace-nowrap ${isActive
                            ? "bg-orange-500 dark:bg-orange-500 text-white dark:text-white font-semibold shadow-xs"
                            : "text-muted-foreground hover:text-foreground hover:bg-background/60 font-medium"
                            }`}
                    >
                        <span>{tab.label}</span>
                        {isTabBusy ? (
                            <Loader2 className={`h-2.5 w-2.5 animate-spin ${isActive ? "text-white/90" : "text-muted-foreground"}`} />
                        ) : tab.count !== undefined ? (
                            <span className={`text-[10px] tabular-nums ${isActive ? "text-white/85 font-medium" : "text-muted-foreground/80"}`}>
                                {tab.count}
                            </span>
                        ) : null}
                    </button>
                );
            })}
        </div>
    );

    return (
        <div className="min-h-[calc(100vh-2.75rem)] flex flex-col justify-between gap-3">
            <div className="flex-1 min-w-0">
                {/* Loading / Error States (wait for initial cost fetch before showing table so Cost never pops in late) */}
                {loading || isExecutingFilters || (visibleRuns.length > 0 && !costReady) ? (
                    <div className="flex items-start">
                        <div className="flex-1 min-w-0 min-h-[calc(100vh-130px)] rounded-lg border border-border bg-card overflow-hidden">
                            <div className="bg-muted/20 border-b border-border px-3 py-2.5 grid grid-cols-12 gap-3">
                                <Skeleton className="h-3 col-span-3" />
                                <Skeleton className="h-3 col-span-3" />
                                <Skeleton className="h-3 col-span-2" />
                                <Skeleton className="h-3 col-span-2" />
                                <Skeleton className="h-3 col-span-2" />
                            </div>
                            <div className="divide-y divide-border/50">
                                {Array.from({ length: 18 }, (_, idx) => idx + 1).map((i) => (
                                    <div key={i} className="px-3 py-2.5 flex items-center justify-between gap-3">
                                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                            <Skeleton className="h-3.5 w-3.5 rounded-sm shrink-0" />
                                            <Skeleton className="h-3.5 w-28" />
                                            <Skeleton className="h-3 w-20 hidden sm:block" />
                                        </div>
                                        {!workflowId && <Skeleton className="h-3.5 w-36 hidden md:block" />}
                                        <div className="flex items-center gap-2 w-28">
                                            <Skeleton className="h-2 w-2 rounded-full shrink-0" />
                                            <Skeleton className="h-3.5 w-20" />
                                        </div>
                                        <Skeleton className="h-3.5 w-11" />
                                        <Skeleton className="h-3.5 w-10 hidden sm:block" />
                                        <Skeleton className="h-3 w-14" />
                                        <Skeleton className="h-7 w-7 rounded-lg shrink-0" />
                                    </div>
                                ))}
                            </div>
                        </div>

                        {splitMounted && (
                            <div
                                className={`hidden xl:block shrink-0 sticky top-4 overflow-hidden transition-[width,opacity,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${splitOpenAnim
                                    ? "xl:w-[380px] 2xl:w-[440px] ml-3 opacity-100"
                                    : "w-0 xl:w-0 2xl:w-0 ml-0 opacity-0 pointer-events-none"
                                    }`}
                            >
                                <aside className="flex w-full xl:w-[380px] 2xl:w-[440px] h-[calc(100vh-90px)] rounded-xl border border-border bg-card flex-col overflow-hidden shadow-xs">
                                    <div className="shrink-0 px-4 py-3 border-b border-border bg-muted/20 flex items-center justify-between gap-2">
                                        <div className="space-y-1.5">
                                            <div className="flex items-center gap-2">
                                                <Skeleton className="h-4 w-28" />
                                                <Skeleton className="h-3 w-14" />
                                            </div>
                                            <Skeleton className="h-3 w-40" />
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            <Skeleton className="h-7 w-14 rounded-md" />
                                            <Skeleton className="h-7 w-7 rounded-md" />
                                        </div>
                                    </div>
                                    <div className="shrink-0 px-4 py-3 border-b border-border space-y-2.5">
                                        <Skeleton className="h-14 w-full rounded-lg" />
                                        <div className="flex items-center justify-between">
                                            <Skeleton className="h-3 w-20" />
                                            <div className="flex items-center gap-1.5">
                                                <Skeleton className="h-6 w-6 rounded-full" />
                                                <Skeleton className="h-7 w-7 rounded-full" />
                                                <Skeleton className="h-6 w-6 rounded-full" />
                                            </div>
                                        </div>
                                    </div>
                                    <div className="shrink-0 px-4 py-2.5 border-b border-border flex items-center gap-5">
                                        <Skeleton className="h-3.5 w-16" />
                                        <Skeleton className="h-3.5 w-16" />
                                    </div>
                                    <div className="flex-1 p-4 space-y-3 overflow-hidden">
                                        <Skeleton className="h-12 w-3/4 rounded-xl" />
                                        <Skeleton className="h-10 w-2/3 rounded-xl ml-auto" />
                                        <Skeleton className="h-16 w-4/5 rounded-xl" />
                                        <Skeleton className="h-10 w-1/2 rounded-xl ml-auto" />
                                        <Skeleton className="h-14 w-3/4 rounded-xl" />
                                    </div>
                                </aside>
                            </div>
                        )}
                    </div>
                ) : error ? (
                    <div className="rounded-xl bg-destructive/10 border border-destructive/20 p-4 text-xs text-destructive font-medium">
                        {error}
                    </div>
                ) : runs.length === 0 && !hasAppliedFilters && (!activeTab || activeTab === "all") ? (
                    <div className="flex items-start gap-4">
                        {/* Left: Call History Table Frame with Ghost Rows + Empty Overlay */}
                        <div className="flex-1 min-w-0 relative overflow-hidden rounded-lg border border-border bg-card min-h-[calc(100vh-110px)] flex flex-col">
                            <div
                                aria-hidden="true"
                                className="w-full flex-1 divide-y divide-border opacity-35 pointer-events-none select-none"
                            >
                                <div className="px-4 py-2.5 bg-muted/30 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                                    <span>Contact</span>
                                    <span className="hidden md:inline">Agent</span>
                                    <span>Outcome</span>
                                    <span>Duration</span>
                                    <span className="hidden sm:inline">Cost</span>
                                    <span>Time</span>
                                </div>
                                {[
                                    { phone: "+91 98765 43210", outcome: "Call Completed", dot: "bg-emerald-500", dur: "02:14", cost: "₹14.00", time: "01:16 PM" },
                                    { phone: "+91 98201 11223", outcome: "Appointment Booked", dot: "bg-emerald-500", dur: "01:48", cost: "₹14.00", time: "12:52 PM" },
                                    { phone: "+91 99100 44556", outcome: "Voicemail Reached", dot: "bg-amber-500", dur: "00:14", cost: "₹7.00", time: "12:27 PM" },
                                    { phone: "+91 97112 77889", outcome: "Call Completed", dot: "bg-emerald-500", dur: "03:05", cost: "₹21.00", time: "11:40 AM" },
                                    { phone: "+91 96543 22110", outcome: "No Answer", dot: "bg-amber-500", dur: "00:00", cost: "—", time: "11:05 AM" },
                                    { phone: "+91 98111 33445", outcome: "Call Completed", dot: "bg-emerald-500", dur: "01:32", cost: "₹14.00", time: "10:18 AM" },
                                    { phone: "+91 97400 88211", outcome: "Lead Qualified", dot: "bg-emerald-500", dur: "02:41", cost: "₹21.00", time: "09:54 AM" },
                                    { phone: "+91 99876 54321", outcome: "Call Completed", dot: "bg-emerald-500", dur: "01:15", cost: "₹14.00", time: "09:30 AM" },
                                    { phone: "+91 98332 10987", outcome: "Line Busy", dot: "bg-amber-500", dur: "00:00", cost: "—", time: "09:12 AM" },
                                    { phone: "+91 97654 32109", outcome: "Call Completed", dot: "bg-emerald-500", dur: "01:55", cost: "₹14.00", time: "08:45 AM" },
                                    { phone: "+91 98190 22334", outcome: "Appointment Booked", dot: "bg-emerald-500", dur: "02:08", cost: "₹14.00", time: "08:20 AM" },
                                    { phone: "+91 99204 55667", outcome: "Call Completed", dot: "bg-emerald-500", dur: "01:22", cost: "₹14.00", time: "08:05 AM" },
                                ].map((row, idx) => (
                                    <div key={idx} className="px-4 py-3.5 flex items-center justify-between gap-4 text-xs">
                                        <div className="min-w-0 space-y-1">
                                            <div className="font-medium text-foreground/85 tabular-nums">{row.phone}</div>
                                            <div className="text-[11px] text-muted-foreground">Outbound · #{18890 - idx}</div>
                                        </div>
                                        <div className="hidden md:block h-3 w-28 rounded bg-muted" />
                                        <div className="inline-flex items-center gap-1.5 text-foreground/80">
                                            <span className={`h-1.5 w-1.5 rounded-full ${row.dot}`} />
                                            <span>{row.outcome}</span>
                                        </div>
                                        <span className="tabular-nums text-muted-foreground">{row.dur}</span>
                                        <span className="hidden sm:inline tabular-nums text-muted-foreground">{row.cost}</span>
                                        <span className="tabular-nums text-muted-foreground">{row.time}</span>
                                    </div>
                                ))}
                            </div>

                            <div className="absolute inset-0 bg-gradient-to-b from-background/55 via-background/80 to-background/95 backdrop-blur-[1px] flex items-center justify-center p-6">
                                <div className="max-w-sm text-center space-y-3">
                                    <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-orange-500/25 bg-orange-500/10 text-orange-500 mx-auto">
                                        <Phone className="h-4.5 w-4.5" />
                                    </div>
                                    <div className="space-y-1">
                                        <h2 className="text-base sm:text-lg font-semibold tracking-tight text-foreground">
                                            No call logs yet
                                        </h2>
                                        <p className="text-xs text-muted-foreground leading-relaxed">
                                            Inbound and outbound calls handled by your voice agents will stream into this table in real time.
                                        </p>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Right: Independent Split Pane Empty Preview (only when Split is ON) */}
                        {splitView && (
                            <aside className="hidden lg:flex lg:w-[400px] xl:w-[440px] shrink-0 h-[calc(100vh-110px)] rounded-xl border border-border bg-card flex-col overflow-hidden relative">
                                <div
                                    aria-hidden="true"
                                    className="p-4 space-y-4 opacity-35 pointer-events-none select-none"
                                >
                                    <div className="flex items-center justify-between pb-3 border-b border-border">
                                        <div className="space-y-1.5">
                                            <div className="h-4 w-32 rounded bg-muted" />
                                            <div className="h-2.5 w-44 rounded bg-muted/70" />
                                        </div>
                                        <div className="h-6 w-14 rounded-md bg-muted" />
                                    </div>
                                    <div className="rounded-lg bg-muted/40 p-3 flex items-center gap-2.5">
                                        <div className="h-7 w-7 rounded-full bg-orange-500/60 shrink-0" />
                                        <div className="flex-1 h-6 rounded bg-muted" />
                                        <div className="h-3 w-10 rounded bg-muted/70" />
                                    </div>
                                    <div className="space-y-2.5 pt-2">
                                        <div className="h-10 w-4/5 rounded-xl bg-muted/70" />
                                        <div className="h-8 w-2/3 rounded-xl bg-orange-500/20 ml-auto" />
                                        <div className="h-12 w-5/6 rounded-xl bg-muted/70" />
                                        <div className="h-9 w-3/5 rounded-xl bg-orange-500/20 ml-auto" />
                                    </div>
                                </div>

                                <div className="absolute inset-0 bg-gradient-to-b from-background/50 via-background/80 to-background/95 backdrop-blur-[1px] flex items-center justify-center p-6 text-center">
                                    <div className="max-w-xs space-y-2">
                                        <p className="text-xs font-semibold text-foreground">
                                            Call Inspector (Split View)
                                        </p>
                                        <p className="text-[11px] text-muted-foreground leading-relaxed">
                                            Click any call on the left to play Caller &amp; Agent audio tracks, search the live transcript, and review AI-extracted outcomes here.
                                        </p>
                                    </div>
                                </div>
                            </aside>
                        )}
                    </div>
                ) : visibleRuns.length === 0 ? (
                    <div className="flex flex-col items-center justify-center text-center py-16 px-6 max-w-sm mx-auto border border-border bg-card rounded-lg">
                        <Phone className="h-8 w-8 text-muted-foreground/30 stroke-1 mb-2" />
                        <p className="text-sm font-semibold text-foreground">No matching call logs</p>
                        <p className="text-xs text-muted-foreground leading-relaxed mt-1">{emptyMessage}</p>
                    </div>
                ) : (
                    <div className="flex items-start">
                        <div className={`flex-1 min-w-0 space-y-4 transition-opacity duration-150 ${loading || isExecutingFilters ? "opacity-60 pointer-events-none" : ""}`}>

                            {/* Framed Modern Table Container (single natural page scroll) */}
                            <div
                                ref={tableScrollRef}
                                className="relative w-full rounded-lg border border-border bg-card overflow-x-clip [&_[data-slot=table-container]]:overflow-visible"
                            >
                                {activeDateSection && (
                                    <div className="sticky top-0 z-20 h-0 overflow-visible pointer-events-none">
                                        <div className="bg-background/95 backdrop-blur-sm border-b border-orange-500/40 border-l-4 border-l-orange-500 px-3.5 py-2 flex items-center gap-2 text-xs shadow-2xs">
                                            <span className="font-semibold text-orange-600 dark:text-orange-400">
                                                {activeDateSection}
                                            </span>
                                        </div>
                                    </div>
                                )}
                                <div>
                                    <Table>
                                        <TableHeader>
                                            <TableRow className="bg-muted/20 border-b border-border hover:bg-transparent">
                                                {!splitView && <TableHead className="w-8 py-2.5 px-2 text-center"></TableHead>}
                                                <TableHead className={`font-medium text-xs text-muted-foreground py-2.5 whitespace-nowrap ${splitView ? "px-2" : "px-3"}`}>Contact</TableHead>
                                                {!workflowId && (
                                                    <TableHead className={`font-medium text-xs text-muted-foreground py-2.5 ${splitView ? "px-2" : "px-3"}`}>
                                                        Agent
                                                    </TableHead>
                                                )}
                                                <TableHead className={`font-medium text-xs text-muted-foreground py-2.5 whitespace-nowrap ${splitView ? "px-2" : "px-3"}`}>Outcome</TableHead>
                                                <TableHead
                                                    className={`font-medium text-xs text-muted-foreground py-2.5 cursor-pointer hover:text-foreground select-none whitespace-nowrap ${splitView ? "px-2" : "px-3"}`}
                                                    onClick={() => onSort?.('duration')}
                                                >
                                                    <div className="flex items-center gap-1">
                                                        Duration
                                                        {sortBy === 'duration' ? (
                                                            sortOrder === 'asc' ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />
                                                        ) : (
                                                            <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground/60" />
                                                        )}
                                                    </div>
                                                </TableHead>
                                                <TableHead
                                                    className={`font-medium text-xs text-muted-foreground py-2.5 cursor-pointer hover:text-foreground select-none whitespace-nowrap ${splitView ? "px-2" : "px-3"}`}
                                                    onClick={() => {
                                                        if (onSort) {
                                                            onSort('cost');
                                                        } else {
                                                            setCostSortOrder((prev) =>
                                                                prev === null ? 'desc' : prev === 'desc' ? 'asc' : null
                                                            );
                                                        }
                                                    }}
                                                >
                                                    <div className="flex items-center gap-1">
                                                        Cost
                                                        {(onSort ? sortBy === 'cost' && sortOrder === 'asc' : costSortOrder === 'asc') ? (
                                                            <ArrowUp className="h-3.5 w-3.5" />
                                                        ) : (onSort ? sortBy === 'cost' && sortOrder === 'desc' : costSortOrder === 'desc') ? (
                                                            <ArrowDown className="h-3.5 w-3.5" />
                                                        ) : (
                                                            <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground/60" />
                                                        )}
                                                    </div>
                                                </TableHead>
                                                <TableHead className={`font-medium text-xs text-muted-foreground py-2.5 whitespace-nowrap ${splitView ? "px-2" : "px-3"}`}>Time</TableHead>

                                                {/* Usage Column: Hidden per user preference (DO NOT REMOVE) */}
                                                <TableHead className={showUsageColumn ? "font-medium text-xs text-muted-foreground py-2.5 px-3 whitespace-nowrap" : "hidden"}>
                                                    Usage
                                                </TableHead>
                                                <TableHead className={splitView ? "py-2.5 px-1.5 text-right pr-2.5 w-10" : "py-2.5 px-3 text-right pr-3.5 w-14"}></TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {filteredRuns.length === 0 ? (
                                                <TableRow>
                                                    <TableCell colSpan={40} className="py-16 text-center">
                                                        <div className="flex flex-col items-center justify-center max-w-sm mx-auto space-y-2">
                                                            <Phone className="h-7 w-7 text-muted-foreground/30 stroke-1" />
                                                            <p className="text-sm font-medium text-foreground">No calls match this filter</p>
                                                            <p className="text-xs text-muted-foreground">
                                                                Try selecting another filter tab or clearing search criteria.
                                                            </p>
                                                        </div>
                                                    </TableCell>
                                                </TableRow>
                                            ) : (
                                                groupedRuns.map((group, groupIdx) => (
                                                    <React.Fragment key={`${group.dateSection || 'flat'}-${groupIdx}`}>
                                                        {group.dateSection && (
                                                            <TableRow data-date-section={group.dateSection} className="hover:bg-transparent border-y border-orange-500/30">
                                                                <TableCell colSpan={40} className="bg-orange-500/10 py-2 px-3.5 border-l-4 border-l-orange-500">
                                                                    <div className="flex items-center gap-2 text-xs">
                                                                        <span className="font-semibold text-orange-600 dark:text-orange-400">
                                                                            {group.dateSection}
                                                                        </span>
                                                                        <span className="text-muted-foreground tabular-nums">
                                                                            · {group.items.length} {group.items.length === 1 ? 'call' : 'calls'}
                                                                        </span>
                                                                    </div>
                                                                </TableCell>
                                                            </TableRow>
                                                        )}
                                                        {group.items.map((run) => {
                                                            const callerNumber = getCallerNumber(run);
                                                            const calledNumber = getCalledNumber(run);
                                                            const durationSecs = getCallDuration(run);
                                                            const isWebMode = run.mode === 'web' || run.mode === 'webrtc' || run.mode === 'smallwebrtc';
                                                            const isExpanded = expandedRowIds.has(run.id);
                                                            const activeSplitRunId = splitRunId && visibleRuns.some((r) => r.id === splitRunId) ? splitRunId : (visibleRuns[0]?.id ?? null);
                                                            const isSplitSelected = splitView && activeSplitRunId === run.id;
                                                            const hasRunPci = run.extracted_data && Object.keys(run.extracted_data).length > 0;

                                                            return (
                                                                <React.Fragment key={run.id}>
                                                                    <TableRow
                                                                        className={`cursor-pointer transition-colors border-b border-border/40 last:border-none ${selectedRowId === run.id || isExpanded || isSplitSelected
                                                                            ? "bg-orange-500/12 hover:bg-orange-500/18 border-l-2 border-l-orange-500"
                                                                            : "hover:bg-muted/75 dark:hover:bg-muted/60"
                                                                            }`}
                                                                        onMouseEnter={() => {
                                                                            prefetchRecordingUrls(run);
                                                                            router.prefetch(`/workflow/${run.workflow_id}/run/${run.id}`);
                                                                        }}
                                                                        onClick={(e) => {
                                                                            if (splitView) {
                                                                                setSplitRunId(run.id);
                                                                                return;
                                                                            }
                                                                            toggleRowExpand(e, run.id);
                                                                        }}
                                                                    >
                                                                        {/* Expand Chevron Toggle (hidden in split view) */}
                                                                        {!splitView && (
                                                                            <TableCell
                                                                                className="w-8 py-2 px-2 text-center"
                                                                                onClick={(e) => {
                                                                                    if (hasRunPci) {
                                                                                        toggleRowExpand(e, run.id);
                                                                                    }
                                                                                }}
                                                                            >
                                                                                {run.is_completed && hasRunPci ? (
                                                                                    <button
                                                                                        type="button"
                                                                                        className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                                                                                        title={isExpanded ? "Collapse summary" : "Expand quick summary"}
                                                                                    >
                                                                                        {isExpanded ? (
                                                                                            <ChevronDown className="h-3.5 w-3.5 text-foreground" />
                                                                                        ) : (
                                                                                            <ChevronRight className="h-3.5 w-3.5" />
                                                                                        )}
                                                                                    </button>
                                                                                ) : (
                                                                                    <span className="w-3.5 h-3.5 inline-block opacity-0" />
                                                                                )}
                                                                            </TableCell>
                                                                        )}

                                                                        {/* Contact: Direction badge + Customer number + Direction · #ID (inline single-row) */}
                                                                        <TableCell className={`py-2 whitespace-nowrap ${splitView ? "px-2" : "px-3"}`}>
                                                                            <div className="flex items-center gap-2">
                                                                                {isWebMode ? (
                                                                                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-sky-500/12 text-sky-600 dark:text-sky-400 shrink-0">
                                                                                        <Globe className="h-3 w-3 stroke-[2.25]" />
                                                                                    </span>
                                                                                ) : run.call_type === "inbound" ? (
                                                                                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 shrink-0" title="Inbound call">
                                                                                        <ArrowDownLeft className="h-3 w-3 stroke-[2.5]" />
                                                                                    </span>
                                                                                ) : (
                                                                                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-orange-500/12 text-orange-600 dark:text-orange-400 shrink-0" title="Outbound call">
                                                                                        <ArrowUpRight className="h-3 w-3 stroke-[2.5]" />
                                                                                    </span>
                                                                                )}
                                                                                <span className="text-[12.5px] 2xl:text-[13px] font-medium text-foreground tabular-nums select-all">
                                                                                    {isWebMode
                                                                                        ? "Web User"
                                                                                        : run.call_type === "inbound"
                                                                                            ? (callerNumber || calledNumber || "—")
                                                                                            : (calledNumber || callerNumber || "—")}
                                                                                </span>
                                                                                <span className="text-[10.5px] 2xl:text-[11px] text-muted-foreground tabular-nums">
                                                                                    {isWebMode ? "Web" : run.call_type === "inbound" ? (splitView ? "In" : "Inbound") : (splitView ? "Out" : "Outbound")} · #{run.id}
                                                                                    {(() => {
                                                                                        const initCtx = run.initial_context as Record<string, any> | undefined;
                                                                                        const attempt = initCtx?.retry_attempt;
                                                                                        if (initCtx?.is_retry || attempt) {
                                                                                            return (
                                                                                                <span className="text-amber-600 dark:text-amber-400">
                                                                                                    {" "}· Retry #{attempt || 1}
                                                                                                </span>
                                                                                            );
                                                                                        }
                                                                                        return null;
                                                                                    })()}
                                                                                </span>
                                                                            </div>
                                                                        </TableCell>

                                                                        {/* Agent Name */}
                                                                        {!workflowId && (
                                                                            <TableCell className={`py-2 ${splitView ? "px-2 max-w-[130px] 2xl:max-w-[190px]" : "px-3 max-w-[250px]"}`}>
                                                                                <span
                                                                                    className="text-[12.5px] 2xl:text-[13px] font-medium text-foreground truncate block hover:text-primary transition-colors"
                                                                                    title={(run as any).workflow_name || `Agent #${run.workflow_id}`}
                                                                                >
                                                                                    {(run as any).workflow_name || `Agent #${run.workflow_id}`}
                                                                                </span>
                                                                            </TableCell>
                                                                        )}

                                                                        {/* Outcome (Status dot + Disposition + Post-call analyzing pill) */}
                                                                        <TableCell className={`py-2 whitespace-nowrap ${splitView ? "px-2" : "px-3"}`}>
                                                                            {(() => {
                                                                                const rawDisp = resolveCanonicalOutcome(
                                                                                    run.gathered_context,
                                                                                    (run as any).disposition as string | undefined,
                                                                                );
                                                                                const badge = rawDisp
                                                                                    ? getDispositionBadge(rawDisp)
                                                                                    : run.is_completed
                                                                                        ? getDispositionBadge("completed")
                                                                                        : getActiveCallBadge(run);
                                                                                const gc = (run.gathered_context ?? {}) as Record<string, any>;
                                                                                const ext = (run.extracted_data ?? {}) as Record<string, any>;
                                                                                const rowSummary = [
                                                                                    gc.outcome_reason,
                                                                                    gc.call_outcome_reason,
                                                                                    (run as any).outcome_reason,
                                                                                    ext.outcome_reason,
                                                                                    ext.call_outcome_reason,
                                                                                ].find((v) => typeof v === "string" && v.trim().length > 0) as string | undefined;
                                                                                const analyzing = isPostCallAnalyzing(run, rowSummary);
                                                                                return (
                                                                                    <span className="inline-flex items-center gap-1.5 text-[12.5px] 2xl:text-[13px] text-foreground/90">
                                                                                        <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${badge.dotClass}`} />
                                                                                        <span>{badge.label}</span>
                                                                                        {analyzing && (
                                                                                            <span
                                                                                                className="inline-flex items-center gap-1 rounded-full bg-orange-500/10 border border-orange-500/25 px-1.5 py-0.5 text-[10px] font-medium text-orange-600 dark:text-orange-400"
                                                                                                title="Analyzing call outcome & post-call extraction"
                                                                                            >
                                                                                                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                                                                                Analyzing
                                                                                            </span>
                                                                                        )}
                                                                                    </span>
                                                                                );
                                                                            })()}
                                                                        </TableCell>

                                                                        {/* Duration */}
                                                                        <TableCell className={`py-2 whitespace-nowrap tabular-nums text-[12.5px] 2xl:text-[13px] font-medium text-foreground ${splitView ? "px-2" : "px-3"}`}>
                                                                            {formatCallDuration(durationSecs)}
                                                                        </TableCell>

                                                                        {/* Cost */}
                                                                        <TableCell className={`py-2 whitespace-nowrap tabular-nums text-[12.5px] 2xl:text-[13px] text-foreground/90 ${splitView ? "px-2" : "px-3"}`}>
                                                                            {perRunPaise[String(run.id)]
                                                                                ? formatInrFromPaise(perRunPaise[String(run.id)])
                                                                                : "—"}
                                                                        </TableCell>

                                                                        {/* Time */}
                                                                        <TableCell
                                                                            className={`py-2 whitespace-nowrap tabular-nums text-[11.5px] 2xl:text-xs text-muted-foreground ${splitView ? "px-2" : "px-3"}`}
                                                                            title={formatDateTime(run.created_at, organizationTimezone)}
                                                                        >
                                                                            {isFlatSorted
                                                                                ? formatDateAndTime(run.created_at)
                                                                                : formatTimeOnly(run.created_at)}
                                                                        </TableCell>

                                                                        {/* Actions */}
                                                                        <TableCell className={`text-right py-2 whitespace-nowrap ${splitView ? "px-1.5 pr-2.5" : "px-3 pr-3.5"}`} onClick={(e) => e.stopPropagation()}>
                                                                            <div className="inline-flex items-center justify-end">
                                                                                <Button
                                                                                    size="icon"
                                                                                    className="h-7 w-7 rounded-lg bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 text-white dark:text-white hover:text-white shadow-xs transition-colors cursor-pointer"
                                                                                    onClick={() => setInspectedRun(run)}
                                                                                    title="View Call Details"
                                                                                >
                                                                                    <ArrowRight className="h-4 w-4" />
                                                                                </Button>
                                                                            </div>
                                                                        </TableCell>
                                                                    </TableRow>

                                                                    {/* Expandable Quick-Look Row Drawer */ }
                                                            {
                                                                !splitView && isExpanded && (
                                                                    <TableRow className="hover:bg-transparent bg-muted/10 border-b border-border/60">
                                                                        <TableCell colSpan={40} className="p-0">
                                                                            <PciRowDrawer run={run} schema={postCallSchema} onOpenRun={setInspectedRun} />
                                                                        </TableCell>
                                                                    </TableRow>
                                                                )
                                                            }
                                                                </React.Fragment>
                                                );
                                                        })}
                                        </React.Fragment>
                                        ))
                                            )}
                                    </TableBody>
                                </Table>
                            </div>
                        </div>
                    </div>

                        {splitMounted && (() => {
                    const idx = visibleRuns.findIndex((r) => r.id === splitRunId);
                    const activeIdx = idx >= 0 ? idx : 0;
                    const activeSplitRun = visibleRuns[activeIdx] || null;
                    if (!activeSplitRun) return null;
                    return (
                        <div
                            className={`hidden xl:block shrink-0 sticky top-4 overflow-hidden transition-[width,opacity,transform,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${splitOpenAnim
                                ? "xl:w-[380px] 2xl:w-[440px] ml-3 opacity-100 translate-x-0"
                                : "w-0 ml-0 opacity-0 translate-x-6 pointer-events-none"
                                }`}
                        >
                            <RunSplitPane
                                run={activeSplitRun}
                                schema={postCallSchema}
                                canPrev={activeIdx > 0}
                                canNext={activeIdx < visibleRuns.length - 1}
                                onStep={(dir) => {
                                    const next = visibleRuns[activeIdx + dir];
                                    if (next) setSplitRunId(next.id);
                                }}
                                onOpenFull={(r) => setInspectedRun(r)}
                                onClose={() => setSplitView(false)}
                            />
                        </div>
                    );
                })()}
            </div>
                )}
        </div>

            {/* Floating Bottom Command Bar (Tabs + Filters + Pagination + Split + Refresh) */ }
    <div className="mt-auto sticky bottom-4 z-30 flex justify-center pointer-events-none pt-1">
        {loading && visibleRuns.length === 0 ? (
            <div className="pointer-events-auto rounded-xl border border-border bg-card/95 ring-1 ring-black/5 shadow-[0_14px_38px_-6px_rgba(15,23,42,0.22),0_4px_12px_-2px_rgba(15,23,42,0.08)] dark:border-zinc-700/90 dark:bg-zinc-900/95 dark:ring-white/10 dark:shadow-[0_18px_50px_rgba(0,0,0,0.85)] backdrop-blur-md px-2 py-1.5 flex items-center gap-2">
                <div className="flex items-center gap-1 rounded-lg bg-muted/60 p-0.5 border border-border/50">
                    <Skeleton className="h-6 w-16 rounded-md" />
                    <Skeleton className="h-6 w-16 rounded-md" />
                    <Skeleton className="h-6 w-16 rounded-md" />
                    <Skeleton className="h-6 w-14 rounded-md hidden sm:block" />
                </div>
                <Skeleton className="h-7 w-16 rounded-lg" />
                <Skeleton className="h-7 w-16 rounded-lg" />
                <div className="flex items-center gap-1.5 pl-1.5 border-l border-border/80">
                    <Skeleton className="h-7 w-16 rounded-lg hidden xl:block" />
                    <Skeleton className="h-7 w-20 rounded-lg" />
                    <Skeleton className="h-7 w-7 rounded-lg" />
                </div>
            </div>
        ) : showFilters ? (
            <FilterBuilder
                variant="pill"
                availableAttributes={availableAttributes}
                activeFilters={activeFilters}
                onFiltersChange={onFiltersChange}
                onApplyFilters={onApplyFilters}
                onClearFilters={onClearFilters}
                isExecuting={isExecutingFilters}
                hasAppliedFilters={hasAppliedFilters}
                leftSlot={tabsStrip}
                rightSlot={rightDockControls}
            />
        ) : (
            <div className="pointer-events-auto max-w-full rounded-xl border border-border bg-card/95 ring-1 ring-black/5 shadow-[0_14px_38px_-6px_rgba(15,23,42,0.22),0_4px_12px_-2px_rgba(15,23,42,0.08)] dark:border-zinc-700/90 dark:bg-zinc-900/95 dark:ring-white/10 dark:shadow-[0_18px_50px_rgba(0,0,0,0.85)] backdrop-blur-md px-2 py-1.5">
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                    {tabsStrip}
                    {rightDockControls}
                </div>
            </div>
        )}
    </div>

    {/* Media Preview Dialog */ }
    { mediaPreview.dialog }

    {/* Full-Cover Slide-Over Call Detail Sheet (zero page unload) */ }
    <RunDetailSheet
        open={Boolean(inspectedRun)}
        onOpenChange={(next) => {
            if (!next) setInspectedRun(null);
        }}
        run={inspectedRun}
        runs={visibleRuns}
        onSelectRun={setInspectedRun}
        schema={postCallSchema}
    />
        </div >
    );
}
