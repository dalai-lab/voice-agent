'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

interface DurationData {
  bucket: string;
  range_start: number;
  range_end: number | null;
  count: number;
  percentage: number;
}

interface DurationChartProps {
  data: DurationData[];
}

function CustomTooltip({ active, payload }: any) {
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

export function DurationChart({ data }: DurationChartProps) {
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
                content={<CustomTooltip />}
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
