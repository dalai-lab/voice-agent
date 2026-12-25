"use client";

import {
    AlertTriangle,
    Bot,
    Check,
    Clock,
    Download,
    FileText,
    LayoutList,
    Link2,
    Loader2,
    Pause,
    Play,
    RotateCcw,
    RotateCw,
} from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { BrandLogo } from "@/components/BrandLogo";
import type { WorkflowRunLogs } from "@/components/workflow/conversation";
import { CustomerTranscriptPanel } from "@/components/workflow/conversation/CustomerTranscriptPanel";
import { copyTextToClipboard } from "@/lib/clipboard";
import { getDispositionBadge } from "@/lib/dispositionLabels";
import { cn } from "@/lib/utils";

export interface PublicSharedCallData {
    run_id: number;
    workflow_id: number;
    workflow_name: string | null;
    mode: string | null;
    is_completed: boolean;
    created_at: string | null;
    expires_at: string | null;
    contact_name: string | null;
    phone_number: string | null;
    caller_number?: string | null;
    called_number?: string | null;
    call_type?: string | null;
    duration_seconds: number | null;
    disposition: string | null;
    termination_reason?: string | null;
    outcome_summary: string | null;
    extracted_details: Record<string, unknown>;
    lead_context?: Record<string, unknown>;
    recording_url: string | null;
    recording_download_url: string | null;
    user_recording_url: string | null;
    bot_recording_url: string | null;
    transcript_url: string | null;
    transcript_items: Array<{ role: string; text: string; timestamp?: string }>;
    logs: WorkflowRunLogs | null;
}

interface SharedCallViewProps {
    token: string;
    initialData: PublicSharedCallData | null;
    errorStatus: number | null;
    errorMessage: string | null;
}

type TrackMode = "both" | "user" | "bot";
type MobileTab = "overview" | "transcript";

