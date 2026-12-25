"use client";

import {
    ArrowRight,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Download,
    HelpCircle,
    Loader2,
    PanelRight,
    RefreshCw,
    Search,
    X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
    getCampaignRunsApiV1CampaignCampaignIdRunsGet,
    getCampaignSourceDownloadUrlApiV1CampaignCampaignIdSourceDownloadUrlGet,
    getWorkflowApiV1WorkflowFetchWorkflowIdGet,
} from "@/client/sdk.gen";
import { WorkflowRunResponseSchema } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { useOrganizationTimezone } from "@/hooks/useOrganizationTimezone";
import { useAuth } from "@/lib/auth";
import { parseCsvPreview, type CsvPreviewData } from "@/lib/csvPreview";
import { formatDateTime } from "@/lib/dateTime";
import {
    getActiveCallBadge,
    getDispositionBadge,
    getDispositionPriority,
    isConnectedDisposition,
    resolveCanonicalOutcome,
} from "@/lib/dispositionLabels";
import { PciRowDrawer } from "./pci";
import { RunDetailSheet } from "./RunDetailSheet";
import { RunSplitPane } from "./RunSplitPane";
import { FilterBuilder } from "@/components/filters/FilterBuilder";
import { useOptionalSidebar } from "@/components/ui/sidebar";
import { createFilterAttributes } from "@/lib/filterAttributes";
import { fetchUsageByRuns } from "@/lib/usageCost";
import {
    ActiveFilter,
    DateRangeValue,
    FilterAttribute,
    MultiSelectValue,
    NumberRangeValue,
    RadioValue,
    TextValue,
} from "@/types/filters";

interface CampaignContactsProps {
    campaignId: number;
    workflowId: number;
    sourceType?: string | null;
    campaignState?: string;
    onSplitChange?: (open: boolean) => void;
    extraDockSlot?: React.ReactNode;
}

type ContactFilter = "all" | "completed" | "unreached" | "pending" | "in_progress";

interface ContactRowView {
    rowIndex: number;
    phone: string;
    name: string | null;
    rawRow: string[];
    attempts: number;
    bucket: Exclude<ContactFilter, "all">;
    statusLabel: string;
    outcomeCode: string | null;
    dotClass: string;
    durationSecs: number | null;
    lastDialedAt: string | null;
    winningRun: WorkflowRunResponseSchema | null;
}

const CONTACT_FILTER_ATTRIBUTES: FilterAttribute[] = createFilterAttributes([
    "callerNumber",
    "calledNumber",
    "dispositionCode",
    "duration",
    "costRange",
    "dateRange",
    "status",
]);

const PAGE_SIZE = 50;
const RUN_FETCH_BATCH_SIZE = 5;

function normalizePhoneKey(raw: string | null | undefined): string {
    if (!raw) return "";
    const digits = String(raw).replace(/\D/g, "");
    if (!digits) return "";
    return digits.length > 10 ? digits.slice(-10) : digits;
}

function findColumnIndex(headers: string[], candidates: string[]): number {
    const normalized = headers.map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ""));
    for (const candidate of candidates) {
        const idx = normalized.indexOf(candidate);
        if (idx !== -1) return idx;
    }
    for (const candidate of candidates) {
        const idx = normalized.findIndex((h) => h.includes(candidate));
        if (idx !== -1) return idx;
    }
    return -1;
}

function getRunDurationSeconds(run: WorkflowRunResponseSchema): number | null {
    const usageDur = run.usage_info?.call_duration_seconds;
    if (typeof usageDur === "number" && Number.isFinite(usageDur) && usageDur > 0) return usageDur;
    const costDur = run.cost_info?.call_duration_seconds;
    if (typeof costDur === "number" && Number.isFinite(costDur) && costDur > 0) return costDur;
    return null;
}

