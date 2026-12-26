'use client';

import { WorkflowRunsTable } from '@/components/workflow-runs/WorkflowRunsTable';

import { addDays, eachDayOfInterval, format, subDays } from 'date-fns';
import {
  ArrowUpRight,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  PhoneCall,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import {
  getCampaignsApiV1CampaignGet,
  getDailyReportApiV1OrganizationsReportsDailyGet,
  getDailyRunsDetailApiV1OrganizationsReportsDailyRunsGet,
  getPreferencesApiV1OrganizationsPreferencesGet,
  getWorkflowOptionsApiV1OrganizationsReportsWorkflowsGet,
} from '@/client/sdk.gen';
import type { CampaignResponse, WorkflowRunDetail } from '@/client/types.gen';
import { CampaignAnalytics } from '@/components/analytics/CampaignAnalytics';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Calendar as CalendarPicker } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useOrgConfig } from '@/context/OrgConfigContext';
import { useAuth } from '@/lib/auth';
import { buildReportsTitle, useDocumentTitle } from '@/lib/pageTitle';
import { fetchUsageByRuns, type UsageByRunsResult } from '@/lib/usageCost';
import { canonicalizeDisposition, formatContactOrigin, formatDispositionLabel, getDispositionBadge, isConnectedDisposition } from '@/lib/dispositionLabels';
import { formatDateTime } from '@/lib/dateTime';
import { openOrgExecutivePdfReport } from '@/lib/orgPdfReport';

import {
  AgentPerformanceCard,
  CallVolumeChart,
  DispositionChart,
  PeakHoursChart,
} from '@/components/analytics/BusinessCharts';
import { DurationChart } from './components/DurationChart';
import { MetricsCards } from './components/MetricsCards';

interface WorkflowOption {
  id: number;
  name: string;
}

interface DailyReport {
  date: string;
  timezone: string;
  workflow_id: number | null;
  metrics: {
    total_runs: number;
    xfer_count: number;
  };
  disposition_distribution: Array<{
    disposition: string;
    count: number;
    percentage: number;
  }>;
  call_duration_distribution: Array<{
    bucket: string;
    range_start: number;
    range_end: number | null;
    count: number;
    percentage: number;
  }>;
}

function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return '0s';
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

const dailyDayCache = new Map<string, { report?: DailyReport; runs: WorkflowRunDetail[] }>();
const reportCache = new Map<string, { report: DailyReport; runsDetail: WorkflowRunDetail[] }>();

