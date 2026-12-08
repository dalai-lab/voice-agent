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
    'transfer_call': { label: 'Call Transferred', ...SEMANTIC_STYLES.success },
    'xfer': { label: 'Call Transferred', ...SEMANTIC_STYLES.success },
    'call_transferred': { label: 'Call Transferred', ...SEMANTIC_STYLES.success },
    'end_call_tool': { label: 'Completed by Agent', ...SEMANTIC_STYLES.success },
    'user_qualified': { label: 'Call Completed', ...SEMANTIC_STYLES.success },
    'lead_qualified': { label: 'Call Completed', ...SEMANTIC_STYLES.success },
    'qualified': { label: 'Call Completed', ...SEMANTIC_STYLES.success },
    'completed': { label: 'Call Completed', ...SEMANTIC_STYLES.success },
    'partial': { label: 'Partial / Incomplete', ...SEMANTIC_STYLES.warning },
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
    'unknown': { label: 'Call Completed', ...SEMANTIC_STYLES.success },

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