function formatDuration(secs: number | null): string {
    if (secs === null || !Number.isFinite(secs) || secs <= 0) return "—";
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

export function CampaignContacts({
    campaignId,
    workflowId,
    sourceType,
    campaignState,
    onSplitChange,
    extraDockSlot,
}: CampaignContactsProps) {
    const router = useRouter();
    const { isAuthenticated, getAccessToken } = useAuth();
    const { orgContext } = useOrgConfig();
    const organizationTimezone = useOrganizationTimezone();

    const [csvData, setCsvData] = useState<CsvPreviewData | null>(null);
    const [runs, setRuns] = useState<WorkflowRunResponseSchema[]>([]);
    const [postCallSchema, setPostCallSchema] = useState<Array<{ name: string; type?: string; description?: string }> | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState<ContactFilter>("all");
    const [activeFilters, setActiveFilters] = useState<ActiveFilter[]>([]);
    const [appliedFilters, setAppliedFilters] = useState<ActiveFilter[]>([]);
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const [perRunPaise, setPerRunPaise] = useState<Record<string, number>>({});
    const [outcomeHelpOpen, setOutcomeHelpOpen] = useState(false);
    const outcomeHelpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [expandedRowIdx, setExpandedRowIdx] = useState<number | null>(null);
    const [inspectedRun, setInspectedRun] = useState<WorkflowRunResponseSchema | null>(null);
    const sidebar = useOptionalSidebar();
    const sidebarCollapsed = sidebar?.state === "collapsed";
    const [splitView, setSplitView] = useState(() => sidebarCollapsed);
    const [splitMounted, setSplitMounted] = useState(() => sidebarCollapsed);
    const [splitOpenAnim, setSplitOpenAnim] = useState(() => sidebarCollapsed);
    const [splitRunId, setSplitRunId] = useState<number | null>(null);
    const prevSidebarCollapsedRef = React.useRef<boolean>(sidebarCollapsed);

    useEffect(() => {
        if (prevSidebarCollapsedRef.current !== sidebarCollapsed) {
            prevSidebarCollapsedRef.current = sidebarCollapsed;
            setSplitView(sidebarCollapsed);
        }
    }, [sidebarCollapsed]);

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

    // Fetch post-call extraction schema once for PciRowDrawer
    useEffect(() => {
        if (!isAuthenticated || !workflowId) return;
        getWorkflowApiV1WorkflowFetchWorkflowIdGet({
            path: { workflow_id: workflowId },
        })
            .then((res) => {
                const wf = res.data as Record<string, any> | undefined;
                const vars = wf?.workflow_definition?.post_call_extraction?.variables;
                if (Array.isArray(vars)) {
                    setPostCallSchema(vars);
                }
            })
            .catch(() => {});
    }, [workflowId, isAuthenticated]);

    const loadData = useCallback(async (silent = false) => {
        if (!isAuthenticated || sourceType !== "csv") {
            setLoading(false);
            return;
        }
        try {
            if (!silent) setLoading(true);
            const accessToken = await getAccessToken();

            const [sourceRes, firstRunsRes] = await Promise.all([
                getCampaignSourceDownloadUrlApiV1CampaignCampaignIdSourceDownloadUrlGet({
                    path: { campaign_id: campaignId },
                    headers: { Authorization: `Bearer ${accessToken}` },
                }),
                getCampaignRunsApiV1CampaignCampaignIdRunsGet({
                    path: { campaign_id: campaignId },
                    query: { page: 1, limit: 100 },
                }),
            ]);

            if (!sourceRes.data?.download_url) {
                throw new Error("Failed to load contact CSV");
            }
            const csvRes = await fetch(sourceRes.data.download_url);
            if (!csvRes.ok) {
                throw new Error("Failed to fetch CSV file");
            }
            const csvText = await csvRes.text();
            setCsvData(parseCsvPreview(csvText));

            const firstPage = firstRunsRes.data;
            let allRuns: WorkflowRunResponseSchema[] = (firstPage?.runs || []) as unknown as WorkflowRunResponseSchema[];
            const totalPages = firstPage?.total_pages || 1;

            // Fetch remaining pages in bounded batches for mass campaigns (thousands of rows)
            for (let start = 2; start <= totalPages; start += RUN_FETCH_BATCH_SIZE) {
                const end = Math.min(totalPages, start + RUN_FETCH_BATCH_SIZE - 1);
                const batch = Array.from({ length: end - start + 1 }, (_, i) =>
                    getCampaignRunsApiV1CampaignCampaignIdRunsGet({
                        path: { campaign_id: campaignId },
                        query: { page: start + i, limit: 100 },
                    })
                );
                const results = await Promise.all(batch);
                for (const r of results) {
                    if (r.data?.runs) {
                        allRuns = allRuns.concat(r.data.runs as unknown as WorkflowRunResponseSchema[]);
                    }
                }
            }

            setRuns(allRuns);
            setError(null);
        } catch (err) {
            console.error("Failed to load campaign contacts:", err);
            if (!silent) setError("Failed to load contacts and call status");
        } finally {
            if (!silent) setLoading(false);
        }
    }, [campaignId, sourceType, isAuthenticated, getAccessToken]);

    useEffect(() => {
        void loadData();
    }, [loadData]);

    // Auto-refresh while campaign is actively running/syncing
    useEffect(() => {
        if (!isAuthenticated || !["running", "syncing"].includes(campaignState || "")) return;
        const interval = setInterval(() => {
            void loadData(true);
        }, 6000);
        return () => clearInterval(interval);
    }, [campaignState, isAuthenticated, loadData]);

    const contacts = useMemo<ContactRowView[]>(() => {
        if (!csvData || csvData.headers.length === 0) return [];

        const phoneIdx = findColumnIndex(csvData.headers, [
            "phonenumber",
            "phone",
            "mobile",
            "mobilenumber",
            "contactnumber",
            "contact",
            "number",
        ]);
        const nameIdx = findColumnIndex(csvData.headers, [
            "firstname",
            "fullname",
            "candidatename",
            "name",
            "leadname",
        ]);

        const runsByPhone = new Map<string, WorkflowRunResponseSchema[]>();
        for (const run of runs) {
            const ic = (run.initial_context ?? {}) as Record<string, unknown>;
            const rawPhone = String(
                ic.phone_number ?? ic.called_number ?? ic.to_number ?? ic.phone ?? ""
            );
            const key = normalizePhoneKey(rawPhone);
            if (!key) continue;
            const existing = runsByPhone.get(key) || [];
            existing.push(run);
            runsByPhone.set(key, existing);
        }

        const isTerminalCampaign = ["completed", "failed", "cancelled"].includes(
            (campaignState || "").toLowerCase()
        );

        return csvData.rows.map((row, idx) => {
            const phoneRaw = phoneIdx >= 0 ? (row[phoneIdx] || "").trim() : (row[0] || "").trim();
            const nameRaw = nameIdx >= 0 ? (row[nameIdx] || "").trim() : "";
            const phoneKey = normalizePhoneKey(phoneRaw);
            const contactRuns = phoneKey ? runsByPhone.get(phoneKey) || [] : [];

            if (contactRuns.length === 0) {
                return {
                    rowIndex: idx + 1,
                    phone: phoneRaw || "—",
                    name: nameRaw || null,
                    rawRow: row,
                    attempts: 0,
                    bucket: "pending",
                    statusLabel: isTerminalCampaign ? "Not Dialed" : "Pending",
                    outcomeCode: null,
                    dotClass: "bg-muted-foreground/50",
                    durationSecs: null,
                    lastDialedAt: null,
                    winningRun: null,
                };
            }

            const sortedDesc = [...contactRuns].sort((a, b) => b.id - a.id);
            const latestRun = sortedDesc[0];

            const inProgressRun = sortedDesc.find((r) => !r.is_completed);
            if (inProgressRun) {
                const liveBadge = getActiveCallBadge(inProgressRun);
                return {
                    rowIndex: idx + 1,
                    phone: phoneRaw || "—",
                    name: nameRaw || null,
                    rawRow: row,
                    attempts: contactRuns.length,
                    bucket: "in_progress",
                    statusLabel: liveBadge.label,
                    outcomeCode: liveBadge.label === "On Call" ? "in-progress" : "ringing",
                    dotClass: liveBadge.dotClass,
                    durationSecs: getRunDurationSeconds(inProgressRun),
                    lastDialedAt: latestRun.created_at,
                    winningRun: inProgressRun,
                };
            }

            const winningRun = [...sortedDesc].sort((a, b) => {
                const dispA = resolveCanonicalOutcome(a.gathered_context, (a as Record<string, any>).disposition);
                const dispB = resolveCanonicalOutcome(b.gathered_context, (b as Record<string, any>).disposition);
                const prioDiff = getDispositionPriority(dispB) - getDispositionPriority(dispA);
                if (prioDiff !== 0) return prioDiff;
                return b.id - a.id;
            })[0];

            const canonicalDisp = resolveCanonicalOutcome(
                winningRun.gathered_context,
                (winningRun as Record<string, any>).disposition
            );
            const resolvedCode = canonicalDisp || (winningRun.is_completed ? "completed" : "unknown");
            const badge = getDispositionBadge(resolvedCode);
            const isConnected = resolvedCode === "completed" || isConnectedDisposition(resolvedCode);

            return {
                rowIndex: idx + 1,
                phone: phoneRaw || "—",
                name: nameRaw || null,
                rawRow: row,
                attempts: contactRuns.length,
                bucket: isConnected ? "completed" : "unreached",
                statusLabel: badge.label,
                outcomeCode: resolvedCode,
                dotClass: badge.dotClass,
                durationSecs: getRunDurationSeconds(winningRun),
                lastDialedAt: latestRun.created_at,
                winningRun,
            };
        });
    }, [csvData, runs, campaignState]);

    const counts = useMemo(() => {
        const c = { all: contacts.length, completed: 0, unreached: 0, pending: 0, in_progress: 0 };
        for (const row of contacts) {
            c[row.bucket] += 1;
        }
        return c;
    }, [contacts]);

    useEffect(() => {
        const orgId = orgContext?.organization_id;
        const runIds = contacts
            .map((c) => c.winningRun?.id)
            .filter((id): id is number => typeof id === "number");
        if (!orgId || runIds.length === 0) return;
        let cancelled = false;
        fetchUsageByRuns(orgId, runIds)
            .then((res) => {
                if (!cancelled && res?.per_run_paise) setPerRunPaise(res.per_run_paise);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [contacts, orgContext?.organization_id]);

    const handleFiltersChange = useCallback((filters: ActiveFilter[]) => {
        setActiveFilters(filters);
        const valid = filters.filter((f) => f.isValid);
        setAppliedFilters(valid);
        setPage(1);
        setExpandedRowIdx(null);
    }, []);

    const handleApplyFilters = useCallback(() => {
        const valid = activeFilters.filter((f) => f.isValid);
        setAppliedFilters(valid);
        setPage(1);
        setExpandedRowIdx(null);
    }, [activeFilters]);

    const handleClearFilters = useCallback(() => {
        setActiveFilters([]);
        setAppliedFilters([]);
        setPage(1);
        setExpandedRowIdx(null);
    }, []);

    const filteredContacts = useMemo(() => {
        const q = search.trim().toLowerCase();
        return contacts.filter((c) => {
            if (filter !== "all" && c.bucket !== filter) return false;

            for (const f of appliedFilters) {
                if (f.attribute.id === "dispositionCode") {
                    const codes = (f.value as MultiSelectValue).codes;
                    if (codes.length > 0 && (!c.outcomeCode || !codes.includes(c.outcomeCode))) {
                        return false;
                    }
                } else if (f.attribute.id === "duration") {
                    const { min, max } = f.value as NumberRangeValue;
                    if (min !== null && max !== null) {
                        if (c.durationSecs === null || c.durationSecs < min || c.durationSecs > max) {
                            return false;
                        }
                    }
                } else if (f.attribute.id === "dateRange") {
                    const { from, to } = f.value as DateRangeValue;
                    if (from && to) {
                        if (!c.lastDialedAt) return false;
                        const ts = new Date(c.lastDialedAt).getTime();
                        if (ts < from.getTime() || ts > to.getTime()) return false;
                    }
                } else if (f.attribute.id === "calledNumber") {
                    const val = ((f.value as TextValue).value || "").trim().toLowerCase();
                    const toNum = String(
                        (c.winningRun?.initial_context as Record<string, unknown> | undefined)?.called_number ??
                        c.phone ??
                        ""
                    ).toLowerCase();
                    if (val && !toNum.includes(val)) return false;
                } else if (f.attribute.id === "callerNumber") {
                    const val = ((f.value as TextValue).value || "").trim().toLowerCase();
                    const fromNum = String(
                        (c.winningRun?.initial_context as Record<string, unknown> | undefined)?.caller_number ??
                        ""
                    ).toLowerCase();
                    if (val && !fromNum.includes(val)) return false;
                } else if (f.attribute.id === "costRange") {
                    const { min, max } = f.value as NumberRangeValue;
                    if (min !== null && max !== null) {
                        const paise = c.winningRun ? (perRunPaise[String(c.winningRun.id)] ?? 0) : 0;
                        const rupees = paise / 100;
                        if (rupees < min || rupees > max) return false;
                    }
                } else if (f.attribute.id === "status") {
                    const st = (f.value as RadioValue).status;
                    if (st === "in_progress" && c.bucket !== "in_progress") return false;
                    if (st === "completed" && c.bucket !== "completed" && c.bucket !== "unreached") return false;
                }
            }

            if (!q) return true;
            return (
                c.phone.toLowerCase().includes(q) ||
                (c.name && c.name.toLowerCase().includes(q)) ||
                c.statusLabel.toLowerCase().includes(q) ||
                c.rawRow.some((cell) => cell.toLowerCase().includes(q))
            );
        });
    }, [contacts, filter, appliedFilters, search, perRunPaise]);

    const totalPages = Math.max(1, Math.ceil(filteredContacts.length / PAGE_SIZE));
    const safePage = Math.min(page, totalPages);
    const pageRows = filteredContacts.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

    const handleExportCsv = () => {
        if (!csvData || filteredContacts.length === 0) return;
        const escapeCell = (v: unknown) => {
            const s = String(v ?? "");
            return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const outHeaders = [
            ...csvData.headers,
            "call_status",
            "attempts",
            "duration_seconds",
            "last_dialed_at",
            "run_id",
        ];
        const lines = [
            outHeaders.map(escapeCell).join(","),
            ...filteredContacts.map((c) =>
                [
                    ...c.rawRow,
                    c.statusLabel,
                    c.attempts,
                    c.durationSecs ?? "",
                    c.lastDialedAt ?? "",
                    c.winningRun?.id ?? "",
                ]
                    .map(escapeCell)
                    .join(",")
            ),
        ];
        const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `campaign_${campaignId}_contacts_status.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    if (sourceType !== "csv") {
        return (
            <div className="rounded-xl border border-border bg-card p-8 text-center text-xs text-muted-foreground">
                Per-contact status view is available for CSV-based campaigns.
            </div>
        );
    }

    if (loading) {
        return (
            <div className="min-h-[calc(100vh-14rem)] flex flex-col justify-between gap-3">
                <div className="flex items-start">
                    <div className="flex-1 min-w-0 rounded-lg border border-border bg-card overflow-hidden">
                        <div className="bg-muted/20 border-b border-border px-3 py-2.5 grid grid-cols-12 gap-3">
                            <Skeleton className="h-3 col-span-3" />
                            <Skeleton className="h-3 col-span-3" />
                            <Skeleton className="h-3 col-span-2" />
                            <Skeleton className="h-3 col-span-2" />
                            <Skeleton className="h-3 col-span-2" />
                        </div>
                        <div className="divide-y divide-border/50">
                            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => (
                                <div key={i} className="px-3 py-2.5 flex items-center justify-between gap-3">
                                    <div className="flex items-center gap-2.5 flex-1">
                                        <Skeleton className="h-3.5 w-3.5 rounded-sm shrink-0" />
                                        <Skeleton className="h-3.5 w-28" />
                                        <Skeleton className="h-3 w-20 hidden sm:block" />
                                    </div>
                                    <div className="flex items-center gap-2 w-28">
                                        <Skeleton className="h-2 w-2 rounded-full shrink-0" />
                                        <Skeleton className="h-3.5 w-20" />
                                    </div>
                                    <Skeleton className="h-3.5 w-11" />
                                    <Skeleton className="h-3.5 w-11" />
                                    <Skeleton className="h-3 w-20 hidden sm:block" />
                                    <Skeleton className="h-7 w-7 rounded-lg shrink-0" />
                                </div>
                            ))}
                        </div>
                    </div>
                    {splitMounted && (
                        <div
                            className={`hidden xl:block shrink-0 sticky top-4 overflow-hidden transition-[width,opacity,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                                splitOpenAnim
                                    ? "xl:w-[450px] 2xl:w-[500px] ml-4 opacity-100"
                                    : "w-0 xl:w-0 2xl:w-0 ml-0 opacity-0 pointer-events-none"
                            }`}
                        >
                            <aside className="flex w-full xl:w-[450px] 2xl:w-[500px] h-[calc(100vh-90px)] rounded-xl border border-border bg-card flex-col overflow-hidden shadow-xs">
                                <div className="shrink-0 px-4 py-3 border-b border-border bg-muted/20 flex items-center justify-between">
                                    <div className="space-y-1.5">
                                        <Skeleton className="h-4 w-28" />
                                        <Skeleton className="h-3 w-40" />
                                    </div>
                                    <Skeleton className="h-7 w-14 rounded-md" />
                                </div>
                                <div className="shrink-0 px-4 py-3 border-b border-border space-y-2.5">
                                    <Skeleton className="h-14 w-full rounded-lg" />
                                </div>
                                <div className="flex-1 p-4 space-y-3 overflow-hidden">
                                    <Skeleton className="h-12 w-3/4 rounded-xl" />
                                    <Skeleton className="h-10 w-2/3 rounded-xl ml-auto" />
                                    <Skeleton className="h-16 w-4/5 rounded-xl" />
                                </div>
                            </aside>
                        </div>
                    )}
                </div>
            </div>
        );
    }

    if (error) {
        return (
            <div className="rounded-xl border border-border bg-card p-8 text-center space-y-3">
                <p className="text-xs text-rose-500">{error}</p>
                <Button size="sm" variant="outline" onClick={() => void loadData()}>
                    Retry
                </Button>
            </div>
        );
    }

    const filterTabs: { id: ContactFilter; label: string; count: number }[] = [
        { id: "all", label: "All", count: counts.all },
        { id: "completed", label: "Completed", count: counts.completed },
        { id: "unreached", label: "Unreached", count: counts.unreached },
        { id: "pending", label: "Pending", count: counts.pending },
        ...(counts.in_progress > 0
            ? [{ id: "in_progress" as const, label: "In Progress", count: counts.in_progress }]
            : []),
    ];

    const contactRuns = pageRows
        .map((r) => r.winningRun)
        .filter((r): r is WorkflowRunResponseSchema => Boolean(r));
    const activeSplitRunId =
        splitRunId && contactRuns.some((r) => r.id === splitRunId)
            ? splitRunId
            : (contactRuns[0]?.id ?? null);

    return (
        <div className="min-h-[calc(100vh-14rem)] flex flex-col justify-between gap-3">
            <div className="flex-1 min-w-0">
            <div className="flex items-start">
            {/* Framed Table Container (single natural page scroll) */}
            <div className="relative flex-1 min-w-0 rounded-lg border border-border bg-card overflow-x-auto [&_[data-slot=table-container]]:overflow-visible">
                <Table>
                    <TableHeader>
                        <TableRow className="bg-muted/20 border-b border-border hover:bg-transparent">
                            <TableHead className="w-8 py-2.5 px-2 text-center" />
                            <TableHead className="font-medium text-xs text-muted-foreground py-2.5 px-3 whitespace-nowrap">Contact</TableHead>
                            <TableHead className="font-medium text-xs text-muted-foreground py-2.5 px-3 whitespace-nowrap">Status</TableHead>
                            <TableHead className="font-medium text-xs text-muted-foreground py-2.5 px-3 whitespace-nowrap">Attempts</TableHead>
                            <TableHead className="font-medium text-xs text-muted-foreground py-2.5 px-3 whitespace-nowrap">Duration</TableHead>
                            <TableHead className="font-medium text-xs text-muted-foreground py-2.5 px-3 whitespace-nowrap">Last Dialed</TableHead>
                            <TableHead className="w-10 py-2.5 px-2" />
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {pageRows.length === 0 ? (
                            <TableRow>
                                <TableCell colSpan={7} className="py-10 text-center text-xs text-muted-foreground">
                                    No contacts match this filter.
                                </TableCell>
                            </TableRow>
                        ) : (
                            pageRows.map((c) => {
                                const isExpandable = Boolean(c.winningRun);
                                const isExpanded = expandedRowIdx === c.rowIndex;
                                const isSplitSelected = Boolean(splitView && c.winningRun && activeSplitRunId === c.winningRun.id);
                                return (
                                    <React.Fragment key={c.rowIndex}>
                                        <TableRow
                                            className={`transition-colors ${
                                                isExpandable ? "cursor-pointer " : ""
                                            }${
                                                isExpanded || isSplitSelected
                                                    ? "bg-orange-500/12 hover:bg-orange-500/18 border-l-2 border-l-orange-500"
                                                    : isExpandable
                                                        ? "hover:bg-muted/75 dark:hover:bg-muted/60"
                                                        : ""
                                            }`}
                                            onClick={() => {
                                                if (!isExpandable || !c.winningRun) return;
                                                if (splitView) {
                                                    setSplitRunId(c.winningRun.id);
                                                    return;
                                                }
                                                setExpandedRowIdx(isExpanded ? null : c.rowIndex);
                                            }}
                                        >
                                            <TableCell
                                                className="w-8 py-2 px-2 text-center"
                                                onClick={(e) => {
                                                    if (!isExpandable) return;
                                                    e.stopPropagation();
                                                    setExpandedRowIdx(isExpanded ? null : c.rowIndex);
                                                }}
                                            >
                                                {isExpandable ? (
                                                    isExpanded ? (
                                                        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground mx-auto" />
                                                    ) : (
                                                        <ChevronRight className="h-3.5 w-3.5 text-muted-foreground mx-auto" />
                                                    )
                                                ) : (
                                                    <span className="text-[11px] font-mono text-muted-foreground/50 tabular-nums">
                                                        {c.rowIndex}
                                                    </span>
                                                )}
                                            </TableCell>
                                            <TableCell className="py-2.5 px-3.5">
                                                <div className="flex flex-col min-w-0">
                                                    <span className="text-[13px] font-medium text-foreground tabular-nums truncate">
                                                        {c.phone}
                                                    </span>
                                                    {c.name && (
                                                        <span className="text-[11px] text-muted-foreground truncate max-w-[240px]">
                                                            {c.name}
                                                        </span>
                                                    )}
                                                </div>
                                            </TableCell>
                                            <TableCell className="py-2.5 px-3.5 whitespace-nowrap">
                                                <span className="inline-flex items-center gap-2 text-[13px] text-foreground/90">
                                                    <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${c.dotClass}`} />
                                                    {c.statusLabel}
                                                </span>
                                            </TableCell>
                                            <TableCell className="py-2.5 px-3.5 text-xs tabular-nums text-muted-foreground whitespace-nowrap">
                                                {c.attempts === 0 ? "0" : `${c.attempts} ${c.attempts === 1 ? "try" : "tries"}`}
                                            </TableCell>
                                            <TableCell className="py-2.5 px-3.5 text-[13px] font-medium tabular-nums whitespace-nowrap">
                                                {formatDuration(c.durationSecs)}
                                            </TableCell>
                                            <TableCell className="py-2.5 px-3.5 text-xs text-muted-foreground tabular-nums whitespace-nowrap">
                                                {c.lastDialedAt ? formatDateTime(c.lastDialedAt, organizationTimezone) : "—"}
                                            </TableCell>
                                            <TableCell className="py-2.5 px-2 text-right">
                                                {c.winningRun && (
                                                    <Button
                                                        size="icon"
                                                        variant="ghost"
                                                        className="h-7 w-7 text-muted-foreground hover:text-foreground"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setInspectedRun(c.winningRun!);
                                                        }}
                                                    >
                                                        <ArrowRight className="h-3.5 w-3.5" />
                                                    </Button>
                                                )}
                                            </TableCell>
                                        </TableRow>
                                        {isExpanded && c.winningRun && (
                                            <TableRow className="hover:bg-transparent bg-muted/10 border-b border-border/60">
                                                <TableCell colSpan={7} className="p-0">
                                                    <PciRowDrawer run={c.winningRun} schema={postCallSchema} onOpenRun={setInspectedRun} />
                                                </TableCell>
                                            </TableRow>
                                        )}
                                    </React.Fragment>
                                );
                            })
                        )}
                    </TableBody>
                </Table>
            </div>

            {splitMounted && (() => {
                const idx = contactRuns.findIndex((r) => r.id === activeSplitRunId);
                const activeIdx = idx >= 0 ? idx : 0;
                const activeSplitRun = contactRuns[activeIdx] || null;
                if (!activeSplitRun) return null;
                return (
                    <div
                        className={`hidden xl:block shrink-0 sticky top-4 overflow-hidden transition-[width,opacity,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                            splitOpenAnim
                                ? "xl:w-[450px] 2xl:w-[500px] ml-4 opacity-100"
                                : "w-0 xl:w-0 2xl:w-0 ml-0 opacity-0 pointer-events-none"
                        }`}
                    >
                        <RunSplitPane
                            run={activeSplitRun}
                            schema={postCallSchema}
                            canPrev={activeIdx > 0}
                            canNext={activeIdx < contactRuns.length - 1}
                            onStep={(dir) => {
                                const next = contactRuns[activeIdx + dir];
                                if (next) setSplitRunId(next.id);
                            }}
                            onOpenFull={(r) => setInspectedRun(r)}
                            onClose={() => setSplitView(false)}
                        />
                    </div>
                );
            })()}
            </div>
            </div>

            {/* Floating Bottom Command Bar (Tabs + Search + Filters + Pagination + Split + Refresh + Export + Help) */}
            <div className="mt-auto sticky bottom-4 z-30 flex justify-center pointer-events-none pt-1">
                {loading && contacts.length === 0 ? (
                    <div className="pointer-events-auto rounded-xl border border-border bg-card/95 ring-1 ring-black/5 shadow-[0_14px_38px_-6px_rgba(15,23,42,0.22),0_4px_12px_-2px_rgba(15,23,42,0.08)] dark:border-zinc-700/90 dark:bg-zinc-900/95 dark:ring-white/10 dark:shadow-[0_18px_50px_rgba(0,0,0,0.85)] backdrop-blur-md px-2 py-1.5 flex items-center gap-2">
                        <div className="flex items-center gap-1 rounded-lg bg-muted/60 p-0.5 border border-border/50">
                            <Skeleton className="h-6 w-14 rounded-md" />
                            <Skeleton className="h-6 w-16 rounded-md" />
                            <Skeleton className="h-6 w-16 rounded-md" />
                        </div>
                        <Skeleton className="h-7 w-36 rounded-lg hidden sm:block" />
                        <Skeleton className="h-7 w-16 rounded-lg" />
                        <div className="flex items-center gap-1.5 pl-1.5 border-l border-border/80">
                            <Skeleton className="h-7 w-16 rounded-lg hidden xl:block" />
                            <Skeleton className="h-7 w-20 rounded-lg" />
                            <Skeleton className="h-7 w-16 rounded-lg" />
                            <Skeleton className="h-7 w-7 rounded-lg" />
                        </div>
                    </div>
                ) : (
                <FilterBuilder
                    variant="pill"
                    availableAttributes={CONTACT_FILTER_ATTRIBUTES}
                    activeFilters={activeFilters}
                    onFiltersChange={handleFiltersChange}
                    onApplyFilters={handleApplyFilters}
                    onClearFilters={handleClearFilters}
                    isExecuting={false}
                    hasAppliedFilters={appliedFilters.length > 0}
                    leftSlot={
                        <div className="flex flex-wrap items-center gap-1.5">
                            <div className="flex items-center gap-0.5 rounded-lg bg-muted/70 p-0.5 border border-border/60 overflow-x-auto">
                                {filterTabs.map((t) => {
                                    const active = filter === t.id;
                                    return (
                                        <button
                                            key={t.id}
                                            type="button"
                                            onClick={() => {
                                                setFilter(t.id);
                                                setPage(1);
                                                setExpandedRowIdx(null);
                                            }}
                                            className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-md text-[11px] transition-all cursor-pointer whitespace-nowrap ${
                                                active
                                                    ? "bg-orange-500 text-white font-semibold shadow-xs"
                                                    : "text-muted-foreground hover:text-foreground hover:bg-background/60 font-medium"
                                            }`}
                                        >
                                            <span>{t.label}</span>
                                            <span className={`text-[10px] tabular-nums ${active ? "text-white/85 font-medium" : "text-muted-foreground/80"}`}>
                                                {t.count.toLocaleString()}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>

                            <div className="relative w-28 sm:w-32">
                                <Search className="h-3 w-3 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2" />
                                <input
                                    value={search}
                                    onChange={(e) => {
                                        setSearch(e.target.value);
                                        setPage(1);
                                        setExpandedRowIdx(null);
                                    }}
                                    placeholder="Search..."
                                    className="h-7 w-full rounded-lg border border-border bg-background pl-6.5 pr-5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20"
                                />
                                {search && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setSearch("");
                                            setPage(1);
                                            setExpandedRowIdx(null);
                                        }}
                                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                                    >
                                        <X className="h-3 w-3" />
                                    </button>
                                )}
                            </div>
                        </div>
                    }
                    rightSlot={
                        <div className="flex items-center gap-1.5 pl-1.5 border-l border-border/80">
                            {totalPages > 1 && (
                                <div className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-background px-1 h-7 text-xs text-muted-foreground">
                                    <button
                                        type="button"
                                        disabled={safePage <= 1}
                                        onClick={() => {
                                            setPage((p) => Math.max(1, p - 1));
                                            setExpandedRowIdx(null);
                                        }}
                                        className="inline-flex items-center justify-center h-5 w-5 rounded-md hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer"
                                        title="Previous page"
                                    >
                                        <ChevronLeft className="h-3.5 w-3.5" />
                                    </button>
                                    <span className="px-1.5 text-[11px] tabular-nums font-medium text-foreground/85">
                                        {safePage.toLocaleString()} / {totalPages.toLocaleString()}
                                    </span>
                                    <button
                                        type="button"
                                        disabled={safePage >= totalPages}
                                        onClick={() => {
                                            setPage((p) => Math.min(totalPages, p + 1));
                                            setExpandedRowIdx(null);
                                        }}
                                        className="inline-flex items-center justify-center h-5 w-5 rounded-md hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer"
                                        title="Next page"
                                    >
                                        <ChevronRight className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            )}
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className={`hidden xl:inline-flex h-7 px-2 rounded-lg text-xs font-medium gap-1 transition-colors cursor-pointer ${
                                    splitView
                                        ? "border-orange-500/50 bg-orange-500/10 text-orange-600 dark:text-orange-400"
                                        : "border-border bg-background hover:bg-muted/60 text-muted-foreground hover:text-foreground"
                                }`}
                                onClick={() => {
                                    setSplitView((prev) => {
                                        const next = !prev;
                                        if (next && !splitRunId && contactRuns.length > 0) {
                                            setSplitRunId(contactRuns[0].id);
                                        }
                                        return next;
                                    });
                                }}
                                title="Toggle wide-screen split preview"
                            >
                                <PanelRight className="h-3.5 w-3.5" />
                                <span>Split</span>
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="group h-7 w-7 p-0 rounded-lg border-border bg-background hover:bg-muted/60 text-foreground/85 hover:text-foreground transition-all cursor-pointer"
                                onClick={() => void loadData()}
                                disabled={loading}
                                title={loading ? "Refreshing..." : "Refresh Contacts"}
                            >
                                {loading ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                                ) : (
                                    <RefreshCw className="h-3.5 w-3.5 text-muted-foreground transition-transform duration-300 group-hover:rotate-45" />
                                )}
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 w-7 p-0 rounded-lg border-border bg-background hover:bg-muted/60 text-foreground/85 hover:text-foreground cursor-pointer"
                                onClick={handleExportCsv}
                                disabled={filteredContacts.length === 0}
                                title="Export contacts CSV"
                            >
                                <Download className="h-3.5 w-3.5" />
                            </Button>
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
                                    className={`inline-flex items-center justify-center h-7 w-7 rounded-lg border transition-colors cursor-pointer ${
                                        outcomeHelpOpen
                                            ? "border-orange-500/50 bg-orange-500/10 text-orange-600 dark:text-orange-400"
                                            : "border-border bg-background hover:bg-muted/60 text-muted-foreground hover:text-foreground"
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
                                                { dot: "bg-emerald-500", title: "Call Completed / Transferred", desc: "Call finished its goal, ended by agent, or transferred to a person." },
                                                { dot: "bg-indigo-500", title: "Partial / Incomplete", desc: "Caller spoke and engaged, but hung up before completion." },
                                                { dot: "bg-zinc-400", title: "No Caller Speech", desc: "Call connected, but the caller stayed silent or hung up immediately." },
                                                { dot: "bg-amber-500", title: "Ringing / Voicemail / Busy", desc: "Waiting for pickup, or unanswered / voicemail." },
                                                { dot: "bg-orange-500", title: "On Call", desc: "Live call answered and AI agent is speaking." },
                                                { dot: "bg-rose-500", title: "Call Failed / Error / DNC", desc: "Dial failed, network/carrier error, or blocked by Do Not Call." },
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
                    }
                />
                )}
            </div>
            <RunDetailSheet
                open={Boolean(inspectedRun)}
                onOpenChange={(next) => {
                    if (!next) setInspectedRun(null);
                }}
                run={inspectedRun}
                runs={pageRows.map((r) => r.winningRun).filter((r): r is WorkflowRunResponseSchema => Boolean(r))}
                onSelectRun={setInspectedRun}
                schema={postCallSchema}
            />
        </div>
    );
}
