"use client";

import { ChevronLeft, ChevronRight, Download, Globe } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useState, Fragment } from 'react';
import TimezoneSelect, { type ITimezoneOption } from 'react-timezone-select';
import { toast } from 'sonner';

import { downloadUsageRunsReportApiV1OrganizationsUsageRunsReportGet, getDailyUsageBreakdownApiV1OrganizationsUsageDailyBreakdownGet, getPreferencesApiV1OrganizationsPreferencesGet, getUsageHistoryApiV1OrganizationsUsageRunsGet, getWorkflowsSummaryApiV1WorkflowSummaryGet, savePreferencesApiV1OrganizationsPreferencesPut } from '@/client/sdk.gen';
import type { DailyUsageBreakdownResponse, OrganizationPreferences, UsageHistoryResponse, WorkflowRunUsageResponse, WorkflowSummaryResponse } from '@/client/types.gen';
import { CallTypeCell } from '@/components/CallTypeCell';
import { DailyUsageTable } from '@/components/DailyUsageTable';
import { FilterBuilder } from '@/components/filters/FilterBuilder';
import { MediaPreviewButton, MediaPreviewDialog } from '@/components/MediaPreviewDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { useUserConfig } from '@/context/UserConfigContext';
import { detailFromError } from '@/lib/apiError';
import { useAuth } from '@/lib/auth';
import { formatDateTime, getLocalTimezone } from '@/lib/dateTime';
import { formatDispositionLabel, getDispositionColor, mergeDispositionSlices, resolveCanonicalOutcome } from '@/lib/dispositionLabels';
import { usageFilterAttributes } from '@/lib/filterAttributes';
import { decodeFiltersFromURL, encodeFiltersToURL } from '@/lib/filters';
import type { ActiveFilter, DateRangeValue, FilterAttribute, NumberFilterOption } from '@/types/filters';
import { RunUsagePills } from '@/components/RunUsagePills';


const buildAgentFilterAttributes = (
    agentOptions: NumberFilterOption[] | null,
    isLoadingAgentOptions: boolean
): FilterAttribute[] => {
    return usageFilterAttributes.map(attribute => {
        if (attribute.id !== 'workflowId') {
            return attribute;
        }

        return {
            ...attribute,
            label: 'Agent',
            type: 'numberSelect',
            config: {
                ...attribute.config,
                placeholder: 'Select an agent',
                numberSelectLabel: 'Agent',
                ...(agentOptions || isLoadingAgentOptions
                    ? {
                        numberSelectOptions: agentOptions ?? [],
                        numberSelectOptionsLoading: isLoadingAgentOptions,
                    }
                    : {}),
            },
        } satisfies FilterAttribute;
    });
};

const COLORS = ['#0088FE', '#00C49F', '#FFBB28', '#FF8042', '#8884d8'];

