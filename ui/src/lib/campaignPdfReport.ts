import { WorkflowRunResponseSchema } from "@/client/types.gen";
import {
    getDispositionBadge,
    getDispositionPriority,
    isConnectedDisposition,
    resolveCanonicalOutcome,
} from "@/lib/dispositionLabels";

export interface CampaignPdfReportInput {
    campaignId: number;
    campaignName: string;
    workflowName: string;
    totalContacts: number;
    runs: WorkflowRunResponseSchema[];
    totalSpendPaise?: number | null;
    chargedRunsCount?: number | null;
    timezone?: string;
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

function getRunDuration(run: WorkflowRunResponseSchema): number {
    const u = run.usage_info?.call_duration_seconds;
    if (typeof u === "number" && Number.isFinite(u) && u > 0) return u;
    const c = run.cost_info?.call_duration_seconds;
    if (typeof c === "number" && Number.isFinite(c) && c > 0) return c;
    return 0;
}

function getLeadKey(run: WorkflowRunResponseSchema): string {
    const ic = (run.initial_context ?? {}) as Record<string, unknown>;
    const uuid = String(ic.source_uuid ?? "").trim();
    if (uuid) return `uuid:${uuid}`;
    const phone = String(ic.phone_number ?? ic.called_number ?? ic.to_number ?? "").replace(/\D/g, "");
    if (phone) return `phone:${phone.length > 10 ? phone.slice(-10) : phone}`;
    return `run:${run.id}`;
}

function getContactDisplay(run: WorkflowRunResponseSchema): { phone: string; name: string } {
    const ic = (run.initial_context ?? {}) as Record<string, unknown>;
    const phone = String(ic.phone_number ?? ic.called_number ?? ic.to_number ?? "—");
    const name = String(ic.first_name ?? ic.name ?? ic.full_name ?? "").trim();
    return { phone, name };
}

export function openCampaignExecutivePdfReport(input: CampaignPdfReportInput): void {
    const {
        campaignId,
        campaignName,
        workflowName,
        totalContacts,
        runs,
        totalSpendPaise,
        chargedRunsCount,
        timezone = "Asia/Calcutta",
    } = input;

    // Group runs by unique lead for accurate funnel math
    const byLead = new Map<string, WorkflowRunResponseSchema[]>();
    let totalTalkSecs = 0;
    const timestamps: number[] = [];

    for (const run of runs) {
        totalTalkSecs += getRunDuration(run);
        const ts = Date.parse(run.created_at);
        if (Number.isFinite(ts)) timestamps.push(ts);
        const key = getLeadKey(run);
        const list = byLead.get(key) || [];
        list.push(run);
        byLead.set(key, list);
    }

    const uniqueLeadCount = Math.max(totalContacts, byLead.size);
    let completedCount = 0;
    let partialOrSpeechCount = 0;
    let voicemailCount = 0;
    let unreachedCount = 0;
    let answeredContacts = 0;

    const notableRuns: Array<{
        phone: string;
        name: string;
        statusLabel: string;
        durationSecs: number;
        summary: string;
        isCompleted: boolean;
    }> = [];

    const completedDurs: number[] = [];

    for (const leadRuns of byLead.values()) {
        const winning = [...leadRuns].sort((a, b) => {
            const dA = resolveCanonicalOutcome(a.gathered_context, (a as Record<string, any>).disposition);
            const dB = resolveCanonicalOutcome(b.gathered_context, (b as Record<string, any>).disposition);
            const diff = getDispositionPriority(dB) - getDispositionPriority(dA);
            return diff !== 0 ? diff : b.id - a.id;
        })[0];

        const disp =
            resolveCanonicalOutcome(winning.gathered_context, (winning as Record<string, any>).disposition) ||
            (winning.is_completed ? "completed" : "unknown");
        const dur = getRunDuration(winning);

        if (disp === "completed" || isConnectedDisposition(disp)) {
            completedCount += 1;
            answeredContacts += 1;
            if (dur > 0) completedDurs.push(dur);
        } else if (disp === "partial" || disp === "no_speech" || disp === "user_hangup" || disp === "customer_hung_up") {
            partialOrSpeechCount += 1;
            answeredContacts += 1;
        } else if (disp === "voicemail") {
            voicemailCount += 1;
        } else {
            unreachedCount += 1;
        }

        if (dur > 0 || disp === "completed" || disp === "partial") {
            const { phone, name } = getContactDisplay(winning);
            const gc = (winning.gathered_context ?? {}) as Record<string, unknown>;
            const summary = String(gc.outcome_reason ?? gc.call_outcome_reason ?? "").trim();
            notableRuns.push({
                phone,
                name,
                statusLabel: getDispositionBadge(disp).label,
                durationSecs: dur,
                summary,
                isCompleted: disp === "completed" || isConnectedDisposition(disp),
            });
        }
    }

    const pendingCount = Math.max(0, uniqueLeadCount - byLead.size);
    const totalUnreachedOrPending = unreachedCount + pendingCount;

    const pct = (n: number) => (uniqueLeadCount > 0 ? Math.round((n / uniqueLeadCount) * 100) : 0);
    const pickupPct = pct(answeredContacts);
    const completedPct = pct(completedCount);
    const avgOverallSecs = runs.length > 0 ? Math.round(totalTalkSecs / runs.length) : 0;
    const avgCompletedSecs =
        completedDurs.length > 0
            ? Math.round(completedDurs.reduce((a, b) => a + b, 0) / completedDurs.length)
            : 0;

    const spendStr =
        typeof totalSpendPaise === "number" && totalSpendPaise > 0 ? formatInr(totalSpendPaise) : "—";
    const costPerCall =
        typeof totalSpendPaise === "number" && totalSpendPaise > 0 && chargedRunsCount && chargedRunsCount > 0
            ? formatInr(totalSpendPaise / chargedRunsCount)
            : "—";
    const costPerConnected =
        typeof totalSpendPaise === "number" && totalSpendPaise > 0 && answeredContacts > 0
            ? formatInr(totalSpendPaise / answeredContacts)
            : "—";
    const costPerCompleted =
        typeof totalSpendPaise === "number" && totalSpendPaise > 0 && completedCount > 0
            ? formatInr(totalSpendPaise / completedCount)
            : "—";

    const fmtDate = (ts: number) =>
        new Intl.DateTimeFormat("en-GB", {
            day: "2-digit",
            month: "short",
            year: "numeric",
            timeZone: timezone,
        }).format(new Date(ts));
    const fmtTime = (ts: number) =>
        new Intl.DateTimeFormat("en-US", {
            hour: "2-digit",
            minute: "2-digit",
            hour12: true,
            timeZone: timezone,
        }).format(new Date(ts));

    const minTs = timestamps.length > 0 ? Math.min(...timestamps) : Date.now();
    const maxTs = timestamps.length > 0 ? Math.max(...timestamps) : Date.now();
    const dateLabel = fmtDate(minTs);
    const windowLabel = timestamps.length > 0 ? `${fmtTime(minTs)} – ${fmtTime(maxTs)}` : "—";

    const topRows = notableRuns
        .sort((a, b) => Number(b.isCompleted) - Number(a.isCompleted) || b.durationSecs - a.durationSecs)
        .slice(0, 8);

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Campaign #${campaignId} — Executive Report</title>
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
  .card-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
  .card-title { font-size: 13px; font-weight: 800; color: #0f172a; }
  .pill { font-size: 9.5px; font-weight: 600; color: #475569; background: #f1f5f9; border: 1px solid #e2e8f0; padding: 3px 10px; border-radius: 999px; }
  .bucket { margin-bottom: 13px; }
  .bucket:last-child { margin-bottom: 0; }
  .bucket-top { display: flex; justify-content: space-between; margin-bottom: 5px; font-size: 11px; font-weight: 700; }
  .bar-track { height: 7px; width: 100%; background: #f1f5f9; border-radius: 999px; overflow: hidden; margin-bottom: 4px; }
  .bar-fill { height: 100%; border-radius: 999px; }
  .c-green { color: #16a34a; } .bg-green { background: #22c55e; }
  .c-indigo { color: #4f46e5; } .bg-indigo { background: #6366f1; }
  .c-amber { color: #d97706; } .bg-amber { background: #f59e0b; }
  .c-rose { color: #e11d48; } .bg-rose { background: #f43f5e; }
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
      <div class="eyebrow">${escapeHtml(workflowName || "AI VOICE CAMPAIGN")}</div>
      <h1>Campaign #${campaignId} — ${escapeHtml(campaignName)}</h1>
      <div class="subtitle">Executive Outreach &amp; Outcome Summary</div>
    </div>
    <div class="meta-right">
      <div><strong>Date:</strong> ${escapeHtml(dateLabel)}</div>
      <div><strong>Window:</strong> ${escapeHtml(windowLabel)}</div>
      <div><strong>Total Dials:</strong> ${runs.length.toLocaleString()}</div>
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi-card orange">
      <div class="kpi-label">PICKUP RATE</div>
      <div class="kpi-value">${pickupPct}%</div>
      <div class="kpi-sub">${answeredContacts.toLocaleString()} of ${uniqueLeadCount.toLocaleString()} answered</div>
    </div>
    <div class="kpi-card green">
      <div class="kpi-label">COMPLETED</div>
      <div class="kpi-value">${completedCount.toLocaleString()}</div>
      <div class="kpi-sub">${completedPct}% of list</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">AVG CALL LENGTH</div>
      <div class="kpi-value">${formatDuration(avgOverallSecs)}</div>
      <div class="kpi-sub">${avgCompletedSecs > 0 ? `${formatDuration(avgCompletedSecs)} for completed` : "Across recorded dials"}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">CAMPAIGN SPEND</div>
      <div class="kpi-value">${escapeHtml(spendStr)}</div>
      <div class="kpi-sub">${costPerCompleted !== "—" ? `${escapeHtml(costPerCompleted)} / completed` : "Voice usage"}</div>
    </div>
  </div>

  <div class="card">
    <div class="card-header">
      <div class="card-title">Contact Outcome Breakdown</div>
      <div class="pill">${uniqueLeadCount.toLocaleString()} Unique Contacts</div>
    </div>
    <div class="bucket">
      <div class="bucket-top"><span>1. Call Completed</span><span class="c-green">${completedCount} (${pct(completedCount)}%)</span></div>
      <div class="bar-track"><div class="bar-fill bg-green" style="width:${pct(completedCount)}%"></div></div>
    </div>
    <div class="bucket">
      <div class="bucket-top"><span>2. Partial / Hangup / No Speech</span><span class="c-indigo">${partialOrSpeechCount} (${pct(partialOrSpeechCount)}%)</span></div>
      <div class="bar-track"><div class="bar-fill bg-indigo" style="width:${pct(partialOrSpeechCount)}%"></div></div>
    </div>
    <div class="bucket">
      <div class="bucket-top"><span>3. Voicemail Reached</span><span class="c-amber">${voicemailCount} (${pct(voicemailCount)}%)</span></div>
      <div class="bar-track"><div class="bar-fill bg-amber" style="width:${pct(voicemailCount)}%"></div></div>
    </div>
    <div class="bucket">
      <div class="bucket-top"><span>4. Unreached / Pending</span><span class="c-rose">${totalUnreachedOrPending} (${pct(totalUnreachedOrPending)}%)</span></div>
      <div class="bar-track"><div class="bar-fill bg-rose" style="width:${pct(totalUnreachedOrPending)}%"></div></div>
    </div>
  </div>

  ${
      topRows.length > 0
          ? `<div class="card">
    <div class="card-header">
      <div class="card-title">Key Call Highlights</div>
      <div class="pill">Top ${topRows.length} Connected / Partial</div>
    </div>
    <table>
      <thead><tr><th>Contact</th><th>Outcome</th><th>Duration</th><th>Summary</th></tr></thead>
      <tbody>
        ${topRows
            .map(
                (r) => `<tr>
          <td><strong>${escapeHtml(r.phone)}</strong>${r.name ? `<br/><span style="color:#64748b">${escapeHtml(r.name)}</span>` : ""}</td>
          <td>${escapeHtml(r.statusLabel)}</td>
          <td>${formatDuration(r.durationSecs)}</td>
          <td>${escapeHtml(r.summary || "—")}</td>
        </tr>`
            )
            .join("")}
      </tbody>
    </table>
  </div>`
          : ""
  }

  <div class="stats-bar">
    <div><div class="stats-label">TOTAL AI TALK TIME</div><div class="stats-value">${formatDuration(totalTalkSecs)}</div></div>
    <div><div class="stats-label">COST PER CALL / CONNECTED</div><div class="stats-value">${escapeHtml(costPerCall)} / ${escapeHtml(costPerConnected)}</div></div>
    <div><div class="stats-label">COST PER COMPLETED</div><div class="stats-value">${escapeHtml(costPerCompleted)}</div></div>
  </div>

  <div class="footer">
    <div>Talkar AI Voice Screening</div>
    <div>Campaign #${campaignId} · ${escapeHtml(dateLabel)}</div>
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
