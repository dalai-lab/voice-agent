'use client';

interface MetricsCardsProps {
  totalRuns: number;
  xferCount: number;
  avgDurationSeconds?: number;
}

function formatAvgDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return '0s';
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function MetricsCards({ totalRuns, xferCount, avgDurationSeconds = 0 }: MetricsCardsProps) {
  const xferRate = totalRuns > 0 ? ((xferCount / totalRuns) * 100).toFixed(1) : '0.0';
  const aiResolved = Math.max(0, totalRuns - xferCount);
  const aiRate = totalRuns > 0 ? ((aiResolved / totalRuns) * 100).toFixed(1) : '0.0';

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border rounded-lg border border-border bg-card">
      <div className="p-4 sm:p-5 space-y-1">
        <span className="text-xs text-muted-foreground">Total calls</span>
        <p className="text-2xl font-semibold tabular-nums text-foreground">
          {totalRuns.toLocaleString()}
        </p>
      </div>
      <div className="p-4 sm:p-5 space-y-1">
        <span className="text-xs text-muted-foreground">Handled by AI</span>
        <div className="flex items-baseline gap-2">
          <p className="text-2xl font-semibold tabular-nums text-foreground">
            {aiResolved.toLocaleString()}
          </p>
          <span className="text-xs text-muted-foreground tabular-nums">({aiRate}%)</span>
        </div>
      </div>
      <div className="p-4 sm:p-5 space-y-1">
        <span className="text-xs text-muted-foreground">Avg. duration</span>
        <p className="text-2xl font-semibold tabular-nums text-foreground">
          {formatAvgDuration(avgDurationSeconds)}
        </p>
      </div>
      <div className="p-4 sm:p-5 space-y-1">
        <span className="text-xs text-muted-foreground">Transferred</span>
        <div className="flex items-baseline gap-2">
          <p className="text-2xl font-semibold tabular-nums text-foreground">
            {xferCount.toLocaleString()}
          </p>
          <span className="text-xs text-muted-foreground tabular-nums">({xferRate}%)</span>
        </div>
      </div>
    </div>
  );
}
