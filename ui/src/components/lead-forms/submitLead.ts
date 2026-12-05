// Single submission seam for Talkar lead forms -> n8n webhook -> Google Sheets.

import type { LeadKind, LeadOrigin, LeadSource } from "./leadFieldOptions";

const N8N_STRATEGY_CALL_WEBHOOK = "https://n8n.talkar.in/webhook/talkar-strategy-call";

export interface LeadResult {
  ok: boolean;
  show_calendar?: boolean;
  cal_link?: string;
}

export interface SubmitLeadArgs {
  kind: LeadKind;
  source: LeadSource;
  origin: LeadOrigin;
  payload: Record<string, unknown>;
}

export async function submitLead({ kind, source, payload }: SubmitLeadArgs): Promise<LeadResult | null> {
  try {
    const res = await fetch(N8N_STRATEGY_CALL_WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        full_name: payload.name ?? "",
        company: payload.company ?? "",
        phone: payload.phone ?? "",
        email: payload.workEmail ?? payload.email ?? "",
        monthly_volume: payload.volume ?? "",
        use_case: payload.deployment ?? "",
        notes: payload.agentGoal ?? "",
        source,
        kind,
      }),
    });
    if (!res.ok) return null;
    return { ok: true };
  } catch {
    return null;
  }
}
