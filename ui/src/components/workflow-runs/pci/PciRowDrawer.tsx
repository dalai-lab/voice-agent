"use client";

import {
    ArrowRight,
    Check,
    Copy,
    Loader2,
    Pause,
    Play,
    RotateCcw,
    RotateCw,
    Sparkles,
} from "lucide-react";
import { useRouter } from "next/navigation";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet } from "@/client/sdk.gen";
import { WorkflowRunResponseSchema } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { copyTextToClipboard } from "@/lib/clipboard";
import { getSignedUrl } from "@/lib/files";
import { isPostCallAnalyzing } from "@/lib/postCallStatus";
import { getSwrCache, setAudioHandoff, setSwrCache } from "@/lib/swrCache";
import { cn } from "@/lib/utils";
import { UniversalPciCell } from "./UniversalPciCell";
import { RecordingShareMenu } from "../RecordingShareMenu";

interface PciRowDrawerProps {
    run: WorkflowRunResponseSchema;
    schema?: Array<{ name: string; type?: string; description?: string }> | null;
    onOpenRun?: (run: WorkflowRunResponseSchema) => void;
}

type SplitTrackMode = "both" | "user" | "bot";

const COMPACT_WAVE_BARS = 64;
const FALLBACK_PEAKS = Array.from({ length: COMPACT_WAVE_BARS }, (_, i) => {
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
        return (
            norm !== "" &&
            norm !== "not applicable" &&
            norm !== "n/a" &&
            norm !== "na" &&
            norm !== "skipped" &&
            norm !== "none"
        );
    }
    if (Array.isArray(val)) return val.length > 0;
    return true;
}

