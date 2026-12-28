"use client";

import {
    ArrowDownLeft,
    ArrowUpRight,
    Check,
    ChevronDown,
    ChevronUp,
    Copy,
    Globe,
    Loader2,
    Pause,
    Play,
    RotateCcw,
    RotateCw,
    Sparkles,
    X,
} from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet } from "@/client/sdk.gen";
import { WorkflowRunResponseSchema } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import { RecordingShareMenu } from "@/components/workflow-runs/RecordingShareMenu";
import { LiveCallStatusBanner } from "@/components/workflow-runs/LiveCallStatusBanner";
import { Skeleton } from "@/components/ui/skeleton";
import type { WorkflowRunLogs } from "@/components/workflow/conversation";
import { CustomerTranscriptPanel } from "@/components/workflow/conversation/CustomerTranscriptPanel";
import { extractSpeechSegments, type SpeechSegment } from "@/components/workflow/conversation/audioTranscriptSync";
import { UniversalPciCell } from "@/components/workflow-runs/pci/UniversalPciCell";
import { useOrganizationTimezone } from "@/hooks/useOrganizationTimezone";
import { useLiveCallAudio } from "@/hooks/useLiveCallAudio";
import { useLiveCallStream } from "@/hooks/useLiveCallStream";
import { copyTextToClipboard } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/dateTime";
import { getActiveCallBadge, getDispositionBadge, resolveCanonicalOutcome } from "@/lib/dispositionLabels";
import { buildRunTitle, useDocumentTitle } from "@/lib/pageTitle";
import { downloadFile, getSignedUrl } from "@/lib/files";
import { isPostCallAnalyzing } from "@/lib/postCallStatus";
import { getSwrCache, setAudioHandoff, setSwrCache } from "@/lib/swrCache";
import { cn } from "@/lib/utils";

interface RunSplitPaneProps {
    run: WorkflowRunResponseSchema;
    schema?: Array<{ name: string; type?: string; description?: string }> | null;
    canPrev?: boolean;
    canNext?: boolean;
    onStep?: (dir: -1 | 1) => void;
    onOpenFull: (run: WorkflowRunResponseSchema) => void;
    onClose: () => void;
}

type SplitTab = "transcript" | "details";
type TrackMode = "both" | "user" | "bot";

const WAVE_BARS = 60;
const FALLBACK_PEAKS = Array.from({ length: WAVE_BARS }, (_, i) => {
    const wave = Math.sin(i * 0.42) * 0.25 + Math.cos(i * 0.85) * 0.18 + 0.42;
    return Math.max(0.14, Math.min(0.92, wave));
});

const INTERNAL_GC_KEYS = new Set([
    "outcome_reason",
    "call_outcome_reason",
    "mapped_call_disposition",
    "call_outcome",
    "call_disposition",
    "disposition",
    "call_phase",
    "call_tags",
    "termination_reason",
    "goal_achieved",
    "disconnect_reason",
    "end_reason",
    "interview_status",
    "extracted_variables",
    "extracted_data",
]);

function isMeaningfulValue(val: unknown): boolean {
    if (val === null || val === undefined) return false;
    if (typeof val === "string") {
        const norm = val.trim().toLowerCase();
        return norm !== "" && norm !== "not applicable" && norm !== "n/a" && norm !== "na" && norm !== "skipped" && norm !== "none";
    }
    if (Array.isArray(val)) return val.length > 0;
    return true;
}

function buildPeaks(audioBuffer: AudioBuffer): number[] {
    const channel = audioBuffer.getChannelData(0);
    const samplesPerBar = Math.max(1, Math.floor(channel.length / WAVE_BARS));
    return Array.from({ length: WAVE_BARS }, (_, index) => {
        const start = index * samplesPerBar;
        const end = Math.min(start + samplesPerBar, channel.length);
        let sum = 0;
        for (let i = start; i < end; i += 1) {
            sum += channel[i] * channel[i];
        }
        const rms = Math.sqrt(sum / Math.max(1, end - start));
        return Math.max(0.08, Math.min(1, rms * 5));
    });
}

