import type { CampaignResponse, WorkflowRunDetail } from "@/client/types.gen";
import {
    canonicalizeDisposition,
    formatDispositionLabel,
    isConnectedDisposition,
} from "@/lib/dispositionLabels";
import { formatDateTime } from "@/lib/dateTime";
import type { UsageByRunsResult } from "@/lib/usageCost";

export interface OrgExecutivePdfInput {
    title: string;
    subtitle: string;
    dateRangeLabel: string;
    runs: WorkflowRunDetail[];
    usageCost: UsageByRunsResult | null;
    timezone: string;
    campaigns?: CampaignResponse[];
    isCampaignsTab?: boolean;
}

function escapeHtml(raw: unknown): string {
    return String(raw ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function formatDuration(secs: number): string {
    if (!Number.isFinite(secs) || secs <= 0) return "0s";
    const m = Math.floor(secs / 60);
    const s = Math.round(secs % 60);
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function formatInr(paise: number): string {
    return `₹${(paise / 100).toLocaleString("en-IN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;
}

export function openOrgExecutivePdfReport(input: OrgExecutivePdfInput): void {
    const {
        title,
        subtitle,
        dateRangeLabel,
        runs,
        usageCost,
        timezone,
        campaigns = [],
        isCampaignsTab = false,
    } = input;

    const totalCalls = runs.length;
    let connectedCalls = 0;
    let totalDurationSecs = 0;

    const dispCounts = new Map<string, number>();
    const agentMap = new Map<
        string,
        { name: string; calls: number; connected: number; durationSecs: number; spendPaise: number }
    >();

    for (const r of runs) {
        const canonical = canonicalizeDisposition(r.disposition) || "unknown";
        dispCounts.set(canonical, (dispCounts.get(canonical) || 0) + 1);
        const isConn = canonical === "completed" || isConnectedDisposition(canonical);
        if (isConn) connectedCalls += 1;

        const dur = Number.isFinite(r.duration_seconds) && r.duration_seconds > 0 ? r.duration_seconds : 0;
        totalDurationSecs += dur;

        const agentName = r.workflow_name || `Agent #${r.workflow_id}`;
        const runPaise = usageCost?.per_run_paise?.[String(r.run_id)] ?? 0;
        const entry = agentMap.get(agentName) || {
            name: agentName,
            calls: 0,
            connected: 0,
            durationSecs: 0,
            spendPaise: 0,
        };
        entry.calls += 1;
        if (isConn) entry.connected += 1;
        entry.durationSecs += dur;
        entry.spendPaise += runPaise;
        agentMap.set(agentName, entry);
    }

    const connectedPct = totalCalls > 0 ? Math.round((connectedCalls / totalCalls) * 100) : 0;
    const avgDurationSecs = totalCalls > 0 ? Math.round(totalDurationSecs / totalCalls) : 0;
    const totalSpendPaise = usageCost?.total_spend_paise ?? 0;
    const hasSpend = totalSpendPaise > 0;
    const costPerCall =
        hasSpend && usageCost?.charged_runs_count && usageCost.charged_runs_count > 0
            ? formatInr(totalSpendPaise / usageCost.charged_runs_count)
            : "—";
    const costPerConnected =
        hasSpend && connectedCalls > 0 ? formatInr(totalSpendPaise / connectedCalls) : "—";

    const sortedDisps = Array.from(dispCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6);

    const sortedAgents = Array.from(agentMap.values())
        .sort((a, b) => b.calls - a.calls)
        .slice(0, 8);

    const campaignRows = campaigns.slice(0, 10);

    const barColors = ["#22c55e", "#f97316", "#6366f1", "#f59e0b", "#ef4444", "#64748b"];

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(title)} — Executive Report</title>
<style>
  @page { size: A4 portrait; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    background: #ffffff;
    color: #0f172a;
    width: 210mm;
    min-height: 297mm;
    padding: 15mm 16mm;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .header {
    display: flex; justify-content: space-between; align-items: flex-start;
    padding-bottom: 14px; border-bottom: 2.5px solid #f97316; margin-bottom: 18px;
  }
  .eyebrow { font-size: 9.5px; font-weight: 700; letter-spacing: 0.08em; color: #ea580c; text-transform: uppercase; margin-bottom: 4px; }
  h1 { font-size: 21px; font-weight: 800; color: #0f172a; letter-spacing: -0.02em; margin-bottom: 4px; }
  .subtitle { font-size: 11px; color: #64748b; font-weight: 500; }
  .meta-right { text-align: right; font-size: 10px; line-height: 1.65; color: #475569; }
  .meta-right strong { color: #0f172a; }
  .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 11px; margin-bottom: 18px; }
  .kpi-card { border-radius: 10px; padding: 13px 14px; border: 1px solid #e2e8f0; background: #f8fafc; }
  .kpi-card.orange { background: #fff7ed; border-color: #fed7aa; }
  .kpi-card.green { background: #f0fdf4; border-color: #bbf7d0; }
  .kpi-label { font-size: 9px; font-weight: 700; letter-spacing: 0.06em; color: #64748b; text-transform: uppercase; margin-bottom: 6px; }
  .kpi-value { font-size: 21px; font-weight: 800; color: #0f172a; margin-bottom: 4px; }
  .kpi-card.orange .kpi-value { color: #ea580c; }
  .kpi-card.green .kpi-value { color: #16a34a; }
  .kpi-sub { font-size: 9.5px; color: #64748b; line-height: 1.35; }
  .card { border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px 18px; background: #ffffff; margin-bottom: 16px; }
  .card-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
  .card-title { font-size: 13px; font-weight: 800; color: #0f172a; }
  .pill { font-size: 9.5px; font-weight: 600; color: #475569; background: #f1f5f9; border: 1px solid #e2e8f0; padding: 3px 10px; border-radius: 999px; }
  .bucket { margin-bottom: 11px; }
  .bucket:last-child { margin-bottom: 0; }
  .bucket-top { display: flex; justify-content: space-between; margin-bottom: 4px; font-size: 10.5px; font-weight: 700; }
  .bar-track { height: 7px; width: 100%; background: #f1f5f9; border-radius: 999px; overflow: hidden; }
  .bar-fill { height: 100%; border-radius: 999px; }
  table { width: 100%; border-collapse: collapse; font-size: 9.5px; }
  th { text-align: left; font-size: 8.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #64748b; padding: 5px 6px; border-bottom: 1px solid #e2e8f0; }
  td { padding: 6px; border-bottom: 1px solid #f1f5f9; color: #1e293b; vertical-align: top; }
  tr:last-child td { border-bottom: none; }
  .stats-bar { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 16px; background: #f8fafc; margin-bottom: 14px; }
  .stats-label { font-size: 8.5px; font-weight: 700; letter-spacing: 0.05em; color: #64748b; text-transform: uppercase; margin-bottom: 4px; }
  .stats-value { font-size: 13.5px; font-weight: 800; color: #0f172a; }
  .footer { display: flex; justify-content: space-between; font-size: 9px; color: #94a3b8; border-top: 1px solid #e2e8f0; padding-top: 10px; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="eyebrow">TALKAR · ANALYTICS REPORT</div>
      <h1>${escapeHtml(title)}</h1>
      <div class="subtitle">${escapeHtml(subtitle)}</div>
    </div>
    <div class="meta-right">
      <div><strong>Period:</strong> ${escapeHtml(dateRangeLabel)}</div>
      <div><strong>Timezone:</strong> ${escapeHtml(timezone)}</div>
      <div><strong>Generated:</strong> ${escapeHtml(formatDateTime(new Date().toISOString(), timezone))}</div>
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi-card orange">
      <div class="kpi-label">TOTAL CALLS</div>
      <div class="kpi-value">${totalCalls.toLocaleString()}</div>
      <div class="kpi-sub">${connectedCalls.toLocaleString()} connected</div>
    </div>
    <div class="kpi-card green">
      <div class="kpi-label">CONNECTED RATE</div>
      <div class="kpi-value">${connectedPct}%</div>
      <div class="kpi-sub">Of total recorded calls</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">AVG CALL LENGTH</div>
      <div class="kpi-value">${formatDuration(avgDurationSecs)}</div>
      <div class="kpi-sub">${formatDuration(totalDurationSecs)} total talk time</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">VOICE SPEND</div>
      <div class="kpi-value">${hasSpend ? escapeHtml(formatInr(totalSpendPaise)) : "—"}</div>
      <div class="kpi-sub">${costPerConnected !== "—" ? `${escapeHtml(costPerConnected)} / connected` : "Usage billing"}</div>
    </div>
  </div>

  ${
      sortedDisps.length > 0
          ? `<div class="card">
    <div class="card-header">
      <div class="card-title">Outcome Distribution</div>
      <div class="pill">${totalCalls.toLocaleString()} Calls</div>
    </div>
    ${sortedDisps
        .map(([code, count], idx) => {
            const p = totalCalls > 0 ? Math.round((count / totalCalls) * 100) : 0;
            const color = barColors[idx % barColors.length];
            return `<div class="bucket">
      <div class="bucket-top"><span>${escapeHtml(formatDispositionLabel(code))}</span><span>${count.toLocaleString()} (${p}%)</span></div>
      <div class="bar-track"><div class="bar-fill" style="width:${p}%;background:${color}"></div></div>
    </div>`;
        })
        .join("")}
  </div>`
          : ""
  }

  ${
      isCampaignsTab && campaignRows.length > 0
          ? `<div class="card">
    <div class="card-header">
      <div class="card-title">Campaigns Summary</div>
      <div class="pill">${campaigns.length} Campaigns</div>
    </div>
    <table>
      <thead><tr><th>Campaign</th><th>State</th><th>Contacts</th><th>Connected</th><th>Created</th></tr></thead>
      <tbody>
        ${campaignRows
            .map((c) => {
                const total = c.total_rows ?? 0;
                const conn = c.connected_leads_count ?? c.completed_calls_count ?? 0;
                const p = total > 0 ? Math.round((conn / total) * 100) : 0;
                return `<tr>
          <td><strong>#${c.id} ${escapeHtml(c.name)}</strong><br/><span style="color:#64748b">${escapeHtml(c.workflow_name)}</span></td>
          <td>${escapeHtml(c.state)}</td>
          <td>${total.toLocaleString()}</td>
          <td>${conn.toLocaleString()} (${p}%)</td>
          <td>${escapeHtml(formatDateTime(c.created_at, timezone))}</td>
        </tr>`;
            })
            .join("")}
      </tbody>
    </table>
  </div>`
          : sortedAgents.length > 0
              ? `<div class="card">
    <div class="card-header">
      <div class="card-title">Agent Performance</div>
      <div class="pill">${sortedAgents.length} Active Agents</div>
    </div>
    <table>
      <thead><tr><th>Agent</th><th>Calls</th><th>Connected</th><th>Avg Duration</th><th>Spend</th></tr></thead>
      <tbody>
        ${sortedAgents
            .map((a) => {
                const p = a.calls > 0 ? Math.round((a.connected / a.calls) * 100) : 0;
                const avg = a.calls > 0 ? Math.round(a.durationSecs / a.calls) : 0;
                return `<tr>
          <td><strong>${escapeHtml(a.name)}</strong></td>
          <td>${a.calls.toLocaleString()}</td>
          <td>${a.connected.toLocaleString()} (${p}%)</td>
          <td>${formatDuration(avg)}</td>
          <td>${a.spendPaise > 0 ? escapeHtml(formatInr(a.spendPaise)) : "—"}</td>
        </tr>`;
            })
            .join("")}
      </tbody>
    </table>
  </div>`
              : ""
  }

  <div class="stats-bar">
    <div><div class="stats-label">TOTAL AI TALK TIME</div><div class="stats-value">${formatDuration(totalDurationSecs)}</div></div>
    <div><div class="stats-label">COST PER CALL / CONNECTED</div><div class="stats-value">${escapeHtml(costPerCall)} / ${escapeHtml(costPerConnected)}</div></div>
    <div><div class="stats-label">ACTIVE CAMPAIGNS</div><div class="stats-value">${campaigns.filter((c) => c.state === "running").length} / ${campaigns.length}</div></div>
  </div>

  <div class="footer">
    <div>Talkar AI · Reports &amp; Analytics</div>
    <div>${escapeHtml(dateRangeLabel)}</div>
  </div>
</body>
</html>`;

    const printWin = window.open("", "_blank", "width=900,height=1100");
    if (!printWin) return;
    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    printWin.focus();
    setTimeout(() => {
        printWin.print();
    }, 250);
}