function buildCompactPeaks(audioBuffer: AudioBuffer): number[] {
    const channel = audioBuffer.getChannelData(0);
    const samplesPerBar = Math.max(1, Math.floor(channel.length / COMPACT_WAVE_BARS));
    return Array.from({ length: COMPACT_WAVE_BARS }, (_, index) => {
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

async function decodePeaks(url: string): Promise<{ peaks: number[]; duration: number } | null> {
    const resp = await fetch(url);
    const buf = await resp.arrayBuffer();
    const AudioCtx =
        window.AudioContext ||
        (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    try {
        const decoded = await ctx.decodeAudioData(buf);
        return { peaks: buildCompactPeaks(decoded), duration: decoded.duration };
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

function WaveformLane({
    peaks,
    track,
    position,
    isActive,
    progress,
}: {
    peaks: number[] | null;
    track: "user" | "bot";
    position: "top" | "bottom";
    isActive: boolean;
    progress: number;
}) {
    const bars = peaks ?? FALLBACK_PEAKS;
    return (
        <div
            className={cn(
                "absolute left-3 right-3 flex gap-[2px] transition-opacity duration-200",
                isActive ? "opacity-100" : "opacity-25",
                position === "top" ? "top-4 h-8 items-end" : "bottom-4 h-8 items-start"
            )}
        >
            {bars.map((peak, index) => {
                const barPos = bars.length > 1 ? index / (bars.length - 1) : 0;
                const isPlayed = barPos <= progress && progress > 0;
                const colorClass =
                    track === "user"
                        ? isPlayed
                            ? "bg-blue-500"
                            : "bg-blue-500/30"
                        : isPlayed
                            ? "bg-orange-500"
                            : "bg-orange-500/30";
                return (
                    <span
                        key={`${track}-${index}`}
                        className={cn("min-h-[3px] flex-1 rounded-full transition-colors duration-100", colorClass)}
                        style={{ height: `${Math.round(peak * 100)}%` }}
                    />
                );
            })}
        </div>
    );
}

export function PciRowDrawer({ run, schema, onOpenRun }: PciRowDrawerProps) {
    const router = useRouter();
    const [copiedOutcome, setCopiedOutcome] = useState(false);

    // Refs for split-track and single-track audio
    const userAudioRef = useRef<HTMLAudioElement | null>(null);
    const botAudioRef = useRef<HTMLAudioElement | null>(null);
    const singleAudioRef = useRef<HTMLAudioElement | null>(null);
    const timelineRef = useRef<HTMLDivElement | null>(null);

    const [playbackMode, setPlaybackMode] = useState<SplitTrackMode>("both");
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [hoverState, setHoverState] = useState<{ pct: number; time: number } | null>(null);

    const [splitSignedUrls, setSplitSignedUrls] = useState<{ user: string | null; bot: string | null }>({
        user: null,
        bot: null,
    });
    const [splitPeaks, setSplitPeaks] = useState<{ user: number[] | null; bot: number[] | null }>({
        user: null,
        bot: null,
    });
    const [singleSignedUrl, setSingleSignedUrl] = useState<string | null>(null);
    const [singlePeaks, setSinglePeaks] = useState<number[]>(FALLBACK_PEAKS);

    const [resolvedRecordingUrl, setResolvedRecordingUrl] = useState<string | null | undefined>(run.recording_url);
    const [resolvedUserUrl, setResolvedUserUrl] = useState<string | null | undefined>(run.user_recording_url);
    const [resolvedBotUrl, setResolvedBotUrl] = useState<string | null | undefined>(run.bot_recording_url);

    const [resolvedExtractedData, setResolvedExtractedData] = useState<Record<string, unknown> | null | undefined>(
        run.extracted_data as Record<string, unknown> | null | undefined
    );
    const [resolvedGatheredContext, setResolvedGatheredContext] = useState<Record<string, unknown> | null | undefined>(
        run.gathered_context
    );
    const [isFetchingDetails, setIsFetchingDetails] = useState(false);
    const [isAudioLoading, setIsAudioLoading] = useState(
        Boolean(run.recording_url || (run.user_recording_url && run.bot_recording_url))
    );

    const hasSplitTracks = Boolean(resolvedUserUrl && resolvedBotUrl);
    const hasAnyRecording = hasSplitTracks || Boolean(resolvedRecordingUrl);

    useEffect(() => {
        const needsDetails =
            !run.extracted_data ||
            !run.gathered_context ||
            (!run.user_recording_url && !run.bot_recording_url && !run.recording_url);
        if (!needsDetails || !run.id || !run.workflow_id) return;

        let cancelled = false;
        setIsFetchingDetails(true);
        getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet({
            path: { workflow_id: run.workflow_id, run_id: run.id },
        })
            .then((res) => {
                if (cancelled || !res.data) return;
                const d = res.data as Record<string, any>;
                setSwrCache(`run_detail_v1:${run.id}`, d);
                if (d.recording_url) setResolvedRecordingUrl(d.recording_url);
                if (d.user_recording_url) setResolvedUserUrl(d.user_recording_url);
                if (d.bot_recording_url) setResolvedBotUrl(d.bot_recording_url);
                if (d.gathered_context && Object.keys(d.gathered_context).length > 0) {
                    setResolvedGatheredContext(d.gathered_context);
                }
                if (d.extracted_data && Object.keys(d.extracted_data).length > 0) {
                    setResolvedExtractedData(d.extracted_data);
                } else if (d.gathered_context && Object.keys(d.gathered_context).length > 0) {
                    setResolvedExtractedData(d.gathered_context);
                }
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setIsFetchingDetails(false);
            });
        return () => {
            cancelled = true;
        };
    }, [
        run.id,
        run.workflow_id,
        run.extracted_data,
        run.gathered_context,
        run.recording_url,
        run.user_recording_url,
        run.bot_recording_url,
    ]);

    // Load split-track (Caller + Agent) waveforms & signed URLs
    useEffect(() => {
        if (!resolvedUserUrl || !resolvedBotUrl) return;
        let cancelled = false;
        setIsAudioLoading(true);
        setIsPlaying(false);
        setCurrentTime(0);

        Promise.all([getSignedUrl(resolvedUserUrl, true), getSignedUrl(resolvedBotUrl, true)])
            .then(async ([uUrl, bUrl]) => {
                if (cancelled) return;
                setSplitSignedUrls({ user: uUrl, bot: bUrl });
                // Allow immediate streaming playback as soon as signed URLs are ready
                setIsAudioLoading(false);
                if (!uUrl || !bUrl) return;
                try {
                    const cachedU = getSwrCache<{ peaks: number[]; duration: number }>(`wave_peaks_v1:${resolvedUserUrl}`);
                    const cachedB = getSwrCache<{ peaks: number[]; duration: number }>(`wave_peaks_v1:${resolvedBotUrl}`);
                    const [uData, bData] = cachedU && cachedB
                        ? [cachedU, cachedB]
                        : await Promise.all([decodePeaks(uUrl), decodePeaks(bUrl)]);
                    if (cancelled) return;
                    if (uData) setSwrCache(`wave_peaks_v1:${resolvedUserUrl}`, uData);
                    if (bData) setSwrCache(`wave_peaks_v1:${resolvedBotUrl}`, bData);
                    setSplitPeaks({ user: uData?.peaks ?? null, bot: bData?.peaks ?? null });
                    const maxDur = Math.max(uData?.duration ?? 0, bData?.duration ?? 0);
                    if (maxDur > 0) setDuration(maxDur);
                } catch {
                    // Fallback peaks remain
                }
            })
            .catch(() => {
                if (!cancelled) setIsAudioLoading(false);
            });

        return () => {
            cancelled = true;
            userAudioRef.current?.pause();
            botAudioRef.current?.pause();
        };
    }, [resolvedUserUrl, resolvedBotUrl]);

    // Load single-track fallback waveform when split tracks are absent
    useEffect(() => {
        if (hasSplitTracks || !resolvedRecordingUrl) return;
        let cancelled = false;
        setIsAudioLoading(true);
        setIsPlaying(false);
        setCurrentTime(0);

        getSignedUrl(resolvedRecordingUrl)
            .then(async (url) => {
                if (cancelled) return;
                setSingleSignedUrl(url);
                setIsAudioLoading(false);
                if (!url) return;
                try {
                    const cacheKey = `wave_peaks_single_v1:${resolvedRecordingUrl}`;
                    const cached = getSwrCache<{ peaks: number[]; duration: number }>(cacheKey);
                    const decoded = cached ?? (await decodePeaks(url));
                    if (!cancelled && decoded) {
                        if (!cached) setSwrCache(cacheKey, decoded);
                        setSinglePeaks(decoded.peaks);
                        if (decoded.duration > 0) setDuration(decoded.duration);
                    }
                } catch {
                    // Keep fallback peaks
                }
            })
            .catch(() => {
                if (!cancelled) setIsAudioLoading(false);
            });

        return () => {
            cancelled = true;
            singleAudioRef.current?.pause();
        };
    }, [hasSplitTracks, resolvedRecordingUrl]);

    const getActiveAudios = (mode: SplitTrackMode = playbackMode): HTMLAudioElement[] => {
        if (!hasSplitTracks) {
            return singleAudioRef.current ? [singleAudioRef.current] : [];
        }
        const list: HTMLAudioElement[] = [];
        if (mode !== "bot" && userAudioRef.current) list.push(userAudioRef.current);
        if (mode !== "user" && botAudioRef.current) list.push(botAudioRef.current);
        return list;
    };

    // Sync audio progress smoothly via requestAnimationFrame while playing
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
                setAudioHandoff({
                    runId: run.id,
                    currentTime: maxCurr,
                    isPlaying: true,
                    ts: Date.now(),
                });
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
    }, [isPlaying, playbackMode, hasSplitTracks, duration]);

    const canPlay = hasSplitTracks
        ? Boolean(splitSignedUrls.user && splitSignedUrls.bot) && !isAudioLoading
        : Boolean(singleSignedUrl) && !isAudioLoading;

    const togglePlayback = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (!canPlay) return;
        const active = getActiveAudios();
        if (isPlaying) {
            userAudioRef.current?.pause();
            botAudioRef.current?.pause();
            singleAudioRef.current?.pause();
            setIsPlaying(false);
        } else {
            active.forEach((a) => {
                if (Math.abs(a.currentTime - currentTime) > 0.15) {
                    a.currentTime = Math.min(currentTime, Number.isFinite(a.duration) ? a.duration : currentTime);
                }
                void a.play().catch(() => {});
            });
            setIsPlaying(true);
        }
    };

    const handleModeChange = (nextMode: SplitTrackMode) => {
        setPlaybackMode(nextMode);
        if (!hasSplitTracks) return;
        const nextActive = getActiveAudios(nextMode);
        userAudioRef.current?.pause();
        botAudioRef.current?.pause();
        if (isPlaying) {
            nextActive.forEach((a) => {
                a.currentTime = Math.min(currentTime, Number.isFinite(a.duration) ? a.duration : currentTime);
                void a.play().catch(() => {});
            });
        }
    };

    const handleSeek = (nextTime: number) => {
        const clamped = Math.max(0, Math.min(duration || 0, nextTime));
        [userAudioRef.current, botAudioRef.current, singleAudioRef.current].forEach((a) => {
            if (!a) return;
            const d = Number.isFinite(a.duration) ? a.duration : clamped;
            a.currentTime = Math.min(clamped, d);
        });
        setCurrentTime(clamped);
    };

    const handleSeekTimeline = (e: React.MouseEvent<HTMLDivElement>) => {
        e.stopPropagation();
        if (!timelineRef.current || !canPlay || duration <= 0) return;
        const rect = timelineRef.current.getBoundingClientRect();
        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        handleSeek(pct * duration);
    };

    const gc = resolvedGatheredContext ?? {};
    const extracted = resolvedExtractedData ?? {};

    const outcomeSummary = useMemo(() => {
        const candidates = [
            gc.outcome_reason,
            gc.call_outcome_reason,
            (run as Record<string, any>).outcome_reason,
            extracted.outcome_reason,
            extracted.call_outcome_reason,
        ];
        const found = candidates.find((v) => typeof v === "string" && v.trim().length > 0);
        return found ? String(found).trim() : null;
    }, [gc, extracted, run]);

    const analyzingOutcome = isPostCallAnalyzing(
        {
            is_completed: run.is_completed,
            created_at: run.created_at,
            mode: run.mode,
            cost_info: run.cost_info,
            usage_info: run.usage_info,
            gathered_context: resolvedGatheredContext ?? undefined,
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
                        if (d.extracted_data) setResolvedExtractedData(d.extracted_data);
                        if (d.gathered_context) setResolvedGatheredContext(d.gathered_context);
                        setSwrCache(`run_detail_v1:${run.id}`, d);
                    }
                })
                .catch(() => {});
        }, 3000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [analyzingOutcome, run.id, run.workflow_id]);

    const meaningfulEntries = useMemo(() => {
        return Object.entries(extracted).filter(([key, val]) => {
            const cleanKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
            if (INTERNAL_GC_KEYS.has(key.toLowerCase())) return false;
            if (cleanKey.includes("node") || cleanKey.includes("visited")) return false;
            if (val && typeof val === "object" && !Array.isArray(val)) {
                const childKeys = Object.keys(val);
                if (childKeys.length > 0 && childKeys.some((ck) => ck in extracted)) return false;
            }
            return isMeaningfulValue(val);
        });
    }, [extracted]);

    const handleCopyOutcome = async (e: React.MouseEvent) => {
        e.stopPropagation();
        if (!outcomeSummary) return;
        try {
            await copyTextToClipboard(outcomeSummary);
            setCopiedOutcome(true);
            setTimeout(() => setCopiedOutcome(false), 1800);
        } catch {
            // fail silent
        }
    };

    if (isFetchingDetails) {
        return (
            <div className="bg-muted/10 border-b border-border/60 p-4 space-y-3">
                <div className="flex items-center justify-between">
                    <Skeleton className="h-3.5 w-14" />
                    <Skeleton className="h-6 w-20 rounded-md" />
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                    <div className="lg:col-span-5 space-y-3">
                        <Skeleton className="h-24 w-full rounded-xl" />
                        <Skeleton className="h-20 w-full rounded-xl" />
                    </div>
                    <div className="lg:col-span-7">
                        <Skeleton className="h-44 w-full rounded-xl" />
                    </div>
                </div>
            </div>
        );
    }

    const progress = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;
    const progressPercent = progress * 100;
    const userTrackActive = playbackMode !== "bot";
    const botTrackActive = playbackMode !== "user";

    const handleOpenCall = () => {
        if (isPlaying || currentTime > 0) {
            setAudioHandoff({
                runId: run.id,
                currentTime,
                isPlaying,
                ts: Date.now(),
            });
            userAudioRef.current?.pause();
            botAudioRef.current?.pause();
            singleAudioRef.current?.pause();
            setIsPlaying(false);
        }
        if (onOpenRun) {
            onOpenRun(run);
        } else {
            router.push(`/workflow/${run.workflow_id}/run/${run.id}`);
        }
    };

    const detailsGridClass =
        meaningfulEntries.length <= 2
            ? "grid-cols-1 sm:grid-cols-2"
            : meaningfulEntries.length <= 4
                ? "grid-cols-2"
                : "grid-cols-2 sm:grid-cols-3";

    return (
        <div
            className="bg-muted/10 border-b border-border/60 p-3.5 sm:p-4 text-left"
            onClick={(e) => e.stopPropagation()}
        >
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-stretch">
                {/* Left Column: Compact Recording Waveform (only rendered when recording exists) */}
                {hasAnyRecording && (
                    <div className="lg:col-span-5 rounded-xl border border-border/60 bg-card/80 p-3 flex flex-col justify-between gap-2.5">
                        {hasSplitTracks ? (
                            <>
                                <audio
                                    ref={userAudioRef}
                                    src={splitSignedUrls.user || undefined}
                                    preload="metadata"
                                    onLoadedMetadata={(e) => {
                                        const d = e.currentTarget.duration;
                                        if (Number.isFinite(d) && d > duration) setDuration(d);
                                    }}
                                />
                                <audio
                                    ref={botAudioRef}
                                    src={splitSignedUrls.bot || undefined}
                                    preload="metadata"
                                    onLoadedMetadata={(e) => {
                                        const d = e.currentTarget.duration;
                                        if (Number.isFinite(d) && d > duration) setDuration(d);
                                    }}
                                />
                            </>
                        ) : (
                            <audio
                                ref={singleAudioRef}
                                src={singleSignedUrl || undefined}
                                preload="metadata"
                                onLoadedMetadata={(e) => {
                                    const d = e.currentTarget.duration;
                                    if (Number.isFinite(d) && d > 0) setDuration(d);
                                }}
                            />
                        )}

                        <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                                Recording
                            </span>
                            <div className="flex items-center gap-1.5">
                                {hasSplitTracks && (
                                    <div className="inline-flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5 text-[10px]">
                                        {(["both", "user", "bot"] as SplitTrackMode[]).map((mode) => (
                                            <button
                                                key={mode}
                                                type="button"
                                                onClick={() => handleModeChange(mode)}
                                                className={cn(
                                                    "px-2 py-0.5 rounded-[5px] font-medium transition-colors cursor-pointer",
                                                    playbackMode === mode
                                                        ? "bg-background text-foreground shadow-2xs"
                                                        : "text-muted-foreground hover:text-foreground"
                                                )}
                                            >
                                                {mode === "both" ? "Both" : mode === "user" ? "Caller" : "Agent"}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div
                            ref={timelineRef}
                            onClick={handleSeekTimeline}
                            onMouseMove={(e) => {
                                if (!timelineRef.current || !canPlay || duration <= 0) return;
                                const rect = timelineRef.current.getBoundingClientRect();
                                const x = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
                                const pct = x / rect.width;
                                setHoverState({ pct: pct * 100, time: pct * duration });
                            }}
                            onMouseLeave={() => setHoverState(null)}
                            className={cn(
                                "group relative w-full overflow-hidden rounded-xl border border-border/80 bg-muted/25 transition-colors select-none",
                                hasSplitTracks ? "h-24" : "h-16",
                                canPlay ? "cursor-pointer hover:border-orange-500/40" : "opacity-60 cursor-not-allowed"
                            )}
                        >
                            {hasSplitTracks ? (
                                <>
                                    <div className="pointer-events-none absolute right-2.5 top-1.5 z-10 text-[9px] font-semibold uppercase tracking-wider text-blue-500/80">
                                        Caller
                                    </div>
                                    <div className="pointer-events-none absolute right-2.5 bottom-1 z-10 text-[9px] font-semibold uppercase tracking-wider text-orange-500/80">
                                        Agent
                                    </div>
                                    <div className="absolute left-3 right-3 top-1/2 h-px bg-border/60" />
                                    <WaveformLane
                                        peaks={splitPeaks.user}
                                        track="user"
                                        position="top"
                                        isActive={userTrackActive}
                                        progress={progress}
                                    />
                                    <WaveformLane
                                        peaks={splitPeaks.bot}
                                        track="bot"
                                        position="bottom"
                                        isActive={botTrackActive}
                                        progress={progress}
                                    />
                                </>
                            ) : (
                                <>
                                    <div className="absolute left-3 right-3 top-1/2 h-px bg-border/60" />
                                    <div className="absolute inset-x-3 inset-y-2 flex items-center gap-[2px]">
                                        {singlePeaks.map((peak, index) => {
                                            const barPos = singlePeaks.length > 1 ? index / (singlePeaks.length - 1) : 0;
                                            const isPlayed = barPos <= progress && progress > 0;
                                            return (
                                                <span
                                                    key={index}
                                                    className={cn(
                                                        "min-h-[3px] flex-1 rounded-full transition-colors duration-100",
                                                        isPlayed ? "bg-orange-500" : "bg-orange-500/30"
                                                    )}
                                                    style={{ height: `${Math.round(peak * 100)}%` }}
                                                />
                                            );
                                        })}
                                    </div>
                                </>
                            )}

                            {hoverState && canPlay && (
                                <div
                                    className="pointer-events-none absolute inset-y-1.5 z-10 w-px bg-foreground/30"
                                    style={{ left: `calc(12px + (100% - 24px) * ${hoverState.pct / 100})` }}
                                >
                                    <span className="absolute top-0 -translate-x-1/2 rounded bg-popover border border-border px-1 py-0.5 text-[9px] font-mono tabular-nums text-foreground shadow-xs">
                                        {formatPlayerTime(hoverState.time)}
                                    </span>
                                </div>
                            )}

                            {canPlay && (
                                <div className="pointer-events-none absolute inset-x-3 inset-y-1.5 z-10">
                                    <div
                                        className="absolute top-0 bottom-0 w-0.5 bg-orange-500 shadow-[0_0_8px_rgba(249,115,22,0.5)]"
                                        style={{ left: `${progressPercent}%` }}
                                    >
                                        <span className="absolute -top-0.5 -left-[3px] h-2 w-2 rounded-full bg-orange-500 ring-2 ring-background" />
                                    </div>
                                </div>
                            )}

                            {isAudioLoading && (
                                <div className="absolute inset-0 z-20 flex items-center justify-center bg-background/80 backdrop-blur-[2px] text-[11px] text-muted-foreground gap-1.5">
                                    <Loader2 className="w-3 h-3 animate-spin text-orange-500" />
                                    <span>Loading waveforms</span>
                                </div>
                            )}
                        </div>

                        <div className="flex items-center justify-between gap-2">
                            <div className="text-[11px] font-mono tabular-nums text-muted-foreground">
                                <span className="text-foreground font-medium">{formatPlayerTime(currentTime)}</span>
                                <span className="mx-1 text-border">/</span>
                                <span>{formatPlayerTime(duration)}</span>
                            </div>

                            <div className="flex items-center gap-1.5">
                                <button
                                    type="button"
                                    onClick={() => handleSeek(currentTime - 10)}
                                    disabled={!canPlay}
                                    title="Back 10s"
                                    className="h-7 w-7 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 transition-colors cursor-pointer"
                                >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                </button>
                                <button
                                    type="button"
                                    onClick={togglePlayback}
                                    disabled={!canPlay}
                                    className={cn(
                                        "h-8 w-8 flex items-center justify-center rounded-full transition-all cursor-pointer shrink-0",
                                        canPlay
                                            ? "bg-orange-500 text-white hover:bg-orange-600 shadow-xs"
                                            : "bg-muted text-muted-foreground cursor-not-allowed"
                                    )}
                                >
                                    {isPlaying ? (
                                        <Pause className="w-3.5 h-3.5 fill-current" />
                                    ) : (
                                        <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                                    )}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => handleSeek(currentTime + 10)}
                                    disabled={!canPlay}
                                    title="Forward 10s"
                                    className="h-7 w-7 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 transition-colors cursor-pointer"
                                >
                                    <RotateCw className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Right Column: Call Outcome + Adaptive Details (expands to 12 cols when no recording) */}
                <div className={cn(hasAnyRecording ? "lg:col-span-7" : "lg:col-span-12", "flex flex-col gap-3")}>
                    <div className="rounded-xl border border-border/60 bg-card/80 p-3.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                                Call Outcome
                            </span>
                            <div className="flex items-center gap-1">
                                {hasAnyRecording && (
                                    <RecordingShareMenu
                                        runId={run.id}
                                        workflowId={run.workflow_id}
                                        fullAudioUrl={resolvedRecordingUrl || singleSignedUrl}
                                        userAudioUrl={splitSignedUrls.user || resolvedUserUrl}
                                        botAudioUrl={splitSignedUrls.bot || resolvedBotUrl}
                                        playbackMode={playbackMode}
                                    />
                                )}
                                {outcomeSummary && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={handleCopyOutcome}
                                        className="h-6 px-2 text-[10px] gap-1 text-muted-foreground hover:text-foreground cursor-pointer"
                                    >
                                        {copiedOutcome ? (
                                            <>
                                                <Check className="h-2.5 w-2.5 text-emerald-500" />
                                                <span>Copied</span>
                                            </>
                                        ) : (
                                            <>
                                                <Copy className="h-2.5 w-2.5" />
                                                <span>Copy</span>
                                            </>
                                        )}
                                    </Button>
                                )}
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-6 px-2 text-[11px] font-medium gap-1 text-orange-600 dark:text-orange-400 hover:bg-orange-500/10 cursor-pointer"
                                    onClick={handleOpenCall}
                                >
                                    <span>View Call</span>
                                    <ArrowRight className="h-3 w-3" />
                                </Button>
                            </div>
                        </div>
                        {outcomeSummary ? (
                            <p className="text-[13px] text-foreground/90 leading-relaxed">
                                {outcomeSummary}
                            </p>
                        ) : (isFetchingDetails || analyzingOutcome) ? (
                            <div className="flex items-center gap-2 rounded-lg border border-orange-500/20 bg-orange-500/[0.04] px-3 py-2 text-xs text-muted-foreground">
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-500 shrink-0" />
                                <Sparkles className="h-3 w-3 text-orange-500 shrink-0" />
                                <span>Analyzing AI call outcome &amp; summary...</span>
                            </div>
                        ) : (
                            <p className="text-muted-foreground text-xs">
                                No outcome summary recorded for this call.
                            </p>
                        )}
                    </div>

                    {meaningfulEntries.length > 0 && (
                        <div className="rounded-xl border border-border/60 bg-card/80 p-3.5 space-y-2 flex-1">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                                Details
                            </span>
                            <div className={cn("grid gap-2 max-h-52 overflow-y-auto pr-1", detailsGridClass)}>
                                {meaningfulEntries.map(([key, val]) => {
                                    const fieldDef = schema?.find((s) => s.name === key);
                                    const isLongText = typeof val === "string" && val.length > 50;
                                    return (
                                        <div
                                            key={key}
                                            className={cn(
                                                "px-2.5 py-2 rounded-lg border border-border/40 bg-muted/20 space-y-0.5",
                                                isLongText && "col-span-full"
                                            )}
                                        >
                                            <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground block truncate">
                                                {key.replace(/_/g, " ")}
                                            </span>
                                            <div className="text-xs leading-relaxed">
                                                <UniversalPciCell fieldKey={key} value={val} fieldType={fieldDef?.type} />
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
