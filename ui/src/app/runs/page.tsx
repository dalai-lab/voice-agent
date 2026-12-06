"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";

import { client } from "@/client/client.gen";
import { WorkflowRunResponseSchema } from "@/client/types.gen";
import { WorkflowRunsTable } from "@/components/workflow-runs";
import { useAuth } from '@/lib/auth';
import { decodeFiltersFromURL, encodeFiltersToURL } from "@/lib/filters";
import { ActiveFilter, availableAttributes, FilterAttribute } from "@/types/filters";

function RunsView() {
    const router = useRouter();
    const searchParams = useSearchParams();

    const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunResponseSchema[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [currentPage, setCurrentPage] = useState(() => {
        const pageParam = searchParams.get('page');
        return pageParam ? parseInt(pageParam, 10) : 1;
    });
    const [totalPages, setTotalPages] = useState(1);
    const [totalCount, setTotalCount] = useState(0);
    const [isExecutingFilters, setIsExecutingFilters] = useState(false);
    const [configuredAttributes, setConfiguredAttributes] = useState<FilterAttribute[]>(availableAttributes);
    const [autoRefresh, setAutoRefresh] = useState(true);
    const [activeTab, setActiveTab] = useState<'all' | 'completed' | 'in_progress' | 'telephony' | 'web'>('all');
    const restoredSnapshotRef = useRef(false);

    useEffect(() => {
        if (typeof window === 'undefined' || restoredSnapshotRef.current) return;
        try {
            const raw = sessionStorage.getItem('talkar_runs_snapshot');
            if (!raw) return;
            const saved = JSON.parse(raw);
            const currentUrl = window.location.pathname + window.location.search;
            if (saved && saved.url === currentUrl && Array.isArray(saved.runs) && Date.now() - (saved.savedAt || 0) < 10 * 60 * 1000) {
                restoredSnapshotRef.current = true;
                setWorkflowRuns(saved.runs);
                setTotalPages(saved.totalPages || 1);
                setTotalCount(saved.totalCount || saved.runs.length);
                if (saved.activeTab) setActiveTab(saved.activeTab);
                setLoading(false);
                if (typeof saved.scrollY === 'number') {
                    requestAnimationFrame(() => {
                        requestAnimationFrame(() => {
                            window.scrollTo({ top: saved.scrollY, behavior: 'instant' as ScrollBehavior });
                        });
                    });
                }
            }
        } catch {
            // ignore corrupted snapshot
        }
    }, []);

    const loadingRef = useRef(loading);
    loadingRef.current = loading;
    const isExecutingFiltersRef = useRef(isExecutingFilters);
    isExecutingFiltersRef.current = isExecutingFilters;
    const fetchSeqRef = useRef(0);

    // Sort state (initialized from URL)
    const [sortBy, setSortBy] = useState<string | null>(() => {
        return searchParams.get('sort_by') || null;
    });
    const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>(() => {
        const order = searchParams.get('sort_order');
        return order === 'asc' ? 'asc' : 'desc';
    });

    const { isAuthenticated } = useAuth();

    const [workflowsList, setWorkflowsList] = useState<Array<{ id: number; name: string; status: string }>>([]);

    useEffect(() => {
        if (!isAuthenticated) return;
        client.get<Array<{ id: number; name: string; status: string }>>({ url: "/api/v1/workflow/fetch" })
            .then((res) => {
                const list = Array.isArray(res.data) ? res.data.filter((w) => w.status !== "archived") : [];
                if (list.length === 0) return;
                setWorkflowsList(list);
                setConfiguredAttributes([
                    ...availableAttributes,
                    {
                        id: "workflowId",
                        label: "Voice Agent",
                        type: "multiSelect",
                        field: "workflow_name",
                        config: {
                            options: Array.from(new Set(list.map((w) => w.name))),
                        },
                    },
                ]);
            })
            .catch(() => {});
    }, [isAuthenticated]);

    // Initialize filters from URL
    const [activeFilters, setActiveFilters] = useState<ActiveFilter[]>(() => {
        return decodeFiltersFromURL(searchParams, availableAttributes);
    });

    // Applied filters are the ones actually used for fetching (only updated on Apply click)
    const [appliedFilters, setAppliedFilters] = useState<ActiveFilter[]>(() => {
        return decodeFiltersFromURL(searchParams, availableAttributes);
    });

    const getEffectiveFilters = useCallback((filters: ActiveFilter[], tab: string): ActiveFilter[] => {
        const result = filters.filter((f) => f.attribute.id !== 'costRange');
        if (tab === 'completed') {
            result.push({
                attribute: { id: 'status', label: 'Call Status', type: 'radio', config: {} },
                value: { status: 'completed' },
                isValid: true,
            });
        } else if (tab === 'in_progress') {
            result.push({
                attribute: { id: 'status', label: 'Call Status', type: 'radio', config: {} },
                value: { status: 'in_progress' },
                isValid: true,
            });
        } else if (tab === 'telephony') {
            result.push({
                attribute: { id: 'mode', label: 'Call Mode', type: 'radio', config: {} },
                value: { mode: 'telephony' },
                isValid: true,
            });
        } else if (tab === 'web') {
            result.push({
                attribute: { id: 'mode', label: 'Call Mode', type: 'radio', config: {} },
                value: { mode: 'web' },
                isValid: true,
            });
        }
        return result;
    }, []);

    const fetchWorkflowRuns = useCallback(async (
        page: number,
        filters?: ActiveFilter[],
        sortByParam?: string | null,
        sortOrderParam?: 'asc' | 'desc',
        isBackground?: boolean,
        tabParam?: 'all' | 'completed' | 'in_progress' | 'telephony' | 'web'
    ) => {
        if (!isAuthenticated) return;
        const seq = ++fetchSeqRef.current;
        try {
            if (!isBackground && !restoredSnapshotRef.current) {
                setLoading(true);
            }
            const currentTab = tabParam ?? activeTab;
            const effectiveFilters = getEffectiveFilters(filters || appliedFilters, currentTab);

            // Prepare filter data for API
            let filterParam = undefined;
            if (effectiveFilters && effectiveFilters.length > 0) {
                const filterData = effectiveFilters.map(filter => {
                    if (filter.attribute.id === "workflowId") {
                        const codes = (filter.value as { codes?: string[] })?.codes || [];
                        const ids = workflowsList
                            .filter(w => codes.includes(w.name))
                            .map(w => w.id);
                        return {
                            attribute: filter.attribute.id,
                            type: filter.attribute.type,
                            value: { codes: ids }
                        };
                    }
                    return {
                        attribute: filter.attribute.id,
                        type: filter.attribute.type,
                        value: filter.value
                    };
                });
                filterParam = JSON.stringify(filterData);
            }

            const response = await client.get<{ runs: WorkflowRunResponseSchema[], total_pages: number, total_count: number, page: number }>({
                url: '/api/v1/workflow/runs/all',
                query: {
                    page: page,
                    limit: 50,
                    ...(filterParam && { filters: filterParam }),
                    ...(sortByParam && { sort_by: sortByParam === 'cost' ? 'duration' : sortByParam }),
                    ...(sortOrderParam && { sort_order: sortOrderParam }),
                },
            });

            if (seq !== fetchSeqRef.current) return;

            if (response.error) {
                if (!isBackground) {
                    throw new Error("Failed to fetch workflow runs");
                }
                return;
            }

            if (response.data) {
                const data = response.data as any;
                setWorkflowRuns(data.runs || []);
                setTotalPages(data.total_pages || 1);
                setTotalCount(data.total_count || 0);
                setCurrentPage(data.page || 1);
            }
            setError(null);
        } catch (err) {
            if (seq !== fetchSeqRef.current) return;
            console.error("Error fetching workflow runs:", err);
            if (!isBackground) {
                setError("Failed to load workflow runs");
            }
        } finally {
            if (seq === fetchSeqRef.current && !isBackground) {
                setLoading(false);
            }
            if (seq === fetchSeqRef.current) {
                setIsExecutingFilters(false);
            }
        }
    }, [isAuthenticated, activeTab, appliedFilters, getEffectiveFilters, workflowsList]);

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

        router.push(`/runs?${params.toString()}`, { scroll: false });
    }, [router]);

    useEffect(() => {
        const isBackgroundRestore = restoredSnapshotRef.current;
        if (isBackgroundRestore) {
            restoredSnapshotRef.current = false;
        }
        fetchWorkflowRuns(currentPage, appliedFilters, sortBy, sortOrder, isBackgroundRestore);
    }, [currentPage, appliedFilters, fetchWorkflowRuns, sortBy, sortOrder]);

    const handleTabChange = useCallback((newTab: 'all' | 'completed' | 'in_progress' | 'telephony' | 'web') => {
        setIsExecutingFilters(true);
        setActiveTab(newTab);
        setCurrentPage(1);
    }, []);

    // Background auto-refresh polling (every 15 seconds while tab is active)
    useEffect(() => {
        if (!autoRefresh || !isAuthenticated) return;

        const interval = setInterval(() => {
            if (
                typeof document !== 'undefined' &&
                document.visibilityState === 'visible' &&
                !loadingRef.current &&
                !isExecutingFiltersRef.current
            ) {
                fetchWorkflowRuns(currentPage, appliedFilters, sortBy, sortOrder, true, activeTab);
            }
        }, 15000);

        return () => clearInterval(interval);
    }, [autoRefresh, isAuthenticated, currentPage, appliedFilters, sortBy, sortOrder, activeTab, fetchWorkflowRuns]);

    const handleApplyFilters = useCallback(() => {
        setIsExecutingFilters(true);
        setCurrentPage(1); // Reset to first page when applying filters
        setAppliedFilters([...activeFilters]);
        updatePageInUrl(1, activeFilters, sortBy, sortOrder);
    }, [activeFilters, updatePageInUrl, sortBy, sortOrder]);

    const handleFiltersChange = useCallback((filters: ActiveFilter[]) => {
        setActiveFilters(filters);
        const validFilters = filters.filter((f) => f.isValid);
        setIsExecutingFilters(true);
        setCurrentPage(1);
        setAppliedFilters([...validFilters]);
        updatePageInUrl(1, validFilters, sortBy, sortOrder);
    }, [updatePageInUrl, sortBy, sortOrder]);

    const handleClearFilters = useCallback(() => {
        setIsExecutingFilters(true);
        setCurrentPage(1);
        setActiveFilters([]);
        setAppliedFilters([]);
        updatePageInUrl(1, [], sortBy, sortOrder); // Clear filters from URL
    }, [updatePageInUrl, sortBy, sortOrder]);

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
                // Third click clears sort back to default chronological order
                newSortBy = null;
                newSortOrder = 'desc';
            }
        }

        setSortBy(newSortBy);
        setSortOrder(newSortOrder);
        updatePageInUrl(1, appliedFilters, newSortBy, newSortOrder);
    }, [sortBy, sortOrder, updatePageInUrl, appliedFilters]);

    const handleReload = useCallback(() => {
        fetchWorkflowRuns(currentPage, appliedFilters, sortBy, sortOrder);
    }, [fetchWorkflowRuns, currentPage, appliedFilters, sortBy, sortOrder]);

    return (
        <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 bg-background text-foreground">
            <WorkflowRunsTable
                runs={workflowRuns}
                loading={loading}
                error={error}
                currentPage={currentPage}
                totalPages={totalPages}
                totalCount={totalCount}
                onPageChange={handlePageChange}
                availableAttributes={configuredAttributes}
                activeFilters={activeFilters}
                onFiltersChange={handleFiltersChange}
                onApplyFilters={handleApplyFilters}
                onClearFilters={handleClearFilters}
                isExecutingFilters={isExecutingFilters}
                hasAppliedFilters={appliedFilters.length > 0}
                sortBy={sortBy}
                sortOrder={sortOrder}
                onSort={handleSort}
                onReload={handleReload}
                autoRefresh={autoRefresh}
                onAutoRefreshChange={setAutoRefresh}
                activeTab={activeTab}
                onTabChange={handleTabChange}
                title="Call History"
                subtitle="Call logs, transcripts, and audio recordings across your voice agents"
            />
        </div>
    );
}

export default function RunsPage() {
    return (
        <Suspense fallback={<div>Loading...</div>}>
            <RunsView />
        </Suspense>
    );
}
