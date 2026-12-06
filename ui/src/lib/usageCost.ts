export interface UsageByRunsResult {
  total_spend_paise: number;
  charged_runs_count: number;
  avg_cost_paise_per_run: number;
  per_run_paise: Record<string, number>;
}

export async function fetchUsageByRuns(
  orgId: number | null | undefined,
  runIds: number[]
): Promise<UsageByRunsResult | null> {
  const uniqueIds = Array.from(new Set(runIds.filter((id) => Number.isFinite(id) && id > 0)));
  if (!orgId || uniqueIds.length === 0) return null;

  try {
    const res = await fetch('/api/talkar/billing/usage/by-runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dograh_org_id: Number(orgId), run_ids: uniqueIds }),
    });
    if (!res.ok) return null;
    return (await res.json()) as UsageByRunsResult;
  } catch {
    return null;
  }
}

export function formatInrFromPaise(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
