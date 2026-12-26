"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
    ArrowRight,
    CalendarClock,
    ChevronDown,
    ChevronUp,
    Copy,
    Download,
    FileSpreadsheet,
    FileText,
    Loader2,
    Maximize2,
    Pause,
    Pencil,
    PhoneCall,
    Play,
    RefreshCw,
    RotateCw,
    Search,
    Settings2,
    Users,
    X,
} from "lucide-react";

import { toast } from "sonner";

import {
    downloadCampaignReportApiV1CampaignCampaignIdReportGet,
    getCampaignApiV1CampaignCampaignIdGet,
    getCampaignRunsApiV1CampaignCampaignIdRunsGet,
    getCampaignSourceDownloadUrlApiV1CampaignCampaignIdSourceDownloadUrlGet,
} from "@/client/sdk.gen";
import type { CampaignResponse, WorkflowRunResponseSchema } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { useOrganizationTimezone } from "@/hooks/useOrganizationTimezone";
import { useAuth } from "@/lib/auth";
import { openCampaignExecutivePdfReport } from "@/lib/campaignPdfReport";
import { parseCsvPreview, type CsvPreviewData } from "@/lib/csvPreview";
import { fetchUsageByRuns } from "@/lib/usageCost";
import { formatDate, formatDateTime } from "@/lib/dateTime";
import {
    getActiveCallBadge,
    getDispositionBadge,
    isConnectedDisposition,
    resolveCanonicalOutcome,
} from "@/lib/dispositionLabels";
import { cn } from "@/lib/utils";

const STATUS_STYLE: Record<string, { label: string; dot: string }> = {
    created: { label: "Draft", dot: "bg-zinc-400" },
    syncing: { label: "Preparing", dot: "bg-orange-500 animate-pulse" },
    running: { label: "Running", dot: "bg-orange-500 animate-pulse" },
    paused: { label: "Paused", dot: "bg-amber-500" },
    completed: { label: "Completed", dot: "bg-emerald-500" },
    failed: { label: "Failed", dot: "bg-rose-500" },
};