export default function UsagePage() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const { organizationPricing } = useUserConfig();
    const auth = useAuth();

    // Usage history state
    const [usageHistory, setUsageHistory] = useState<UsageHistoryResponse | null>(null);
    const [isLoadingHistory, setIsLoadingHistory] = useState(false);
    const [currentPage, setCurrentPage] = useState(() => {
        const pageParam = searchParams.get('page');
        return pageParam ? parseInt(pageParam, 10) : 1;
    });
    const [isExecutingFilters, setIsExecutingFilters] = useState(false);
    const [isDownloadingReport, setIsDownloadingReport] = useState(false);
    const [expandedRunId, setExpandedRunId] = useState<number | null>(null);
    const [agentFilterOptions, setAgentFilterOptions] = useState<NumberFilterOption[] | null>(null);
    const [isLoadingAgentFilterOptions, setIsLoadingAgentFilterOptions] = useState(false);
    const availableUsageFilterAttributes = useMemo(
        () => buildAgentFilterAttributes(agentFilterOptions, isLoadingAgentFilterOptions),
        [agentFilterOptions, isLoadingAgentFilterOptions]
    );

    // Daily usage breakdown state (only for paid orgs)
    const [dailyUsage, setDailyUsage] = useState<DailyUsageBreakdownResponse | null>(null);
    const [isLoadingDaily, setIsLoadingDaily] = useState(false);

    // Initialize filters from URL. `activeFilters` tracks the in-progress
    // edits in the FilterBuilder; `appliedFilters` is what's actually been
    // committed via Apply (and what drives fetching + the download button).
    const [activeFilters, setActiveFilters] = useState<ActiveFilter[]>(() => {
        return decodeFiltersFromURL(searchParams, availableUsageFilterAttributes);
    });
    const [appliedFilters, setAppliedFilters] = useState<ActiveFilter[]>(() => {
        return decodeFiltersFromURL(searchParams, availableUsageFilterAttributes);
    });

    // Media preview dialog
    const mediaPreview = MediaPreviewDialog();

    // Timezone state - initialize with empty string to avoid hydration mismatch
    const localTimezone = getLocalTimezone();
    const [selectedTimezone, setSelectedTimezone] = useState<ITimezoneOption | string>('');
    const [savingTimezone, setSavingTimezone] = useState(false);
    const [preferences, setPreferences] = useState<OrganizationPreferences>({});
    const [preferencesLoading, setPreferencesLoading] = useState(true);
    const timezoneSelectId = useId(); // Stable ID for react-select to prevent hydration mismatch

    // Translate the FilterBuilder state into the query-param shape the
    // backend expects. Shared between the listing fetch and the CSV export
    // so they stay in lockstep.
    const buildUsageQueryParams = (filters?: ActiveFilter[]) => {
        let filterParam: string | undefined;
        let startDate = '';
        let endDate = '';

        if (filters && filters.length > 0) {
            const dateRangeFilter = filters.find(f => f.attribute.id === 'dateRange');
            if (dateRangeFilter && dateRangeFilter.value) {
                const dateValue = dateRangeFilter.value as DateRangeValue;
                if (dateValue.from) startDate = dateValue.from.toISOString();
                if (dateValue.to) endDate = dateValue.to.toISOString();
            }

            const otherFilters = filters.filter(f => f.attribute.id !== 'dateRange');
            if (otherFilters.length > 0) {
                const filterData = otherFilters.map(filter => ({
                    attribute: filter.attribute.id,
                    type: filter.attribute.type === 'numberSelect' ? 'number' : filter.attribute.type,
                    value: filter.value,
                }));
                filterParam = JSON.stringify(filterData);
            }
        }

        return {
            ...(startDate && { start_date: startDate }),
            ...(endDate && { end_date: endDate }),
            ...(filterParam && { filters: filterParam }),
        };
    };

    // Fetch usage history
    const fetchUsageHistory = useCallback(async (page: number, filters?: ActiveFilter[]) => {
        if (!auth.isAuthenticated) return;
        setIsLoadingHistory(true);
        try {
            const response = await getUsageHistoryApiV1OrganizationsUsageRunsGet({
                query: {
                    page,
                    limit: 50,
                    ...buildUsageQueryParams(filters),
                },
            });

            if (response.data) {
                setUsageHistory(response.data);
            }
        } catch (error) {
            console.error('Failed to fetch usage history:', error);
        } finally {
            setIsLoadingHistory(false);
        }
    }, [auth.isAuthenticated]);

    // Fetch daily usage breakdown
    const fetchDailyUsage = useCallback(async () => {
        if (!auth.isAuthenticated || !organizationPricing?.price_per_second_usd) return;

        setIsLoadingDaily(true);
        try {
            const response = await getDailyUsageBreakdownApiV1OrganizationsUsageDailyBreakdownGet({
                query: { days: 7 },
            });

            if (response.data) {
                setDailyUsage(response.data);
            }
        } catch (error) {
            console.error('Failed to fetch daily usage:', error);
        } finally {
            setIsLoadingDaily(false);
        }
    }, [auth.isAuthenticated, organizationPricing]);

    const fetchAgentFilterOptions = useCallback(async () => {
        if (!auth.isAuthenticated) return;

        setIsLoadingAgentFilterOptions(true);
        try {
            const response = await getWorkflowsSummaryApiV1WorkflowSummaryGet({
                query: {
                    status: 'active',
                },
            });
            if (response.error) {
                throw new Error(detailFromError(response.error, 'Failed to load agents'));
            }

            const options = [...(response.data ?? [])]
                .sort((a: WorkflowSummaryResponse, b: WorkflowSummaryResponse) => (
                    a.name.localeCompare(b.name) || a.id - b.id
                ))
                .map((workflow: WorkflowSummaryResponse) => ({
                    label: `${workflow.name || 'Untitled Agent'} (#${workflow.id})`,
                    value: workflow.id,
                }));
            setAgentFilterOptions(options);
        } catch (error) {
            console.error('Failed to fetch agent filter options:', error);
            setAgentFilterOptions(null);
        } finally {
            setIsLoadingAgentFilterOptions(false);
        }
    }, [auth.isAuthenticated]);

    const fetchPreferences = useCallback(async () => {
        if (!auth.isAuthenticated) return;

        setPreferencesLoading(true);
        try {
            const response = await getPreferencesApiV1OrganizationsPreferencesGet();
            const nextPreferences = response.data || {};
            setPreferences(nextPreferences);
            setSelectedTimezone(nextPreferences.timezone || localTimezone);
        } catch (error) {
            console.error('Failed to fetch organization preferences:', error);
            setSelectedTimezone(localTimezone);
        } finally {
            setPreferencesLoading(false);
        }
    }, [auth.isAuthenticated, localTimezone]);

    // Download a CSV of all runs matching the current filters.
    const handleDownloadReport = async () => {
        if (!auth.isAuthenticated) return;
        setIsDownloadingReport(true);
        try {
            const response = await downloadUsageRunsReportApiV1OrganizationsUsageRunsReportGet({
                query: buildUsageQueryParams(appliedFilters),
                parseAs: 'blob',
            });

            if (response.data) {
                const blob = response.data as Blob;
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'usage_runs_report.csv';
                document.body.appendChild(a);
                a.click();
                a.remove();
                window.URL.revokeObjectURL(url);
            } else {
                toast.error('Failed to download report');
            }
        } catch (error) {
            console.error('Failed to download usage report:', error);
            toast.error('Failed to download report');
        } finally {
            setIsDownloadingReport(false);
        }
    };

    // Handle timezone change
    const handleTimezoneChange = async (timezone: ITimezoneOption | string) => {
        setSelectedTimezone(timezone);
        setSavingTimezone(true);
        const previousTimezone = preferences.timezone || localTimezone;
        try {
            const tzValue = typeof timezone === 'string' ? timezone : timezone.value;
            const response = await savePreferencesApiV1OrganizationsPreferencesPut({
                body: {
                    ...preferences,
                    timezone: tzValue,
                },
            });
            if (response.error) {
                throw new Error('Failed to save timezone');
            }
            setPreferences(response.data || { ...preferences, timezone: tzValue });
        } catch (error) {
            console.error('Failed to save timezone:', error);
            setSelectedTimezone(previousTimezone);
        } finally {
            setSavingTimezone(false);
        }
    };

    // Update timezone when organization preferences load.
    useEffect(() => {
        fetchPreferences();
    }, [fetchPreferences]);

    useEffect(() => {
        fetchAgentFilterOptions();
    }, [fetchAgentFilterOptions]);

    useEffect(() => {
        setActiveFilters(currentFilters => {
            let changed = false;
            const nextFilters = currentFilters.map(filter => {
                const updatedAttribute = availableUsageFilterAttributes.find(
                    attribute => attribute.id === filter.attribute.id
                );

                if (!updatedAttribute || updatedAttribute === filter.attribute) {
                    return filter;
                }

                changed = true;
                return {
                    ...filter,
                    attribute: updatedAttribute,
                };
            });

            return changed ? nextFilters : currentFilters;
        });
    }, [availableUsageFilterAttributes]);

    // Initial load - fetch when auth becomes available
    useEffect(() => {
        if (auth.isAuthenticated) {
            fetchUsageHistory(currentPage, appliedFilters);
        }
    }, [auth.isAuthenticated, currentPage, appliedFilters, fetchUsageHistory]);

    // Fetch daily usage when organizationPricing becomes available
    useEffect(() => {
        if (auth.isAuthenticated && organizationPricing?.price_per_second_usd) {
            fetchDailyUsage();
        }
    }, [auth.isAuthenticated, organizationPricing, fetchDailyUsage]);

    // Update URL with query parameters
    const updateUrlParams = useCallback((params: { page?: number; filters?: ActiveFilter[] }) => {
        const newParams = new URLSearchParams();

        if (params.page !== undefined) {
            newParams.set('page', params.page.toString());
        }

        // Add filters to URL if present
        if (params.filters && params.filters.length > 0) {
            const filterString = encodeFiltersToURL(params.filters);
            if (filterString) {
                const filterParams = new URLSearchParams(filterString);
                filterParams.forEach((value, key) => newParams.set(key, value));
            }
        }

        router.push(`/usage?${newParams.toString()}`);
    }, [router]);

    const handleApplyFilters = useCallback(async () => {
        setIsExecutingFilters(true);
        setCurrentPage(1); // Reset to first page when applying filters
        setAppliedFilters(activeFilters);
        updateUrlParams({ page: 1, filters: activeFilters });
        await fetchUsageHistory(1, activeFilters);
        setIsExecutingFilters(false);
    }, [activeFilters, fetchUsageHistory, updateUrlParams]);

    const handleFiltersChange = useCallback((filters: ActiveFilter[]) => {
        setActiveFilters(filters);
    }, []);

    const handleClearFilters = useCallback(async () => {
        setIsExecutingFilters(true);
        setCurrentPage(1);
        setActiveFilters([]);
        setAppliedFilters([]);
        updateUrlParams({ page: 1, filters: [] }); // Clear filters from URL
        await fetchUsageHistory(1, []); // Fetch all runs without filters
        setIsExecutingFilters(false);
    }, [fetchUsageHistory, updateUrlParams]);

    // Handle page change
    const handlePageChange = (newPage: number) => {
        setCurrentPage(newPage);
        updateUrlParams({ page: newPage, filters: appliedFilters });
        fetchUsageHistory(newPage, appliedFilters);
    };

    // Handle row click to navigate to workflow run
    const handleRowClick = (run: WorkflowRunUsageResponse) => {
        router.push(`/workflow/${run.workflow_id}/run/${run.id}`);
    };

    const timezoneValue = typeof selectedTimezone === 'string' ? selectedTimezone : selectedTimezone.value;
    const effectiveTimezone = timezoneValue || localTimezone;

    // Format duration for display
    const formatDuration = (seconds: number) => {
        const minutes = Math.floor(seconds / 60);
        const remainingSeconds = seconds % 60;
        if (minutes === 0) return `${remainingSeconds}s`;
        if (remainingSeconds === 0) return `${minutes}m`;
        return `${minutes}m ${remainingSeconds}s`;
    };

    const dispositionCounts = useMemo(() => {
        if (!usageHistory?.runs) return [];
        const counts: Record<string, number> = {};
        usageHistory.runs.forEach(run => {
            const disp = resolveCanonicalOutcome((run as any).gathered_context, run.disposition) || 'Unknown';
            counts[disp] = (counts[disp] || 0) + 1;
        });
        return mergeDispositionSlices(
            Object.entries(counts).map(([disposition, count]) => ({ disposition, count })),
        );
    }, [usageHistory]);

    return (
        <div className="container mx-auto px-6 py-8 max-w-5xl space-y-6 bg-background text-foreground">
            {/* Header section */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="space-y-1">
                    <h1 className="text-2xl font-bold tracking-tight text-foreground">Agent Runs</h1>
                    <p className="text-xs text-muted-foreground">See all your Agent Runs across all Voice Agents. You can use filters to filter out required Agent Runs.</p>
                </div>
                <div className="flex items-center gap-2">
                    <Globe className="h-4 w-4 text-muted-foreground/60" />
                    <div className="w-[260px]">
                        <TimezoneSelect
                            instanceId={timezoneSelectId}
                            value={selectedTimezone}
                            onChange={handleTimezoneChange}
                            isDisabled={savingTimezone || preferencesLoading}
                            placeholder={preferencesLoading ? "Loading..." : "Select timezone"}
                            styles={{
                                control: (base, state) => ({
                                    ...base,
                                    minHeight: '36px',
                                    height: '36px',
                                    fontSize: '12px',
                                    borderRadius: '8px',
                                    backgroundColor: 'var(--background)',
                                    borderColor: state.isFocused ? 'var(--ring)' : 'var(--border)',
                                    boxShadow: state.isFocused ? '0 0 0 2px color-mix(in srgb, var(--ring) 20%, transparent)' : 'none',
                                    '&:hover': {
                                        borderColor: 'var(--border)',
                                    },
                                }),
                                menu: (base) => ({
                                    ...base,
                                    zIndex: 9999,
                                    fontSize: '12px',
                                    backgroundColor: 'var(--popover)',
                                    border: '1px solid var(--border)',
                                    boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)',
                                }),
                                menuList: (base) => ({
                                    ...base,
                                    backgroundColor: 'var(--popover)',
                                    padding: 0,
                                }),
                                option: (base, state) => ({
                                    ...base,
                                    backgroundColor: state.isSelected
                                        ? 'var(--accent)'
                                        : state.isFocused
                                        ? 'var(--accent)'
                                        : 'var(--popover)',
                                    color: 'var(--foreground)',
                                    cursor: 'pointer',
                                    '&:active': {
                                        backgroundColor: 'var(--accent)',
                                    },
                                }),
                                singleValue: (base) => ({
                                    ...base,
                                    color: 'var(--foreground)',
                                }),
                                input: (base) => ({
                                    ...base,
                                    color: 'var(--foreground)',
                                }),
                                placeholder: (base) => ({
                                    ...base,
                                    color: 'var(--muted-foreground)',
                                }),
                                indicatorSeparator: (base) => ({
                                    ...base,
                                    backgroundColor: 'var(--border)',
                                }),
                                dropdownIndicator: (base) => ({
                                    ...base,
                                    color: 'var(--muted-foreground)',
                                    '&:hover': {
                                        color: 'var(--foreground)',
                                    },
                                }),
                            }}
                        />
                    </div>
                </div>
            </div>

            {/* Daily Usage Table - Only for paid organizations */}
            {organizationPricing?.price_per_second_usd && (
                <DailyUsageTable
                    data={dailyUsage}
                    isLoading={isLoadingDaily}
                />
            )}

            {/* Filter Builder */}
            <div className="space-y-4">
                <FilterBuilder
                    availableAttributes={availableUsageFilterAttributes}
                    activeFilters={activeFilters}
                    onFiltersChange={handleFiltersChange}
                    onApplyFilters={handleApplyFilters}
                    onClearFilters={handleClearFilters}
                    isExecuting={isExecutingFilters}
                />
                {appliedFilters.length > 0 && (
                    <div className="flex justify-end">
                        <Button
                            variant="outline"
                            className="h-8 text-xs font-semibold rounded-lg"
                            onClick={handleDownloadReport}
                            disabled={isDownloadingReport}
                        >
                            <Download className="h-4 w-4 mr-2" />
                            {isDownloadingReport ? 'Preparing...' : 'Download Filtered Results'}
                        </Button>
                    </div>
                )}
            </div>

            {/* Usage History Table Section */}
            <div className="space-y-4">
                <div className="border-b border-border/40 pb-2">
                    <h2 className="text-sm font-bold uppercase tracking-wider text-foreground">All Runs</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">Every agent run across your organization, with usage details</p>
                </div>

                {isLoadingHistory ? (
                    <div className="grid gap-3">
                        {[1, 2, 3].map((_, i) => (
                            <div key={i} className="h-16 rounded-xl bg-card border border-border animate-pulse" />
                        ))}
                    </div>
                ) : usageHistory && usageHistory.runs.length > 0 ? (
                    <div className="space-y-4">
                        {/* Disposition Summary Bar */}
                        <div className="space-y-2">
                            <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Disposition Summary (Visible Runs)</h3>
                            <div className="flex items-center gap-1 w-full h-3 bg-muted/30 rounded-full overflow-hidden p-0.5 border border-border/40">
                                {dispositionCounts.map((item) => {
                                    const label = formatDispositionLabel(item.disposition);
                                    const color = getDispositionColor(item.disposition);
                                    return (
                                        <div 
                                            key={item.disposition} 
                                            className="h-full rounded-full transition-all" 
                                            style={{ width: `${item.percentage}%`, backgroundColor: color }} 
                                            title={`${label}: ${item.count} (${item.percentage.toFixed(1)}%)`}
                                        />
                                    );
                                })}
                            </div>
                            <div className="flex flex-wrap gap-3 mt-2">
                                {dispositionCounts.map((item) => {
                                    const label = formatDispositionLabel(item.disposition);
                                    const color = getDispositionColor(item.disposition);
                                    return (
                                        <div key={item.disposition} className="flex items-center gap-1.5 text-[10px]">
                                            <div className="w-2 h-2 rounded-full" style={{ backgroundColor: color }} />
                                            <span className="text-muted-foreground font-medium">{label}</span>
                                            <span className="font-bold text-foreground">{item.count}</span>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Flat Table container */}
                        <div className="bg-card border border-border rounded-xl overflow-hidden shadow-xs w-full">
                            <Table>
                                <TableHeader>
                                    <TableRow className="bg-muted/30 border-b border-border/80">
                                        <TableHead className="font-bold text-xs text-foreground py-3">Run ID</TableHead>
                                        <TableHead className="font-bold text-xs text-foreground py-3">Agent Name</TableHead>
                                        <TableHead className="font-bold text-xs text-foreground py-3">Call Type</TableHead>
                                        <TableHead className="font-bold text-xs text-foreground py-3">Phone Number</TableHead>
                                        <TableHead className="font-bold text-xs text-foreground py-3">Disposition</TableHead>
                                        <TableHead className="font-bold text-xs text-foreground py-3">Date</TableHead>
                                        <TableHead className="font-bold text-xs text-foreground py-3 text-right">Duration</TableHead>
                                        <TableHead className="font-bold text-xs text-foreground py-3 whitespace-nowrap">Usage</TableHead>
                                        {organizationPricing?.price_per_second_usd && (
                                            <TableHead className="font-bold text-xs text-foreground py-3 text-right">Cost (USD)</TableHead>
                                        )}
                                        <TableHead className="font-bold text-xs text-foreground py-3 pr-6 text-right">Actions</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {usageHistory.runs.map((run) => (
                                        <Fragment key={run.id}>
                                            <TableRow
                                                className="hover:bg-muted/40 transition-colors border-b border-border/50 cursor-pointer"
                                                onClick={() => setExpandedRunId(prev => prev === run.id ? null : run.id)}
                                            >
                                                <TableCell
                                                    className="font-mono text-xs text-muted-foreground hover:underline"
                                                    onClick={(e) => { e.stopPropagation(); handleRowClick(run); }}
                                                >
                                                    #{run.id}
                                                </TableCell>
                                                <TableCell className="text-xs font-bold text-foreground">{run.workflow_name || 'Unknown'}</TableCell>
                                                <TableCell>
                                                    <CallTypeCell mode={run.mode} callType={run.call_type} />
                                                </TableCell>
                                                <TableCell className="text-xs text-muted-foreground">
                                                    {(run.call_type === 'inbound'
                                                        ? run.caller_number
                                                        : run.called_number) || '-'}
                                                </TableCell>
                                                <TableCell>
                                                    {run.disposition ? (
                                                        <Badge variant="outline" className="text-[9px] uppercase tracking-wider py-0.5 font-bold rounded-md border-border/60 bg-muted/40 text-foreground">
                                                            {run.disposition}
                                                        </Badge>
                                                    ) : (
                                                        <span className="text-xs text-muted-foreground/60">-</span>
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-xs text-muted-foreground">{formatDateTime(run.created_at, effectiveTimezone)}</TableCell>
                                                <TableCell className="text-xs text-right font-medium text-foreground">
                                                    {formatDuration(run.call_duration_seconds)}
                                                </TableCell>
                                                <TableCell className="px-2 py-2.5">
                                                    <RunUsagePills
                                                        usageInfo={(run as any).usage_info}
                                                        costInfo={(run as any).cost_info}
                                                        logs={(run as any).logs}
                                                        showEmpty
                                                    />
                                                </TableCell>
                                                {organizationPricing?.price_per_second_usd && (
                                                    <TableCell className="text-xs text-right font-bold text-foreground">
                                                        {run.charge_usd !== undefined && run.charge_usd !== null
                                                            ? `$${run.charge_usd.toFixed(2)}`
                                                            : '-'
                                                        }
                                                    </TableCell>
                                                )}
                                                <TableCell className="text-right pr-6" onClick={(e) => e.stopPropagation()}>
                                                    <MediaPreviewButton
                                                        recordingUrl={run.recording_url}
                                                        transcriptUrl={run.transcript_url}
                                                        runId={run.id}
                                                        onOpenPreview={mediaPreview.openPreview}
                                                    />
                                                </TableCell>
                                            </TableRow>
                                            {expandedRunId === run.id && (
                                                <TableRow className="bg-muted/10 border-b border-border/50">
                                                    <TableCell colSpan={10} className="p-4">
                                                        <div className="space-y-4">
                                                            {/* Usage Breakdown */}
                                                            {((run as any).usage_info || (run as any).cost_info) && (
                                                                <div className="space-y-1.5">
                                                                    <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Usage</h4>
                                                                    <RunUsagePills
                                                                        usageInfo={(run as any).usage_info}
                                                                        costInfo={(run as any).cost_info}
                                                                        logs={(run as any).logs}
                                                                        showEmpty
                                                                    />
                                                                </div>
                                                            )}
                                                            <div className="grid grid-cols-2 gap-6">
                                                            {/* Initial Context */}
                                                            <div className="space-y-2">
                                                                <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Initial Context</h4>
                                                                {(run as any).initial_context && Object.keys((run as any).initial_context).length > 0 ? (
                                                                    <div className="flex flex-wrap gap-2">
                                                                        {Object.entries((run as any).initial_context).map(([k, v]) => (
                                                                            <Badge key={k} variant="secondary" className="text-[10px] font-mono border-border/50">
                                                                                <span className="text-muted-foreground mr-1">{k}:</span> {String(v)}
                                                                            </Badge>
                                                                        ))}
                                                                    </div>
                                                                ) : (
                                                                    <span className="text-xs text-muted-foreground/60">No initial context</span>
                                                                )}
                                                            </div>
                                                            {/* Gathered Context */}
                                                            <div className="space-y-2">
                                                                <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Gathered Context</h4>
                                                                {(run as any).gathered_context && Object.keys((run as any).gathered_context).length > 0 ? (
                                                                    <div className="flex flex-wrap gap-2">
                                                                        {Object.entries((run as any).gathered_context).map(([k, v]) => (
                                                                            <Badge key={k} variant="outline" className="text-[10px] font-mono border-border bg-muted/40 text-foreground">
                                                                                <span className="opacity-70 mr-1">{k}:</span> {String(v)}
                                                                            </Badge>
                                                                        ))}
                                                                    </div>
                                                                ) : (
                                                                    <span className="text-xs text-muted-foreground/60">No gathered context</span>
                                                                )}
                                                            </div>
                                                            </div>
                                                        </div>
                                                    </TableCell>
                                                </TableRow>
                                            )}
                                        </Fragment>
                                    ))}
                                </TableBody>
                            </Table>
                        </div>

                        {/* Summary */}
                        {appliedFilters.length > 0 && (
                            <div className="p-3 bg-muted/45 border border-border/60 rounded-lg">
                                <p className="text-xs text-muted-foreground">
                                    Total for filtered period: <span className="font-bold text-foreground">
                                        {usageHistory.total_dograh_tokens.toLocaleString()} Dograh Tokens
                                    </span>
                                    {' • '}
                                    <span className="font-bold text-foreground">
                                        {formatDuration(usageHistory.total_duration_seconds)}
                                    </span>
                                </p>
                            </div>
                        )}

                        {/* Pagination */}
                        {usageHistory.total_pages > 1 && (
                            <div className="flex items-center justify-between mt-6">
                                <p className="text-xs text-muted-foreground">
                                    Page {usageHistory.page} of {usageHistory.total_pages} ({usageHistory.total_count} total runs)
                                </p>
                                <div className="flex gap-2">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-8 text-xs font-semibold rounded-lg"
                                        onClick={() => handlePageChange(currentPage - 1)}
                                        disabled={currentPage === 1}
                                    >
                                        <ChevronLeft className="h-4 w-4 mr-1" />
                                        Previous
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-8 text-xs font-semibold rounded-lg"
                                        onClick={() => handlePageChange(currentPage + 1)}
                                        disabled={currentPage === usageHistory.total_pages}
                                    >
                                        Next
                                        <ChevronRight className="h-4 w-4 ml-1" />
                                    </Button>
                                </div>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="flex items-center justify-center w-full py-12">
                        <div className="flex flex-col items-center justify-center text-center py-16 px-6 max-w-sm w-full border border-border bg-card rounded-xl shadow-xs">
                            <p className="text-xs text-muted-foreground">No runs found</p>
                        </div>
                    </div>
                )}
            </div>

            {/* Media Preview Dialog */}
            {mediaPreview.dialog}
        </div>
    );
}
