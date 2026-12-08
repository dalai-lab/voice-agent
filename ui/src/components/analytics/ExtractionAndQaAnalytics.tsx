'use client';

import { CheckCircle2, ClipboardList, ShieldCheck } from 'lucide-react';
import { useMemo } from 'react';
import { formatDispositionLabel } from '@/lib/dispositionLabels';

interface AnalyticsRunLike {
  id?: number;
  gathered_context?: Record<string, unknown> | null;
  extracted_data?: Record<string, unknown> | null;
  [key: string]: unknown;
}

const INTERNAL_CONTEXT_KEY_RE =
  /^(uuid|call_uuid|request_uuid|plivo|provider|runtime_configuration|trigger_mode|telephony_|agent_identifier|workflow_uuid|call_sid|stream_sid|account_sid|workflow_run_id|workflow_id|organization_id|trace_url|token|auth|api_key|caller_number|called_number|is_outbound|campaign_id|call_id|is_retry_call|retry_|simulated_|error|failure_reason|hangup_|disconnect_|status_code|latency)/i;

const INTERNAL_CONTEXT_KEYS = new Set([
  'call_disposition',
  'mapped_call_disposition',
  'call_outcome',
  'goal_achieved',
  'outcome_reason',
  'termination_reason',
  'disposition',
  'transcript',
  'recording_url',
  'workflow_run_id',
  'phone_number',
  'caller_number',
  'called_number',
  'to_number',
  'from_number',
  'initial_context',
  'pci',
  'pci_summary',
  'qa',
  'qa_score',
  'qa_passed',
  'qa_notes',
  'qa_flags',
  'call_summary',
  'summary',
  'duration_seconds',
  'call_duration_seconds',
]);

function formatKeyLabel(key: string): string {
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function isEmptyValue(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === 'string') {
    const t = val.trim().toLowerCase();
    return t === '' || t === 'null' || t === 'none' || t === 'n/a' || t === 'unknown';
  }
  if (Array.isArray(val)) return val.length === 0;
  return false;
}

function stringifyVal(val: unknown): string {
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val)) return val.map(stringifyVal).join(', ');
  if (typeof val === 'object' && val !== null) return JSON.stringify(val);
  return String(val);
}

interface VariableStat {
  key: string;
  label: string;
  capturedCount: number;
  fillRate: number;
  kind: 'category' | 'number' | 'text';
  topValues: { label: string; count: number; pct: number }[];
  numericStats?: { min: number; avg: number; max: number };
  samples: string[];
}

