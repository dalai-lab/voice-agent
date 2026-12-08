'use client';

import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';
import { formatDispositionLabel, getDispositionColor, mergeDispositionSlices } from '@/lib/dispositionLabels';

interface DispositionData {
  disposition: string;
  count: number;
  percentage: number;
}

interface DispositionChartProps {
  data: DispositionData[];
}

const PALETTE = [
  '#f97316', // orange-500 (brand accent)
  '#3b82f6', // blue-500
  '#10b981', // emerald-500
  '#f59e0b', // amber-500
  '#8b5cf6', // violet-500
  '#a1a1aa', // zinc-400
];

function CustomTooltip({ active, payload }: any) {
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

export function DispositionChart({ data }: DispositionChartProps) {
  const merged = mergeDispositionSlices(data);
  const total = merged.reduce((acc, d) => acc + d.count, 0);
  const chartData = merged.map((d) => ({
    ...d,
    label: formatDispositionLabel(d.disposition),
    color: getDispositionColor(d.disposition),
  }));

  return (
    <div className="rounded-lg border border-border bg-card p-5 flex flex-col justify-between gap-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-medium text-foreground">Call Outcomes</h3>
          <p className="text-xs text-muted-foreground">Distribution by disposition</p>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          {total.toLocaleString()} total
        </span>
      </div>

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
                <Tooltip content={<CustomTooltip />} wrapperStyle={{ zIndex: 50 }} />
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
  );
}
