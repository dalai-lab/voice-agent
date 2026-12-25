/**
 * Utility to format raw technical call disposition codes, contact sources,
 * and system status strings into clean, business-friendly human readable labels
 * with a unified semantic color system across tables, charts, and detail views.
 */

export interface DispositionBadgeConfig {
    label: string;
    className: string;
    dotClass: string;
    hex: string;
}

const SEMANTIC_STYLES = {
    success: {
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/80 dark:text-emerald-300 dark:border-emerald-800/80 font-semibold',
        dotClass: 'bg-emerald-500',
        hex: '#10b981',
    },
    info: {
        className: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/80 dark:text-indigo-300 dark:border-indigo-800/80 font-semibold',
        dotClass: 'bg-indigo-500',
        hex: '#6366f1',
    },
    warning: {
        className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/80 dark:text-amber-300 dark:border-amber-800/80 font-semibold',
        dotClass: 'bg-amber-500',
        hex: '#f59e0b',
    },
    neutral: {
        className: 'bg-zinc-100 text-zinc-700 border-zinc-300 dark:bg-zinc-800/80 dark:text-zinc-200 dark:border-zinc-700 font-semibold',
        dotClass: 'bg-zinc-400',
        hex: '#71717a',
    },
    active: {
        className: 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/80 dark:text-orange-300 dark:border-orange-800/80 font-semibold',
        dotClass: 'bg-orange-500',
        hex: '#f97316',
    },
    error: {
        className: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/80 dark:text-rose-300 dark:border-rose-800/80 font-semibold',
        dotClass: 'bg-rose-500',
        hex: '#f43f5e',
    },
} as const;

const DISPOSITION_MAP: Record<string, DispositionBadgeConfig> = {
    // Successful / Connected
    'transferred': { label: 'Call Transferred', ...SEMANTIC_STYLES.success },
    'transfer_call': { label: 'Call Transferred', ...SEMANTIC_STYLES.success },
    'xfer': { label: 'Call Transferred', ...SEMANTIC_STYLES.success },
    'call_transferred': { label: 'Call Transferred', ...SEMANTIC_STYLES.success },
    'end_call_tool': { label: 'Completed by Agent', ...SEMANTIC_STYLES.success },
    'user_qualified': { label: 'Lead Qualified', ...SEMANTIC_STYLES.success },
    'lead_qualified': { label: 'Lead Qualified', ...SEMANTIC_STYLES.success },
    'qualified': { label: 'Lead Qualified', ...SEMANTIC_STYLES.success },
    'completed': { label: 'Call Completed', ...SEMANTIC_STYLES.success },
    'partial': { label: 'Partial / Incomplete', ...SEMANTIC_STYLES.info },
    'no_speech': { label: 'No Caller Speech', ...SEMANTIC_STYLES.neutral },
    'answered': { label: 'Call Answered', ...SEMANTIC_STYLES.success },

    // Unanswered / Voicemail / Busy / Timeout
    'voicemail_detected': { label: 'Voicemail Reached', ...SEMANTIC_STYLES.warning },
    'voicemail': { label: 'Voicemail Reached', ...SEMANTIC_STYLES.warning },
    'no-answer': { label: 'No Answer', ...SEMANTIC_STYLES.warning },
    'no_answer': { label: 'No Answer', ...SEMANTIC_STYLES.warning },
    'busy': { label: 'Line Busy', ...SEMANTIC_STYLES.warning },
    'call_duration_exceeded': { label: 'Max Duration Reached', ...SEMANTIC_STYLES.warning },
    'user_idle_max_duration_exceeded': { label: 'Idle Timeout', ...SEMANTIC_STYLES.warning },

    // Neutral / Hangup / Cancelled / Termination Reasons
    'agent_ended': { label: 'Ended by Agent', ...SEMANTIC_STYLES.success },
    'customer_hung_up': { label: 'Customer Hung Up', ...SEMANTIC_STYLES.neutral },
    'inactivity_timeout': { label: 'Idle Timeout', ...SEMANTIC_STYLES.warning },
    'max_duration': { label: 'Max Duration Reached', ...SEMANTIC_STYLES.warning },
    'network_error': { label: 'Network Error', ...SEMANTIC_STYLES.error },
    'user_hangup': { label: 'Customer Hung Up', ...SEMANTIC_STYLES.neutral },
    'system_cancelled': { label: 'Call Cancelled', ...SEMANTIC_STYLES.neutral },
    'canceled': { label: 'Call Cancelled', ...SEMANTIC_STYLES.neutral },
    'unknown': { label: 'Unknown', ...SEMANTIC_STYLES.neutral },

    // Active / Live
    'initiated': { label: 'Initiating Call', ...SEMANTIC_STYLES.active },
    'ringing': { label: 'Ringing Phone', ...SEMANTIC_STYLES.active },
    'in-progress': { label: 'Call In Progress', ...SEMANTIC_STYLES.active },

    // Failed / Error / Disqualified
    'failed': { label: 'Call Failed', ...SEMANTIC_STYLES.error },
    'system_connect_error': { label: 'Connection Error', ...SEMANTIC_STYLES.error },
    'unexpected_error': { label: 'System Error', ...SEMANTIC_STYLES.error },
    'pipeline_error': { label: 'Audio Engine Error', ...SEMANTIC_STYLES.error },
    'error': { label: 'System Error', ...SEMANTIC_STYLES.error },
    'user_disqualified': { label: 'Not Interested / Unqualified', ...SEMANTIC_STYLES.error },
    'dnc': { label: 'Do Not Call (DNC)', ...SEMANTIC_STYLES.error },
};