async function decodeTrackAudio(
    url: string,
    role: "user" | "assistant"
): Promise<{ peaks: number[]; segments: SpeechSegment[]; duration: number } | null> {
    const resp = await fetch(url);
    const buf = await resp.arrayBuffer();
    const AudioCtx =
        window.AudioContext ||
        (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    try {
        const decoded = await ctx.decodeAudioData(buf);
        return {
            peaks: buildPeaks(decoded),
            segments: extractSpeechSegments(decoded, role),
            duration: decoded.duration,
        };
    } finally {
        void ctx.close();
    }
}

function formatPlayerTime(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function RunSplitPane({
    run,
    schema,
    canPrev = false,
    canNext = false,
    onStep,
    onOpenFull,
    onClose,
}: RunSplitPaneProps) {
    const organizationTimezone = useOrganizationTimezone();
    const [tab, setTab] = useState<SplitTab>("transcript");
    const [copiedOutcome, setCopiedOutcome] = useState(false);

    const cachedDetail = getSwrCache<Record<string, any>>(`run_detail_v1:${run.id}`);
    const [detailData, setDetailData] = useState<Record<string, any> | null>(cachedDetail);
    const [loading, setLoading] = useState(!cachedDetail);

    const userAudioRef = useRef<HTMLAudioElement | null>(null);
    const botAudioRef = useRef<HTMLAudioElement | null>(null);
    const singleAudioRef = useRef<HTMLAudioElement | null>(null);
    const timelineRef = useRef<HTMLDivElement | null>(null);

    const [playbackMode, setPlaybackMode] = useState<TrackMode>("both");
    const [playerCollapsed, setPlayerCollapsed] = useState<boolean>(() => {
        if (typeof window === "undefined") return false;
        try {
            return window.localStorage.getItem("talkar:split_player_collapsed") === "true";
        } catch {
            return false;
        }
    });
    const togglePlayerCollapsed = useCallback(() => {
        setPlayerCollapsed((prev) => {
            const next = !prev;
            try {
                window.localStorage.setItem("talkar:split_player_collapsed", String(next));
            } catch {
                // ignore storage errors
            }
            return next;
        });
    }, []);
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [audioSegments, setAudioSegments] = useState<SpeechSegment[]>([]);
    const [splitSignedUrls, setSplitSignedUrls] = useState<{ user: string | null; bot: string | null }>({ user: null, bot: null });
    const [splitPeaks, setSplitPeaks] = useState<{ user: number[] | null; bot: number[] | null }>({ user: null, bot: null });
    const [singleSignedUrl, setSingleSignedUrl] = useState<string | null>(null);
    const [singlePeaks, setSinglePeaks] = useState<number[]>(FALLBACK_PEAKS);
    const [isAudioLoading, setIsAudioLoading] = useState(false);

    const pauseAll = useCallback(() => {
        userAudioRef.current?.pause();
        botAudioRef.current?.pause();
        singleAudioRef.current?.pause();
        setIsPlaying(false);
    }, []);

    useEffect(() => {
        let cancelled = false;
        pauseAll();
        setCurrentTime(0);
        setDuration(0);
        setAudioSegments([]);
        setSplitSignedUrls({ user: null, bot: null });
        setSplitPeaks({ user: null, bot: null });
        setSingleSignedUrl(null);
        setSinglePeaks(FALLBACK_PEAKS);

        const cached = getSwrCache<Record<string, any>>(`run_detail_v1:${run.id}`);
        if (cached) {
            setDetailData(cached);
            setLoading(false);
        } else {
            setDetailData(null);
            setLoading(true);
        }

        getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet({
            path: { workflow_id: run.workflow_id, run_id: run.id },
        })
            .then((res) => {
                if (cancelled || !res.data) return;
                const d = res.data as Record<string, any>;
                setSwrCache(`run_detail_v1:${run.id}`, d);
                setDetailData(d);
            })
            .catch(() => { })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
            pauseAll();
        };
    }, [run.id, run.workflow_id, pauseAll]);

    const liveCompleted = Boolean(detailData?.is_completed ?? run.is_completed);
    const isTextChatRun = run.mode === "text_chat" || run.mode === "chat";

    const retryAbortRef = useRef(false);
    useEffect(() => {
        retryAbortRef.current = false;
        return () => {
            retryAbortRef.current = true;
        };
    }, [run.id]);

    const fetchFinalRunWithRetry = useCallback(async () => {
        const delays = [0, 500, 1000, 1500, 2000, 2500, 3000, 4500];
        for (const delay of delays) {
            if (retryAbortRef.current) return;
            if (delay > 0) await new Promise((r) => setTimeout(r, delay));
            if (retryAbortRef.current) return;
            try {
                const res = await getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet({
                    path: { workflow_id: run.workflow_id, run_id: run.id },
                });
                if (!retryAbortRef.current && res.data) {
                    const d = res.data as Record<string, any>;
                    setSwrCache(`run_detail_v1:${run.id}`, d);
                    setDetailData(d);
                    const hasLogs = Boolean((d.logs as any)?.realtime_feedback_events?.length);
                    if (d.is_completed && hasLogs) return;
                }
            } catch {
                // ignore transient fetch errors
            }
        }
    }, [run.id, run.workflow_id]);

    // If the parent list refreshes run.is_completed=true before detailData has
    // fetched the completed logs/recordings, fetch final run details immediately.
    useEffect(() => {
        if (!run.is_completed) return;
        const hasDetailLogs = Boolean((detailData?.logs as any)?.realtime_feedback_events?.length);
        if (detailData?.is_completed && hasDetailLogs) return;
        void fetchFinalRunWithRetry();
    }, [run.id, run.is_completed, detailData?.is_completed, detailData?.logs, fetchFinalRunWithRetry]);

    const { liveEvents, isCallEnding } = useLiveCallStream({
        workflowId: run.workflow_id,
        runId: run.id,
        enabled: !liveCompleted && !isTextChatRun,
        onCallEnded: () => {
            void fetchFinalRunWithRetry();
        },
    });
    const liveAudio = useLiveCallAudio({
        workflowId: run.workflow_id,
        runId: run.id,
        enabled: !liveCompleted && !isTextChatRun,
        onCallEnded: () => {
            void fetchFinalRunWithRetry();
        },
    });

    const resolvedUserUrl = (detailData?.user_recording_url ?? run.user_recording_url) as string | null | undefined;
    const resolvedBotUrl = (detailData?.bot_recording_url ?? run.bot_recording_url) as string | null | undefined;
    const resolvedRecordingUrl = (detailData?.recording_url ?? run.recording_url) as string | null | undefined;
    const hasSplitTracks = Boolean(resolvedUserUrl && resolvedBotUrl);
    const hasAnyRecording = hasSplitTracks || Boolean(resolvedRecordingUrl);

    useEffect(() => {
        if (!resolvedUserUrl || !resolvedBotUrl) return;
        let cancelled = false;
        setIsAudioLoading(true);
        Promise.all([getSignedUrl(resolvedUserUrl, true), getSignedUrl(resolvedBotUrl, true)])
            .then(async ([uUrl, bUrl]) => {
                if (cancelled) return;
                setSplitSignedUrls({ user: uUrl, bot: bUrl });
                // Allow immediate streaming playback as soon as signed URLs are ready
                setIsAudioLoading(false);
                if (!uUrl || !bUrl) return;
                try {
                    const cachedU = getSwrCache<{ peaks: number[]; segments?: SpeechSegment[]; duration: number }>(`wave_peaks_v2:${resolvedUserUrl}`);
                    const cachedB = getSwrCache<{ peaks: number[]; segments?: SpeechSegment[]; duration: number }>(`wave_peaks_v2:${resolvedBotUrl}`);
                    const [uData, bData] =
                        cachedU && cachedB
                            ? [cachedU, cachedB]
                            : await Promise.all([
                                decodeTrackAudio(uUrl, "user"),
                                decodeTrackAudio(bUrl, "assistant"),
                            ]);
                    if (cancelled) return;
                    if (uData) setSwrCache(`wave_peaks_v2:${resolvedUserUrl}`, uData);
                    if (bData) setSwrCache(`wave_peaks_v2:${resolvedBotUrl}`, bData);
                    setSplitPeaks({ user: uData?.peaks ?? null, bot: bData?.peaks ?? null });
                    setAudioSegments(
                        [...(uData?.segments ?? []), ...(bData?.segments ?? [])].sort((a, b) => a.start - b.start)
                    );
                    const maxDur = Math.max(uData?.duration ?? 0, bData?.duration ?? 0);
                    if (maxDur > 0) setDuration(maxDur);
                } catch {
                    // fallback peaks remain
                }
            })
            .catch(() => {
                if (!cancelled) setIsAudioLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [resolvedUserUrl, resolvedBotUrl]);

    useEffect(() => {
        if (hasSplitTracks || !resolvedRecordingUrl) return;
        let cancelled = false;
        setIsAudioLoading(true);
        getSignedUrl(resolvedRecordingUrl)
            .then(async (url) => {
                if (cancelled) return;
                setSingleSignedUrl(url);
                setIsAudioLoading(false);
                if (!url) return;
                try {
                    const cacheKey = `wave_peaks_single_v1:${resolvedRecordingUrl}`;
                    const cached = getSwrCache<{ peaks: number[]; duration: number }>(cacheKey);
                    const decoded = cached ?? (await decodeTrackAudio(url, "assistant"));
                    if (!cancelled && decoded) {
                        if (!cached) setSwrCache(cacheKey, { peaks: decoded.peaks, duration: decoded.duration });
                        setSinglePeaks(decoded.peaks);
                        if (decoded.duration > 0) setDuration(decoded.duration);
                    }
                } catch {
                    // fallback peaks remain
                }
            })
            .catch(() => {
                if (!cancelled) setIsAudioLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [hasSplitTracks, resolvedRecordingUrl]);

    const getActiveAudios = (mode: TrackMode = playbackMode): HTMLAudioElement[] => {
        if (!hasSplitTracks) return singleAudioRef.current ? [singleAudioRef.current] : [];
        const list: HTMLAudioElement[] = [];
        if (mode !== "bot" && userAudioRef.current) list.push(userAudioRef.current);
        if (mode !== "user" && botAudioRef.current) list.push(botAudioRef.current);
        return list;
    };

    useEffect(() => {
        if (!isPlaying) return;
        let frameId: number;
        const tick = () => {
            const audios = getActiveAudios();
            if (audios.length > 0) {
                const maxDur = Math.max(duration, ...audios.map((a) => (Number.isFinite(a.duration) ? a.duration : 0)));
                const maxCurr = Math.max(0, ...audios.map((a) => a.currentTime));
                if (maxDur > 0 && maxDur !== duration) setDuration(maxDur);
                setCurrentTime(maxCurr);
                setAudioHandoff({ runId: run.id, currentTime: maxCurr, isPlaying: true, ts: Date.now() });
                if (audios.every((a) => a.ended)) {
                    setIsPlaying(false);
                    setCurrentTime(0);
                    setAudioHandoff(null);
                    return;
                }
            }
            frameId = requestAnimationFrame(tick);
        };
        frameId = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frameId);
    }, [isPlaying, playbackMode, hasSplitTracks, duration, run.id]);

    const canPlay = hasSplitTracks
        ? Boolean(splitSignedUrls.user && splitSignedUrls.bot) && !isAudioLoading
        : Boolean(singleSignedUrl) && !isAudioLoading;

    const handleTrackModeChange = (nextMode: TrackMode) => {
        setPlaybackMode(nextMode);
        if (!hasSplitTracks) return;
        const syncTime = currentTime;
        const userEl = userAudioRef.current;
        const botEl = botAudioRef.current;
        if (userEl) {
            if (nextMode === "bot") {
                userEl.pause();
            } else {
                if (Math.abs(userEl.currentTime - syncTime) > 0.15) {
                    userEl.currentTime = Math.min(
                        syncTime,
                        Number.isFinite(userEl.duration) ? userEl.duration : syncTime
                    );
                }
                if (isPlaying && userEl.paused) void userEl.play().catch(() => { });
            }
        }
        if (botEl) {
            if (nextMode === "user") {
                botEl.pause();
            } else {
                if (Math.abs(botEl.currentTime - syncTime) > 0.15) {
                    botEl.currentTime = Math.min(
                        syncTime,
                        Number.isFinite(botEl.duration) ? botEl.duration : syncTime
                    );
                }
                if (isPlaying && botEl.paused) void botEl.play().catch(() => { });
            }
        }
    };

    const togglePlayback = () => {
        if (!canPlay) return;
        const active = getActiveAudios();
        if (isPlaying) {
            pauseAll();
        } else {
            active.forEach((a) => {
                if (Math.abs(a.currentTime - currentTime) > 0.15) {
                    a.currentTime = Math.min(currentTime, Number.isFinite(a.duration) ? a.duration : currentTime);
                }
                void a.play().catch(() => { });
            });
            setIsPlaying(true);
        }
    };

    const handleSeek = (nextTime: number, autoPlay = false) => {
        const clamped = Math.max(0, Math.min(duration || 0, nextTime));
        [userAudioRef.current, botAudioRef.current, singleAudioRef.current].forEach((a) => {
            if (!a) return;
            a.currentTime = Math.min(clamped, Number.isFinite(a.duration) ? a.duration : clamped);
        });
        setCurrentTime(clamped);
        if (autoPlay && canPlay && !isPlaying) {
            getActiveAudios().forEach((a) => void a.play().catch(() => { }));
            setIsPlaying(true);
        }
    };

    const handleSeekTimeline = (e: React.MouseEvent<HTMLDivElement>) => {
        if (!timelineRef.current || !canPlay || duration <= 0) return;
        const rect = timelineRef.current.getBoundingClientRect();
        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        handleSeek(pct * duration);
    };

    const gc = (detailData?.gathered_context ?? run.gathered_context ?? {}) as Record<string, any>;
    const extracted = (detailData?.extracted_data ?? run.extracted_data ?? gc) as Record<string, any>;
    const ic = (detailData?.initial_context ?? run.initial_context ?? {}) as Record<string, any>;
    const isInbound = run.call_type === "inbound";
    const phone = String(
        isInbound
            ? (ic.caller_number ?? ic.from_number ?? gc.caller_number ?? ic.phone_number ?? ic.called_number ?? ic.to_number ?? "Web User")
            : (ic.phone_number ?? ic.called_number ?? ic.to_number ?? gc.called_number ?? ic.caller_number ?? "Web User")
    );
    const contactName = String(ic.first_name ?? ic.name ?? ic.full_name ?? "").trim();

    const disp = resolveCanonicalOutcome(gc, detailData?.disposition ?? (run as Record<string, any>).disposition);
    const badge = disp
        ? getDispositionBadge(disp)
        : run.is_completed
            ? getDispositionBadge("completed")
            : getActiveCallBadge(run);

    const outcomeSummary = useMemo(() => {
        const candidates = [
            gc.outcome_reason,
            gc.call_outcome_reason,
            detailData?.outcome_reason,
            extracted.outcome_reason,
            extracted.call_outcome_reason,
        ];
        const found = candidates.find((v) => typeof v === "string" && v.trim().length > 0);
        return found ? String(found).trim() : null;
    }, [gc, detailData, extracted]);

    const analyzingOutcome = isPostCallAnalyzing(
        {
            is_completed: detailData?.is_completed ?? run.is_completed,
            created_at: detailData?.created_at ?? run.created_at,
            mode: detailData?.mode ?? run.mode,
            cost_info: detailData?.cost_info ?? run.cost_info,
            usage_info: detailData?.usage_info ?? run.usage_info,
            gathered_context: gc,
        },
        outcomeSummary
    );

    // Auto-poll every 3s while post-call AI outcome is still generating
    useEffect(() => {
        if (!analyzingOutcome) return;
        let cancelled = false;
        const interval = setInterval(() => {
            getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet({
                path: { workflow_id: run.workflow_id, run_id: run.id },
            })
                .then((res) => {
                    if (!cancelled && res.data) {
                        const d = res.data as Record<string, any>;
                        setDetailData(d);
                        setSwrCache(`run_detail_v1:${run.id}`, d);
                    }
                })
                .catch(() => { });
        }, 3000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [analyzingOutcome, run.id, run.workflow_id]);

    const {
        postCallEntries,
        inCallEntries,
        initialContextEntries,
        totalCapturedCount,
        detailSummaryText,
    } = useMemo(() => {
        const formatLabel = (raw: string) =>
            raw
                .replace(/[_-]+/g, " ")
                .replace(/([a-z])([A-Z])/g, "$1 $2")
                .replace(/\b\w/g, (c) => c.toUpperCase());
        void formatLabel;

        const isSummaryKey = (k: string) => {
            const clean = k.toLowerCase().replace(/[\s_-]/g, "");
            return clean === "callsummary" || clean === "summary" || clean === "conversationsummary";
        };

        const isPostCallConfigured = Boolean(schema && Array.isArray(schema) && schema.length > 0);
        const rawPostCall = (detailData?.post_call_data ?? (run as Record<string, any>).post_call_data) as Record<string, unknown> | null | undefined;
        const rawExtracted = (detailData?.extracted_data ?? run.extracted_data) as Record<string, unknown> | null | undefined;

        const postCallData: Record<string, unknown> | null = (() => {
            if (!isPostCallConfigured && !rawPostCall) return null;
            if (rawPostCall && Object.keys(rawPostCall).length > 0) return rawPostCall;
            if (isPostCallConfigured && rawExtracted) {
                const schemaNames = new Set(schema!.map((s) => s.name.toLowerCase().replace(/[^a-z0-9]/g, "")));
                const result: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(rawExtracted)) {
                    const clean = k.toLowerCase().replace(/[^a-z0-9]/g, "");
                    if (schemaNames.has(clean)) result[k] = v;
                }
                return Object.keys(result).length > 0 ? result : null;
            }
            return null;
        })();

        const hasPci = Boolean(postCallData && Object.keys(postCallData).length > 0);

        const inCallVars: Record<string, unknown> = {};
        if (gc && typeof gc === "object") {
            const nested = (gc.extracted_variables || gc["extracted variables"]) as Record<string, unknown> | undefined;
            if (nested && typeof nested === "object") {
                Object.assign(inCallVars, nested);
            }
            for (const [k, v] of Object.entries(gc)) {
                const clean = k.toLowerCase().replace(/[^a-z0-9]/g, "");
                if (
                    clean.includes("nodesvisited") ||
                    clean.includes("calldisposition") ||
                    clean.includes("mappedcalldisposition") ||
                    clean.includes("calltags") ||
                    clean.includes("traceurl") ||
                    clean === "extractedvariables" ||
                    clean === "extracteddata" ||
                    clean === "callphase" ||
                    clean === "provider" ||
                    clean === "callid" ||
                    clean === "isretrycall" ||
                    clean === "retryreason"
                ) {
                    continue;
                }
                if (postCallData && Object.keys(postCallData).some((pk) => pk.toLowerCase().replace(/[^a-z0-9]/g, "") === clean)) {
                    continue;
                }
                if (v && typeof v === "object" && !Array.isArray(v)) continue;
                inCallVars[k] = v;
            }
        }
        if (Object.keys(inCallVars).length === 0 && rawExtracted && !hasPci) {
            for (const [k, v] of Object.entries(rawExtracted)) {
                const clean = k.toLowerCase().replace(/[^a-z0-9]/g, "");
                if (
                    clean.includes("node") ||
                    clean.includes("visited") ||
                    clean === "extractedvariables" ||
                    clean === "extracteddata" ||
                    clean === "callphase" ||
                    clean === "provider" ||
                    clean === "callid"
                ) {
                    continue;
                }
                inCallVars[k] = v;
            }
        }

        const summarySource = (hasPci ? postCallData : null) || (Object.keys(inCallVars).length > 0 ? inCallVars : null) || rawExtracted;
        const summaryKey = summarySource ? Object.keys(summarySource).find(isSummaryKey) : undefined;
        const summaryText = summaryKey && typeof summarySource?.[summaryKey] === "string" ? String(summarySource[summaryKey]) : null;

        const filterEntries = (obj: Record<string, unknown> | null) =>
            obj
                ? Object.entries(obj).filter(([k, v]) => v !== null && v !== undefined && v !== "" && !isSummaryKey(k))
                : [];

        const pciEntries = filterEntries(postCallData);
        const icVarsEntries = filterEntries(Object.keys(inCallVars).length > 0 ? inCallVars : null);

        const INTERNAL_CTX_RE = /^(uuid|call_uuid|request_uuid|plivo|provider|runtime_configuration|trigger_mode|telephony_|agent_identifier|workflow_uuid|call_sid|stream_sid|account_sid|workflow_run_id|workflow_id|organization_id|trace_url|token|auth|api_key|caller_number|called_number|is_outbound|campaign_id)/i;
        const initEntries = Object.entries(ic).filter(([k, v]) => {
            if (v === null || v === undefined || v === "") return false;
            if (INTERNAL_CTX_RE.test(k)) return false;
            return true;
        });

        return {
            postCallEntries: pciEntries,
            inCallEntries: icVarsEntries,
            initialContextEntries: initEntries,
            totalCapturedCount: pciEntries.length + icVarsEntries.length,
            detailSummaryText: summaryText,
        };
    }, [schema, detailData, run, gc, ic]);

    const rawLogs = (detailData?.logs ?? run.logs ?? null) as WorkflowRunLogs | null;
    const logs = useMemo<WorkflowRunLogs | null>(() => {
        const hasPersistedLogs = Boolean(rawLogs?.realtime_feedback_events?.length);
        if ((!liveCompleted || !hasPersistedLogs) && !isTextChatRun && liveEvents.length > 0) {
            return { realtime_feedback_events: liveEvents };
        }
        return rawLogs;
    }, [liveCompleted, isTextChatRun, liveEvents, rawLogs]);
    const transcriptUrl = (detailData?.transcript_url ?? run.transcript_url) as string | null | undefined;
    const agentName = ((run as Record<string, any>).workflow_name as string | undefined) || "Agent";
    useDocumentTitle(buildRunTitle({ runId: run.id, workflowName: agentName, phoneNumber: phone, isLive: !liveCompleted && !isTextChatRun }));

    const progress = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;
    const barsUser = splitPeaks.user ?? FALLBACK_PEAKS;
    const barsBot = splitPeaks.bot ?? FALLBACK_PEAKS;

    return (
        <aside className="flex w-full h-[calc(100vh-90px)] rounded-2xl border border-border/80 bg-card flex-col overflow-hidden shadow-sm">
            {/* Clean Breathable Header */}
            <div className="shrink-0 px-4 pt-3.5 pb-2.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex items-center gap-2">
                        {isTextChatRun || phone === "Web User" ? (
                            <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-sky-500/12 text-sky-600 dark:text-sky-400 shrink-0">
                                <Globe className="h-3 w-3 stroke-[2.25]" />
                            </span>
                        ) : isInbound ? (
                            <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 shrink-0" title="Inbound call">
                                <ArrowDownLeft className="h-3 w-3 stroke-[2.5]" />
                            </span>
                        ) : (
                            <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-orange-500/12 text-orange-600 dark:text-orange-400 shrink-0" title="Outbound call">
                                <ArrowUpRight className="h-3 w-3 stroke-[2.5]" />
                            </span>
                        )}
                        <span className="text-sm font-semibold tracking-tight text-foreground tabular-nums truncate">
                            {phone}
                        </span>
                        <span className="shrink-0 rounded-md bg-muted/70 px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
                            #{run.id}
                        </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                        {hasAnyRecording && (
                            <RecordingShareMenu
                                runId={run.id}
                                workflowId={run.workflow_id}
                                fullAudioUrl={resolvedRecordingUrl || singleSignedUrl}
                                userAudioUrl={splitSignedUrls.user || resolvedUserUrl}
                                botAudioUrl={splitSignedUrls.bot || resolvedBotUrl}
                                playbackMode={playbackMode}
                                contactLabel={contactName ? `${contactName} (${phone})` : phone}
                                outcomeLabel={badge.label}
                            />
                        )}
                        <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2.5 rounded-lg bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 text-white dark:text-white hover:text-white text-[11px] font-medium gap-1 shadow-xs cursor-pointer"
                            title="Open full call view"
                            onClick={() => {
                                if (isPlaying || currentTime > 0) {
                                    setAudioHandoff({ runId: run.id, currentTime, isPlaying, ts: Date.now() });
                                    pauseAll();
                                }
                                onOpenFull(run);
                            }}
                        >
                            <span>Open</span>
                            <ArrowUpRight className="h-3 w-3" />
                        </Button>
                        <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/70 cursor-pointer"
                            title="Close split view"
                            onClick={() => {
                                pauseAll();
                                onClose();
                            }}
                        >
                            <X className="h-3.5 w-3.5" />
                        </Button>
                    </div>
                </div>

                <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground whitespace-nowrap overflow-hidden pl-0.5">
                    <span className="inline-flex items-center gap-1.5 text-foreground/90 font-medium shrink-0">
                        <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${badge.dotClass}`} />
                        {badge.label}
                    </span>
                    <span className="text-border shrink-0">·</span>
                    <span className="tabular-nums truncate">
                        {formatDateTime(run.created_at, organizationTimezone)}
                    </span>
                    {contactName && (
                        <>
                            <span className="text-border shrink-0">·</span>
                            <span className="truncate text-foreground/75">{contactName}</span>
                        </>
                    )}
                </div>
            </div>

            {/* Live / Dialing Call Banner when call is ongoing */}
            {!liveCompleted && !isTextChatRun && (
                <div className="mx-3 mb-2">
                    <LiveCallStatusBanner
                        phaseLabel={
                            isCallEnding
                                ? "Ending"
                                : badge.label === "On Call" || liveEvents.length > 0
                                    ? "On Call"
                                    : "Ringing"
                        }
                        createdAt={run.created_at}
                        variant="compact"
                        collapsed={playerCollapsed}
                        onToggleCollapse={togglePlayerCollapsed}
                        listening={liveAudio.listening}
                        isAudioConnected={liveAudio.isConnected}
                        dvrStartSec={liveAudio.dvrStartSec}
                        liveEdgeSec={liveAudio.liveEdgeSec}
                        callCurrentTimeSec={liveAudio.callCurrentTimeSec}
                        isAtLiveEdge={liveAudio.isAtLiveEdge}
                        onStartListening={liveAudio.startListening}
                        onStopListening={liveAudio.stopListening}
                        onSeekToTime={liveAudio.seekToCallTime}
                        onJumpToLive={liveAudio.jumpToLive}
                    />
                </div>
            )}

            {/* Floating Inset Audio Card */}
            {hasAnyRecording && (
                <div className={cn("shrink-0 mx-3 mb-2 rounded-xl border border-border/60 bg-muted/35 transition-all", playerCollapsed ? "px-2.5 py-1.5" : "px-3 py-2.5 space-y-2")}>
                    {hasSplitTracks ? (
                        <>
                            <audio ref={userAudioRef} src={splitSignedUrls.user || undefined} preload="metadata" onLoadedMetadata={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d) && d > duration) setDuration(d); }} />
                            <audio ref={botAudioRef} src={splitSignedUrls.bot || undefined} preload="metadata" onLoadedMetadata={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d) && d > duration) setDuration(d); }} />
                        </>
                    ) : (
                        <audio ref={singleAudioRef} src={singleSignedUrl || undefined} preload="metadata" onLoadedMetadata={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d) && d > 0) setDuration(d); }} />
                    )}

                    {playerCollapsed ? (
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={togglePlayback}
                                disabled={!canPlay}
                                className="h-6 w-6 shrink-0 rounded-full flex items-center justify-center bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 text-white dark:text-white disabled:opacity-40 transition-colors cursor-pointer"
                                title={isPlaying ? "Pause" : "Play"}
                            >
                                {isPlaying ? <Pause className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current ml-0.5" />}
                            </button>

                            <div
                                ref={timelineRef}
                                onClick={handleSeekTimeline}
                                className={cn(
                                    "group relative flex-1 min-w-0 h-5 flex items-center select-none",
                                    canPlay ? "cursor-pointer" : "opacity-60 cursor-not-allowed"
                                )}
                                title="Seek audio"
                            >
                                <div className="w-full h-1.5 rounded-full bg-muted/80 overflow-hidden">
                                    <div
                                        className="h-full bg-orange-500 rounded-full transition-[width] duration-75"
                                        style={{ width: `${progress * 100}%` }}
                                    />
                                </div>
                                {canPlay && (
                                    <div
                                        className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-2.5 w-2.5 rounded-full bg-orange-500 ring-2 ring-background opacity-0 group-hover:opacity-100 transition-opacity"
                                        style={{ left: `${progress * 100}%` }}
                                    />
                                )}
                            </div>

                            <span className="shrink-0 text-[11px] font-sans tabular-nums text-muted-foreground whitespace-nowrap">
                                <span className="text-foreground font-medium">{formatPlayerTime(currentTime)}</span>
                                <span className="mx-0.5 opacity-60">/</span>
                                {formatPlayerTime(duration)}
                            </span>

                            {hasSplitTracks && (
                                <button
                                    type="button"
                                    onClick={() =>
                                        handleTrackModeChange(
                                            playbackMode === "both" ? "user" : playbackMode === "user" ? "bot" : "both"
                                        )
                                    }
                                    className="shrink-0 px-1.5 py-0.5 rounded-md bg-background/80 border border-border/60 hover:bg-background text-[10px] font-medium text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
                                    title="Switch audio track"
                                >
                                    {playbackMode === "both" ? "Both" : playbackMode === "user" ? "Caller" : "Agent"}
                                </button>
                            )}
                        </div>
                    ) : (
                        <>
                            {/* Row 1: Play + Waveform */}
                            <div className="flex items-center gap-2.5">
                                <button
                                    type="button"
                                    onClick={togglePlayback}
                                    disabled={!canPlay}
                                    className="h-8 w-8 shrink-0 rounded-full flex items-center justify-center bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 text-white dark:text-white shadow-xs disabled:opacity-40 transition-colors cursor-pointer"
                                    title={isPlaying ? "Pause" : "Play"}
                                >
                                    {isPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current ml-0.5" />}
                                </button>

                                <div
                                    ref={timelineRef}
                                    onClick={handleSeekTimeline}
                                    className={cn(
                                        "relative flex-1 min-w-0 overflow-hidden rounded-lg bg-background/60 select-none transition-colors",
                                        hasSplitTracks ? "h-10" : "h-8",
                                        canPlay ? "cursor-pointer hover:bg-background/80" : "opacity-60 cursor-not-allowed"
                                    )}
                                >
                                    <div className="absolute left-2 right-2 top-1/2 h-px bg-border/40" />
                                    {hasSplitTracks ? (
                                        <>
                                            <div className={cn("absolute left-2 right-2 top-1 h-3.5 flex items-end gap-[2px]", playbackMode === "bot" && "opacity-25")}>
                                                {barsUser.map((p, i) => (
                                                    <span key={i} className={cn("flex-1 rounded-full min-h-[2px]", i / (barsUser.length - 1) <= progress && progress > 0 ? "bg-blue-500" : "bg-blue-500/30")} style={{ height: `${Math.round(p * 100)}%` }} />
                                                ))}
                                            </div>
                                            <div className={cn("absolute left-2 right-2 bottom-1 h-3.5 flex items-start gap-[2px]", playbackMode === "user" && "opacity-25")}>
                                                {barsBot.map((p, i) => (
                                                    <span key={i} className={cn("flex-1 rounded-full min-h-[2px]", i / (barsBot.length - 1) <= progress && progress > 0 ? "bg-orange-500" : "bg-orange-500/30")} style={{ height: `${Math.round(p * 100)}%` }} />
                                                ))}
                                            </div>
                                        </>
                                    ) : (
                                        <div className="absolute inset-x-2 inset-y-1.5 flex items-center gap-[2px]">
                                            {singlePeaks.map((p, i) => (
                                                <span key={i} className={cn("flex-1 rounded-full min-h-[2px]", i / (singlePeaks.length - 1) <= progress && progress > 0 ? "bg-orange-500" : "bg-orange-500/30")} style={{ height: `${Math.round(p * 100)}%` }} />
                                            ))}
                                        </div>
                                    )}
                                    {canPlay && (
                                        <div className="pointer-events-none absolute inset-x-2 inset-y-1 z-10">
                                            <div className="absolute top-0 bottom-0 w-0.5 bg-orange-500 rounded-full" style={{ left: `${progress * 100}%` }} />
                                        </div>
                                    )}
                                    {isAudioLoading && (
                                        <div className="absolute inset-0 z-20 flex items-center justify-center bg-background/75 text-[11px] text-muted-foreground gap-1.5">
                                            <Loader2 className="w-3 h-3 animate-spin text-orange-500" />
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Row 2: Skip + Track Switcher + Timer */}
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                    <div className="inline-flex items-center rounded-lg bg-background/70 p-0.5">
                                        <button
                                            type="button"
                                            onClick={() => handleSeek(currentTime - 10)}
                                            disabled={!canPlay}
                                            className="h-5 w-5 rounded flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-40 cursor-pointer"
                                            title="Rewind 10s"
                                        >
                                            <RotateCcw className="h-3 w-3" />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleSeek(currentTime + 10)}
                                            disabled={!canPlay}
                                            className="h-5 w-5 rounded flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-40 cursor-pointer"
                                            title="Forward 10s"
                                        >
                                            <RotateCw className="h-3 w-3" />
                                        </button>
                                    </div>

                                    {hasSplitTracks && (
                                        <div className="inline-flex items-center rounded-lg bg-background/70 p-0.5 text-[10px]">
                                            {(["both", "user", "bot"] as TrackMode[]).map((mode) => (
                                                <button
                                                    key={mode}
                                                    type="button"
                                                    onClick={() => handleTrackModeChange(mode)}
                                                    className={cn(
                                                        "px-2 py-0.5 rounded-md font-medium cursor-pointer transition-colors",
                                                        playbackMode === mode
                                                            ? "bg-card text-foreground font-semibold ring-1 ring-border/80 shadow-xs"
                                                            : "text-muted-foreground hover:text-foreground"
                                                    )}
                                                >
                                                    {mode === "both" ? "Both" : mode === "user" ? "Caller" : "Agent"}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                <span className="shrink-0 text-[11px] font-sans tabular-nums text-muted-foreground whitespace-nowrap">
                                    <span className="text-foreground font-medium">{formatPlayerTime(currentTime)}</span>
                                    <span className="mx-0.5 opacity-60">/</span>
                                    {formatPlayerTime(duration)}
                                </span>
                            </div>
                        </>
                    )}
                </div>
            )}

            {/* Subtle Summary Callout (hidden when collapsed) */}
            {!playerCollapsed && (
                outcomeSummary ? (
                    <div className="group shrink-0 mx-3 mb-2 px-3 py-2 rounded-xl bg-muted/25 border border-border/40 flex items-start justify-between gap-2">
                        <p className="text-[11.5px] text-foreground/85 leading-relaxed line-clamp-2">{outcomeSummary}</p>
                        <button
                            type="button"
                            onClick={() => {
                                void copyTextToClipboard(outcomeSummary);
                                setCopiedOutcome(true);
                                setTimeout(() => setCopiedOutcome(false), 1600);
                            }}
                            className="shrink-0 mt-0.5 text-muted-foreground/70 hover:text-foreground opacity-70 group-hover:opacity-100 transition-opacity cursor-pointer"
                            title="Copy outcome"
                        >
                            {copiedOutcome ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                        </button>
                    </div>
                ) : analyzingOutcome ? (
                    <div className="shrink-0 mx-3 mb-2 px-3 py-2 rounded-xl border border-orange-500/20 bg-orange-500/[0.04] flex items-center gap-2 text-xs text-muted-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-500 shrink-0" />
                        <Sparkles className="h-3 w-3 text-orange-500 shrink-0" />
                        <span className="truncate">Analyzing AI call outcome &amp; summary...</span>
                    </div>
                ) : null
            )}

            {/* Segmented Pill Tab Switcher */}
            <div className="shrink-0 px-3 pb-2 border-b border-border/70 flex items-center justify-between gap-2">
                <div className="inline-flex items-center rounded-lg bg-muted/60 p-0.5">
                    {(
                        [
                            { id: "transcript", label: "Transcript" },
                            { id: "details", label: `Details (${totalCapturedCount})` },
                        ] as const
                    ).map((t) => (
                        <button
                            key={t.id}
                            type="button"
                            onClick={() => setTab(t.id)}
                            className={cn(
                                "px-3 py-1 rounded-md text-xs transition-all cursor-pointer",
                                tab === t.id
                                    ? "bg-orange-500 dark:bg-orange-500 text-white dark:text-white font-semibold shadow-xs"
                                    : "text-muted-foreground hover:text-foreground font-medium"
                            )}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>
                {(hasAnyRecording || outcomeSummary || analyzingOutcome || (!liveCompleted && !isTextChatRun)) && (
                    <button
                        type="button"
                        onClick={togglePlayerCollapsed}
                        className="h-7 w-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/70 transition-colors cursor-pointer"
                        title={playerCollapsed ? "Expand" : "Collapse to mini"}
                        aria-label={playerCollapsed ? "Expand" : "Collapse to mini"}
                    >
                        {playerCollapsed ? (
                            <ChevronDown className="w-4 h-4" />
                        ) : (
                            <ChevronUp className="w-4 h-4" />
                        )}
                    </button>
                )}
            </div>

            {/* Body */}
            {loading ? (
                <div className="flex-1 p-4 space-y-3 overflow-hidden">
                    <Skeleton className="h-12 w-3/4 rounded-xl" />
                    <Skeleton className="h-10 w-2/3 rounded-xl ml-auto" />
                    <Skeleton className="h-16 w-4/5 rounded-xl" />
                </div>
            ) : tab === "transcript" ? (
                <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                    <CustomerTranscriptPanel
                        logs={logs}
                        agentName={agentName}
                        currentTime={liveAudio.listening ? liveAudio.callCurrentTimeSec : currentTime}
                        isAudioLoading={isAudioLoading}
                        audioSegments={audioSegments}
                        audioDuration={liveAudio.listening ? liveAudio.liveEdgeSec : duration}
                        isLive={!liveCompleted && !isTextChatRun}
                        livePhase={badge.label === "On Call" ? "On Call" : "Ringing"}
                        minSeekableTimeSec={liveAudio.listening ? liveAudio.dvrStartSec : undefined}
                        onDownloadTranscript={transcriptUrl ? () => downloadFile(transcriptUrl) : undefined}
                        onSeekToTime={(time) => {
                            if (liveAudio.listening) {
                                liveAudio.seekToCallTime(time);
                                return;
                            }
                            handleSeek(time, true);
                        }}
                        compact
                    />
                </div>
            ) : (
                <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
                    {/* Summary */}
                    {(detailSummaryText || outcomeSummary) && (
                        <div className="rounded-xl border border-border/60 bg-muted/20 p-3 space-y-1.5">
                            <span className="text-[11px] font-semibold text-muted-foreground block">Summary</span>
                            <div className="border-l-2 border-orange-500/60 pl-2.5 space-y-1">
                                {detailSummaryText && (
                                    <p className="text-xs text-foreground/90 leading-relaxed">{detailSummaryText}</p>
                                )}
                                {outcomeSummary && outcomeSummary !== detailSummaryText && (
                                    <p className={detailSummaryText ? "text-[11px] text-muted-foreground leading-relaxed" : "text-xs text-foreground/90 leading-relaxed"}>
                                        {detailSummaryText ? `Outcome: ${outcomeSummary}` : outcomeSummary}
                                    </p>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Captured Details */}
                    {totalCapturedCount > 0 ? (
                        <div className="rounded-xl border border-border/60 bg-muted/15 overflow-hidden">
                            <div className="flex items-center justify-between px-3 py-2 border-b border-border/50">
                                <span className="text-xs font-semibold text-foreground">Captured Details</span>
                                <span className="text-[10.5px] font-medium text-muted-foreground tabular-nums">
                                    {totalCapturedCount} {totalCapturedCount === 1 ? "field" : "fields"}
                                </span>
                            </div>
                            {postCallEntries.length > 0 && (
                                <div>
                                    {inCallEntries.length > 0 && (
                                        <div className="px-3 py-1 bg-muted/30 border-b border-border/50 text-[10px] font-medium text-muted-foreground">
                                            Post-Call Intelligence
                                        </div>
                                    )}
                                    <div className="p-3 grid grid-cols-2 gap-x-3 gap-y-2.5">
                                        {postCallEntries.map(([key, val]) => {
                                            const rawStr = typeof val === "object" ? JSON.stringify(val) : String(val);
                                            const isMono = /id|ref|phone|number/i.test(key);
                                            const isWide = rawStr.length > 36 || /reason|summary/i.test(key);
                                            const label = key.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\b\w/g, (c) => c.toUpperCase());
                                            const displayVal =
                                                val === true ? "Yes"
                                                    : val === false ? "No"
                                                        : !isMono && /^[a-z0-9_]+$/.test(rawStr)
                                                            ? rawStr.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
                                                            : rawStr;
                                            return (
                                                <div key={`sp-pci-${key}`} className={cn("space-y-0.5 min-w-0", isWide && "col-span-2")}>
                                                    <span className="text-[10.5px] font-medium text-muted-foreground block truncate">{label}</span>
                                                    <div className={cn("text-xs font-medium text-foreground break-words leading-snug", isMono && "font-mono tabular-nums select-all")}>
                                                        {displayVal}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                            {inCallEntries.length > 0 && (
                                <div className={postCallEntries.length > 0 ? "border-t border-border/50" : ""}>
                                    {postCallEntries.length > 0 && (
                                        <div className="px-3 py-1 bg-muted/30 border-b border-border/50 text-[10px] font-medium text-muted-foreground">
                                            In-Call Variables
                                        </div>
                                    )}
                                    <div className="p-3 grid grid-cols-2 gap-x-3 gap-y-2.5">
                                        {inCallEntries.map(([key, val]) => {
                                            const rawStr = typeof val === "object" ? JSON.stringify(val) : String(val);
                                            const isMono = /id|ref|phone|number/i.test(key);
                                            const isWide = rawStr.length > 36 || /reason|summary/i.test(key);
                                            const label = key.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\b\w/g, (c) => c.toUpperCase());
                                            const displayVal =
                                                val === true ? "Yes"
                                                    : val === false ? "No"
                                                        : !isMono && /^[a-z0-9_]+$/.test(rawStr)
                                                            ? rawStr.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
                                                            : rawStr;
                                            return (
                                                <div key={`sp-incall-${key}`} className={cn("space-y-0.5 min-w-0", isWide && "col-span-2")}>
                                                    <span className="text-[10.5px] font-medium text-muted-foreground block truncate">{label}</span>
                                                    <div className={cn("text-xs font-medium text-foreground break-words leading-snug", isMono && "font-mono tabular-nums select-all")}>
                                                        {displayVal}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>
                    ) : !detailSummaryText && !outcomeSummary ? (
                        <p className="text-xs text-muted-foreground text-center py-8">No extracted details for this call.</p>
                    ) : null}

                    {/* Lead & Call Context */}
                    {initialContextEntries.length > 0 && (
                        <div className="rounded-xl border border-border/60 bg-muted/15 overflow-hidden">
                            <div className="flex items-center justify-between px-3 py-2 border-b border-border/50">
                                <span className="text-xs font-semibold text-foreground">Lead &amp; Call Context</span>
                                <span className="text-[10.5px] font-medium text-muted-foreground tabular-nums">
                                    {initialContextEntries.length} {initialContextEntries.length === 1 ? "field" : "fields"}
                                </span>
                            </div>
                            <div className="p-3 grid grid-cols-2 gap-x-3 gap-y-2.5">
                                {initialContextEntries.map(([key, val]) => {
                                    const rawStr = typeof val === "object" ? JSON.stringify(val) : String(val);
                                    const isMono = /id|ref|phone|number/i.test(key);
                                    const isWide = rawStr.length > 36;
                                    const label = key.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\b\w/g, (c) => c.toUpperCase());
                                    const displayVal =
                                        val === true ? "Yes"
                                            : val === false ? "No"
                                                : !isMono && /^[a-z0-9_]+$/.test(rawStr)
                                                    ? rawStr.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
                                                    : rawStr;
                                    return (
                                        <div key={`sp-ctx-${key}`} className={cn("space-y-0.5 min-w-0", isWide && "col-span-2")}>
                                            <span className="text-[10.5px] font-medium text-muted-foreground block truncate">{label}</span>
                                            <div className={cn("text-xs font-medium text-foreground break-words leading-snug", isMono && "font-mono tabular-nums select-all")}>
                                                {displayVal}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </aside>
    );
}
