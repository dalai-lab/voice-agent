const NON_ANALYZED_DISPOSITIONS = new Set([
    "voicemail",
    "voicemail_detected",
    "no_answer",
    "no-answer",
    "busy",
    "failed",
    "system_connect_error",
    "system_cancelled",
    "canceled",
    "no_speech",
    "dnc",
    "unexpected_error",
    "pipeline_error",
    "error",
]);

/**
 * Determines whether post-call AI outcome & summary evaluation is likely still
 * running asynchronously right after a call completes.
 */
export function isPostCallAnalyzing(
    run: {
        is_completed?: boolean | null;
        created_at?: string | null;
        mode?: string | null;
        disposition?: string | null;
        cost_info?: { call_duration_seconds?: number | null } | null;
        usage_info?: { call_duration_seconds?: number | null } | null;
        gathered_context?: Record<string, unknown> | null;
    } | null | undefined,
    outcomeSummary: string | null | undefined
): boolean {
    if (!run || !run.is_completed) return false;
    if (run.mode === "chat" || run.mode === "text_chat") return false;

    const gc = run.gathered_context;
    const pcStatus = typeof gc?.post_call_status === "string" ? gc.post_call_status.toLowerCase() : "";
    if (pcStatus === "processing") return true;
    if (pcStatus === "completed" || pcStatus === "failed" || pcStatus === "skipped") return false;

    if (outcomeSummary && outcomeSummary.trim().length > 0) return false;

    // Non-connected / voicemail / no-speech / failed outcomes do NOT run post-call LLM summary
    const rawDisp = String(
        gc?.mapped_call_disposition ||
        gc?.call_disposition ||
        gc?.call_outcome ||
        gc?.disposition ||
        run.disposition ||
        ""
    )
        .trim()
        .toLowerCase();

    if (rawDisp && NON_ANALYZED_DISPOSITIONS.has(rawDisp)) return false;

    const tags = Array.isArray(gc?.call_tags) ? gc.call_tags.map((t) => String(t).toLowerCase()) : [];
    if (tags.includes("voicemail_detected")) return false;

    const duration =
        Number(run.usage_info?.call_duration_seconds ?? run.cost_info?.call_duration_seconds ?? 0);
    if (!Number.isFinite(duration) || duration <= 0) return false;

    if (!run.created_at) return false;
    const ageMs = Date.now() - new Date(run.created_at).getTime();
    // Post-call AI analysis (outcome + extraction prompt) typically finishes within 5–45 seconds after hangup
    return ageMs >= 0 && ageMs < 90 * 1000;
}
