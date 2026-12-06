'use client';

import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatDispositionLabel, getDispositionColor } from '@/lib/dispositionLabels';

export interface ReportRunItem {
  run_id?: number;
  id?: number;
  workflow_id: number;
  workflow_name?: string | null;
  disposition?: string | null;
  duration_seconds?: number | null;
  created_at?: string | null;
  is_completed?: boolean;
  cost_info?: { call_duration_seconds?: number | null } | null;
  gathered_context?: Record<string, unknown> | null;
}

export interface DispositionData {
  disposition: string;
  count: number;
  percentage: number;
}

export interface DurationData {
  bucket: string;
  range_start: number;
  range_end: number | null;
  count: number;
  percentage: number;
}

function getRunDuration(r: ReportRunItem): number {
  return r.duration_seconds ?? r.cost_info?.call_duration_seconds ?? 0;
}

function getRunDisposition(r: ReportRunItem): string | null {
  return (
    r.disposition ??
    (r.gathered_context?.mapped_call_disposition as string | undefined) ??
    (r.gathered_context?.disposition as string | undefined) ??
    null
  );
}

function isMissedDisposition(disposition?: string | null, durationSeconds?: number | null): boolean {
  const d = (disposition || '').toLowerCase();
  if (
    d.includes('no_answer') ||
    d.includes('no answer') ||
    d.includes('unanswered') ||
    d.includes('busy') ||
    d.includes('failed') ||
    d.includes('voicemail')
  ) {
    return true;
  }
  return (durationSeconds ?? 0) <= 0 && !d.includes('complete');
}

function formatDurationShort(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
}

function CallVolumeTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  const answered = payload.find((p: any) => p.dataKey === 'answered')?.value ?? 0;
  const missed = payload.find((p: any) => p.dataKey === 'missed')?.value ?? 0;
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-md space-y-1">
      <p className="font-medium text-foreground">{label}</p>
      <div className="flex items-center justify-between gap-4 text-emerald-500">
        <span>Answered</span>
        <span className="font-mono font-semibold">{String(answered)}</span>
      </div>
      <div className="flex items-center justify-between gap-4 text-rose-500">
        <span>Missed</span>
        <span className="font-mono font-semibold">{String(missed)}</span>
      </div>
    </div>
  );
}

function PeakHoursTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const item = payload[0].payload as { hour: number; calls: number; answered: number };
  const hr = item.hour;
  const title = `${hr % 12 === 0 ? 12 : hr % 12}:00 ${hr < 12 ? 'AM' : 'PM'}`;
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-md space-y-0.5">
      <p className="font-medium text-foreground">{title}</p>
      <p className="text-muted-foreground">
        {item.calls} calls · {item.answered} answered
      </p>
    </div>
  );
}

function DispositionTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const item = payload[0].payload;
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-sm text-xs">
      <p className="font-medium text-foreground">{item.label}</p>
      <p className="text-muted-foreground tabular-nums mt-0.5">
        {item.count.toLocaleString()} calls ({item.percentage.toFixed(1)}%)
      </p>
    </div>
  );
}

function DurationTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const item = payload[0].payload;
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-sm text-xs">
      <p className="font-medium text-foreground">{item.bucket}</p>
      <p className="text-muted-foreground tabular-nums mt-0.5">
        {item.count.toLocaleString()} calls ({item.percentage.toFixed(1)}%)
      </p>
    </div>
  );
}