function formatDurationShort(secs: number): string {
    if (!secs || secs <= 0) return "00:00";
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function normalizePhone(raw: string | undefined | null): string {
    if (!raw) return "";
    const digits = String(raw).replace(/\D/g, "");
    return digits.length > 10 ? digits.slice(-10) : digits;
}

interface CampaignSplitPaneProps {
    campaign: CampaignResponse;
    canPrev: boolean;
    canNext: boolean;
    onStep: (dir: -1 | 1) => void;
    onOpenFull: (campaignId: number) => void;
    onEdit: (campaignId: number) => void;
    onClone: (campaignId: number) => void;
    onTogglePause: (campaign: CampaignResponse) => void;
    togglingPause?: boolean;
    onSelectRun?: (run: WorkflowRunResponseSchema, allRuns: WorkflowRunResponseSchema[]) => void;
    onClose: () => void;
}

export function CampaignSplitPane({
    campaign,
    canPrev,
    canNext,
    onStep,
    onOpenFull,
    onEdit,
    onClone,
    onTogglePause,
    togglingPause = false,
    onSelectRun,
    onClose,
}: CampaignSplitPaneProps) {
    const { getAccessToken } = useAuth();
    const { orgContext } = useOrgConfig();
    const organizationTimezone = useOrganizationTimezone();

    const [activeTab, setActiveTab] = useState<"calls" | "contacts" | "insights">("calls");
    const [summaryCollapsed, setSummaryCollapsed] = useState<boolean>(() => {
        if (typeof window === "undefined") return false;
        try {
            return window.localStorage.getItem("talkar:campaign_split_collapsed") === "true";
        } catch {
            return false;
        }
    });
    const toggleSummaryCollapsed = useCallback(() => {
        setSummaryCollapsed((prev) => {
            const next = !prev;
            try {
                window.localStorage.setItem("talkar:campaign_split_collapsed", String(next));
            } catch {
                // ignore storage errors
            }
            return next;
        });
    }, []);
    const [detailCampaign, setDetailCampaign] = useState<CampaignResponse | null>(null);
    const [recentRuns, setRecentRuns] = useState<WorkflowRunResponseSchema[]>([]);
    const [loadingRuns, setLoadingRuns] = useState(true);
    const [callSearch, setCallSearch] = useState("");
    const [callFilter, setCallFilter] = useState<"all" | "completed" | "failed">("all");

    const [csvData, setCsvData] = useState<CsvPreviewData | null>(null);
    const [loadingContacts, setLoadingContacts] = useState(false);
    const [contactsLoadedForId, setContactsLoadedForId] = useState<number | null>(null);
    const [contactSearch, setContactSearch] = useState("");
    const [downloadingCsv, setDownloadingCsv] = useState(false);

    const fetchCampaignData = useCallback(async () => {
        setLoadingRuns(true);
        try {
            const accessToken = await getAccessToken();
            const [runsRes, detailRes] = await Promise.all([
                getCampaignRunsApiV1CampaignCampaignIdRunsGet({
                    path: { campaign_id: campaign.id },
                    query: { page: 1, limit: 50 },
                    headers: { Authorization: `Bearer ${accessToken}` },
                }),
                getCampaignApiV1CampaignCampaignIdGet({
                    path: { campaign_id: campaign.id },
                    headers: { Authorization: `Bearer ${accessToken}` },
                }),
            ]);
            setRecentRuns((runsRes.data?.runs || []) as unknown as WorkflowRunResponseSchema[]);
            if (detailRes.data) {
                setDetailCampaign(detailRes.data);
            }
        } catch {
            setRecentRuns([]);
        } finally {
            setLoadingRuns(false);
        }
    }, [campaign.id, getAccessToken]);

    useEffect(() => {
        setCallSearch("");
        setContactSearch("");
        setCallFilter("all");
        setCsvData(null);
        setContactsLoadedForId(null);
        setDetailCampaign(null);
        void fetchCampaignData();
    }, [campaign.id, fetchCampaignData]);

    // Lazy-load CSV contacts when Contacts tab is opened
    useEffect(() => {
        if (activeTab !== "contacts" || contactsLoadedForId === campaign.id) return;
        let cancelled = false;
        setLoadingContacts(true);
        (async () => {
            try {
                const accessToken = await getAccessToken();
                const urlRes = await getCampaignSourceDownloadUrlApiV1CampaignCampaignIdSourceDownloadUrlGet({
                    path: { campaign_id: campaign.id },
                    headers: { Authorization: `Bearer ${accessToken}` },
                });
                const downloadUrl = urlRes.data?.download_url;
                if (!downloadUrl) throw new Error("No download URL");
                const fileRes = await fetch(downloadUrl);
                const text = await fileRes.text();
                if (!cancelled) {
                    setCsvData(parseCsvPreview(text));
                    setContactsLoadedForId(campaign.id);
                }
            } catch {
                if (!cancelled) {
                    setCsvData(null);
                    setContactsLoadedForId(campaign.id);
                }
            } finally {
                if (!cancelled) setLoadingContacts(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [activeTab, campaign.id, contactsLoadedForId, getAccessToken]);

    const handleDownloadCsv = async () => {
        setDownloadingCsv(true);
        try {
            const accessToken = await getAccessToken();
            const urlRes = await getCampaignSourceDownloadUrlApiV1CampaignCampaignIdSourceDownloadUrlGet({
                path: { campaign_id: campaign.id },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            const downloadUrl = urlRes.data?.download_url;
            if (downloadUrl) {
                window.open(downloadUrl, "_blank", "noopener,noreferrer");
            }
        } finally {
            setDownloadingCsv(false);
        }
    };

    const handleDownloadCsvReport = async () => {
        setDownloadingCsv(true);
        try {
            const accessToken = await getAccessToken();
            const response = await downloadCampaignReportApiV1CampaignCampaignIdReportGet({
                path: { campaign_id: campaign.id },
                query: {},
                headers: { Authorization: `Bearer ${accessToken}` },
                parseAs: "blob",
            });
            if (response.data) {
                const blob = response.data as Blob;
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `campaign_${campaign.id}_report.csv`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                window.URL.revokeObjectURL(url);
                toast.success("CSV report downloaded");
            } else {
                toast.error("Failed to download report");
            }
        } catch {
            toast.error("Failed to download report");
        } finally {
            setDownloadingCsv(false);
        }
    };

    const handleDownloadPdfReport = async () => {
        setDownloadingCsv(true);
        try {
            const firstRes = await getCampaignRunsApiV1CampaignCampaignIdRunsGet({
                path: { campaign_id: campaign.id },
                query: { page: 1, limit: 100 },
            });
            let allRuns = (firstRes.data?.runs || []) as unknown as WorkflowRunResponseSchema[];
            const totalPages = firstRes.data?.total_pages || 1;
            for (let start = 2; start <= totalPages; start += 5) {
                const end = Math.min(totalPages, start + 4);
                const batch = await Promise.all(
                    Array.from({ length: end - start + 1 }, (_, i) =>
                        getCampaignRunsApiV1CampaignCampaignIdRunsGet({
                            path: { campaign_id: campaign.id },
                            query: { page: start + i, limit: 100 },
                        })
                    )
                );
                for (const r of batch) {
                    if (r.data?.runs) {
                        allRuns = allRuns.concat(r.data.runs as unknown as WorkflowRunResponseSchema[]);
                    }
                }
            }

            let totalSpendPaise: number | null = null;
            let chargedRunsCount: number | null = null;
            if (orgContext?.organization_id && allRuns.length > 0) {
                try {
                    const usage = await fetchUsageByRuns(
                        orgContext.organization_id,
                        allRuns.map((r) => r.id)
                    );
                    if (usage) {
                        totalSpendPaise = usage.total_spend_paise;
                        chargedRunsCount = usage.charged_runs_count;
                    }
                } catch {
                    // optional spend enrichment
                }
            }

            openCampaignExecutivePdfReport({
                campaignId: campaign.id,
                campaignName: effectiveCampaign.name,
                workflowName: effectiveCampaign.workflow_name || "",
                totalContacts: effectiveCampaign.total_rows || 0,
                runs: allRuns,
                totalSpendPaise,
                chargedRunsCount,
                timezone: organizationTimezone,
            });
        } catch {
            toast.error("Failed to generate PDF report");
        } finally {
            setDownloadingCsv(false);
        }
    };

    const effectiveCampaign = detailCampaign ?? campaign;
    const statusInfo = STATUS_STYLE[effectiveCampaign.state] || { label: effectiveCampaign.state, dot: "bg-zinc-400" };
    const activeCount = effectiveCampaign.active_count ?? 0;
    const totalContacts = effectiveCampaign.total_rows ?? 0;
    const completedContacts =
        effectiveCampaign.connected_leads_count ?? effectiveCampaign.completed_calls_count ?? 0;
    const rawFailedContacts =
        effectiveCampaign.unreached_leads_count ?? effectiveCampaign.failed_rows ?? 0;
    const failedContacts =
        totalContacts > 0
            ? Math.min(rawFailedContacts, Math.max(0, totalContacts - completedContacts))
            : rawFailedContacts;
    const retriesCount = effectiveCampaign.retry_attempts_count ?? 0;
    const scheduledRetriesCount = effectiveCampaign.scheduled_retries_count ?? 0;
    const resolvedContacts = Math.min(totalContacts, completedContacts + failedContacts);
    const pendingContacts = Math.max(0, totalContacts - resolvedContacts);
    const totalDials = Math.max(
        effectiveCampaign.executed_count ?? 0,
        (effectiveCampaign.completed_calls_count ?? 0) +
            (effectiveCampaign.failed_calls_count ?? 0) +
            (effectiveCampaign.unanswered_calls_count ?? 0) +
            activeCount
    );

    const contactPercent =
        totalContacts > 0
            ? Math.min(100, Math.round((resolvedContacts / totalContacts) * 100))
            : totalDials > 0
                ? Math.min(100, Math.round(((effectiveCampaign.executed_count ?? 0) / totalDials) * 100))
                : 0;

    const canTogglePause = effectiveCampaign.state === "running" || effectiveCampaign.state === "paused";
    const canEdit = ["created", "running", "paused"].includes(effectiveCampaign.state);

    // Filtered Call History
    const filteredRuns = useMemo(() => {
        const q = callSearch.trim().toLowerCase();
        return recentRuns.filter((run) => {
            const initCtx = run.initial_context as Record<string, any> | undefined;
            const gathered = run.gathered_context as Record<string, any> | undefined;
            const phone =
                (initCtx?.phone_number as string | undefined) ||
                (gathered?.called_number as string | undefined) ||
                (gathered?.caller_number as string | undefined) ||
                `Run #${run.id}`;
            const rawDisp = resolveCanonicalOutcome(
                run.gathered_context,
                (run as Record<string, any>).disposition as string | undefined
            );
            const isConnected = isConnectedDisposition(rawDisp) || (run.is_completed && !rawDisp);

            if (callFilter === "completed" && !isConnected) return false;
            if (callFilter === "failed" && isConnected) return false;
            if (q) {
                const badgeLabel = rawDisp ? getDispositionBadge(rawDisp).label.toLowerCase() : "";
                if (!phone.toLowerCase().includes(q) && !String(run.id).includes(q) && !badgeLabel.includes(q)) {
                    return false;
                }
            }
            return true;
        });
    }, [recentRuns, callSearch, callFilter]);

    // Outcome breakdown for Insights & progress bar
    const outcomeBreakdown = useMemo(() => {
        const map = new Map<string, { label: string; dotClass: string; count: number }>();
        recentRuns.forEach((run) => {
            const rawDisp = resolveCanonicalOutcome(
                run.gathered_context,
                (run as Record<string, any>).disposition as string | undefined
            );
            const badge = rawDisp
                ? getDispositionBadge(rawDisp)
                : run.is_completed
                    ? getDispositionBadge("completed")
                    : getActiveCallBadge(run);
            const prev = map.get(badge.label);
            if (prev) prev.count += 1;
            else map.set(badge.label, { label: badge.label, dotClass: badge.dotClass, count: 1 });
        });
        return Array.from(map.values()).sort((a, b) => b.count - a.count);
    }, [recentRuns]);

    // Map phone -> latest run for Contacts tab
    const runsByPhone = useMemo(() => {
        const map = new Map<string, WorkflowRunResponseSchema>();
        recentRuns.forEach((run) => {
            const initCtx = run.initial_context as Record<string, any> | undefined;
            const gathered = run.gathered_context as Record<string, any> | undefined;
            const phone =
                (initCtx?.phone_number as string | undefined) ||
                (gathered?.called_number as string | undefined) ||
                (gathered?.caller_number as string | undefined);
            const norm = normalizePhone(phone);
            if (norm && !map.has(norm)) {
                map.set(norm, run);
            }
        });
        return map;
    }, [recentRuns]);

    // Contacts rows from CSV
    const contactRows = useMemo(() => {
        if (!csvData || !csvData.headers.length) return [];
        const headers = csvData.headers;
        const phoneColIdx = Math.max(
            0,
            headers.findIndex((h) => /phone|mobile|number|contact/i.test(h))
        );
        const nameColIdx = headers.findIndex((h) => /name|lead|customer/i.test(h));
        const q = contactSearch.trim().toLowerCase();

        return csvData.rows
            .map((row, idx) => {
                const phone = row[phoneColIdx] || row[0] || "";
                const name = nameColIdx >= 0 ? row[nameColIdx] : "";
                const matchedRun = runsByPhone.get(normalizePhone(phone));
                return { idx, phone, name, matchedRun, raw: row };
            })
            .filter((item) => {
                if (!q) return true;
                return (
                    item.phone.toLowerCase().includes(q) ||
                    (item.name && item.name.toLowerCase().includes(q))
                );
            });
    }, [csvData, contactSearch, runsByPhone]);

    const scheduleCfg = (effectiveCampaign as any).schedule_config as Record<string, any> | undefined;
    const retryCfg = (effectiveCampaign as any).retry_config as Record<string, any> | undefined;
    const maxConc = (effectiveCampaign as any).max_concurrency as number | undefined;

    return (
        <aside className="flex w-full xl:w-[450px] 2xl:w-[500px] h-[calc(100vh-90px)] rounded-xl border border-border bg-card flex-col overflow-hidden shadow-xs">
            {/* Header */}
            <div className="shrink-0 px-4 py-2.5 border-b border-border flex items-center justify-between gap-2 bg-muted/20">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-foreground truncate">{effectiveCampaign.name}</span>
                        <span className="text-[11px] font-mono text-muted-foreground shrink-0">#{effectiveCampaign.id}</span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-muted-foreground mt-0.5 truncate">
                        <span className="inline-flex items-center gap-1.5 text-foreground/85 font-medium shrink-0">
                            <span className={`h-1.5 w-1.5 rounded-full ${statusInfo.dot}`} />
                            {statusInfo.label}
                        </span>
                        <span>·</span>
                        <span className="truncate">{effectiveCampaign.workflow_name}</span>
                        <span>·</span>
                        <span className="shrink-0">{formatDate(effectiveCampaign.created_at, organizationTimezone)}</span>
                    </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                    <div className="inline-flex items-center rounded-md border border-border bg-background">
                        <button
                            type="button"
                            disabled={!canPrev}
                            onClick={() => onStep(-1)}
                            className="h-7 w-7 inline-flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
                            title="Previous campaign"
                        >
                            <ChevronUp className="h-3.5 w-3.5" />
                        </button>
                        <div className="w-px h-4 bg-border" />
                        <button
                            type="button"
                            disabled={!canNext}
                            onClick={() => onStep(1)}
                            className="h-7 w-7 inline-flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
                            title="Next campaign"
                        >
                            <ChevronDown className="h-3.5 w-3.5" />
                        </button>
                    </div>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => onOpenFull(effectiveCampaign.id)}
                        className="h-7 px-2 rounded-md text-[11px] font-medium gap-1 bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 text-white dark:text-white hover:text-white shadow-xs cursor-pointer"
                        title="Open full campaign details"
                    >
                        <Maximize2 className="h-3 w-3" />
                        <span>Full</span>
                    </Button>
                    <button
                        type="button"
                        onClick={onClose}
                        className="h-7 w-7 rounded-md inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                        title="Close split panel"
                    >
                        <X className="h-3.5 w-3.5" />
                    </button>
                </div>
            </div>

            {/* Compact Progress, Inline Breakdown & Actions (collapsible) */}
            {!summaryCollapsed ? (
            <div className="shrink-0 px-4 py-2 border-b border-border space-y-1.5 bg-muted/5">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-baseline gap-1.5 text-xs tabular-nums min-w-0">
                        <span className="font-semibold text-foreground">
                            {totalContacts > 0 ? `${resolvedContacts} / ${totalContacts}` : `${effectiveCampaign.executed_count ?? 0} / ${totalDials}`}
                        </span>
                        <span className="text-muted-foreground">resolved</span>
                        <span className="text-[11px] font-medium text-muted-foreground">({contactPercent}%)</span>
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0">
                        {canTogglePause && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={togglingPause}
                                onClick={() => onTogglePause(effectiveCampaign)}
                                className="h-6 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground cursor-pointer"
                            >
                                {togglingPause ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                ) : effectiveCampaign.state === "running" ? (
                                    <Pause className="h-3 w-3" />
                                ) : (
                                    <Play className="h-3 w-3" />
                                )}
                                <span>{effectiveCampaign.state === "running" ? "Pause" : "Resume"}</span>
                            </Button>
                        )}
                        {canEdit && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => onEdit(effectiveCampaign.id)}
                                className="h-6 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground cursor-pointer"
                            >
                                <Pencil className="h-3 w-3" />
                                <span>Edit</span>
                            </Button>
                        )}
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => onClone(effectiveCampaign.id)}
                            className="h-6 w-6 text-muted-foreground hover:text-foreground cursor-pointer"
                            title="Clone campaign"
                        >
                            <Copy className="h-3 w-3" />
                        </Button>
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    disabled={downloadingCsv}
                                    className="h-6 w-6 text-muted-foreground hover:text-foreground cursor-pointer"
                                    title="Export report or source CSV"
                                >
                                    {downloadingCsv ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-48">
                                <DropdownMenuLabel className="text-[10px] uppercase tracking-wider text-muted-foreground">
                                    Export &amp; Downloads
                                </DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onClick={() => void handleDownloadPdfReport()} className="text-xs gap-2 cursor-pointer">
                                    <FileText className="h-3.5 w-3.5 text-orange-500" />
                                    <span>Executive PDF Report</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => void handleDownloadCsvReport()} className="text-xs gap-2 cursor-pointer">
                                    <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                                    <span>CSV Report</span>
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onClick={() => void handleDownloadCsv()} className="text-xs gap-2 cursor-pointer">
                                    <Download className="h-3.5 w-3.5 text-muted-foreground" />
                                    <span>Source Contacts CSV</span>
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </div>

                <div className="w-full bg-muted h-1 rounded-full overflow-hidden">
                    <div
                        className={`h-full rounded-full transition-all duration-500 ${
                            effectiveCampaign.state === "completed"
                                ? "bg-emerald-500"
                                : effectiveCampaign.state === "paused"
                                    ? "bg-amber-500"
                                    : "bg-orange-500"
                        }`}
                        style={{ width: `${contactPercent}%` }}
                    />
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] tabular-nums text-muted-foreground">
                    <span><strong className="font-medium text-emerald-600 dark:text-emerald-400">{completedContacts}</strong> Completed</span>
                    <span><strong className="font-medium text-foreground">{pendingContacts}</strong> Queued</span>
                    <span>
                        <strong className="font-medium text-amber-600 dark:text-amber-400">{retriesCount}</strong> Retries
                        {scheduledRetriesCount > 0 && <span className="text-[10px]"> (+{scheduledRetriesCount})</span>}
                    </span>
                    <span><strong className="font-medium text-rose-600 dark:text-rose-400">{failedContacts}</strong> Failed</span>
                </div>
            </div>
            ) : (
                <div className="shrink-0 w-full bg-muted h-0.5 overflow-hidden">
                    <div
                        className={`h-full transition-all duration-500 ${
                            effectiveCampaign.state === "completed"
                                ? "bg-emerald-500"
                                : effectiveCampaign.state === "paused"
                                    ? "bg-amber-500"
                                    : "bg-orange-500"
                        }`}
                        style={{ width: `${contactPercent}%` }}
                    />
                </div>
            )}

            {/* Sub-Tabs: Calls | Contacts | Insights */}
            <div className="shrink-0 px-4 border-b border-border flex items-center justify-between gap-2 bg-muted/10">
                <div className="flex items-center gap-4 min-w-0">
                    {(
                        [
                            { id: "calls", label: `Calls (${recentRuns.length})` },
                            { id: "contacts", label: `Contacts (${totalContacts})` },
                            { id: "insights", label: "Insights" },
                        ] as const
                    ).map((t) => {
                        const active = activeTab === t.id;
                        return (
                            <button
                                key={t.id}
                                type="button"
                                onClick={() => setActiveTab(t.id)}
                                className={cn(
                                    "py-2 text-xs font-medium border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap",
                                    active
                                        ? "border-orange-500 text-foreground"
                                        : "border-transparent text-muted-foreground hover:text-foreground"
                                )}
                            >
                                {t.label}
                            </button>
                        );
                    })}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    <button
                        type="button"
                        onClick={() => void fetchCampaignData()}
                        className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                        title="Refresh campaign data"
                    >
                        <RefreshCw className={cn("h-3 w-3", loadingRuns && "animate-spin")} />
                    </button>
                    <button
                        type="button"
                        onClick={toggleSummaryCollapsed}
                        className="h-6 px-2 rounded-md flex items-center gap-1 text-[11px] font-medium bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 text-white dark:text-white shadow-xs transition-colors cursor-pointer"
                        title={summaryCollapsed ? "Expand progress & actions" : "Collapse progress & actions"}
                    >
                        {summaryCollapsed ? (
                            <>
                                <span>Expand</span>
                                <ChevronDown className="w-3.5 h-3.5" />
                            </>
                        ) : (
                            <>
                                <span>Mini</span>
                                <ChevronUp className="w-3.5 h-3.5" />
                            </>
                        )}
                    </button>
                </div>
            </div>

            {/* Tab 1: Call History */}
            {activeTab === "calls" && (
                <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                    <div className="shrink-0 px-3 py-2 border-b border-border/60 flex items-center gap-1.5 bg-background">
                        <div className="relative flex-1">
                            <Search className="h-3 w-3 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                            <input
                                type="text"
                                value={callSearch}
                                onChange={(e) => setCallSearch(e.target.value)}
                                placeholder="Filter calls by phone, #ID, outcome..."
                                className="h-7 w-full rounded-md border border-border bg-muted/20 pl-7 pr-6 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                            />
                            {callSearch && (
                                <button
                                    type="button"
                                    onClick={() => setCallSearch("")}
                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            )}
                        </div>
                        <div className="inline-flex items-center rounded-md bg-muted/60 p-0.5 text-[10px]">
                            {(["all", "completed", "failed"] as const).map((f) => (
                                <button
                                    key={f}
                                    type="button"
                                    onClick={() => setCallFilter(f)}
                                    className={cn(
                                        "px-2 py-1 rounded capitalize cursor-pointer transition-colors",
                                        callFilter === f
                                            ? "bg-background text-foreground font-semibold shadow-2xs"
                                            : "text-muted-foreground hover:text-foreground"
                                    )}
                                >
                                    {f}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="flex-1 overflow-y-auto divide-y divide-border/50">
                        {loadingRuns ? (
                            <div className="p-3 space-y-2.5">
                                {[1, 2, 3, 4, 5, 6].map((i) => (
                                    <div key={i} className="flex items-center justify-between gap-2 px-1 py-1.5">
                                        <div className="space-y-1.5">
                                            <Skeleton className="h-3.5 w-28" />
                                            <Skeleton className="h-2.5 w-20" />
                                        </div>
                                        <Skeleton className="h-3.5 w-20" />
                                        <Skeleton className="h-3.5 w-10" />
                                    </div>
                                ))}
                            </div>
                        ) : filteredRuns.length === 0 ? (
                            <div className="h-full min-h-[180px] flex flex-col items-center justify-center px-6 text-center space-y-1.5">
                                <PhoneCall className="h-5 w-5 text-muted-foreground/35" />
                                <p className="text-xs font-medium text-foreground">
                                    {recentRuns.length === 0 ? "No calls recorded yet" : "No matching calls"}
                                </p>
                                <p className="text-[11px] text-muted-foreground">
                                    {recentRuns.length === 0
                                        ? "Calls will stream here once this campaign starts dialing."
                                        : "Try adjusting your search or filter."}
                                </p>
                            </div>
                        ) : (
                            filteredRuns.map((run) => {
                                const initCtx = run.initial_context as Record<string, any> | undefined;
                                const gathered = run.gathered_context as Record<string, any> | undefined;
                                const phone =
                                    (initCtx?.phone_number as string | undefined) ||
                                    (gathered?.called_number as string | undefined) ||
                                    (gathered?.caller_number as string | undefined) ||
                                    `Run #${run.id}`;
                                const rawDisp = resolveCanonicalOutcome(
                                    run.gathered_context,
                                    (run as Record<string, any>).disposition as string | undefined
                                );
                                const badge = rawDisp
                                    ? getDispositionBadge(rawDisp)
                                    : run.is_completed
                                        ? getDispositionBadge("completed")
                                        : getActiveCallBadge(run);
                                const dur = Number((run.usage_info as Record<string, any> | undefined)?.call_duration_seconds ?? 0);

                                return (
                                    <button
                                        key={run.id}
                                        type="button"
                                        onClick={() => onSelectRun?.(run, recentRuns)}
                                        className="w-full px-4 py-2 flex items-center justify-between gap-2 text-left hover:bg-muted/65 transition-colors cursor-pointer"
                                    >
                                        <div className="min-w-0">
                                            <div className="text-xs font-medium text-foreground tabular-nums truncate">
                                                {phone}
                                            </div>
                                            <div className="text-[11px] text-muted-foreground tabular-nums flex items-center gap-1.5">
                                                <span>#{run.id}</span>
                                                <span>·</span>
                                                <span>{formatDateTime(run.created_at, organizationTimezone)}</span>
                                            </div>
                                        </div>
                                        <span className="inline-flex items-center gap-1.5 text-xs text-foreground/85 shrink-0">
                                            <span className={`h-1.5 w-1.5 rounded-full ${badge.dotClass}`} />
                                            {badge.label}
                                        </span>
                                        <span className="text-xs font-sans tabular-nums text-muted-foreground shrink-0">
                                            {formatDurationShort(dur)}
                                        </span>
                                    </button>
                                );
                            })
                        )}
                    </div>
                </div>
            )}

            {/* Tab 2: Contacts (CSV + Live Call Status) */}
            {activeTab === "contacts" && (
                <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                    <div className="shrink-0 px-3 py-2 border-b border-border/60 flex items-center gap-2 bg-background">
                        <div className="relative flex-1">
                            <Search className="h-3 w-3 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                            <input
                                type="text"
                                value={contactSearch}
                                onChange={(e) => setContactSearch(e.target.value)}
                                placeholder="Search contacts by name or phone..."
                                className="h-7 w-full rounded-md border border-border bg-muted/20 pl-7 pr-6 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                            />
                            {contactSearch && (
                                <button
                                    type="button"
                                    onClick={() => setContactSearch("")}
                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => onOpenFull(effectiveCampaign.id)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-orange-600 dark:text-orange-400 hover:underline shrink-0 cursor-pointer"
                        >
                            <span>Full table</span>
                            <ArrowRight className="h-3 w-3" />
                        </button>
                    </div>

                    <div className="flex-1 overflow-y-auto divide-y divide-border/50">
                        {loadingContacts ? (
                            <div className="p-3 space-y-2.5">
                                {[1, 2, 3, 4, 5, 6].map((i) => (
                                    <div key={i} className="flex items-center justify-between gap-2 px-1 py-1.5">
                                        <Skeleton className="h-3.5 w-32" />
                                        <Skeleton className="h-3.5 w-20" />
                                    </div>
                                ))}
                            </div>
                        ) : contactRows.length === 0 ? (
                            <div className="h-full min-h-[180px] flex flex-col items-center justify-center px-6 text-center space-y-1.5">
                                <Users className="h-5 w-5 text-muted-foreground/35" />
                                <p className="text-xs font-medium text-foreground">No contacts found</p>
                                <p className="text-[11px] text-muted-foreground">
                                    {csvData ? "Try a different search term." : "Source CSV is unavailable for preview."}
                                </p>
                            </div>
                        ) : (
                            contactRows.slice(0, 100).map((c) => {
                                const run = c.matchedRun;
                                const rawDisp = run
                                    ? resolveCanonicalOutcome(
                                          run.gathered_context,
                                          (run as Record<string, any>).disposition as string | undefined
                                      )
                                    : null;
                                const badge = run
                                    ? rawDisp
                                        ? getDispositionBadge(rawDisp)
                                        : run.is_completed
                                            ? getDispositionBadge("completed")
                                            : getActiveCallBadge(run)
                                    : { label: "Queued / Pending", dotClass: "bg-zinc-400" };

                                return (
                                    <div
                                        key={`${c.idx}-${c.phone}`}
                                        onClick={() => {
                                            if (run) onSelectRun?.(run, recentRuns);
                                        }}
                                        className={cn(
                                            "px-4 py-2 flex items-center justify-between gap-2 transition-colors",
                                            run ? "hover:bg-muted/65 cursor-pointer" : ""
                                        )}
                                    >
                                        <div className="min-w-0">
                                            <div className="text-xs font-medium text-foreground tabular-nums truncate">
                                                {c.phone || "—"}
                                            </div>
                                            {c.name && (
                                                <div className="text-[11px] text-muted-foreground truncate">
                                                    {c.name}
                                                </div>
                                            )}
                                        </div>
                                        <span className="inline-flex items-center gap-1.5 text-xs text-foreground/85 shrink-0">
                                            <span className={`h-1.5 w-1.5 rounded-full ${badge.dotClass}`} />
                                            {badge.label}
                                        </span>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>
            )}

            {/* Tab 3: Config & Insights */}
            {activeTab === "insights" && (
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                    {/* Outcome Distribution */}
                    <div className="space-y-2">
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                            Outcome Breakdown (Recent {recentRuns.length} Calls)
                        </div>
                        {outcomeBreakdown.length === 0 ? (
                            <p className="text-xs text-muted-foreground">No calls yet to compute outcome breakdown.</p>
                        ) : (
                            <div className="space-y-1.5">
                                {outcomeBreakdown.map((item) => {
                                    const pct = recentRuns.length > 0 ? Math.round((item.count / recentRuns.length) * 100) : 0;
                                    return (
                                        <div key={item.label} className="space-y-1">
                                            <div className="flex items-center justify-between text-xs">
                                                <span className="inline-flex items-center gap-1.5 text-foreground">
                                                    <span className={`h-1.5 w-1.5 rounded-full ${item.dotClass}`} />
                                                    {item.label}
                                                </span>
                                                <span className="tabular-nums text-muted-foreground">
                                                    {item.count} ({pct}%)
                                                </span>
                                            </div>
                                            <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                                                <div className={`h-full rounded-full ${item.dotClass}`} style={{ width: `${pct}%` }} />
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* Calling Schedule & Concurrency */}
                    <div className="rounded-lg border border-border/70 bg-muted/15 p-3 space-y-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                            <CalendarClock className="h-3.5 w-3.5 text-orange-500" />
                            <span>Schedule & Capacity</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-xs">
                            <div>
                                <div className="text-[10px] text-muted-foreground">Calling Window</div>
                                <div className="font-medium text-foreground">
                                    {scheduleCfg?.start_time && scheduleCfg?.end_time
                                        ? `${scheduleCfg.start_time} – ${scheduleCfg.end_time}`
                                        : "24/7 (Anytime)"}
                                </div>
                            </div>
                            <div>
                                <div className="text-[10px] text-muted-foreground">Max Concurrency</div>
                                <div className="font-medium text-foreground tabular-nums">
                                    {maxConc ? `${maxConc} parallel calls` : "Default"}
                                </div>
                            </div>
                            <div>
                                <div className="text-[10px] text-muted-foreground">Timezone</div>
                                <div className="font-medium text-foreground truncate">
                                    {scheduleCfg?.timezone || organizationTimezone || "UTC"}
                                </div>
                            </div>
                            <div>
                                <div className="text-[10px] text-muted-foreground">Source</div>
                                <div className="font-medium text-foreground truncate">
                                    {effectiveCampaign.source_id || "Uploaded CSV"}
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Retry Configuration */}
                    <div className="rounded-lg border border-border/70 bg-muted/15 p-3 space-y-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                            <RotateCw className="h-3.5 w-3.5 text-orange-500" />
                            <span>Retry Policy</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-xs">
                            <div>
                                <div className="text-[10px] text-muted-foreground">Auto-Retry</div>
                                <div className="font-medium text-foreground">
                                    {retryCfg?.enabled ? "Enabled" : "Disabled"}
                                </div>
                            </div>
                            <div>
                                <div className="text-[10px] text-muted-foreground">Max Attempts</div>
                                <div className="font-medium text-foreground tabular-nums">
                                    {retryCfg?.max_retries ?? 0}
                                </div>
                            </div>
                            <div>
                                <div className="text-[10px] text-muted-foreground">Cooldown Delay</div>
                                <div className="font-medium text-foreground tabular-nums">
                                    {retryCfg?.retry_delay_seconds ? `${Math.round(retryCfg.retry_delay_seconds / 60)} min` : "—"}
                                </div>
                            </div>
                            <div>
                                <div className="text-[10px] text-muted-foreground">Retry Triggers</div>
                                <div className="font-medium text-foreground">
                                    {[
                                        retryCfg?.retry_on_busy && "Busy",
                                        retryCfg?.retry_on_no_answer && "No Answer",
                                        retryCfg?.retry_on_voicemail && "Voicemail",
                                    ]
                                        .filter(Boolean)
                                        .join(", ") || "—"}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </aside>
    );
}