export default function ReportsPage() {
  const [dateRange, setDateRange] = useState<{ from: Date; to: Date }>(() => {
    const today = new Date();
    return { from: today, to: today };
  });
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [draftRange, setDraftRange] = useState<{ from?: Date; to?: Date } | undefined>(undefined);
  const [selectedWorkflow, setSelectedWorkflow] = useState<string>('all');
  const [workflows, setWorkflows] = useState<WorkflowOption[]>([]);
  const [report, setReport] = useState<DailyReport | null>(null);
  const [runsDetail, setRunsDetail] = useState<WorkflowRunDetail[]>([]);
  const [usageCost, setUsageCost] = useState<UsageByRunsResult | null>(null);
  const { orgContext } = useOrgConfig();
  const [reportTab, setReportTab] = useState<'overview' | 'campaigns'>('overview');
  useDocumentTitle(buildReportsTitle(reportTab));
  const [campaigns, setCampaigns] = useState<CampaignResponse[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string>('all');
  const [runsPage, setRunsPage] = useState(1);
  const [runsSortBy, setRunsSortBy] = useState<string | null>(null);
  const [runsSortOrder, setRunsSortOrder] = useState<'asc' | 'desc'>('desc');
  const RUNS_PAGE_SIZE = 20;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [timezone, setTimezone] = useState(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
    } catch {
      return 'Asia/Kolkata';
    }
  });
  const auth = useAuth();

  useEffect(() => {
    const fetchWorkflows = async () => {
      if (!auth.isAuthenticated) return;
      try {
        const [response, campRes] = await Promise.all([
          getWorkflowOptionsApiV1OrganizationsReportsWorkflowsGet({}),
          getCampaignsApiV1CampaignGet(),
        ]);
        if (response.data) {
          setWorkflows(response.data);
        }
        if (campRes.data?.campaigns) {
          setCampaigns(campRes.data.campaigns);
        }
      } catch (err) {
        console.error('Failed to fetch workflows:', err);
      }
    };
    fetchWorkflows();
  }, [auth.isAuthenticated]);

  useEffect(() => {
    const fetchPreferences = async () => {
      if (!auth.isAuthenticated) return;
      try {
        const response = await getPreferencesApiV1OrganizationsPreferencesGet();
        if (response.data?.timezone) {
          setTimezone(response.data.timezone);
        }
      } catch (err) {
        console.error('Failed to fetch organization preferences:', err);
      }
    };
    fetchPreferences();
  }, [auth.isAuthenticated]);

  useEffect(() => {
    let cancelled = false;

    const fetchReport = async () => {
      if (!auth.isAuthenticated) return;
      const fromStr = format(dateRange.from, 'yyyy-MM-dd');
      const toStr = format(dateRange.to, 'yyyy-MM-dd');
      const cacheKey = `${fromStr}:${toStr}:${selectedWorkflow}:${timezone}`;
      const cached = reportCache.get(cacheKey);
      if (cached) {
        setReport(cached.report);
        setRunsDetail(cached.runsDetail);
        setLoading(false);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const workflowId =
          selectedWorkflow === 'all' ? undefined : parseInt(selectedWorkflow, 10);
        const allDays = eachDayOfInterval({ start: dateRange.from, end: dateRange.to });
        const days = allDays.length > 366 ? allDays.slice(-366) : allDays;

        const results: Array<{ report?: DailyReport; runs: WorkflowRunDetail[] }> = [];
        const missingDays: Array<{ index: number; dateStr: string; dayKey: string }> = [];

        days.forEach((d, idx) => {
          const dateStr = format(d, 'yyyy-MM-dd');
          const dayKey = `${dateStr}:${selectedWorkflow}:${timezone}`;
          const hit = dailyDayCache.get(dayKey);
          if (hit) {
            results[idx] = hit;
          } else {
            missingDays.push({ index: idx, dateStr, dayKey });
          }
        });

        // Fetch missing days in batches of 12 to avoid saturating connections
        const BATCH_SIZE = 12;
        for (let i = 0; i < missingDays.length; i += BATCH_SIZE) {
          if (cancelled) return;
          const batch = missingDays.slice(i, i + BATCH_SIZE);
          await Promise.all(
            batch.map(async ({ index, dateStr, dayKey }) => {
              const [reportRes, runsRes] = await Promise.all([
                getDailyReportApiV1OrganizationsReportsDailyGet({
                  query: {
                    date: dateStr,
                    timezone,
                    ...(workflowId && { workflow_id: workflowId }),
                  },
                }),
                getDailyRunsDetailApiV1OrganizationsReportsDailyRunsGet({
                  query: {
                    date: dateStr,
                    timezone,
                    ...(workflowId && { workflow_id: workflowId }),
                  },
                }),
              ]);
              const entry = {
                report: reportRes.data as DailyReport | undefined,
                runs: runsRes.data ?? [],
              };
              dailyDayCache.set(dayKey, entry);
              results[index] = entry;
            })
          );
        }

        if (cancelled) return;

        let totalRuns = 0;
        let xferCount = 0;
        const dispCounts = new Map<string, number>();
        const bucketMap = new Map<
          string,
          { bucket: string; range_start: number; range_end: number | null; count: number }
        >();
        const mergedRuns: WorkflowRunDetail[] = [];

        for (const item of results) {
          if (item.report) {
            totalRuns += item.report.metrics.total_runs;
            xferCount += item.report.metrics.xfer_count;
            for (const d of item.report.disposition_distribution) {
              const key = canonicalizeDisposition(d.disposition) || d.disposition;
              dispCounts.set(key, (dispCounts.get(key) ?? 0) + d.count);
            }
            for (const b of item.report.call_duration_distribution) {
              const existing = bucketMap.get(b.bucket);
              if (existing) {
                existing.count += b.count;
              } else {
                bucketMap.set(b.bucket, {
                  bucket: b.bucket,
                  range_start: b.range_start,
                  range_end: b.range_end,
                  count: b.count,
                });
              }
            }
          }
          mergedRuns.push(...item.runs);
        }

        const totalDisp = Array.from(dispCounts.values()).reduce((a, b) => a + b, 0) || 1;
        const totalDur = Array.from(bucketMap.values()).reduce((a, b) => a + b.count, 0) || 1;

        const aggregatedReport: DailyReport = {
          date: fromStr === toStr ? fromStr : `${fromStr} to ${toStr}`,
          timezone,
          workflow_id: workflowId ?? null,
          metrics: { total_runs: totalRuns, xfer_count: xferCount },
          disposition_distribution: Array.from(dispCounts.entries())
            .map(([disposition, count]) => ({
              disposition,
              count,
              percentage: (count / totalDisp) * 100,
            }))
            .sort((a, b) => b.count - a.count),
          call_duration_distribution: Array.from(bucketMap.values())
            .sort((a, b) => a.range_start - b.range_start)
            .map((b) => ({
              ...b,
              percentage: (b.count / totalDur) * 100,
            })),
        };

        mergedRuns.sort(
          (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
        );

        setReport(aggregatedReport);
        setRunsDetail(mergedRuns);
        reportCache.set(cacheKey, { report: aggregatedReport, runsDetail: mergedRuns });
      } catch (err: any) {
        if (!cached) setError(err?.message || 'Failed to load report');
      } finally {
        setLoading(false);
      }
    };

    fetchReport();
    return () => {
      cancelled = true;
    };
  }, [auth.isAuthenticated, dateRange, selectedWorkflow, timezone]);

  useEffect(() => {
    const orgId = orgContext?.organization_id;
    const runIds = runsDetail.map((r) => r.run_id);
    if (!orgId || runIds.length === 0) {
      setUsageCost(null);
      return;
    }
    let cancelled = false;
    fetchUsageByRuns(orgId, runIds).then((res) => {
      if (!cancelled) setUsageCost(res);
    });
    return () => {
      cancelled = true;
    };
  }, [orgContext?.organization_id, runsDetail]);

  const handleExportCsv = () => {
    const escapeCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;

    if (reportTab === 'campaigns') {
      if (campaigns.length === 0) return;
      const headers = [
        'Campaign ID',
        'Campaign Name',
        'Agent',
        'State',
        'Total Contacts',
        'Connected',
        'Unreached',
        'Completion Rate (%)',
        'Created At',
        'Started At',
        'Completed At',
      ];
      const rows = campaigns.map((c) => {
        const total = c.total_rows ?? 0;
        const connected = c.connected_leads_count ?? c.completed_calls_count ?? 0;
        const unreached = c.unreached_leads_count ?? c.failed_rows ?? 0;
        const pct = total > 0 ? Math.round((connected / total) * 100) : 0;
        return [
          c.id,
          c.name,
          c.workflow_name || `Agent #${c.workflow_id}`,
          c.state,
          total,
          connected,
          unreached,
          pct,
          c.created_at ? formatDateTime(c.created_at, timezone) : '',
          c.started_at ? formatDateTime(c.started_at, timezone) : '',
          c.completed_at ? formatDateTime(c.completed_at, timezone) : '',
        ];
      });
      const csv = [headers, ...rows].map((row) => row.map(escapeCell).join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `talkar-campaigns-${format(new Date(), 'yyyy-MM-dd')}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    if (runsDetail.length === 0) return;
    const headers = [
      'Run ID',
      'Workflow ID',
      'Agent',
      'Phone Number',
      'Disposition Code',
      'Disposition',
      'Connected',
      'Duration (s)',
      'Duration',
      'Cost (INR)',
      'Created At (Local)',
      'Created At (ISO)',
    ];
    const rows = runsDetail.map((r) => {
      const code = canonicalizeDisposition(r.disposition) || '';
      const label = code ? formatDispositionLabel(code) : '';
      const connected = code === 'completed' || isConnectedDisposition(code) ? 'Yes' : 'No';
      const paise = usageCost?.per_run_paise?.[String(r.run_id)];
      const costInr = typeof paise === 'number' && paise > 0 ? (paise / 100).toFixed(2) : '';
      const dur = r.duration_seconds ?? 0;
      return [
        r.run_id,
        r.workflow_id,
        r.workflow_name || `Agent #${r.workflow_id}`,
        r.phone_number || '',
        code,
        label,
        connected,
        dur,
        formatDuration(dur),
        costInr,
        r.created_at ? formatDateTime(r.created_at, timezone) : '',
        r.created_at || '',
      ];
    });
    const csv = [headers, ...rows].map((row) => row.map(escapeCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `talkar-report-${format(dateRange.from, 'yyyy-MM-dd')}-to-${format(dateRange.to, 'yyyy-MM-dd')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportPdf = () => {
    const selectedAgentName =
      selectedWorkflow === 'all'
        ? 'All Voice Agents'
        : workflows.find((w) => String(w.id) === selectedWorkflow)?.name || `Agent #${selectedWorkflow}`;
    const dateRangeLabel = isSingleDay
      ? format(dateRange.from, 'dd MMM yyyy')
      : `${format(dateRange.from, 'dd MMM yyyy')} – ${format(dateRange.to, 'dd MMM yyyy')}`;

    openOrgExecutivePdfReport({
      title: reportTab === 'campaigns' ? 'Campaigns Performance Report' : 'Voice Operations Report',
      subtitle: reportTab === 'campaigns' ? `${campaigns.length} Campaigns · ${selectedAgentName}` : selectedAgentName,
      dateRangeLabel,
      runs: runsDetail,
      usageCost,
      timezone,
      campaigns,
      isCampaignsTab: reportTab === 'campaigns',
    });
  };

  const todayStr = format(new Date(), 'yyyy-MM-dd');
  const fromStr = format(dateRange.from, 'yyyy-MM-dd');
  const toStr = format(dateRange.to, 'yyyy-MM-dd');
  const isSingleDay = fromStr === toStr;
  const isToday = isSingleDay && fromStr === todayStr;
  const isYesterday = isSingleDay && fromStr === format(subDays(new Date(), 1), 'yyyy-MM-dd');
  const isLast7 = toStr === todayStr && fromStr === format(subDays(new Date(), 6), 'yyyy-MM-dd');
  const isLast30 = toStr === todayStr && fromStr === format(subDays(new Date(), 29), 'yyyy-MM-dd');

  return (
    <div className="w-full px-4 sm:px-6 lg:px-10 py-8 space-y-6 bg-background text-foreground">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-5">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
            Reports &amp; Analytics
          </h1>
          <p className="text-xs text-muted-foreground">
            Call volume, outcome breakdown, and duration distribution.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <Button
            variant="outline"
            size="sm"
            onClick={handleExportCsv}
            disabled={reportTab === 'campaigns' ? campaigns.length === 0 : runsDetail.length === 0}
            className="h-9 px-3.5 text-xs gap-1.5 bg-card cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </Button>
          <Button
            size="sm"
            onClick={handleExportPdf}
            disabled={reportTab === 'campaigns' ? campaigns.length === 0 : runsDetail.length === 0}
            className="h-9 px-3.5 text-xs gap-1.5 bg-orange-500 hover:bg-orange-600 text-white cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            Executive PDF
          </Button>
        </div>
      </div>

      {/* Scope Tabs: All Calls vs Campaigns */}
      <div className="border-b border-border flex items-center gap-6">
        {(
          [
            { id: 'overview', label: 'All Calls (Inbound & Outbound)' },
            { id: 'campaigns', label: `Campaigns (${campaigns.length})` },
          ] as const
        ).map((tab) => {
          const active = reportTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setReportTab(tab.id)}
              className={`pb-2.5 text-xs font-medium whitespace-nowrap transition-colors border-b-2 -mb-px cursor-pointer ${active
                ? 'border-orange-500 text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {reportTab === 'campaigns' ? (
        <div className="space-y-5">
          {campaigns.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-10 text-center text-xs text-muted-foreground">
              No campaigns found yet.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-medium text-foreground">
                    {selectedCampaignId === 'all'
                      ? 'All Campaigns Report'
                      : campaigns.find((c) => String(c.id) === selectedCampaignId)?.name ?? 'Campaign Report'}
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    {selectedCampaignId === 'all'
                      ? `Aggregated performance across ${campaigns.length} campaigns`
                      : 'Detailed campaign analytics, spend, and extracted data'}
                  </p>
                </div>
                <Select value={selectedCampaignId} onValueChange={setSelectedCampaignId}>
                  <SelectTrigger className="h-8 w-60 text-xs bg-card border-border">
                    <SelectValue placeholder="All Campaigns" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Campaigns</SelectItem>
                    {campaigns.map((c) => (
                      <SelectItem key={c.id} value={String(c.id)}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {selectedCampaignId === 'all' ? (
                (() => {
                  const totalLeads = campaigns.reduce((s, c) => s + (c.total_rows ?? 0), 0);
                  const totalConnected = campaigns.reduce((s, c) => s + (c.connected_leads_count ?? 0), 0);
                  const totalDials = campaigns.reduce(
                    (s, c) =>
                      s +
                      Math.max(
                        c.executed_count ?? 0,
                        (c.completed_calls_count ?? 0) + (c.failed_calls_count ?? 0) + (c.unanswered_calls_count ?? 0)
                      ),
                    0
                  );
                  const totalAnswered = campaigns.reduce((s, c) => s + (c.completed_calls_count ?? 0), 0);
                  const overallAnswerRate = totalDials > 0 ? Math.round((totalAnswered / totalDials) * 100) : 0;

                  return (
                    <div className="space-y-5">
                      <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border rounded-lg border border-border bg-card">
                        <div className="p-4 space-y-1">
                          <span className="text-xs text-muted-foreground">Total campaigns</span>
                          <p className="text-xl font-semibold tabular-nums text-foreground">{campaigns.length}</p>
                        </div>
                        <div className="p-4 space-y-1">
                          <span className="text-xs text-muted-foreground">Total contacts</span>
                          <p className="text-xl font-semibold tabular-nums text-foreground">{totalLeads.toLocaleString()}</p>
                          <p className="text-[11px] text-muted-foreground tabular-nums">
                            {totalConnected.toLocaleString()} connected
                          </p>
                        </div>
                        <div className="p-4 space-y-1">
                          <span className="text-xs text-muted-foreground">Total dials</span>
                          <p className="text-xl font-semibold tabular-nums text-foreground">{totalDials.toLocaleString()}</p>
                          <p className="text-[11px] text-muted-foreground tabular-nums">
                            {totalAnswered.toLocaleString()} answered
                          </p>
                        </div>
                        <div className="p-4 space-y-1">
                          <span className="text-xs text-muted-foreground">Overall answer rate</span>
                          <p className="text-xl font-semibold tabular-nums text-foreground">{overallAnswerRate}%</p>
                        </div>
                      </div>

                      <div className="rounded-lg border border-border bg-card overflow-hidden">
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-muted/60 border-b border-border">
                              <tr>
                                <th className="py-2.5 px-4 font-medium text-muted-foreground">Campaign</th>
                                <th className="py-2.5 px-4 font-medium text-muted-foreground">Agent</th>
                                <th className="py-2.5 px-4 font-medium text-muted-foreground">Status</th>
                                <th className="py-2.5 px-4 font-medium text-muted-foreground text-right">Leads</th>
                                <th className="py-2.5 px-4 font-medium text-muted-foreground text-right">Connected</th>
                                <th className="py-2.5 px-4 font-medium text-muted-foreground text-right">Dials</th>
                                <th className="py-2.5 px-4 font-medium text-muted-foreground text-right">Answer %</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border/60">
                              {campaigns.map((c) => {
                                const dials = Math.max(
                                  c.executed_count ?? 0,
                                  (c.completed_calls_count ?? 0) + (c.failed_calls_count ?? 0) + (c.unanswered_calls_count ?? 0)
                                );
                                const answered = c.completed_calls_count ?? 0;
                                const ansPct = dials > 0 ? Math.round((answered / dials) * 100) : 0;
                                return (
                                  <tr
                                    key={c.id}
                                    onClick={() => setSelectedCampaignId(String(c.id))}
                                    className="cursor-pointer hover:bg-muted/30 transition-colors"
                                  >
                                    <td className="py-2.5 px-4 font-medium text-foreground">{c.name}</td>
                                    <td className="py-2.5 px-4 text-muted-foreground truncate max-w-[180px]">{c.workflow_name}</td>
                                    <td className="py-2.5 px-4 capitalize text-muted-foreground">{c.state}</td>
                                    <td className="py-2.5 px-4 text-right tabular-nums">{(c.total_rows ?? 0).toLocaleString()}</td>
                                    <td className="py-2.5 px-4 text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                                      {(c.connected_leads_count ?? 0).toLocaleString()}
                                    </td>
                                    <td className="py-2.5 px-4 text-right tabular-nums">{dials.toLocaleString()}</td>
                                    <td className="py-2.5 px-4 text-right tabular-nums font-medium">{ansPct}%</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  );
                })()
              ) : (
                <CampaignAnalytics
                  key={selectedCampaignId}
                  campaignId={Number(selectedCampaignId)}
                  campaign={campaigns.find((c) => String(c.id) === selectedCampaignId) ?? null}
                />
              )}
            </>
          )}
        </div>
      ) : (
        <>
          {/* Filter Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {/* Quick Date Range Presets */}
              <div className="inline-flex items-center rounded-lg border border-border bg-card p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    const t = new Date();
                    setDateRange({ from: t, to: t });
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${isToday ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'
                    }`}
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const y = subDays(new Date(), 1);
                    setDateRange({ from: y, to: y });
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${isYesterday ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'
                    }`}
                >
                  Yesterday
                </button>
                <button
                  type="button"
                  onClick={() => setDateRange({ from: subDays(new Date(), 6), to: new Date() })}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${isLast7 ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'
                    }`}
                >
                  7D
                </button>
                <button
                  type="button"
                  onClick={() => setDateRange({ from: subDays(new Date(), 29), to: new Date() })}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${isLast30 ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'
                    }`}
                >
                  30D
                </button>
              </div>

              {/* Date Range Picker */}
              <div className="inline-flex items-center rounded-lg border border-border bg-card">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 rounded-r-none"
                  onClick={() =>
                    setDateRange((r) => ({ from: subDays(r.from, 1), to: subDays(r.to, 1) }))
                  }
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </Button>

                <Popover
                  open={calendarOpen}
                  onOpenChange={(open) => {
                    setCalendarOpen(open);
                    if (open) setDraftRange({ from: dateRange.from, to: dateRange.to });
                  }}
                >
                  <PopoverTrigger asChild>
                    <Button
                      variant="ghost"
                      className="h-8 px-3 text-xs font-medium rounded-none border-x border-border gap-2"
                    >
                      <Calendar className="h-3.5 w-3.5 text-orange-500" />
                      {isSingleDay ? (
                        <span>{format(dateRange.from, 'dd MMM yyyy')}</span>
                      ) : (
                        <span className="flex items-center gap-1.5 tabular-nums">
                          <span className="text-muted-foreground font-normal">From</span>
                          <span>{format(dateRange.from, 'dd MMM')}</span>
                          <span className="text-muted-foreground">→</span>
                          <span className="text-muted-foreground font-normal">To</span>
                          <span>{format(dateRange.to, 'dd MMM yyyy')}</span>
                        </span>
                      )}
                    </Button>
                  </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-3.5 py-2.5 text-xs bg-muted/20">
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-muted-foreground">From</span>
                      <input
                        type="date"
                        max={todayStr}
                        value={draftRange?.from ? format(draftRange.from, 'yyyy-MM-dd') : ''}
                        onChange={(e) => {
                          if (!e.target.value) return;
                          const [y, m, d] = e.target.value.split('-').map(Number);
                          const nextFrom = new Date(y, m - 1, d);
                          setDraftRange((prev) => ({
                            from: nextFrom,
                            to: prev?.to && prev.to >= nextFrom ? prev.to : nextFrom,
                          }));
                        }}
                        className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                      />
                    </div>
                    <span className="text-muted-foreground">→</span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-muted-foreground">To</span>
                      <input
                        type="date"
                        max={todayStr}
                        value={draftRange?.to ? format(draftRange.to, 'yyyy-MM-dd') : ''}
                        onChange={(e) => {
                          if (!e.target.value) return;
                          const [y, m, d] = e.target.value.split('-').map(Number);
                          const nextTo = new Date(y, m - 1, d);
                          setDraftRange((prev) => ({
                            from: prev?.from && prev.from <= nextTo ? prev.from : nextTo,
                            to: nextTo,
                          }));
                        }}
                        className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                      />
                    </div>
                  </div>
                  <Button
                    size="sm"
                    disabled={!draftRange?.from}
                    onClick={() => {
                      if (draftRange?.from) {
                        setDateRange({
                          from: draftRange.from,
                          to: draftRange.to ?? draftRange.from,
                        });
                        setCalendarOpen(false);
                      }
                    }}
                    className="h-7 px-3 text-xs bg-orange-500 hover:bg-orange-600 text-white cursor-pointer"
                  >
                    Apply
                  </Button>
                </div>
                <CalendarPicker
                  mode="range"
                  defaultMonth={new Date(dateRange.to.getFullYear(), dateRange.to.getMonth() - 1, 1)}
                  selected={draftRange as any}
                  onSelect={(range) => setDraftRange(range)}
                  disabled={(d) => d > new Date()}
                  numberOfMonths={2}
                  initialFocus
                />
              </PopoverContent>
            </Popover>

            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 rounded-l-none"
              disabled={toStr >= todayStr}
              onClick={() =>
                setDateRange((r) => ({ from: addDays(r.from, 1), to: addDays(r.to, 1) }))
              }
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

            {/* Agent Filter */}
            <Select value={selectedWorkflow} onValueChange={setSelectedWorkflow}>
              <SelectTrigger className="h-8 w-44 text-xs bg-card border-border">
                <SelectValue placeholder="All Agents" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Agents</SelectItem>
                {workflows.map((wf) => (
                  <SelectItem key={wf.id} value={String(wf.id)}>
                    {wf.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-400">
              {error}
            </div>
          )}

          {/* KPI Strip */}
          {loading ? (
            <div className="h-24 rounded-lg border border-border bg-card animate-pulse" />
          ) : (
            <MetricsCards
              totalRuns={report?.metrics.total_runs ?? 0}
              xferCount={report?.metrics.xfer_count ?? 0}
              avgDurationSeconds={
                runsDetail.length > 0
                  ? runsDetail.reduce((acc, r) => acc + (r.duration_seconds ?? 0), 0) / runsDetail.length
                  : 0
              }
              totalSpendPaise={usageCost?.total_spend_paise ?? null}
            />
          )}

          {/* Business Analytics Grid */}
          {loading ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="h-72 rounded-lg border border-border bg-card animate-pulse" />
              <div className="h-72 rounded-lg border border-border bg-card animate-pulse" />
              <div className="h-72 rounded-lg border border-border bg-card animate-pulse" />
              <div className="h-72 rounded-lg border border-border bg-card animate-pulse" />
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <CallVolumeChart runs={runsDetail} isSingleDay={isSingleDay} perRunPaise={usageCost?.per_run_paise ?? null} />
              <DispositionChart data={report?.disposition_distribution ?? []} />
              <PeakHoursChart runs={runsDetail} showBestPickup={false} />
              <AgentPerformanceCard runs={runsDetail} />
            </div>
          )}

          {/* Daily Call Log */}
          <div className="rounded-lg border border-border bg-card overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
              <div className="flex items-center gap-2">
                <PhoneCall className="h-3.5 w-3.5 text-muted-foreground" />
                <h2 className="text-sm font-medium text-foreground">
                  {isSingleDay
                    ? `Calls on ${format(dateRange.from, 'dd MMM yyyy')}`
                    : `Calls (${format(dateRange.from, 'dd MMM')} – ${format(dateRange.to, 'dd MMM yyyy')})`}
                </h2>
              </div>
              <span className="text-xs text-muted-foreground tabular-nums">
                {runsDetail.length} {runsDetail.length === 1 ? 'call' : 'calls'}
              </span>
            </div>

            {loading ? (
              <div className="p-5 space-y-3">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="h-10 rounded bg-muted/60 animate-pulse" />
                ))}
              </div>
            ) : runsDetail.length === 0 ? (
              <div className="py-12 px-6 text-center space-y-1">
                <p className="text-sm font-medium text-foreground">No calls recorded</p>
                <p className="text-xs text-muted-foreground">
                  No voice calls were logged for the selected date and agent filter.
                </p>
              </div>
            ) : (
              <div className="p-5">
                <WorkflowRunsTable
                  hideHeader
                  runs={(runsSortBy
                    ? [...runsDetail].sort((a, b) => {
                        if (runsSortBy === 'cost') {
                          const ca = usageCost?.per_run_paise?.[String(a.run_id)] ?? 0;
                          const cb = usageCost?.per_run_paise?.[String(b.run_id)] ?? 0;
                          return runsSortOrder === 'asc' ? ca - cb : cb - ca;
                        }
                        const da = a.duration_seconds ?? 0;
                        const db = b.duration_seconds ?? 0;
                        return runsSortOrder === 'asc' ? da - db : db - da;
                      })
                    : runsDetail)
                    .slice((runsPage - 1) * RUNS_PAGE_SIZE, runsPage * RUNS_PAGE_SIZE)
                    .map((run) => ({
                      id: run.run_id,
                      name: run.workflow_name ?? 'Voice Call',
                      workflow_id: run.workflow_id,
                      workflow_name: run.workflow_name,
                      created_at: run.created_at,
                      is_completed: true,
                      cost_info: {
                        call_duration_seconds: run.duration_seconds ?? 0,
                      },
                      gathered_context: {
                        customer_phone_number: run.phone_number ?? undefined,
                        disposition: run.disposition ?? undefined,
                      },
                      recording_url: (run as any).recording_url ?? null,
                      transcript_url: (run as any).transcript_url ?? null,
                    })) as any}
                  loading={loading}
                  error={null}
                  currentPage={runsPage}
                  totalPages={Math.max(1, Math.ceil(runsDetail.length / RUNS_PAGE_SIZE))}
                  totalCount={runsDetail.length}
                  onPageChange={setRunsPage}
                  sortBy={runsSortBy}
                  sortOrder={runsSortOrder}
                  onSort={(field) => {
                    setRunsPage(1);
                    if (runsSortBy === field) {
                      if (runsSortOrder === 'desc') {
                        setRunsSortOrder('asc');
                      } else {
                        setRunsSortBy(null);
                        setRunsSortOrder('desc');
                      }
                    } else {
                      setRunsSortBy(field);
                      setRunsSortOrder('desc');
                    }
                  }}
                  availableAttributes={[]}
                  activeFilters={[]}
                  onFiltersChange={() => { }}
                  onApplyFilters={() => { }}
                  onClearFilters={() => { }}
                  isExecutingFilters={false}
                  hasAppliedFilters={false}
                  showFilters={false}
                  isAdmin={false}
                  title="Call Logs"
                  subtitle={`${runsDetail.length} ${runsDetail.length === 1 ? 'call' : 'calls'} recorded`}
                />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
