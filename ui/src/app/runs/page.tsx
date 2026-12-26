"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";

import { client } from "@/client/client.gen";
import { WorkflowRunResponseSchema } from "@/client/types.gen";
import { WorkflowRunsTable } from "@/components/workflow-runs";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { useAuth } from '@/lib/auth';
import { decodeFiltersFromURL, encodeFiltersToURL } from "@/lib/filters";
import { buildRunsListTitle, useDocumentTitle } from "@/lib/pageTitle";
import { getSwrCache, setSwrCache } from "@/lib/swrCache";
import { fetchUsageByRuns } from "@/lib/usageCost";
import { ActiveFilter, availableAttributes, FilterAttribute } from "@/types/filters";

interface CachedRunsPage {
    runs: WorkflowRunResponseSchema[];
    totalPages: number;
    totalCount: number;
}

function RunsView() {
    const searchParams = useSearchParams();
    const { orgContext } = useOrgConfig();

    const [currentPage, setCurrentPage] = useState(() => {
        const pageParam = searchParams.get('page');
        return pageParam ? parseInt(pageParam, 10) : 1;
    });
    const [activeTab, setActiveTab] = useState<'all' | 'completed' | 'in_progress' | 'telephony' | 'web'>('all');
    useDocumentTitle(buildRunsListTitle(activeTab));
    const [sortBy, setSortBy] = useState<string | null>(() => searchParams.get('sort_by') || null);
    const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>(() => searchParams.get('sort_order') === 'asc' ? 'asc' : 'desc');
    const [activeFilters, setActiveFilters] = useState<ActiveFilter[]>(() => decodeFiltersFromURL(searchParams, availableAttributes));
    const [appliedFilters, setAppliedFilters] = useState<ActiveFilter[]>(() => decodeFiltersFromURL(searchParams, availableAttributes));

    const initialCacheKey = `runs_v1:${activeTab}:${currentPage}:${sortBy || ''}:${sortOrder}:${JSON.stringify(appliedFilters.map(f => ({ id: f.attribute.id, value: f.value })))}`;
    const initialCached = getSwrCache<CachedRunsPage>(initialCacheKey);

    const [workflowRuns, setWorkflowRuns] = useState<WorkflowRunResponseSchema[]>(initialCached?.runs ?? []);
    const [loading, setLoading] = useState(!initialCached);
    const [error, setError] = useState<string | null>(null);
    const [totalPages, setTotalPages] = useState(initialCached?.totalPages ?? 1);
    const [totalCount, setTotalCount] = useState(initialCached?.totalCount ?? 0);
    const [isExecutingFilters, setIsExecutingFilters] = useState(false);
    const [configuredAttributes, setConfiguredAttributes] = useState<FilterAttribute[]>(availableAttributes);
    const [autoRefresh, setAutoRefresh] = useState(true);
    const restoredSnapshotRef = useRef(Boolean(initialCached));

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

    const { isAuthenticated, getAccessToken } = useAuth();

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
            .catch(() => { });
    }, [isAuthenticated]);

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
        tabParam?: 'all' | 'completed' | 'in_progress' | 'telephony' | 'web',
        forceRefresh?: boolean
    ) => {
        if (!isAuthenticated) return;
        const seq = ++fetchSeqRef.current;
        const currentTab = tabParam ?? activeTab;
        const cacheKey = `runs_v1:${currentTab}:${page}:${sortByParam || ''}:${sortOrderParam || 'desc'}:${JSON.stringify((filters || []).map(f => ({ id: f.attribute.id, value: f.value })))}`;
        const cachedPage = forceRefresh ? null : getSwrCache<CachedRunsPage>(cacheKey);
        const shouldShowLoader = forceRefresh || (!isBackground && !restoredSnapshotRef.current && !cachedPage);
        if (forceRefresh) {
            restoredSnapshotRef.current = false;
        }
        try {
            if (cachedPage && !isBackground && !forceRefresh) {
                setWorkflowRuns(cachedPage.runs);
                setTotalPages(cachedPage.totalPages);
                setTotalCount(cachedPage.totalCount);
                setLoading(false);
            }
            if (shouldShowLoader) {
                setLoading(true);
            }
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
                const nextRuns = data.runs || [];
                const nextTotalPages = data.total_pages || 1;
                const nextTotalCount = data.total_count || 0;
                setWorkflowRuns(nextRuns);
                setTotalPages(nextTotalPages);
                setTotalCount(nextTotalCount);
                setCurrentPage(data.page || 1);
                const cacheKey = `runs_v1:${currentTab}:${page}:${sortByParam || ''}:${sortOrderParam || 'desc'}:${JSON.stringify((filters || []).map(f => ({ id: f.attribute.id, value: f.value })))}`;
                setSwrCache<CachedRunsPage>(cacheKey, {
                    runs: nextRuns,
                    totalPages: nextTotalPages,
                    totalCount: nextTotalCount,
                });

                // Background-prefetch adjacent pages + their costs for instant paging
                if (!isBackground) {
                    const orgId = orgContext?.organization_id;
                    const prefetchPage = async (targetPage: number) => {
                        const targetKey = `runs_v1:${currentTab}:${targetPage}:${sortByParam || ''}:${sortOrderParam || 'desc'}:${JSON.stringify((filters || []).map(f => ({ id: f.attribute.id, value: f.value })))}`;
                        if (getSwrCache<CachedRunsPage>(targetKey)) return;
                        try {
                            const preRes = await client.get<{ runs: WorkflowRunResponseSchema[], total_pages: number, total_count: number, page: number }>({
                                url: '/api/v1/workflow/runs/all',
                                query: {
                                    page: targetPage,
                                    limit: 50,
                                    ...(filterParam && { filters: filterParam }),
                                    ...(sortByParam && { sort_by: sortByParam === 'cost' ? 'duration' : sortByParam }),
                                    ...(sortOrderParam && { sort_order: sortOrderParam }),
                                },
                            });
                            const preData = preRes.data as { runs?: WorkflowRunResponseSchema[]; total_pages?: number; total_count?: number } | undefined;
                            if (!preData?.runs) return;
                            setSwrCache<CachedRunsPage>(targetKey, {
                                runs: preData.runs,
                                totalPages: preData.total_pages || nextTotalPages,
                                totalCount: preData.total_count || nextTotalCount,
                            });
                            if (orgId && preData.runs.length > 0) {
                                const usage = await fetchUsageByRuns(orgId, preData.runs.map((r) => r.id));
                                if (usage?.per_run_paise) {
                                    const prevCost = getSwrCache<Record<string, number>>('runs_cost_v1') ?? {};
                                    setSwrCache('runs_cost_v1', { ...prevCost, ...usage.per_run_paise });
                                }
                            }
                        } catch {
                            // Best-effort background prefetch
                        }
                    };

                    if (page < nextTotalPages) void prefetchPage(page + 1);
                    if (page > 1) void prefetchPage(page - 1);
                }
            }
            setError(null);
        } catch (err) {
            if (seq !== fetchSeqRef.current) return;
            console.error("Error fetching workflow runs:", err);
            if (!isBackground) {
                setError("Failed to load workflow runs");
            }
        } finally {
            if (seq === fetchSeqRef.current && (!isBackground || shouldShowLoader)) {
                setLoading(false);
            }
            if (seq === fetchSeqRef.current) {
                setIsExecutingFilters(false);
            }
        }
    }, [isAuthenticated, activeTab, appliedFilters, getEffectiveFilters, workflowsList, orgContext?.organization_id]);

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
            const nextUrl = `/runs?${params.toString()}${window.location.hash || ''}`;
            window.History.prototype.replaceState.call(window.history, window.history.state, '', nextUrl);
        }
    }, []);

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

    const latestQueryRef = useRef({
        currentPage,
        appliedFilters,
        sortBy,
        sortOrder,
        activeTab,
        fetchWorkflowRuns,
    });
    latestQueryRef.current = {
        currentPage,
        appliedFilters,
        sortBy,
        sortOrder,
        activeTab,
        fetchWorkflowRuns,
    };

    // On-demand SSE refresh: connects only when /runs is visible and autoRefresh is on.
    // Closes immediately when tab is hidden, debounces burst events (350ms), and keeps
    // a 60s safety fallback in case a proxy silently drops the idle SSE stream.
    useEffect(() => {
        if (!autoRefresh || !isAuthenticated) return;

        let disposed = false;
        let controller: AbortController | null = null;
        let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
        let debounceTimer: ReturnType<typeof setTimeout> | null = null;
        let backoffMs = 1000;

        const triggerRefresh = () => {
            if (
                disposed ||
                typeof document === 'undefined' ||
                document.visibilityState !== 'visible'
            ) {
                return;
            }
            if (loadingRef.current || isExecutingFiltersRef.current) {
                scheduleDebouncedRefresh();
                return;
            }
            const q = latestQueryRef.current;
            q.fetchWorkflowRuns(
                q.currentPage,
                q.appliedFilters,
                q.sortBy,
                q.sortOrder,
                true,
                q.activeTab
            );
        };

        const scheduleDebouncedRefresh = () => {
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
                debounceTimer = null;
                triggerRefresh();
            }, 350);
        };

        const disconnect = () => {
            if (reconnectTimer) {
                clearTimeout(reconnectTimer);
                reconnectTimer = null;
            }
            if (debounceTimer) {
                clearTimeout(debounceTimer);
                debounceTimer = null;
            }
            if (controller) {
                controller.abort();
                controller = null;
            }
        };

        const connect = async () => {
            if (
                disposed ||
                typeof document === 'undefined' ||
                document.visibilityState !== 'visible'
            ) {
                return;
            }
            if (controller) {
                controller.abort();
            }
            const nextController = new AbortController();
            controller = nextController;

            try {
                const token = await getAccessToken();
                if (disposed || nextController.signal.aborted) return;
                const baseUrl = (client.getConfig().baseUrl || "").replace(/\/$/, "");
                const res = await fetch(`${baseUrl}/api/v1/workflow/runs/events`, {
                    method: "GET",
                    headers: token ? { Authorization: `Bearer ${token}` } : {},
                    signal: nextController.signal,
                });
                if (!res.ok || !res.body) {
                    throw new Error(`SSE HTTP ${res.status}`);
                }

                backoffMs = 1000;
                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buffer = "";

                while (!disposed && !nextController.signal.aborted) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });

                    let sepIdx: number;
                    while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
                        const frame = buffer.slice(0, sepIdx);
                        buffer = buffer.slice(sepIdx + 2);
                        if (!frame.trim() || frame.startsWith(":")) continue;
                        if (frame.includes("event: run_event") || frame.includes("data:")) {
                            scheduleDebouncedRefresh();
                        }
                    }
                }
            } catch {
                // Ignore abort / transient stream disconnects
            }

            if (
                !disposed &&
                !nextController.signal.aborted &&
                document.visibilityState === 'visible'
            ) {
                const wait = backoffMs;
                backoffMs = Math.min(backoffMs * 2, 10000);
                reconnectTimer = setTimeout(() => {
                    reconnectTimer = null;
                    void connect();
                }, wait);
            }
        };

        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            void connect();
        }

        const safetyInterval = setInterval(triggerRefresh, 60000);
        const onVisibility = () => {
            if (document.visibilityState === 'visible') {
                triggerRefresh();
                void connect();
            } else {
                disconnect();
            }
        };
        document.addEventListener('visibilitychange', onVisibility);

        return () => {
            disposed = true;
            clearInterval(safetyInterval);
            document.removeEventListener('visibilitychange', onVisibility);
            disconnect();
        };
    }, [autoRefresh, isAuthenticated, getAccessToken]);

    const handleApplyFilters = useCallback(() => {
        setIsExecutingFilters(true);
        setCurrentPage(1); // Reset to first page when applying filters
        setAppliedFilters([...activeFilters]);
        updatePageInUrl(1, activeFilters, sortBy, sortOrder);
    }, [activeFilters, updatePageInUrl, sortBy, sortOrder]);

    const handleFiltersChange = useCallback((filters: ActiveFilter[]) => {
        setActiveFilters(filters);
        const validFilters = filters.filter((f) => f.isValid);
        const serialize = (list: ActiveFilter[]) =>
            JSON.stringify(list.map((f) => ({ id: f.attribute.id, value: f.value })));
        if (serialize(validFilters) !== serialize(appliedFilters)) {
            setIsExecutingFilters(true);
            setCurrentPage(1);
            setAppliedFilters([...validFilters]);
            updatePageInUrl(1, validFilters, sortBy, sortOrder);
        }
    }, [appliedFilters, updatePageInUrl, sortBy, sortOrder]);

    const handleClearFilters = useCallback(() => {
        setIsExecutingFilters(true);
        setCurrentPage(1);
        setActiveFilters([]);
        setAppliedFilters([]);
        updatePageInUrl(1, [], sortBy, sortOrder); // Clear filters from URL
    }, [updatePageInUrl, sortBy, sortOrder]);

    const handlePageChange = useCallback((page: number) => {
        const cacheKey = `runs_v1:${activeTab}:${page}:${sortBy || ''}:${sortOrder}:${JSON.stringify(appliedFilters.map(f => ({ id: f.attribute.id, value: f.value })))}`;
        const cached = getSwrCache<CachedRunsPage>(cacheKey);
        if (cached) {
            restoredSnapshotRef.current = true;
            setWorkflowRuns(cached.runs);
            setTotalPages(cached.totalPages);
            setTotalCount(cached.totalCount);
            setLoading(false);
        }
        setCurrentPage(page);
        updatePageInUrl(page, appliedFilters, sortBy, sortOrder);
    }, [activeTab, sortBy, sortOrder, appliedFilters, updatePageInUrl]);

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
        fetchWorkflowRuns(currentPage, appliedFilters, sortBy, sortOrder, false, activeTab, true);
    }, [fetchWorkflowRuns, currentPage, appliedFilters, sortBy, sortOrder, activeTab]);

    return (
        <div className="w-full px-4 sm:px-6 lg:px-10 py-5 space-y-4 bg-background text-foreground">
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