export function ExtractionAndQaAnalytics({ runs }: { runs: AnalyticsRunLike[] }) {
  const { variables, qaSummary } = useMemo(() => {
    const totalRuns = runs.length;
    const rawMap = new Map<string, unknown[]>();

    let qaEvaluated = 0;
    let qaPassedCount = 0;
    let qaPassTotal = 0;
    const qaScores: number[] = [];
    const qaFlagCounts = new Map<string, number>();

    for (const run of runs) {
      const gathered =
        run.gathered_context && typeof run.gathered_context === 'object' && !Array.isArray(run.gathered_context)
          ? (run.gathered_context as Record<string, unknown>)
          : null;
      const extracted =
        run.extracted_data && typeof run.extracted_data === 'object' && !Array.isArray(run.extracted_data)
          ? (run.extracted_data as Record<string, unknown>)
          : null;
      const merged: Record<string, unknown> = { ...(gathered ?? {}), ...(extracted ?? {}) };

      if (Object.keys(merged).length > 0) {
        for (const [k, v] of Object.entries(merged)) {
          const lower = k.toLowerCase();
          const clean = lower.replace(/[^a-z0-9]/g, '');
          if (INTERNAL_CONTEXT_KEYS.has(lower) || INTERNAL_CONTEXT_KEY_RE.test(lower) || k.startsWith('_')) continue;
          if (
            clean.includes('node') ||
            clean.includes('visited') ||
            clean.includes('calldisposition') ||
            clean.includes('mappedcalldisposition') ||
            clean.includes('calltags') ||
            clean.includes('traceurl')
          ) continue;
          if (
            clean === 'extractedvariables' ||
            clean === 'extracteddata' ||
            clean === 'provider' ||
            clean === 'callid' ||
            clean === 'isretrycall' ||
            clean === 'retryreason'
          ) continue;
          if (lower.includes('summary') || lower.includes('overview') || lower.includes('notes')) continue;
          if (v && typeof v === 'object' && !Array.isArray(v)) continue;
          if (isEmptyValue(v)) continue;
          const list = rawMap.get(k) ?? [];
          list.push(v);
          rawMap.set(k, list);
        }
      }

      const ctx = merged;

      // Extract PCI / QA signals if present (backwards-compatible across shapes)
      const pciObj = (ctx?.pci ?? ctx?.pci_summary ?? run.pci_summary ?? run.pci ?? ctx?.qa ?? run.qa) as
        | Record<string, unknown>
        | undefined;
      const rawScore =
        (pciObj && typeof pciObj === 'object' ? pciObj.score ?? pciObj.qa_score : undefined) ??
        ctx?.qa_score ??
        run.qa_score;
      const rawPassed =
        (pciObj && typeof pciObj === 'object' ? pciObj.passed ?? pciObj.qa_passed : undefined) ??
        ctx?.qa_passed ??
        run.qa_passed;
      const rawFlags =
        (pciObj && typeof pciObj === 'object' ? pciObj.flags ?? pciObj.issues ?? pciObj.qa_flags : undefined) ??
        ctx?.qa_flags;

      const hasQa = rawScore !== undefined || rawPassed !== undefined || Array.isArray(rawFlags);
      if (hasQa) {
        qaEvaluated += 1;
        if (typeof rawScore === 'number' && Number.isFinite(rawScore)) {
          qaScores.push(rawScore);
        }
        if (typeof rawPassed === 'boolean') {
          qaPassTotal += 1;
          if (rawPassed) qaPassedCount += 1;
        }
        if (Array.isArray(rawFlags)) {
          for (const f of rawFlags) {
            const label = stringifyVal(f);
            if (label) qaFlagCounts.set(label, (qaFlagCounts.get(label) ?? 0) + 1);
          }
        }
      }
    }

    const vars: VariableStat[] = [];
    for (const [key, values] of rawMap.entries()) {
      const capturedCount = values.length;
      const fillRate = totalRuns > 0 ? Math.round((capturedCount / totalRuns) * 100) : 0;

      const allNumbers = values.every((v) => typeof v === 'number' && Number.isFinite(v));
      if (allNumbers && values.length >= 2) {
        const nums = values as number[];
        const min = Math.min(...nums);
        const max = Math.max(...nums);
        const avg = Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 10) / 10;
        vars.push({
          key,
          label: formatKeyLabel(key),
          capturedCount,
          fillRate,
          kind: 'number',
          topValues: [],
          numericStats: { min, avg, max },
          samples: [],
        });
        continue;
      }

      const freq = new Map<string, number>();
      for (const v of values) {
        const s = stringifyVal(v);
        if (!s) continue;
        const formatted = /^[a-z0-9_]+$/.test(s) ? formatDispositionLabel(s) : s;
        freq.set(formatted, (freq.get(formatted) ?? 0) + 1);
      }

      const uniqueCount = freq.size;
      const maxFreq = Math.max(0, ...Array.from(freq.values()));
      const isIdentityField = /(^|_)(name|email|phone|mobile|address|url|link|id|pan|gst)($|_)/i.test(key);
      const isBooleanLike = Array.from(freq.keys()).every((k) =>
        ['yes', 'no', 'true', 'false'].includes(k.toLowerCase())
      );
      const avgLen =
        values.reduce<number>((sum, v) => sum + stringifyVal(v).length, 0) / Math.max(1, values.length);

      if (!isIdentityField && (isBooleanLike || (uniqueCount <= 6 && maxFreq >= 2 && avgLen <= 40))) {
        const sorted = Array.from(freq.entries()).sort((a, b) => b[1] - a[1]);
        const top = sorted.slice(0, 5).map(([label, count]) => ({
          label,
          count,
          pct: Math.round((count / capturedCount) * 100),
        }));
        const otherCount = sorted.slice(5).reduce((s, [, c]) => s + c, 0);
        if (otherCount > 0) {
          top.push({
            label: 'Other',
            count: otherCount,
            pct: Math.round((otherCount / capturedCount) * 100),
          });
        }
        vars.push({
          key,
          label: formatKeyLabel(key),
          capturedCount,
          fillRate,
          kind: 'category',
          topValues: top,
          samples: [],
        });
      } else {
        const samples = Array.from(freq.keys()).slice(0, 3);
        vars.push({
          key,
          label: formatKeyLabel(key),
          capturedCount,
          fillRate,
          kind: 'text',
          topValues: [],
          samples,
        });
      }
    }

    vars.sort((a, b) => b.capturedCount - a.capturedCount);

    const avgScore =
      qaScores.length > 0
        ? Math.round((qaScores.reduce((a, b) => a + b, 0) / qaScores.length) * 10) / 10
        : null;
    const passRate = qaPassTotal > 0 ? Math.round((qaPassedCount / qaPassTotal) * 100) : null;
    const topFlags = Array.from(qaFlagCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    return {
      variables: vars.slice(0, 9),
      qaSummary: qaEvaluated > 0 ? { evaluated: qaEvaluated, avgScore, passRate, topFlags } : null,
    };
  }, [runs]);

  if (variables.length === 0 && !qaSummary) {
    return null;
  }

  return (
    <div className="space-y-5">
      {qaSummary && (
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="px-5 py-4 border-b border-border/60 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-500" />
              <div>
                <h3 className="text-sm font-semibold text-foreground">Post-Call Intelligence &amp; QA</h3>
                <p className="text-xs text-muted-foreground">
                  Automated quality evaluation across {qaSummary.evaluated.toLocaleString()} calls
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 text-xs tabular-nums">
              {qaSummary.avgScore !== null && (
                <span className="rounded-md border border-border bg-muted/40 px-2.5 py-1 font-medium text-foreground">
                  Avg Score: <strong>{qaSummary.avgScore}</strong>
                </span>
              )}
              {qaSummary.passRate !== null && (
                <span className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 font-medium text-emerald-600 dark:text-emerald-400">
                  Pass Rate: <strong>{qaSummary.passRate}%</strong>
                </span>
              )}
            </div>
          </div>
          {qaSummary.topFlags.length > 0 && (
            <div className="p-5 flex flex-wrap gap-2">
              {qaSummary.topFlags.map(([flag, count]) => (
                <span
                  key={flag}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2.5 py-1 text-xs text-foreground"
                >
                  <span>{flag}</span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">({count})</span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {variables.length > 0 && (
        <div className="rounded-xl border border-border bg-card overflow-hidden">
          <div className="px-5 py-4 border-b border-border/60 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ClipboardList className="h-4 w-4 text-orange-500" />
              <div>
                <h3 className="text-sm font-semibold text-foreground">Extracted Variables</h3>
                <p className="text-xs text-muted-foreground">
                  Data captured across {runs.length.toLocaleString()} calls (schema-adaptive)
                </p>
              </div>
            </div>
            <span className="text-xs text-muted-foreground tabular-nums">
              {variables.length} field{variables.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="p-5 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {variables.map((v) => (
              <div key={v.key} className="rounded-lg border border-border/70 bg-background p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="text-xs font-semibold text-foreground truncate" title={v.label}>
                      {v.label}
                    </h4>
                    <p className="text-[11px] text-muted-foreground tabular-nums">
                      Captured in {v.capturedCount.toLocaleString()} calls ({v.fillRate}%)
                    </p>
                  </div>
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0 mt-0.5" />
                </div>

                {v.kind === 'category' && (
                  <div className="space-y-2">
                    {v.topValues.map((tv) => (
                      <div key={tv.label} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] gap-2">
                          <span className="text-foreground truncate" title={tv.label}>
                            {tv.label}
                          </span>
                          <span className="text-muted-foreground tabular-nums shrink-0">
                            {tv.count} ({tv.pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                          <div
                            className="h-full rounded-full bg-orange-500"
                            style={{ width: `${tv.pct}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {v.kind === 'number' && v.numericStats && (
                  <div className="grid grid-cols-3 gap-2 pt-1 text-center">
                    <div className="rounded-md bg-muted/40 py-1.5 px-2">
                      <div className="text-[10px] text-muted-foreground">Min</div>
                      <div className="text-xs font-semibold tabular-nums text-foreground">{v.numericStats.min}</div>
                    </div>
                    <div className="rounded-md bg-muted/40 py-1.5 px-2">
                      <div className="text-[10px] text-muted-foreground">Avg</div>
                      <div className="text-xs font-semibold tabular-nums text-foreground">{v.numericStats.avg}</div>
                    </div>
                    <div className="rounded-md bg-muted/40 py-1.5 px-2">
                      <div className="text-[10px] text-muted-foreground">Max</div>
                      <div className="text-xs font-semibold tabular-nums text-foreground">{v.numericStats.max}</div>
                    </div>
                  </div>
                )}

                {v.kind === 'text' && (
                  <div className="space-y-2 pt-0.5">
                    <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-500"
                        style={{ width: `${v.fillRate}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {v.samples.map((s, idx) => (
                        <span key={idx} className="text-[11px] text-muted-foreground truncate max-w-full rounded bg-muted/40 px-2 py-0.5">
                          {s}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
