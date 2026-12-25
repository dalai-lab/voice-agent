/**
 * Determines whether post-call AI outcome & summary evaluation is likely still
 * running asynchronously right after a call completes.
 */
export function isPostCallAnalyzing(
    run: {
        is_completed?: boolean | null;
        created_at?: string | null;
        mode?: string | null;
        cost_info?: { call_duration_seconds?: number | null } | null;
        usage_info?: { call_duration_seconds?: number | null } | null;
        gathered_context?: Record<string, unknown> | null;
    } | null | undefined,
    outcomeSummary: string | null | undefined
): boolean {
    if (!run || !run.is_completed) return false;
    if (outcomeSummary && outcomeSummary.trim().length > 0) return false;
    if (run.mode === "chat" || run.mode === "text_chat") return false;

    const gc = run.gathered_context;
    if (gc && gc.post_call_status === "processing") return true;

    const duration =
        Number(run.usage_info?.call_duration_seconds ?? run.cost_info?.call_duration_seconds ?? 0);
    if (!Number.isFinite(duration) || duration <= 0) return false;

    if (!run.created_at) return false;
    const ageMs = Date.now() - new Date(run.created_at).getTime();
    // Post-call AI analysis typically finishes within 5–45 seconds after hangup
    return ageMs >= 0 && ageMs < 3 * 60 * 1000;
}
