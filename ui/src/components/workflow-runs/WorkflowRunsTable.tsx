"use client";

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
    RefreshCw,
} from "lucide-react";
import { useRouter } from "next/navigation";
import React, { useState } from "react";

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
import { useTalkarCustomer } from "@/context/TalkarCustomerContext";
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

    // Optional customization
    title?: string;
    subtitle?: string;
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
    if (seconds <= 0) return "0s";
    const total = Math.round(seconds);
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    if (mins === 0) return `${secs}s`;
    return `${mins}m ${secs < 10 ? '0' : ''}${secs}s`;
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
    showFilters = true,
    emptyMessage = "No workflow runs found",
    activeTab: activeTabProp,
    onTabChange,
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
    const visibleRuns = runs;

    const formatTimeOnly = (dateString: string) => {
        return new Date(dateString).toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
        });
    };

    const filteredRuns = React.useMemo(() => {
        if (onTabChange) return visibleRuns;
        return visibleRuns.filter((run) => {
            if (activeTab === 'completed') return run.is_completed;
            if (activeTab === 'in_progress') return !run.is_completed;
            if (activeTab === 'web') return isWebCall(run);
            if (activeTab === 'telephony') return !isWebCall(run);
            return true;
        });
    }, [visibleRuns, activeTab, onTabChange]);

    const groupedRuns = React.useMemo(() => {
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
    }, [filteredRuns]);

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
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div className="space-y-1">
                            <div className="flex items-center gap-2.5">
                                <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">{title}</h1>
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-muted/80 text-muted-foreground tabular-nums">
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
                            {onAutoRefreshChange && (
                                <button
                                    type="button"
                                    onClick={() => onAutoRefreshChange(!autoRefresh)}
                                    className={`inline-flex items-center gap-1.5 h-8.5 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                                        autoRefresh
                                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                                            : "border-border/70 bg-card text-muted-foreground hover:bg-muted/80 hover:text-foreground"
                                    }`}
                                    title={autoRefresh ? "Auto-update is active (refreshes automatically)" : "Auto-update is paused"}
                                >
                                    <span className={`h-2 w-2 rounded-full ${autoRefresh ? "bg-emerald-500" : "bg-muted-foreground/40"}`} />
                                    <span>Auto-update {autoRefresh ? "On" : "Off"}</span>
                                </button>
                            )}
                            {onReload && (
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-8.5 px-3 rounded-lg border-border/70 hover:bg-muted/80 gap-2 text-xs font-medium shadow-2xs transition-colors"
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

            {/* Loading / Error States */}
            {loading ? (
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
                <div className="space-y-4">
                    {/* Underline Tab Bar (Stripe / Linear style) */}
                    <div className="border-b border-border flex items-center gap-6 overflow-x-auto">
                        {(
                            [
                                {
                                    id: 'all' as const,
                                    label: 'All Calls',
                                    count: activeTab === 'all' && totalCount !== undefined ? totalCount : visibleRuns.length,
                                },
                                {
                                    id: 'completed' as const,
                                    label: 'Completed',
                                    count: activeTab === 'completed' && totalCount !== undefined ? totalCount : visibleRuns.filter(r => r.is_completed).length,
                                },
                                {
                                    id: 'in_progress' as const,
                                    label: 'In Progress',
                                    count: activeTab === 'in_progress' && totalCount !== undefined ? totalCount : visibleRuns.filter(r => !r.is_completed).length,
                                },
                                {
                                    id: 'telephony' as const,
                                    label: 'Telephony',
                                    count: activeTab === 'telephony' && totalCount !== undefined ? totalCount : visibleRuns.filter(r => !isWebCall(r)).length,
                                },
                                {
                                    id: 'web' as const,
                                    label: 'Web Calls',
                                    count: activeTab === 'web' && totalCount !== undefined ? totalCount : visibleRuns.filter(r => isWebCall(r)).length,
                                },
                            ]
                        ).map((tab) => {
                            const isActive = activeTab === tab.id;
                            return (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => handleTabClick(tab.id)}
                                    className={`inline-flex items-center gap-2 pb-2.5 -mb-px text-xs transition-colors cursor-pointer whitespace-nowrap border-b-2 ${
                                        isActive
                                            ? "border-foreground text-foreground font-semibold"
                                            : "border-transparent text-muted-foreground hover:text-foreground font-medium"
                                    }`}
                                >
                                    <span>{tab.label}</span>
                                    <span className={`text-[11px] px-1.5 py-0.5 rounded-md tabular-nums ${
                                        isActive
                                            ? "bg-muted text-foreground font-medium"
                                            : "text-muted-foreground/80"
                                    }`}>
                                        {tab.count}
                                    </span>
                                </button>
                            );
                        })}
                    </div>

                    {/* Framed Modern Table Container */}
                    <div className="w-full rounded-lg border border-border bg-card overflow-hidden">
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow className="bg-muted/20 border-b border-border hover:bg-transparent">
                                        <TableHead className="w-8 py-3 px-2 text-center"></TableHead>
                                        <TableHead className="font-medium text-xs text-muted-foreground py-3 px-3.5 whitespace-nowrap">Call</TableHead>
                                        <TableHead className="font-medium text-xs text-muted-foreground py-3 px-3.5 whitespace-nowrap">Participants</TableHead>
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

                                        {/* Usage Column: Hidden per user preference (DO NOT REMOVE) */}
                                        <TableHead className={showUsageColumn ? "font-medium text-xs text-muted-foreground py-3 px-3.5 whitespace-nowrap" : "hidden"}>
                                            Usage
                                        </TableHead>
                                        <TableHead className="font-medium text-xs text-muted-foreground py-3 px-3.5 text-right pr-4 w-24 whitespace-nowrap">Actions</TableHead>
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
                                        groupedRuns.map((group) => (
                                            <React.Fragment key={group.dateSection}>
                                                <TableRow className="bg-muted/15 hover:bg-muted/15 border-y border-border/50">
                                                    <TableCell colSpan={40} className="py-2 px-4">
                                                        <div className="flex items-center gap-2 text-[11px]">
                                                            <span className="font-medium text-foreground/80">
                                                                {group.dateSection}
                                                            </span>
                                                            <span className="text-muted-foreground tabular-nums">
                                                                · {group.items.length} {group.items.length === 1 ? 'call' : 'calls'}
                                                            </span>
                                                        </div>
                                                    </TableCell>
                                                </TableRow>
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
                                                                className={`cursor-pointer hover:bg-muted/40 transition-colors border-b border-border/40 last:border-none ${selectedRowId === run.id || isExpanded ? "bg-muted/40" : ""}`}
                                                                onClick={() => handleRowClick(run.id, run.workflow_id)}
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
                                                                    {hasRunPci ? (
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

                                                                {/* Call: ID + Type + Retry */}
                                                                <TableCell className="py-2.5 px-3.5 whitespace-nowrap">
                                                                    <div className="flex flex-col gap-0.5">
                                                                        <div className="flex items-center gap-2">
                                                                            <span className="text-[13px] font-medium text-foreground tabular-nums">#{run.id}</span>
                                                                            <span className="text-[11px] text-muted-foreground">
                                                                                {isWebMode ? "Web" : run.call_type === "inbound" ? "Inbound" : "Outbound"}
                                                                            </span>
                                                                        </div>
                                                                        {(() => {
                                                                            const initCtx = run.initial_context as Record<string, any> | undefined;
                                                                            const isRetry = initCtx?.is_retry;
                                                                            const attempt = initCtx?.retry_attempt;
                                                                            const reason = initCtx?.retry_reason;
                                                                            if (isRetry || attempt) {
                                                                                return (
                                                                                    <span
                                                                                        className="text-[11px] text-amber-600 dark:text-amber-400"
                                                                                        title={reason ? `Retry #${attempt} due to ${reason}` : `Retry #${attempt}`}
                                                                                    >
                                                                                        Retry #{attempt || 1}{reason ? ` · ${reason}` : ""}
                                                                                    </span>
                                                                                );
                                                                            }
                                                                            return null;
                                                                        })()}
                                                                    </div>
                                                                </TableCell>

                                                                {/* Participants (Primary + Secondary number) */}
                                                                <TableCell className="py-2.5 px-3.5 whitespace-nowrap">
                                                                    <div className="flex flex-col gap-0.5">
                                                                        {isWebMode ? (
                                                                            <>
                                                                                <span className="text-[13px] font-medium text-foreground">Web User</span>
                                                                                <span className="text-[11px] text-muted-foreground">Web Agent</span>
                                                                            </>
                                                                        ) : (
                                                                            <>
                                                                                <span className="text-[13px] font-medium text-foreground tabular-nums select-all">
                                                                                    {calledNumber || callerNumber || "—"}
                                                                                </span>
                                                                                {callerNumber && calledNumber && (
                                                                                    <span className="text-[11px] text-muted-foreground tabular-nums select-all">
                                                                                        from {callerNumber}
                                                                                    </span>
                                                                                )}
                                                                            </>
                                                                        )}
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
                                                                        const label = rawDisp
                                                                            ? getDispositionBadge(rawDisp).label
                                                                            : run.is_completed
                                                                                ? "Completed"
                                                                                : "In Progress";
                                                                        return (
                                                                            <span className="inline-flex items-center gap-2 text-[13px] text-foreground/90">
                                                                                <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${run.is_completed ? "bg-emerald-500" : "bg-sky-500"}`} />
                                                                                {label}
                                                                            </span>
                                                                        );
                                                                    })()}
                                                                </TableCell>

                                                                {/* Duration & Time */}
                                                                <TableCell
                                                                    className="py-2.5 px-3.5 whitespace-nowrap tabular-nums"
                                                                    title={formatDateTime(run.created_at, organizationTimezone)}
                                                                >
                                                                    <div className="flex flex-col gap-0.5">
                                                                        <span className="text-[13px] font-medium text-foreground">
                                                                            {formatCallDuration(durationSecs)}
                                                                        </span>
                                                                        <span className="text-[11px] text-muted-foreground">
                                                                            {formatTimeOnly(run.created_at)}
                                                                        </span>
                                                                    </div>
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
                                                                <div className="inline-flex items-center gap-1 justify-end">
                                                                    <MediaPreviewButton
                                                                        recordingUrl={run.recording_url}
                                                                        transcriptUrl={run.transcript_url}
                                                                        runId={run.id}
                                                                        onOpenPreview={mediaPreview.openPreview}
                                                                        onSelect={setSelectedRowId}
                                                                    />
                                                                    <Button
                                                                        variant="ghost"
                                                                        size="icon"
                                                                        className="h-7 w-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
                                                                        onClick={() => handleRowClick(run.id, run.workflow_id)}
                                                                        title="View Call Details"
                                                                    >
                                                                        <ArrowRight className="h-3.5 w-3.5" />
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
                        <div className="flex items-center justify-between mt-6 px-1">
                            <p className="text-xs text-muted-foreground">
                                Page <span className="font-semibold text-foreground">{currentPage}</span> of{" "}
                                <span className="font-semibold text-foreground">{totalPages}</span>
                            </p>
                            <div className="flex items-center gap-2">
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-8 text-xs font-medium rounded-lg border-border/70 gap-1.5 shadow-2xs"
                                    onClick={() => onPageChange(currentPage - 1)}
                                    disabled={currentPage === 1}
                                >
                                    <ChevronLeft className="h-3.5 w-3.5" />
                                    Previous
                                </Button>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-8 text-xs font-medium rounded-lg border-border/70 gap-1.5 shadow-2xs"
                                    onClick={() => onPageChange(currentPage + 1)}
                                    disabled={currentPage === totalPages}
                                >
                                    Next
                                    <ChevronRight className="h-3.5 w-3.5" />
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