function formatPlayerTime(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function formatDurationClock(seconds: number | null | undefined): string {
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
        return "00:00";
    }
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

function formatKeyLabel(key: string): string {
    return key
        .replace(/[_-]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
}

function buildPeaks(count: number, seed: number): number[] {
    return Array.from({ length: count }, (_, i) => {
        const v = Math.abs(Math.sin((i + 1) * 0.43 + seed) * 0.6 + Math.cos((i + 2) * 0.21) * 0.25);
        return Math.max(0.18, Math.min(0.95, v));
    });
}

export function SharedCallView({
    token,
    initialData,
    errorStatus,
    errorMessage,
}: SharedCallViewProps) {
    const data = initialData;
    const singleAudioRef = useRef<HTMLAudioElement | null>(null);
    const userAudioRef = useRef<HTMLAudioElement | null>(null);
    const botAudioRef = useRef<HTMLAudioElement | null>(null);
    const timelineRef = useRef<HTMLDivElement | null>(null);

    const hasSplitTracks = Boolean(data?.user_recording_url && data?.bot_recording_url);
    const hasAnyRecording = hasSplitTracks || Boolean(data?.recording_url);

    const [playbackMode, setPlaybackMode] = useState<TrackMode>("both");
    const [mobileTab, setMobileTab] = useState<MobileTab>("overview");
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState<number>(data?.duration_seconds ?? 0);
    const [playbackRate, setPlaybackRate] = useState<number>(1);
    const [copiedLink, setCopiedLink] = useState(false);
    const [isAudioReady, setIsAudioReady] = useState(false);

    const singlePeaks = useMemo(() => buildPeaks(64, data?.run_id ?? 1), [data?.run_id]);
    const userPeaks = useMemo(() => buildPeaks(64, (data?.run_id ?? 1) + 7), [data?.run_id]);
    const botPeaks = useMemo(() => buildPeaks(64, (data?.run_id ?? 1) + 19), [data?.run_id]);

    const metrics = useMemo(() => {
        const events = data?.logs?.realtime_feedback_events ?? [];
        if (events.length > 0) {
            let userTurns = 0;
            let botTurns = 0;
            let toolCalls = 0;
            for (const ev of events) {
                if (ev.type === "rtf-user-transcription" && (ev.payload as any)?.final !== false) {
                    userTurns += 1;
                } else if (ev.type === "rtf-bot-text") {
                    botTurns += 1;
                } else if (ev.type === "rtf-function-call-end" || ev.type === "rtf-function-call-start") {
                    toolCalls += 1;
                }
            }
            return { userTurns, botTurns, toolCalls };
        }
        const items = data?.transcript_items ?? [];
        return {
            userTurns: items.filter((i) => i.role === "user").length,
            botTurns: items.filter((i) => i.role !== "user").length,
            toolCalls: 0,
        };
    }, [data?.logs?.realtime_feedback_events, data?.transcript_items]);

    useEffect(() => {
        if (singleAudioRef.current) singleAudioRef.current.playbackRate = playbackRate;
        if (userAudioRef.current) userAudioRef.current.playbackRate = playbackRate;
        if (botAudioRef.current) botAudioRef.current.playbackRate = playbackRate;
    }, [playbackRate]);

    useEffect(() => {
        if (userAudioRef.current) userAudioRef.current.muted = playbackMode === "bot";
        if (botAudioRef.current) botAudioRef.current.muted = playbackMode === "user";
    }, [playbackMode]);

    useEffect(() => {
        if (!isPlaying) return;
        let raf = 0;
        const tick = () => {
            const ref = hasSplitTracks ? (userAudioRef.current || botAudioRef.current) : singleAudioRef.current;
            if (ref) {
                setCurrentTime(ref.currentTime);
                if (ref.ended) {
                    setIsPlaying(false);
                    return;
                }
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [isPlaying, hasSplitTracks]);

    const togglePlayback = async () => {
        if (hasSplitTracks) {
            const u = userAudioRef.current;
            const b = botAudioRef.current;
            if (!u || !b) return;
            if (isPlaying) {
                u.pause();
                b.pause();
                setIsPlaying(false);
            } else {
                const targetTime = u.currentTime;
                b.currentTime = targetTime;
                await Promise.allSettled([u.play(), b.play()]);
                setIsPlaying(true);
            }
        } else {
            const s = singleAudioRef.current;
            if (!s) return;
            if (isPlaying) {
                s.pause();
                setIsPlaying(false);
            } else {
                await s.play();
                setIsPlaying(true);
            }
        }
    };

    const handleSeek = (nextSec: number) => {
        const clamped = Math.max(0, Math.min(duration || 0, nextSec));
        if (singleAudioRef.current) singleAudioRef.current.currentTime = clamped;
        if (userAudioRef.current) userAudioRef.current.currentTime = clamped;
        if (botAudioRef.current) botAudioRef.current.currentTime = clamped;
        setCurrentTime(clamped);
    };

    const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
        if (!timelineRef.current || !duration) return;
        const rect = timelineRef.current.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        handleSeek(ratio * duration);
    };

    if (errorStatus || !data) {
        const isExpired = errorStatus === 410;
        return (
            <div className="min-h-screen bg-background flex flex-col items-center justify-center px-4 py-16">
                <div className="max-w-md w-full rounded-xl border border-border bg-card p-6 sm:p-8 text-center shadow-sm space-y-4">
                    <div className="flex justify-center">
                        <BrandLogo className="text-foreground" />
                    </div>
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/10 text-amber-500">
                        {isExpired ? <Clock className="h-6 w-6" /> : <AlertTriangle className="h-6 w-6" />}
                    </div>
                    <div className="space-y-1.5">
                        <h1 className="text-lg font-semibold text-foreground">
                            {isExpired ? "This shared link has expired" : "Invalid or unavailable link"}
                        </h1>
                        <p className="text-sm text-muted-foreground">
                            {errorMessage ||
                                (isExpired
                                    ? "The owner set an expiration time on this call link. Ask them to generate a new one."
                                    : "This shared call link is invalid or no longer exists.")}
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    const badge = getDispositionBadge(data.disposition || (data.is_completed ? "completed" : "in-progress"));
    const termBadge = data.termination_reason ? getDispositionBadge(data.termination_reason) : null;
    const isTextChatRun = data.mode === "chat" || data.mode === "text_chat";
    const fromDisplay = isTextChatRun ? "Web User" : (data.caller_number || "—");
    const toDisplay = isTextChatRun ? "Web Agent" : (data.called_number || data.phone_number || "—");
    const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
    const extractedEntries = Object.entries(data.extracted_details || {});
    const leadContextEntries = Object.entries(data.lead_context || {});
    const downloadHref = `/api/v1/public/share/call/${encodeURIComponent(token)}/download?track=${
        hasSplitTracks && playbackMode !== "both" ? playbackMode : "full"
    }`;

    const handleCopyShareUrl = async () => {
        await copyTextToClipboard(window.location.href);
        setCopiedLink(true);
        toast.success("Share link copied");
        setTimeout(() => setCopiedLink(false), 1800);
    };

    const transcriptContent = data.logs?.realtime_feedback_events?.length ? (
        <CustomerTranscriptPanel
            logs={data.logs}
            currentTime={currentTime}
            compact
            onSeekToTime={(t) => handleSeek(t)}
        />
    ) : data.transcript_items.length > 0 ? (
        <div className="p-3.5 sm:p-4 space-y-3 overflow-y-auto flex-1">
            {data.transcript_items.map((item, idx) => {
                const isUser = item.role === "user";
                return (
                    <div
                        key={idx}
                        className={cn(
                            "flex flex-col max-w-[85%] space-y-1",
                            isUser ? "ml-auto items-end" : "mr-auto items-start"
                        )}
                    >
                        <span className="text-[10px] font-medium text-muted-foreground">
                            {isUser ? "Caller" : "Agent"}
                        </span>
                        <div
                            className={cn(
                                "rounded-2xl px-3.5 py-2 text-xs sm:text-sm leading-relaxed",
                                isUser
                                    ? "bg-orange-500/10 border border-orange-500/20 text-foreground"
                                    : "bg-muted/60 border border-border/70 text-foreground"
                            )}
                        >
                            {item.text}
                        </div>
                    </div>
                );
            })}
        </div>
    ) : (
        <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground p-8">
            No transcript available for this call.
        </div>
    );

    return (
        <div className={cn("min-h-screen bg-background text-foreground flex flex-col", hasAnyRecording && "pb-20 lg:pb-0")}>
            {/* Hidden Audio Elements (always mounted for seamless mobile tab switching) */}
            {hasAnyRecording && (
                hasSplitTracks ? (
                    <>
                        <audio
                            ref={userAudioRef}
                            src={data.user_recording_url || undefined}
                            preload="metadata"
                            onLoadedMetadata={(e) => {
                                const d = e.currentTarget.duration;
                                if (Number.isFinite(d) && d > duration) setDuration(d);
                                setIsAudioReady(true);
                            }}
                        />
                        <audio
                            ref={botAudioRef}
                            src={data.bot_recording_url || undefined}
                            preload="metadata"
                            onLoadedMetadata={(e) => {
                                const d = e.currentTarget.duration;
                                if (Number.isFinite(d) && d > duration) setDuration(d);
                                setIsAudioReady(true);
                            }}
                        />
                    </>
                ) : (
                    <audio
                        ref={singleAudioRef}
                        src={data.recording_url || undefined}
                        preload="metadata"
                        onLoadedMetadata={(e) => {
                            const d = e.currentTarget.duration;
                            if (Number.isFinite(d) && d > 0) setDuration(d);
                            setIsAudioReady(true);
                        }}
                    />
                )
            )}

            {/* Compact Responsive Header */}
            <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur-md">
                <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 h-12 sm:h-14 flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <BrandLogo className="text-foreground shrink-0 scale-90 sm:scale-100 origin-left" />
                        {data.workflow_name && (
                            <>
                                <span className="h-4 w-px bg-border hidden sm:inline-block" />
                                <span className="hidden sm:inline-flex items-center gap-1.5 text-xs text-muted-foreground truncate max-w-[260px]">
                                    <Bot className="h-3.5 w-3.5 shrink-0" />
                                    <span className="truncate">{data.workflow_name}</span>
                                </span>
                            </>
                        )}
                    </div>

                    <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                        {data.expires_at && (
                            <span className="hidden md:inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2.5 py-1 text-[11px] text-muted-foreground">
                                <Clock className="h-3 w-3" />
                                Expires {new Date(data.expires_at).toLocaleDateString()}
                            </span>
                        )}
                        <button
                            type="button"
                            onClick={() => void handleCopyShareUrl()}
                            aria-label="Copy share link"
                            className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 sm:px-3 rounded-lg border border-border bg-background hover:bg-muted text-xs font-medium transition-colors cursor-pointer"
                        >
                            {copiedLink ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Link2 className="h-3.5 w-3.5" />}
                            <span className="hidden xs:inline sm:inline">{copiedLink ? "Copied" : "Copy link"}</span>
                        </button>
                        {hasAnyRecording && (
                            <a
                                href={downloadHref}
                                className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 sm:px-3 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold transition-colors"
                            >
                                <Download className="h-3.5 w-3.5" />
                                <span className="hidden sm:inline">Download Audio</span>
                                <span className="sm:hidden">Audio</span>
                            </a>
                        )}
                    </div>
                </div>
            </header>

            {/* Mobile Segmented Tab Bar (Phone-Optimized Navigation) */}
            <div className="lg:hidden sticky top-12 z-20 border-b border-border bg-background/95 backdrop-blur-md px-3.5 py-2">
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted/70 p-1 border border-border/60">
                    <button
                        type="button"
                        onClick={() => setMobileTab("overview")}
                        className={cn(
                            "inline-flex items-center justify-center gap-1.5 h-8 rounded-md text-xs font-medium transition-all cursor-pointer",
                            mobileTab === "overview"
                                ? "bg-card text-foreground shadow-xs font-semibold"
                                : "text-muted-foreground"
                        )}
                    >
                        <LayoutList className="h-3.5 w-3.5" />
                        <span>Call &amp; Audio</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setMobileTab("transcript")}
                        className={cn(
                            "inline-flex items-center justify-center gap-1.5 h-8 rounded-md text-xs font-medium transition-all cursor-pointer",
                            mobileTab === "transcript"
                                ? "bg-card text-foreground shadow-xs font-semibold"
                                : "text-muted-foreground"
                        )}
                    >
                        <FileText className="h-3.5 w-3.5" />
                        <span>Transcript ({metrics.userTurns + metrics.botTurns})</span>
                    </button>
                </div>
            </div>

            {/* Main Content */}
            <main className="flex-1 max-w-7xl w-full mx-auto px-3.5 sm:px-6 lg:px-8 py-4 sm:py-6 grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
                {/* Left Column (Always visible on desktop; visible on mobile when mobileTab === 'overview') */}
                <div className={cn("lg:col-span-7 space-y-4 sm:space-y-5 min-w-0", mobileTab !== "overview" && "hidden lg:block")}>
                    {/* Audio Recording Player (Placed first on mobile for instant playback, kept in natural flow on desktop) */}
                    {hasAnyRecording && (
                        <div className="rounded-xl lg:rounded-lg border border-border bg-card p-3.5 sm:p-5 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5 sm:pb-3">
                                <span className="text-xs sm:text-sm font-medium text-foreground">Audio Recording</span>
                                <div className="flex items-center gap-1.5 sm:gap-2">
                                    {hasSplitTracks && (
                                        <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5 text-[11px] sm:text-xs">
                                            {(["both", "user", "bot"] as TrackMode[]).map((mode) => (
                                                <button
                                                    key={mode}
                                                    type="button"
                                                    onClick={() => setPlaybackMode(mode)}
                                                    className={cn(
                                                        "px-2 sm:px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer",
                                                        playbackMode === mode
                                                            ? "bg-card text-foreground shadow-xs"
                                                            : "text-muted-foreground hover:text-foreground"
                                                    )}
                                                >
                                                    {mode === "both" ? "Both" : mode === "user" ? "Caller" : "Agent"}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const rates = [1, 1.25, 1.5, 2];
                                            const next = rates[(rates.indexOf(playbackRate) + 1) % rates.length];
                                            setPlaybackRate(next);
                                        }}
                                        className="h-7 px-2 rounded-lg border border-border bg-background hover:bg-muted text-xs font-mono font-medium cursor-pointer"
                                    >
                                        {playbackRate}x
                                    </button>
                                </div>
                            </div>

                            <div
                                ref={timelineRef}
                                onClick={handleTimelineClick}
                                className={cn(
                                    "relative w-full overflow-hidden rounded-xl border border-border/80 bg-muted/25 cursor-pointer select-none touch-pan-y",
                                    hasSplitTracks ? "h-20 sm:h-24" : "h-14 sm:h-16"
                                )}
                            >
                                {hasSplitTracks ? (
                                    <>
                                        <div className="absolute inset-x-2.5 sm:inset-x-3 top-2 bottom-1/2 mb-1 flex items-center gap-[2px] opacity-90">
                                            {userPeaks.map((p, i) => (
                                                <span
                                                    key={i}
                                                    className={cn(
                                                        "flex-1 rounded-full min-h-[2px]",
                                                        i / (userPeaks.length - 1) <= progress && progress > 0
                                                            ? "bg-blue-500"
                                                            : "bg-blue-500/30"
                                                    )}
                                                    style={{ height: `${Math.round(p * 100)}%` }}
                                                />
                                            ))}
                                        </div>
                                        <div className="absolute inset-x-2.5 sm:inset-x-3 top-1/2 bottom-2 mt-1 flex items-center gap-[2px] opacity-90">
                                            {botPeaks.map((p, i) => (
                                                <span
                                                    key={i}
                                                    className={cn(
                                                        "flex-1 rounded-full min-h-[2px]",
                                                        i / (botPeaks.length - 1) <= progress && progress > 0
                                                            ? "bg-orange-500"
                                                            : "bg-orange-500/30"
                                                    )}
                                                    style={{ height: `${Math.round(p * 100)}%` }}
                                                />
                                            ))}
                                        </div>
                                    </>
                                ) : (
                                    <div className="absolute inset-x-2.5 sm:inset-x-3 inset-y-2 flex items-center gap-[2px]">
                                        {singlePeaks.map((p, i) => (
                                            <span
                                                key={i}
                                                className={cn(
                                                    "flex-1 rounded-full min-h-[2px]",
                                                    i / (singlePeaks.length - 1) <= progress && progress > 0
                                                        ? "bg-orange-500"
                                                        : "bg-orange-500/30"
                                                )}
                                                style={{ height: `${Math.round(p * 100)}%` }}
                                            />
                                        ))}
                                    </div>
                                )}
                                <div className="pointer-events-none absolute inset-x-2.5 sm:inset-x-3 inset-y-1">
                                    <div
                                        className="absolute top-0 bottom-0 w-0.5 bg-orange-500"
                                        style={{ left: `${progress * 100}%` }}
                                    />
                                </div>
                            </div>

                            <div className="flex items-center justify-between gap-3">
                                <span className="text-xs font-mono tabular-nums text-muted-foreground">
                                    <span className="text-foreground font-medium">{formatPlayerTime(currentTime)}</span> / {formatPlayerTime(duration)}
                                </span>
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => handleSeek(currentTime - 10)}
                                        className="h-9 w-9 sm:h-8 sm:w-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted active:scale-95 cursor-pointer"
                                        title="Back 10s"
                                    >
                                        <RotateCcw className="h-4 w-4" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => void togglePlayback()}
                                        className="h-10 w-10 sm:h-9 sm:w-9 rounded-full flex items-center justify-center bg-orange-500 hover:bg-orange-600 text-white shadow-sm active:scale-95 cursor-pointer"
                                    >
                                        {!isAudioReady && hasAnyRecording ? (
                                            <Loader2 className="h-4 w-4 animate-spin" />
                                        ) : isPlaying ? (
                                            <Pause className="h-4 w-4 fill-current" />
                                        ) : (
                                            <Play className="h-4 w-4 fill-current ml-0.5" />
                                        )}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleSeek(currentTime + 10)}
                                        className="h-9 w-9 sm:h-8 sm:w-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted active:scale-95 cursor-pointer"
                                        title="Forward 10s"
                                    >
                                        <RotateCw className="h-4 w-4" />
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Overview Card (matches RunDetailContent non-admin) */}
                    <div className="rounded-xl lg:rounded-lg border border-border bg-card overflow-hidden divide-y divide-border">
                        <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-border">
                            <div className="px-3.5 sm:px-4 py-3 sm:py-3.5 space-y-1">
                                <div className="flex items-center justify-between">
                                    <span className="text-[11px] font-medium text-muted-foreground">From</span>
                                    <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                                        {isTextChatRun ? "Web Chat" : data.call_type === "inbound" ? "Inbound" : "Outbound"}
                                    </span>
                                </div>
                                <p className="text-sm font-semibold tracking-tight text-foreground tabular-nums select-all">
                                    {fromDisplay}
                                </p>
                            </div>
                            <div className="px-3.5 sm:px-4 py-3 sm:py-3.5 space-y-1">
                                <div className="flex items-center justify-between">
                                    <span className="text-[11px] font-medium text-muted-foreground">To</span>
                                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-foreground">
                                        <span className={cn("h-1.5 w-1.5 rounded-full", badge.dotClass)} />
                                        {badge.label}
                                    </span>
                                </div>
                                <p className="text-sm font-semibold tracking-tight text-foreground tabular-nums select-all">
                                    {toDisplay}
                                </p>
                            </div>
                        </div>

                        {/* 5-Column Metrics Row (2x2 + full-width Date on mobile, 5 cols on desktop) */}
                        <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-border bg-muted/20">
                            <div className="px-3.5 sm:px-4 py-2.5 sm:py-3 space-y-0.5 col-span-2 sm:col-span-1">
                                <span className="text-[11px] text-muted-foreground">Date &amp; Time</span>
                                <p className="text-xs font-medium tabular-nums text-foreground truncate pt-0.5">
                                    {data.created_at ? new Date(data.created_at).toLocaleString() : "—"}
                                </p>
                            </div>
                            <div className="px-3.5 sm:px-4 py-2.5 sm:py-3 space-y-0.5">
                                <span className="text-[11px] text-muted-foreground">Duration</span>
                                <p className="text-sm sm:text-base font-semibold tabular-nums text-foreground">
                                    {formatDurationClock(data.duration_seconds)}
                                </p>
                            </div>
                            <div className="px-3.5 sm:px-4 py-2.5 sm:py-3 space-y-0.5 border-l border-border sm:border-l-0">
                                <span className="text-[11px] text-muted-foreground">Caller msgs</span>
                                <p className="text-sm sm:text-base font-semibold tabular-nums text-foreground">{metrics.userTurns}</p>
                            </div>
                            <div className="px-3.5 sm:px-4 py-2.5 sm:py-3 space-y-0.5">
                                <span className="text-[11px] text-muted-foreground">Agent replies</span>
                                <p className="text-sm sm:text-base font-semibold tabular-nums text-foreground">{metrics.botTurns}</p>
                            </div>
                            <div className="px-3.5 sm:px-4 py-2.5 sm:py-3 space-y-0.5 border-l border-border sm:border-l-0">
                                <span className="text-[11px] text-muted-foreground">Actions</span>
                                <p className="text-sm sm:text-base font-semibold tabular-nums text-foreground">{metrics.toolCalls}</p>
                            </div>
                        </div>
                    </div>

                    {/* Call Outcome & Termination Card */}
                    <div className="rounded-xl lg:rounded-lg border border-border bg-card overflow-hidden">
                        <div className={`grid grid-cols-1 ${termBadge ? "sm:grid-cols-2" : ""} divide-y sm:divide-y-0 sm:divide-x divide-border`}>
                            <div className="px-3.5 sm:px-4 py-3 sm:py-3.5 space-y-1.5">
                                <span className="text-[11px] font-medium text-muted-foreground">Call Outcome</span>
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs", badge.className)}>
                                        <span className={cn("h-1.5 w-1.5 rounded-full", badge.dotClass)} />
                                        {badge.label}
                                    </span>
                                    {data.contact_name && (
                                        <span className="text-xs font-medium text-foreground">
                                            · {data.contact_name}
                                        </span>
                                    )}
                                </div>
                            </div>
                            {termBadge && (
                                <div className="px-3.5 sm:px-4 py-3 sm:py-3.5 space-y-1.5">
                                    <span className="text-[11px] font-medium text-muted-foreground">Termination</span>
                                    <div>
                                        <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs", termBadge.className)}>
                                            <span className={cn("h-1.5 w-1.5 rounded-full", termBadge.dotClass)} />
                                            {termBadge.label}
                                        </span>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Editorial Call Summary */}
                    {data.outcome_summary && (
                        <div className="space-y-2 px-0.5">
                            <h2 className="text-xs font-semibold text-muted-foreground">Summary</h2>
                            <div className="border-l-2 border-border pl-3.5 sm:pl-4">
                                <p className="text-sm text-foreground/90 leading-relaxed">
                                    {data.outcome_summary}
                                </p>
                            </div>
                        </div>
                    )}

                    {/* Captured Details Card */}
                    {extractedEntries.length > 0 && (
                        <div className="rounded-xl lg:rounded-lg border border-border bg-card overflow-hidden">
                            <div className="flex items-center justify-between px-3.5 sm:px-4 py-2.5 sm:py-3 border-b border-border">
                                <h2 className="text-sm font-medium text-foreground">Captured Details</h2>
                                <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                                    {extractedEntries.length} {extractedEntries.length === 1 ? "field" : "fields"}
                                </span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-px bg-border">
                                {extractedEntries.map(([k, v]) => {
                                    const displayVal = typeof v === "object" ? JSON.stringify(v) : String(v);
                                    const isMono = /id|ref|phone|number/i.test(k);
                                    return (
                                        <div key={k} className="bg-card px-3.5 sm:px-4 py-2.5 sm:py-3 space-y-1">
                                            <div className="text-[11px] font-medium text-muted-foreground">
                                                {formatKeyLabel(k)}
                                            </div>
                                            <div className={cn("text-xs font-medium text-foreground break-words", isMono && "font-mono tabular-nums")}>
                                                {displayVal}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Lead & Call Context Property Grid */}
                    {leadContextEntries.length > 0 && (
                        <div className="rounded-xl lg:rounded-lg border border-border bg-card overflow-hidden">
                            <div className="flex items-center justify-between px-3.5 sm:px-4 py-2.5 sm:py-3 border-b border-border">
                                <h2 className="text-sm font-medium text-foreground">Lead &amp; Call Context</h2>
                                <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                                    {leadContextEntries.length} {leadContextEntries.length === 1 ? "field" : "fields"}
                                </span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-px bg-border">
                                {leadContextEntries.map(([k, v]) => {
                                    const displayVal = typeof v === "object" ? JSON.stringify(v) : String(v);
                                    const isMono = /id|ref|phone|number/i.test(k);
                                    return (
                                        <div key={`ctx-${k}`} className="bg-card px-3.5 sm:px-4 py-2.5 sm:py-3 space-y-1">
                                            <div className="text-[11px] font-medium text-muted-foreground">
                                                {formatKeyLabel(k)}
                                            </div>
                                            <div className={cn("text-xs font-medium text-foreground break-words", isMono && "font-mono tabular-nums")}>
                                                {displayVal}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>

                {/* Right Column: Transcript (Sticky on desktop; full-screen tab on mobile) */}
                <aside className={cn("lg:col-span-5 lg:sticky lg:top-20", mobileTab !== "transcript" && "hidden lg:block")}>
                    <div className="rounded-xl lg:rounded-lg border border-border bg-card overflow-hidden flex flex-col h-[calc(100dvh-180px)] lg:h-[calc(100vh-110px)]">
                        <div className="px-3.5 sm:px-4 py-2.5 sm:py-3 border-b border-border flex items-center justify-between shrink-0">
                            <div className="flex items-center gap-2">
                                <FileText className="h-4 w-4 text-muted-foreground" />
                                <h2 className="text-sm font-medium text-foreground">Transcript</h2>
                            </div>
                            <span className="text-[11px] text-muted-foreground tabular-nums">
                                {metrics.userTurns + metrics.botTurns} messages
                            </span>
                        </div>
                        <div className="flex-1 min-h-0 flex flex-col">
                            {transcriptContent}
                        </div>
                    </div>
                </aside>
            </main>

            {/* Mobile Sticky Mini Audio Player (always accessible while reading transcript or scrolling) */}
            {hasAnyRecording && (
                <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-border bg-card/95 backdrop-blur-md px-3.5 py-2.5 shadow-[0_-8px_24px_rgba(0,0,0,0.08)]">
                    <div className="flex items-center gap-3">
                        <button
                            type="button"
                            onClick={() => void togglePlayback()}
                            className="h-9 w-9 shrink-0 rounded-full flex items-center justify-center bg-orange-500 hover:bg-orange-600 text-white active:scale-95 cursor-pointer"
                        >
                            {!isAudioReady ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                            ) : isPlaying ? (
                                <Pause className="h-4 w-4 fill-current" />
                            ) : (
                                <Play className="h-4 w-4 fill-current ml-0.5" />
                            )}
                        </button>
                        <div className="flex-1 min-w-0 space-y-1">
                            <div className="flex items-center justify-between text-[11px]">
                                <span className="font-medium text-foreground truncate">
                                    {data.contact_name || toDisplay}
                                </span>
                                <span className="font-mono tabular-nums text-muted-foreground shrink-0">
                                    {formatPlayerTime(currentTime)} / {formatPlayerTime(duration)}
                                </span>
                            </div>
                            <div
                                onClick={(e) => {
                                    if (!duration) return;
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                                    handleSeek(ratio * duration);
                                }}
                                className="h-1.5 w-full rounded-full bg-muted overflow-hidden cursor-pointer"
                            >
                                <div
                                    className="h-full bg-orange-500 rounded-full transition-[width] duration-75"
                                    style={{ width: `${progress * 100}%` }}
                                />
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => {
                                const rates = [1, 1.25, 1.5, 2];
                                const next = rates[(rates.indexOf(playbackRate) + 1) % rates.length];
                                setPlaybackRate(next);
                            }}
                            className="h-8 px-2 rounded-md border border-border bg-background text-[11px] font-mono font-medium shrink-0 cursor-pointer"
                        >
                            {playbackRate}x
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
