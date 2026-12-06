"use client";

import { useMemo } from "react";
import {
    ArrowDown,
    ArrowRight,
    ArrowUp,
    ArrowUpDown,
    Calendar,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Globe,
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { getDispositionBadge, formatContactOrigin } from "@/lib/dispositionLabels";
import { useOrganizationTimezone } from "@/hooks/useOrganizationTimezone";
import { formatDateTime } from "@/lib/dateTime";
import { ActiveFilter, FilterAttribute } from "@/types/filters";
import { RunUsagePills } from "@/components/RunUsagePills";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { useTalkarCustomer } from "@/context/TalkarCustomerContext";
import { fetchUsageByRuns, formatInrFromPaise } from "@/lib/usageCost";
import { PciRowDrawer } from "./pci";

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
    const [activeDateSection, setActiveDateSection] = useState<string | null>(null);
    const tableScrollRef = React.useRef<HTMLDivElement>(null);
    const organizationTimezone = useOrganizationTimezone();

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
    const [perRunPaise, setPerRunPaise] = useState<Record<string, number>>({});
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
        const orgId = orgContext?.organization_id;
        const runIds = visibleRuns.map((r) => r.id).filter((id) => Number.isFinite(id) && id > 0);
        if (!orgId || runIds.length === 0) return;

        let cancelled = false;
        fetchUsageByRuns(orgId, runIds).then((res) => {
            if (!cancelled && res?.per_run_paise) {
                setPerRunPaise(res.per_run_paise);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [orgContext?.organization_id, visibleRuns]);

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

        if (costVal && (costVal.min !== undefined || costVal.max !== undefined)) {
            base = base.filter((run) => {
                const rupees = (perRunPaise[String(run.id)] ?? 0) / 100;
                if (costVal.min !== undefined && rupees < costVal.min) return false;
                if (costVal.max !== undefined && rupees > costVal.max) return false;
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

    return (
        <div className="space-y-6">
            {/* Title and Filters */}
            {showFilters && (
                <div className="space-y-4">
                    {!hideHeader && (
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-5">
                            <div className="space-y-1">
                                <div className="flex items-center gap-2.5">
                                    <PhoneCall className="h-5 w-5 text-orange-500 shrink-0" />
                                    <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-muted text-muted-foreground tabular-nums">
                                        {(isAdmin ? totalCount : visibleRuns.length).toLocaleString()} {(isAdmin ? totalCount : visibleRuns.length) === 1 ? 'call' : 'calls'}
                                    </span>
                                </div>
                                <p className="text-xs text-muted-foreground">
                                    {subtitle || (isAdmin
                                        ? `Showing ${runs.length} of ${totalCount} total calls across all active agents`
                                        : `Showing ${visibleRuns.length} calls across active agents`)}
                                </p>
                            </div>
                            <div className="flex items-center gap-2 self-start sm:self-auto">
                                {onReload && (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-9 px-3.5 rounded-lg border-border bg-card hover:bg-muted gap-1.5 text-xs font-medium cursor-pointer"
                                        onClick={onReload}
                                        disabled={loading}
                                        title="Refresh Call Records"
                                    >
                                        <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                                        <span>Refresh</span>
                                    </Button>
                                )}
                            </div>
                        </div>
                    )}
                    <FilterBuilder
                        availableAttributes={availableAttributes}
                        activeFilters={activeFilters}
                        onFiltersChange={onFiltersChange}
                        onApplyFilters={onApplyFilters}
                        onClearFilters={onClearFilters}
                        isExecuting={isExecutingFilters}
                        hasAppliedFilters={hasAppliedFilters}
                    />
                </div>
            )}

            {/* Underline Tab Bar (always visible, even when empty or loading) */}
            <div className="border-b border-border flex items-center gap-6 overflow-x-auto overflow-y-hidden">
                {(() => {
                    const isPaginatedClientFallback = !onTabChange && totalCount !== undefined && totalCount > visibleRuns.length;
                    return (
                        [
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
                        ]
                    );
                })().map((tab) => {
                    const isActive = activeTab === tab.id;
                    const isTabBusy = isActive && (loading || isExecutingFilters);
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            onClick={() => handleTabClick(tab.id)}
                            className={`inline-flex items-center gap-2 pb-2.5 -mb-px text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 ${isActive
                                ? "border-foreground text-foreground font-semibold"
                                : "border-transparent text-muted-foreground hover:text-foreground font-medium"
                                }`}
                        >
                            <span>{tab.label}</span>
                            {isTabBusy ? (
                                <span
                                    aria-label="Loading"
                                    className="inline-block h-3.5 w-3.5 rounded-full border-2 border-orange-500/25 border-t-orange-500 animate-spin"
                                />
                            ) : tab.count !== undefined ? (
                                <span className={`text-[11px] px-1.5 py-0.5 rounded-md tabular-nums ${isActive
                                    ? "bg-muted text-foreground font-medium"
                                    : "text-muted-foreground/80"
                                    }`}>
                                    {tab.count}
                                </span>
                            ) : null}
                        </button>
                    );
                })}
            </div>

            {/* Loading / Error States */}
            {loading && runs.length === 0 ? (
                <div className="space-y-3">
                    {[1, 2, 3, 4].map((i) => (
                        <div key={i} className="h-12 rounded-lg bg-muted/40 border border-border/50" />
                    ))}
                </div>
            ) : error ? (
                <div className="rounded-xl bg-destructive/10 border border-destructive/20 p-4 text-xs text-destructive font-medium">
                    {error}
                </div>
            ) : visibleRuns.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-16 px-6 max-w-sm mx-auto border border-border bg-card rounded-lg">
                    <Phone className="h-8 w-8 text-muted-foreground/30 stroke-1 mb-2" />
                    <p className="text-sm font-semibold text-foreground">No call logs found</p>
                    <p className="text-xs text-muted-foreground leading-relaxed mt-1">{emptyMessage}</p>
                </div>
            ) : (
                <div className={`space-y-4 transition-opacity duration-150 ${loading || isExecutingFilters ? "opacity-60 pointer-events-none" : ""}`}>

                    {/* Framed Modern Table Container */}
                    <div
                        ref={tableScrollRef}
                        onScroll={(e) => {
                            const container = e.currentTarget;
                            const headers = container.querySelectorAll<HTMLElement>('[data-date-section]');
                            const top = container.getBoundingClientRect().top;
                            let current: string | null = null;
                            headers.forEach((el) => {
                                if (el.getBoundingClientRect().top < top) {
                                    current = el.getAttribute('data-date-section');
                                }
                            });
                            if (current !== activeDateSection) {
                                setActiveDateSection(current);
                            }
                        }}
                        className="relative w-full rounded-lg border border-border bg-card max-h-[calc(100vh-260px)] overflow-y-auto overflow-x-auto [&_[data-slot=table-container]]:overflow-visible"
                    >
                        {activeDateSection && (
                            <div className="sticky top-0 z-20 bg-orange-500/15 backdrop-blur-xs border-b border-orange-500/40 border-l-4 border-l-orange-500 px-4 py-2.5 flex items-center gap-2 text-xs">
                                <span className="font-semibold text-orange-600 dark:text-orange-400">
                                    {activeDateSection}
                                </span>
                            </div>
                        )}
                        <div>
                            <Table>
                                <TableHeader>
                                    <TableRow className="bg-muted/20 border-b border-border hover:bg-transparent">
                                        <TableHead className="w-8 py-3 px-2 text-center"></TableHead>
                                        <TableHead className="font-medium text-xs text-muted-foreground py-3 px-3.5 whitespace-nowrap">Contact</TableHead>
                                        {!workflowId && (
                                            <TableHead className="font-medium text-xs text-muted-foreground py-3 px-3.5">
                                                Agent
                                            </TableHead>
                                        )}
                                        <TableHead className="font-medium text-xs text-muted-foreground py-3 px-3.5 whitespace-nowrap">Outcome</TableHead>
                                        <TableHead
                                            className="font-medium text-xs text-muted-foreground py-3 px-3.5 cursor-pointer hover:text-foreground select-none whitespace-nowrap"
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
                                            className="font-medium text-xs text-muted-foreground py-3 px-3.5 cursor-pointer hover:text-foreground select-none whitespace-nowrap"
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
                                        <TableHead className="font-medium text-xs text-muted-foreground py-3 px-3.5 whitespace-nowrap">Time</TableHead>

                                        {/* Usage Column: Hidden per user preference (DO NOT REMOVE) */}
                                        <TableHead className={showUsageColumn ? "font-medium text-xs text-muted-foreground py-3 px-3.5 whitespace-nowrap" : "hidden"}>
                                            Usage
                                        </TableHead>
                                        <TableHead className="py-3 px-3.5 text-right pr-4 w-20"></TableHead>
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
                                                        <TableCell colSpan={40} className="bg-orange-500/10 py-2.5 px-4 border-l-4 border-l-orange-500">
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
                                                    const hasRunPci = run.extracted_data && Object.keys(run.extracted_data).length > 0;

                                                    return (
                                                        <React.Fragment key={run.id}>
                                                            <TableRow
                                                                className={`cursor-pointer hover:bg-muted/40 transition-colors border-b border-border/40 last:border-none ${selectedRowId === run.id || isExpanded ? "bg-orange-500/10 border-l-2 border-l-orange-500" : ""}`}
                                                                onClick={(e) => toggleRowExpand(e, run.id)}
                                                            >
                                                                {/* Expand Chevron Toggle */}
                                                                <TableCell
                                                                    className="w-8 py-3 px-2 text-center"
                                                                    onClick={(e) => {
                                                                        if (hasRunPci) {
                                                                            toggleRowExpand(e, run.id);
                                                                        }
                                                                    }}
                                                                >
                                                                    {run.is_completed && hasRunPci ? (
                                                                        <button
                                                                            type="button"
                                                                            className="p-1 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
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

                                                                {/* Contact: Customer number + Direction · #ID */}
                                                                <TableCell className="py-2.5 px-3.5 whitespace-nowrap">
                                                                    <div className="flex flex-col gap-0.5">
                                                                        <span className="text-[13px] font-medium text-foreground tabular-nums select-all">
                                                                            {isWebMode ? "Web User" : (calledNumber || callerNumber || "—")}
                                                                        </span>
                                                                        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                                                                            <span>{isWebMode ? "Web" : run.call_type === "inbound" ? "Inbound" : "Outbound"}</span>
                                                                            <span>·</span>
                                                                            <span>#{run.id}</span>
                                                                            {(() => {
                                                                                const initCtx = run.initial_context as Record<string, any> | undefined;
                                                                                const attempt = initCtx?.retry_attempt;
                                                                                if (initCtx?.is_retry || attempt) {
                                                                                    return (
                                                                                        <span className="text-amber-600 dark:text-amber-400">
                                                                                            · Retry #{attempt || 1}
                                                                                        </span>
                                                                                    );
                                                                                }
                                                                                return null;
                                                                            })()}
                                                                        </div>
                                                                    </div>
                                                                </TableCell>

                                                                {/* Agent Name */}
                                                                {!workflowId && (
                                                                    <TableCell className="py-2.5 px-3.5 max-w-[260px]">
                                                                        <span
                                                                            className="text-[13px] font-medium text-foreground truncate block hover:text-primary transition-colors"
                                                                            title={(run as any).workflow_name || `Agent #${run.workflow_id}`}
                                                                        >
                                                                            {(run as any).workflow_name || `Agent #${run.workflow_id}`}
                                                                        </span>
                                                                    </TableCell>
                                                                )}

                                                                {/* Outcome (Status dot + Disposition) */}
                                                                <TableCell className="py-2.5 px-3.5 whitespace-nowrap">
                                                                    {(() => {
                                                                        const rawDisp =
                                                                            (run.gathered_context?.mapped_call_disposition as string | undefined) ||
                                                                            ((run as any).disposition as string | undefined) ||
                                                                            (run.gathered_context?.call_disposition as string | undefined) ||
                                                                            (run.gathered_context?.disposition as string | undefined);
                                                                        const badge = rawDisp
                                                                            ? getDispositionBadge(rawDisp)
                                                                            : run.is_completed
                                                                                ? getDispositionBadge("completed")
                                                                                : { label: "In Progress", dotClass: "bg-orange-500 animate-pulse" };
                                                                        return (
                                                                            <span className="inline-flex items-center gap-2 text-[13px] text-foreground/90">
                                                                                <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${badge.dotClass}`} />
                                                                                {badge.label}
                                                                            </span>
                                                                        );
                                                                    })()}
                                                                </TableCell>

                                                                {/* Duration */}
                                                                <TableCell className="py-2.5 px-3.5 whitespace-nowrap tabular-nums text-[13px] font-medium text-foreground">
                                                                    {formatCallDuration(durationSecs)}
                                                                </TableCell>

                                                                {/* Cost */}
                                                                <TableCell className="py-2.5 px-3.5 whitespace-nowrap tabular-nums text-[13px] text-foreground/90">
                                                                    {perRunPaise[String(run.id)]
                                                                        ? formatInrFromPaise(perRunPaise[String(run.id)])
                                                                        : "—"}
                                                                </TableCell>

                                                                {/* Time */}
                                                                <TableCell
                                                                    className="py-2.5 px-3.5 whitespace-nowrap tabular-nums text-xs text-muted-foreground"
                                                                    title={formatDateTime(run.created_at, organizationTimezone)}
                                                                >
                                                                    {isFlatSorted
                                                                        ? formatDateAndTime(run.created_at)
                                                                        : formatTimeOnly(run.created_at)}
                                                                </TableCell>

                                                                {/* Usage Cell: Hidden per user preference (DO NOT REMOVE) */}
                                                                <TableCell className={showUsageColumn ? "py-3 px-3.5" : "hidden"}>
                                                                    <RunUsagePills
                                                                        usageInfo={run.usage_info}
                                                                        costInfo={run.cost_info}
                                                                        logs={(run as any).logs}
                                                                        showEmpty
                                                                    />
                                                                </TableCell>

                                                                {/* Actions */}
                                                                <TableCell className="text-right pr-4 py-3 px-3.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                                                    <div className="inline-flex items-center justify-end">
                                                                        <Button
                                                                            variant="outline"
                                                                            size="icon"
                                                                            className="h-8 w-8 rounded-lg border-border/70 text-muted-foreground hover:text-orange-500 hover:border-orange-500/50 hover:bg-orange-500/10 transition-colors"
                                                                            onClick={() => handleRowClick(run.id, run.workflow_id)}
                                                                            title="View Call Details"
                                                                        >
                                                                            <ArrowRight className="h-4 w-4" />
                                                                        </Button>
                                                                    </div>
                                                                </TableCell>
                                                            </TableRow>

                                                            {/* Expandable Quick-Look Row Drawer */}
                                                            {isExpanded && (
                                                                <TableRow className="hover:bg-transparent bg-muted/10 border-b border-border/60">
                                                                    <TableCell colSpan={40} className="p-0">
                                                                        <PciRowDrawer run={run} schema={postCallSchema} />
                                                                    </TableCell>
                                                                </TableRow>
                                                            )}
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

                    {/* Pagination */}
                    {totalPages > 1 && (
                        <div className="flex items-center justify-between border-t border-border px-5 py-3 text-xs text-muted-foreground">
                            <span className="tabular-nums">
                                {totalCount !== undefined
                                    ? `${totalCount.toLocaleString()} total`
                                    : `Page ${currentPage} of ${totalPages}`}
                            </span>
                            <div className="flex items-center gap-2">
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-7 px-2.5 text-xs"
                                    onClick={() => onPageChange(Math.max(1, currentPage - 1))}
                                    disabled={currentPage <= 1}
                                >
                                    <ChevronLeft className="h-3.5 w-3.5 mr-1" />
                                    Previous
                                </Button>
                                <span className="tabular-nums text-[11px]">
                                    Page {currentPage} of {totalPages}
                                </span>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-7 px-2.5 text-xs"
                                    onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
                                    disabled={currentPage >= totalPages}
                                >
                                    Next
                                    <ChevronRight className="h-3.5 w-3.5 ml-1" />
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* Media Preview Dialog */}
            {mediaPreview.dialog}
        </div>
    );
}
