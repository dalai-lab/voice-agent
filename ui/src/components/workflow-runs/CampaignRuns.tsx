"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { getCampaignRunsApiV1CampaignCampaignIdRunsGet, getWorkflowApiV1WorkflowFetchWorkflowIdGet } from "@/client/sdk.gen";
import { WorkflowRunResponseSchema } from "@/client/types.gen";
import { WorkflowRunsTable } from "@/components/workflow-runs";
import { useAuth } from "@/lib/auth";
import { decodeFiltersFromURL, encodeFiltersToURL } from "@/lib/filters";
import { ActiveFilter, availableAttributes, FilterAttribute } from "@/types/filters";

interface CampaignRunsProps {
    campaignId: number;
    workflowId: number;
    searchParams?: URLSearchParams;
    campaignState?: string;
    onSplitChange?: (open: boolean) => void;
    extraDockSlot?: React.ReactNode;
}

export function CampaignRuns({ campaignId, workflowId, searchParams, campaignState, onSplitChange, extraDockSlot }: CampaignRunsProps) {
    const router = useRouter();
    const { isAuthenticated } = useAuth();

    const initialSnapshot = (() => {
        if (typeof window === "undefined") return null;
        try {
            const raw = sessionStorage.getItem("talkar_runs_snapshot");
            if (!raw) return null;
            const saved = JSON.parse(raw);
            const currentUrl = window.location.pathname + window.location.search;
            if (
                saved &&
                saved.url === currentUrl &&
                Array.isArray(saved.runs) &&
                Date.now() - (saved.savedAt || 0) < 10 * 60 * 1000
            ) {
                return saved as {
                    runs: WorkflowRunResponseSchema[];
                    totalPages?: number;
                    totalCount?: number;
                    scrollY?: number;
                };
            }
        } catch {
            // ignore corrupted snapshot
        }
        return null;
    })();

    const [runs, setRuns] = useState<WorkflowRunResponseSchema[]>(initialSnapshot?.runs ?? []);
    const [loading, setLoading] = useState(!initialSnapshot);
    const [error, setError] = useState<string | null>(null);
    const [currentPage, setCurrentPage] = useState(() => {
        const pageParam = searchParams?.get('page');
        return pageParam ? parseInt(pageParam, 10) : 1;
    });
    const [totalPages, setTotalPages] = useState(initialSnapshot?.totalPages ?? 1);
    const [totalCount, setTotalCount] = useState(initialSnapshot?.totalCount ?? 0);
    const [isExecutingFilters, setIsExecutingFilters] = useState(false);
    const restoredSnapshotRef = useRef(Boolean(initialSnapshot));

    useEffect(() => {
        if (initialSnapshot && typeof initialSnapshot.scrollY === "number") {
            const y = initialSnapshot.scrollY;
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    window.scrollTo({ top: y, behavior: "instant" as ScrollBehavior });
                });
            });
        }
        // Only run on mount
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Sort state (initialized from URL)
    const [sortBy, setSortBy] = useState<string | null>(() => {
        return searchParams?.get('sort_by') || null;
    });
    const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>(() => {
        const order = searchParams?.get('sort_order');
        return order === 'asc' ? 'asc' : 'desc';
    });

    // Initialize filters from URL
    const [activeFilters, setActiveFilters] = useState<ActiveFilter[]>(() => {
        return searchParams ? decodeFiltersFromURL(searchParams, availableAttributes) : [];
    });

    // Applied filters are the ones actually used for fetching (only updated on Apply click)
    const [appliedFilters, setAppliedFilters] = useState<ActiveFilter[]>(() => {
        return searchParams ? decodeFiltersFromURL(searchParams, availableAttributes) : [];
    });

    const [configuredAttributes, setConfiguredAttributes] = useState<FilterAttribute[]>(availableAttributes);

    // Load disposition codes from workflow configuration
    const loadDispositionCodes = useCallback(async () => {
        if (!isAuthenticated) return;
        try {
            const response = await getWorkflowApiV1WorkflowFetchWorkflowIdGet({
                path: { workflow_id: workflowId },
            });

            const workflow = response.data;
            const codes = workflow?.call_disposition_codes?.disposition_codes;
            if (codes && codes.length > 0) {
                setConfiguredAttributes(prev => prev.map(attr => {
                    if (attr.id === 'dispositionCode') {
                        const baseOptions = attr.config.options || [];
                        return {
                            ...attr,
                            config: {
                                ...attr.config,
                                options: Array.from(new Set([...baseOptions, ...codes])),
                            }
                        };
                    }
                    return attr;
                }));
            }
        } catch (err) {
            console.error("Failed to load disposition codes:", err);
        }
    }, [workflowId, isAuthenticated]);

    useEffect(() => {
        loadDispositionCodes();
    }, [loadDispositionCodes]);

    const fetchCampaignRuns = useCallback(async (
        page: number,
        filters?: ActiveFilter[],
        sortByParam?: string | null,
        sortOrderParam?: 'asc' | 'desc',
        silent = false
    ) => {
        if (!isAuthenticated) return;
        try {
            if (!silent) setLoading(true);
            // Prepare filter data for API (costRange is filtered client-side on perRunPaise)
            let filterParam = undefined;
            const backendFilters = (filters ?? []).filter((f) => f.attribute.id !== 'costRange');
            if (backendFilters.length > 0) {
                const filterData = backendFilters.map(filter => ({
                    attribute: filter.attribute.id,
                    type: filter.attribute.type,
                    value: filter.value
                }));
                filterParam = JSON.stringify(filterData);
            }

            const response = await getCampaignRunsApiV1CampaignCampaignIdRunsGet({
                path: { campaign_id: campaignId },
                query: {
                    page: page,
                    limit: 50,
                    ...(filterParam && { filters: filterParam }),
                    ...(sortByParam && { sort_by: sortByParam === 'cost' ? 'duration' : sortByParam }),
                    ...(sortOrderParam && { sort_order: sortOrderParam }),
                },
            });

            if (response.error) {
                throw new Error("Failed to fetch campaign runs");
            }

            if (response.data) {
                // The API returns runs as array of dicts, convert to WorkflowRunResponseSchema
                setRuns((response.data.runs || []) as unknown as WorkflowRunResponseSchema[]);
                setTotalPages(response.data.total_pages || 1);
                setTotalCount(response.data.total_count || 0);
                setCurrentPage(response.data.page || 1);
            }
            setError(null);
        } catch (err) {
            console.error("Error fetching campaign runs:", err);
            if (!silent) setError("Failed to load campaign runs");
        } finally {
            if (!silent) {
                setLoading(false);
                setIsExecutingFilters(false);
            }
        }
    }, [campaignId, isAuthenticated]);

    const updatePageInUrl = useCallback((page: number, filters?: ActiveFilter[], sortByParam?: string | null, sortOrderParam?: 'asc' | 'desc') => {
        const params = new URLSearchParams();
        params.set('page', page.toString());

        // Add filters to URL if present
        if (filters && filters.length > 0) {
            const filterString = encodeFiltersToURL(filters);
            if (filterString) {
                const filterParams = new URLSearchParams(filterString);
                filterParams.forEach((value, key) => params.set(key, value));
            }
        }

        // Add sort to URL if present
        if (sortByParam) {
            params.set('sort_by', sortByParam);
            params.set('sort_order', sortOrderParam || 'desc');
        }

        if (typeof window !== 'undefined') {
            const qs = params.toString();
            const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
            window.history.replaceState(window.history.state, '', nextUrl);
        }
    }, []);

    useEffect(() => {
        if (isAuthenticated) {
            const isSilentRestore = restoredSnapshotRef.current;
            restoredSnapshotRef.current = false;
            fetchCampaignRuns(currentPage, appliedFilters, sortBy, sortOrder, isSilentRestore);
        }
    }, [currentPage, appliedFilters, fetchCampaignRuns, isAuthenticated, sortBy, sortOrder]);

    // Live auto-polling every 4s when campaign is running or syncing, or when in-flight runs exist
    useEffect(() => {
        const hasInFlightRuns = runs.some((r) => !r.is_completed);
        if (!isAuthenticated || (!['running', 'syncing'].includes(campaignState || '') && !hasInFlightRuns)) return;
        const interval = setInterval(() => {
            fetchCampaignRuns(currentPage, appliedFilters, sortBy, sortOrder, true);
        }, 4000);
        return () => clearInterval(interval);
    }, [campaignState, currentPage, appliedFilters, sortBy, sortOrder, isAuthenticated, fetchCampaignRuns, runs]);

    const handleApplyFilters = useCallback(async () => {
        setIsExecutingFilters(true);
        setCurrentPage(1);
        setAppliedFilters(activeFilters);
        updatePageInUrl(1, activeFilters, sortBy, sortOrder);
        await fetchCampaignRuns(1, activeFilters, sortBy, sortOrder);
        setIsExecutingFilters(false);
    }, [activeFilters, fetchCampaignRuns, updatePageInUrl, sortBy, sortOrder]);

    const handleFiltersChange = useCallback((filters: ActiveFilter[]) => {
        setActiveFilters(filters);
        const validFilters = filters.filter((f) => f.isValid);
        const serialize = (list: ActiveFilter[]) =>
            JSON.stringify(list.map((f) => ({ id: f.attribute.id, value: f.value })));
        if (serialize(validFilters) !== serialize(appliedFilters)) {
            setIsExecutingFilters(true);
            setCurrentPage(1);
            setAppliedFilters(validFilters);
            updatePageInUrl(1, validFilters, sortBy, sortOrder);
        }
    }, [appliedFilters, updatePageInUrl, sortBy, sortOrder]);

    const handleClearFilters = useCallback(async () => {
        setIsExecutingFilters(true);
        setCurrentPage(1);
        setActiveFilters([]);
        setAppliedFilters([]);
        updatePageInUrl(1, [], sortBy, sortOrder);
        await fetchCampaignRuns(1, [], sortBy, sortOrder);
        setIsExecutingFilters(false);
    }, [fetchCampaignRuns, updatePageInUrl, sortBy, sortOrder]);

    const handlePageChange = useCallback((page: number) => {
        setCurrentPage(page);
        updatePageInUrl(page, appliedFilters, sortBy, sortOrder);
    }, [updatePageInUrl, appliedFilters, sortBy, sortOrder]);

    const handleSort = useCallback((field: string) => {
        // Reset to first page when sort changes
        setCurrentPage(1);

        let newSortBy: string | null = field;
        let newSortOrder: 'asc' | 'desc' = 'desc';
        if (sortBy === field) {
            if (sortOrder === 'desc') {
                newSortOrder = 'asc';
            } else {
                newSortBy = null;
                newSortOrder = 'desc';
            }
        }

        setSortBy(newSortBy);
        setSortOrder(newSortOrder);
        updatePageInUrl(1, appliedFilters, newSortBy, newSortOrder);
    }, [sortBy, sortOrder, updatePageInUrl, appliedFilters]);

    const handleReload = useCallback(() => {
        fetchCampaignRuns(currentPage, appliedFilters, sortBy, sortOrder);
    }, [fetchCampaignRuns, currentPage, appliedFilters, sortBy, sortOrder]);

    // Use a subset of filter attributes relevant for campaigns
    const campaignFilterAttributes: FilterAttribute[] = configuredAttributes.filter(
        attr => ['callerNumber', 'calledNumber', 'dateRange', 'dispositionCode', 'duration', 'costRange', 'status', 'tokenUsage'].includes(attr.id)
    );

    return (
        <WorkflowRunsTable
            hideWebCallsTab
            runs={runs}
            loading={loading}
            error={error}
            currentPage={currentPage}
            totalPages={totalPages}
            totalCount={totalCount}
            onPageChange={handlePageChange}
            availableAttributes={campaignFilterAttributes}
            activeFilters={activeFilters}
            onFiltersChange={handleFiltersChange}
            onApplyFilters={handleApplyFilters}
            onClearFilters={handleClearFilters}
            isExecutingFilters={isExecutingFilters}
            hasAppliedFilters={appliedFilters.length > 0}
            sortBy={sortBy}
            sortOrder={sortOrder}
            onSort={handleSort}
            workflowId={workflowId}
            onReload={handleReload}
            onSplitChange={onSplitChange}
            extraDockSlot={extraDockSlot}
            hideHeader
            emptyMessage="No calls recorded for this campaign yet"
        />
    );
}