/**
 * Converts a raw disposition string into a clean business label.
 */
export function formatDispositionLabel(disposition: string | null | undefined): string {
    if (!disposition) return 'Call Completed';

    const normalized = String(disposition).trim().toLowerCase();
    if (DISPOSITION_MAP[normalized]) {
        return DISPOSITION_MAP[normalized].label;
    }

    return String(disposition)
        .replace(/[-_]/g, ' ')
        .replace(/\b\w/g, (char) => char.toUpperCase());
}

/**
 * Returns label, badge className, dotClass, and hex color for a disposition.
 */
export function getDispositionBadge(disposition: string | null | undefined): DispositionBadgeConfig {
    const normalized = String(disposition || '').trim().toLowerCase();
    if (DISPOSITION_MAP[normalized]) {
        return DISPOSITION_MAP[normalized];
    }

    // Also match by formatted label (useful when charts group by formatted label)
    const byLabel = Object.values(DISPOSITION_MAP).find(
        (entry) => entry.label.toLowerCase() === normalized
    );
    if (byLabel) {
        return byLabel;
    }

    return {
        label: formatDispositionLabel(disposition),
        ...SEMANTIC_STYLES.neutral,
    };
}

/**
 * Returns the semantic hex color for a disposition (for charts).
 */
export function getDispositionColor(disposition: string | null | undefined): string {
    return getDispositionBadge(disposition).hex;
}

/**
 * Formats contact phone numbers / origins into business-friendly titles.
 */
export function formatContactOrigin(phoneOrSource: string | null | undefined): string {
    if (!phoneOrSource || phoneOrSource === 'Direct Web' || phoneOrSource === 'web') {
        return 'Web Testing Suite';
    }
    return phoneOrSource;
}

export const PROTECTED_DISPOSITIONS = new Set([
    'xfer',
    'transfer_call',
    'call_transferred',
    'transferred',
    'voicemail',
    'voicemail_detected',
    'carrier_loopback',
    'dnc',
    'busy',
    'no-answer',
    'no_answer',
    'failed',
]);

export const CANONICAL_DISPOSITION_ALIASES: Record<string, string> = {
    voicemail_detected: 'voicemail',
    voicemail: 'voicemail',
    'no-answer': 'no_answer',
    no_answer: 'no_answer',
    xfer: 'transferred',
    transfer_call: 'transferred',
    call_transferred: 'transferred',
    transferred: 'transferred',
    dnc: 'dnc',
    completed: 'completed',
    partial: 'partial',
    no_speech: 'no_speech',
    busy: 'busy',
    failed: 'failed',
    carrier_loopback: 'carrier_loopback',
    user_hangup: 'user_hangup',
};

export const DISPOSITION_METADATA_KEYS = new Set([
    'call_outcome',
    'goal_achieved',
    'outcome_reason',
    'termination_reason',
    'mapped_call_disposition',
    'call_disposition',
    'disposition',
]);

const CONNECTED_DISPOSITIONS = new Set([
    'completed',
    'end_call_tool',
    'user_qualified',
    'lead_qualified',
    'qualified',
    'answered',
    'transferred',
    'xfer',
    'transfer_call',
    'call_transferred',
]);

/**
 * Normalizes legacy/provider disposition aliases into canonical keys.
 */