export function CallVolumeChart({
  runs,
  isSingleDay = false,
}: {
  runs: ReportRunItem[];
  isSingleDay?: boolean;
}) {
  const data = useMemo(() => {
    const buckets = new Map<string, { label: string; sortKey: string; answered: number; missed: number }>();

    for (const r of runs) {
      if (!r.created_at) continue;
      const dt = new Date(r.created_at);
      if (Number.isNaN(dt.getTime())) continue;

      let key: string;
      let label: string;
      if (isSingleDay) {
        const hr = dt.getHours();
        key = String(hr).padStart(2, '0');
        const h12 = hr % 12 === 0 ? 12 : hr % 12;
        const ampm = hr < 12 ? 'am' : 'pm';
        label = `${h12}${ampm}`;
      } else {
        key = dt.toISOString().slice(0, 10);
        label = dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      }

      const entry = buckets.get(key) ?? { label, sortKey: key, answered: 0, missed: 0 };
      if (isMissedDisposition(getRunDisposition(r), getRunDuration(r))) {
        entry.missed += 1;
      } else {
        entry.answered += 1;
      }
      buckets.set(key, entry);
    }

    return Array.from(buckets.values()).sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  }, [runs, isSingleDay]);

  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden flex flex-col">
      <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-border/60">
        <div>
          <h3 className="text-base font-semibold tracking-tight text-foreground">Call Volume &amp; Outcomes</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            {isSingleDay ? 'Hourly' : 'Daily'} answered vs. missed calls
          </p>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-muted-foreground shrink-0 pt-0.5">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Answered
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-rose-500" />
            Missed
          </span>
        </div>
      </div>
      <div className="p-5 flex-1">

      {data.length === 0 ? (
        <div className="flex-1 min-h-[220px] flex items-center justify-center text-xs text-muted-foreground">
          No call volume data for this period
        </div>
      ) : (
        <div className="h-[220px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                isAnimationActive={false}
                wrapperStyle={{ zIndex: 50 }}
                cursor={{ fill: 'var(--muted)', opacity: 0.4 }}
                content={<CallVolumeTooltip />}
              />
              <Bar dataKey="answered" fill="#10b981" radius={[3, 3, 0, 0]} maxBarSize={20} />
              <Bar dataKey="missed" fill="#f43f5e" radius={[3, 3, 0, 0]} maxBarSize={20} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      </div>
    </div>
  );
}

export function PeakHoursChart({ runs }: { runs: ReportRunItem[] }) {
  const { data, peakLabel } = useMemo(() => {
    const counts = Array.from({ length: 24 }, (_, hr) => {
      const h12 = hr % 12 === 0 ? 12 : hr % 12;
      const ampm = hr < 12 ? 'a' : 'p';
      return {
        hour: hr,
        label: `${h12}${ampm}`,
        calls: 0,
        answered: 0,
      };
    });

    for (const r of runs) {
      if (!r.created_at) continue;
      const dt = new Date(r.created_at);
      if (Number.isNaN(dt.getTime())) continue;
      const hr = dt.getHours();
      counts[hr].calls += 1;
      if (!isMissedDisposition(getRunDisposition(r), getRunDuration(r))) {
        counts[hr].answered += 1;
      }
    }

    const active = counts.filter((c) => c.calls > 0);
    const best = active.reduce((max, c) => (c.calls > max.calls ? c : max), active[0] ?? counts[0]);
    const peak =
      best && best.calls > 0
        ? `${best.hour % 12 === 0 ? 12 : best.hour % 12}:00 ${best.hour < 12 ? 'AM' : 'PM'}`
        : null;

    const display =
      active.length > 0
        ? counts.slice(Math.min(8, active[0].hour), Math.max(20, active[active.length - 1].hour) + 1)
        : [];

    return { data: display, peakLabel: peak };
  }, [runs]);

  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden flex flex-col">
      <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-border/60">
        <div>
          <h3 className="text-base font-semibold tracking-tight text-foreground">Peak Calling Hours</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Call volume by hour of day
          </p>
        </div>
        {peakLabel && (
          <span className="rounded-md bg-orange-500/10 border border-orange-500/20 px-2 py-0.5 text-[11px] font-medium text-orange-500 shrink-0">
            Peak: {peakLabel}
          </span>
        )}
      </div>
      <div className="p-5 flex-1">

      {data.length === 0 ? (
        <div className="flex-1 min-h-[220px] flex items-center justify-center text-xs text-muted-foreground">
          No hourly activity recorded
        </div>
      ) : (
        <div className="h-[220px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 10, fill: 'var(--muted-foreground)' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                isAnimationActive={false}
                wrapperStyle={{ zIndex: 50 }}
                cursor={{ fill: 'var(--muted)', opacity: 0.4 }}
                content={<PeakHoursTooltip />}
              />
              <Bar dataKey="calls" fill="#f97316" radius={[3, 3, 0, 0]} maxBarSize={22} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      </div>
    </div>
  );
}

export function AgentPerformanceCard({ runs }: { runs: ReportRunItem[] }) {
  const rows = useMemo(() => {
    const map = new Map<string, { name: string; total: number; answered: number; totalDur: number }>();

    for (const r of runs) {
      const name = r.workflow_name || `Agent #${r.workflow_id}`;
      const entry = map.get(name) ?? { name, total: 0, answered: 0, totalDur: 0 };
      entry.total += 1;
      const dur = getRunDuration(r);
      if (!isMissedDisposition(getRunDisposition(r), dur)) {
        entry.answered += 1;
      }
      entry.totalDur += dur;
      map.set(name, entry);
    }

    return Array.from(map.values())
      .map((e) => ({
        ...e,
        answerRate: e.total > 0 ? Math.round((e.answered / e.total) * 100) : 0,
        avgDuration: e.total > 0 ? e.totalDur / e.total : 0,
      }))
      .sort((a, b) => b.total - a.total);
  }, [runs]);

  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden flex flex-col">
      <div className="px-5 py-4 border-b border-border/60">
        <h3 className="text-base font-semibold tracking-tight text-foreground">Agent Performance</h3>
        <p className="text-xs text-muted-foreground mt-0.5">
          Volume, answer rate, and average call duration
        </p>
      </div>
      <div className="p-5 flex-1">

      {rows.length === 0 ? (
        <div className="flex-1 min-h-[220px] flex items-center justify-center text-xs text-muted-foreground">
          No agent data for this period
        </div>
      ) : (
        <div className="space-y-3 max-h-[220px] overflow-y-auto pr-1">
          {rows.map((row) => (
            <div key={row.name} className="space-y-1.5">
              <div className="flex items-center justify-between gap-3 text-xs">
                <span className="font-medium text-foreground truncate min-w-0">{row.name}</span>
                <div className="flex items-center gap-3 shrink-0 tabular-nums text-[11px] text-muted-foreground">
                  <span>{row.total} calls</span>
                  <span className="font-medium text-emerald-500">{row.answerRate}% ans</span>
                  <span>{formatDurationShort(row.avgDuration)}</span>
                </div>
              </div>
              <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${row.answerRate}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
      </div>
    </div>
  );
}

const DISTINCT_SLICE_COLORS = [
  '#10b981', // emerald
  '#f97316', // orange
  '#3b82f6', // blue
  '#f59e0b', // amber
  '#8b5cf6', // violet
  '#f43f5e', // rose
  '#06b6d4', // cyan
  '#64748b', // slate
  '#ec4899', // pink
  '#14b8a6', // teal
];

export function DispositionChart({ data }: { data: DispositionData[] }) {
  const total = data.reduce((acc, d) => acc + d.count, 0);
  const usedColors = new Set<string>();
  const chartData = data.map((d) => {
    const preferred = getDispositionColor(d.disposition);
    let color = preferred;
    if (usedColors.has(color.toLowerCase())) {
      color =
        DISTINCT_SLICE_COLORS.find((c) => !usedColors.has(c.toLowerCase())) ??
        DISTINCT_SLICE_COLORS[usedColors.size % DISTINCT_SLICE_COLORS.length];
    }
    usedColors.add(color.toLowerCase());
    return {
      ...d,
      label: formatDispositionLabel(d.disposition),
      color,
    };
  });

  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden flex flex-col">
      <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-border/60">
        <div>
          <h3 className="text-base font-semibold tracking-tight text-foreground">Call Outcomes</h3>
          <p className="text-xs text-muted-foreground mt-0.5">Distribution by disposition</p>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums pt-0.5">
          {total.toLocaleString()} total
        </span>
      </div>
      <div className="p-5 flex-1 flex flex-col justify-center">

      {chartData.length === 0 ? (
        <div className="h-56 flex items-center justify-center text-xs text-muted-foreground">
          No call outcome data for this date
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 items-center gap-6">
          <div className="relative h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={chartData}
                  dataKey="count"
                  nameKey="label"
                  cx="50%"
                  cy="50%"
                  innerRadius="66%"
                  outerRadius="90%"
                  paddingAngle={3}
                  cornerRadius={4}
                  stroke="none"
                >
                  {chartData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip isAnimationActive={false} content={<DispositionTooltip />} wrapperStyle={{ zIndex: 50 }} />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-2xl font-semibold tabular-nums text-foreground">
                {total.toLocaleString()}
              </span>
              <span className="text-[11px] text-muted-foreground">Calls</span>
            </div>
          </div>

          <div className="space-y-2.5 max-h-52 overflow-y-auto pr-1">
            {chartData.map((item) => (
              <div key={item.disposition} className="space-y-1">
                <div className="flex items-center justify-between text-xs gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: item.color }}
                    />
                    <span className="text-foreground truncate">{item.label}</span>
                  </div>
                  <span className="text-muted-foreground tabular-nums shrink-0">
                    {item.count} ({item.percentage.toFixed(0)}%)
                  </span>
                </div>
                <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, Math.max(2, item.percentage))}%`,
                      backgroundColor: item.color,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}

export function DurationChart({ data }: { data: DurationData[] }) {
  const total = data.reduce((acc, d) => acc + d.count, 0);

  return (
    <div className="rounded-lg border border-border bg-card p-5 flex flex-col justify-between gap-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-medium text-foreground">Call Duration</h3>
          <p className="text-xs text-muted-foreground">Distribution across length buckets</p>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          {total.toLocaleString()} calls
        </span>
      </div>

      {data.length === 0 ? (
        <div className="h-56 flex items-center justify-center text-xs text-muted-foreground">
          No duration data for this date
        </div>
      ) : (
        <div className="h-52 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="durationBarGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f97316" stopOpacity={0.95} />
                  <stop offset="100%" stopColor="#f97316" stopOpacity={0.55} />
                </linearGradient>
              </defs>
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                stroke="currentColor"
                className="text-border"
              />
              <XAxis
                dataKey="bucket"
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#71717a' }}
                dy={6}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#71717a' }}
                allowDecimals={false}
              />
              <Tooltip
                isAnimationActive={false}
                wrapperStyle={{ zIndex: 50 }}
                content={<DurationTooltip />}
                cursor={{ fill: 'currentColor', opacity: 0.05 }}
              />
              <Bar
                dataKey="count"
                fill="url(#durationBarGrad)"
                radius={[6, 6, 0, 0]}
                maxBarSize={42}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