export function canonicalizeDisposition(raw: string | null | undefined): string {
    if (!raw) return '';
    const norm = String(raw).trim().toLowerCase();
    return CANONICAL_DISPOSITION_ALIASES[norm] ?? norm;
}

/**
 * Resolves the canonical call outcome from gathered_context + optional fallback,
 * preserving protected terminal/telephony codes (e.g., XFER, DNC, voicemail).
 */
export function resolveCanonicalOutcome(
    gatheredContext: Record<string, unknown> | null | undefined,
    fallbackDisposition?: string | null,
): string {
    const gc = gatheredContext ?? {};
    const mapped = String(gc.mapped_call_disposition ?? '').trim();
    const callDisp = String(gc.call_disposition ?? '').trim();

    for (const candidate of [mapped, callDisp]) {
        if (candidate && PROTECTED_DISPOSITIONS.has(candidate.toLowerCase())) {
            return canonicalizeDisposition(candidate);
        }
    }

    const raw =
        (gc.call_outcome as string | undefined) ||
        mapped ||
        fallbackDisposition ||
        callDisp ||
        (gc.disposition as string | undefined) ||
        '';

    return raw ? canonicalizeDisposition(String(raw)) : '';
}

export function isConnectedDisposition(disp: string | null | undefined): boolean {
    if (!disp) return false;
    return CONNECTED_DISPOSITIONS.has(String(disp).trim().toLowerCase());
}

/**
 * Priority tier for unique-contact outcome deduplication (higher wins).
 */
export function getDispositionPriority(disp: string | null | undefined): number {
    const norm = canonicalizeDisposition(disp);
    if (!norm || norm === 'unknown') return 0;
    if (isConnectedDisposition(norm)) return 3;
    if (norm === 'partial' || norm === 'no_speech' || norm === 'user_hangup') return 2;
    return 1;
}

/**
 * Classifies whether a call outcome + duration represents a missed/unconnected call.
 */
export function isMissedDisposition(
    disposition?: string | null,
    durationSeconds?: number | null,
): boolean {
    const d = canonicalizeDisposition(disposition);
    if (
        d.includes('no_answer') ||
        d.includes('unanswered') ||
        d.includes('busy') ||
        d.includes('failed') ||
        d.includes('voicemail')
    ) {
        return true;
    }
    if (durationSeconds == null) {
        return false;
    }
    return durationSeconds <= 0 && !d.includes('complete') && !d.includes('transferred');
}

/**
 * Merges chart slices that share the same display label, recalculates percentages,
 * and caps long-tail (>8) slices into a single "Other" bucket so charts stay readable.
 */
export function mergeDispositionSlices<T extends { disposition: string; count: number; percentage?: number }>(
    items: T[],
): Array<{ disposition: string; count: number; percentage: number }> {
    const grouped = new Map<string, { disposition: string; count: number }>();
    for (const item of items) {
        const canonical = canonicalizeDisposition(item.disposition) || 'unknown';
        const labelKey = formatDispositionLabel(canonical).toLowerCase();
        const existing = grouped.get(labelKey);
        if (existing) {
            existing.count += item.count || 0;
        } else {
            grouped.set(labelKey, { disposition: canonical, count: item.count || 0 });
        }
    }
    const sorted = Array.from(grouped.values()).sort((a, b) => b.count - a.count);
    const total = sorted.reduce((sum, item) => sum + item.count, 0);

    const MAX_SLICES = 8;
    const head = sorted.slice(0, MAX_SLICES);
    const tailCount = sorted.slice(MAX_SLICES).reduce((sum, item) => sum + item.count, 0);
    if (tailCount > 0) {
        head.push({ disposition: 'other', count: tailCount });
    }

    return head.map(({ disposition, count }) => ({
        disposition,
        count,
        percentage: total > 0 ? Math.round((count / total) * 10000) / 100 : 0,
    }));
}

/**
 * Returns a live phase badge ("Ringing" vs "On Call") for an in-progress run.
 */
export function getActiveCallBadge(run: {
    mode?: string | null;
    gathered_context?: Record<string, unknown> | null;
    logs?: Record<string, unknown> | null;
}): { label: "Ringing" | "On Call"; dotClass: string } {
    const gc = run.gathered_context;
    const phase = typeof gc?.call_phase === "string" ? gc.call_phase : null;
    if (phase === "on_call" || run.mode === "webrtc" || run.mode === "chat" || run.mode === "text_chat") {
        return { label: "On Call", dotClass: "bg-orange-500 animate-pulse" };
    }
    return { label: "Ringing", dotClass: "bg-amber-500 animate-pulse" };
}
