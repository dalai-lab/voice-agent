"use client";

import {
    AlertTriangle,
    Bot,
    Calendar,
    Check,
    Clock,
    Copy,
    Download,
    FileText,
    Link2,
    Loader2,
    Pause,
    Phone,
    Play,
    RotateCcw,
    RotateCw,
    Sparkles,
} from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { CustomerTranscriptPanel } from "@/components/workflow/conversation/CustomerTranscriptPanel";
import type { WorkflowRunLogs } from "@/components/workflow/conversation";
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
    duration_seconds: number | null;
    disposition: string | null;
    outcome_summary: string | null;
    extracted_details: Record<string, unknown>;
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

function formatPlayerTime(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function formatReadableDuration(seconds: number | null): string {
    if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return "—";
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    if (mins === 0) return `${secs}s`;
    return `${mins}m ${secs}s`;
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
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState<number>(data?.duration_seconds ?? 0);
    const [playbackRate, setPlaybackRate] = useState<number>(1);
    const [copiedLink, setCopiedLink] = useState(false);
    const [isAudioReady, setIsAudioReady] = useState(false);

    const singlePeaks = useMemo(() => buildPeaks(72, data?.run_id ?? 1), [data?.run_id]);
    const userPeaks = useMemo(() => buildPeaks(72, (data?.run_id ?? 1) + 7), [data?.run_id]);
    const botPeaks = useMemo(() => buildPeaks(72, (data?.run_id ?? 1) + 19), [data?.run_id]);

    // Sync playback rate
    useEffect(() => {
        if (singleAudioRef.current) singleAudioRef.current.playbackRate = playbackRate;
        if (userAudioRef.current) userAudioRef.current.playbackRate = playbackRate;
        if (botAudioRef.current) botAudioRef.current.playbackRate = playbackRate;
    }, [playbackRate]);

    // Sync track volumes
    useEffect(() => {
        if (userAudioRef.current) userAudioRef.current.muted = playbackMode === "bot";
        if (botAudioRef.current) botAudioRef.current.muted = playbackMode === "user";
    }, [playbackMode]);

    // Time update polling while playing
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
                <div className="max-w-md w-full rounded-2xl border border-border bg-card p-8 text-center shadow-sm space-y-4">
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
                                    ? "The owner set an expiration time on this call recording link. Ask them to generate a new link."
                                    : "This call recording link is invalid or no longer exists.")}
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    const badge = getDispositionBadge(data.disposition || (data.is_completed ? "completed" : "in-progress"));
    const contactTitle = data.contact_name
        ? `${data.contact_name}${data.phone_number ? ` · ${data.phone_number}` : ""}`
        : data.phone_number || `Call #${data.run_id}`;
    const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
    const extractedEntries = Object.entries(data.extracted_details || {});
    const downloadHref = `/api/v1/public/share/call/${encodeURIComponent(token)}/download?track=${
        hasSplitTracks && playbackMode !== "both" ? playbackMode : "full"
    }`;

    const handleCopyShareUrl = async () => {
        await copyTextToClipboard(window.location.href);
        setCopiedLink(true);
        toast.success("Share link copied");
        setTimeout(() => setCopiedLink(false), 1800);
    };

    return (
        <div className="min-h-screen bg-muted/20 text-foreground flex flex-col">
            {/* Top Bar */}
            <header className="sticky top-0 z-30 border-b border-border bg-card/90 backdrop-blur-md">
                <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-orange-500 text-white font-bold text-xs shadow-xs">
                            T
                        </div>
                        <span className="font-semibold text-sm tracking-tight text-foreground">Talkar</span>
                        <span className="text-border hidden sm:inline">/</span>
                        <span className="text-xs text-muted-foreground truncate hidden sm:inline">
                            Shared Call #{data.run_id}
                        </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        {data.expires_at && (
                            <span className="hidden md:inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2.5 py-1 text-[11px] text-muted-foreground">
                                <Clock className="h-3 w-3" />
                                Expires {new Date(data.expires_at).toLocaleDateString()}
                            </span>
                        )}
                        <button
                            type="button"
                            onClick={() => void handleCopyShareUrl()}
                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-border bg-background hover:bg-muted text-xs font-medium transition-colors cursor-pointer"
                        >
                            {copiedLink ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Link2 className="h-3.5 w-3.5" />}
                            <span>{copiedLink ? "Copied" : "Copy link"}</span>
                        </button>
                        {hasAnyRecording && (
                            <a
                                href={downloadHref}
                                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold transition-colors"
                            >
                                <Download className="h-3.5 w-3.5" />
                                <span className="hidden sm:inline">Download Audio</span>
                                <span className="sm:hidden">Audio</span>
                            </a>
                        )}
                    </div>
                </div>
            </header>

            {/* Main 2-Column Responsive Cockpit */}
            <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                {/* Left / Main Column: Hero + Player + Transcript */}
                <div className="lg:col-span-8 space-y-5 min-w-0">
                    {/* Hero Header Card */}
                    <div className="rounded-2xl border border-border bg-card p-5 shadow-2xs space-y-3">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="space-y-1 min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                    <h1 className="text-lg sm:text-xl font-semibold text-foreground truncate">
                                        {contactTitle}
                                    </h1>
                                    <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs", badge.className)}>
                                        <span className={cn("h-1.5 w-1.5 rounded-full", badge.dotClass)} />
                                        {badge.label}
                                    </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                    {data.workflow_name && (
                                        <span className="inline-flex items-center gap-1.5">
                                            <Bot className="h-3.5 w-3.5" />
                                            {data.workflow_name}
                                        </span>
                                    )}
                                    {data.created_at && (
                                        <span className="inline-flex items-center gap-1.5">
                                            <Calendar className="h-3.5 w-3.5" />
                                            {new Date(data.created_at).toLocaleString()}
                                        </span>
                                    )}
                                    <span className="inline-flex items-center gap-1.5">
                                        <Clock className="h-3.5 w-3.5" />
                                        {formatReadableDuration(data.duration_seconds)}
                                    </span>
                                </div>
                            </div>
                        </div>

                        {data.outcome_summary && (
                            <div className="rounded-xl border border-border/70 bg-muted/30 px-3.5 py-2.5 text-xs sm:text-sm text-foreground/90 leading-relaxed flex items-start gap-2">
                                <Sparkles className="h-4 w-4 text-orange-500 shrink-0 mt-0.5" />
                                <p>{data.outcome_summary}</p>
                            </div>
                        )}
                    </div>

                    {/* Audio Waveform Player */}
                    {hasAnyRecording && (
                        <div className="rounded-2xl border border-border bg-card p-4 sm:p-5 shadow-2xs space-y-3">
                            {hasSplitTracks ? (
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
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                    Call Recording
                                </span>
                                <div className="flex items-center gap-2">
                                    {hasSplitTracks && (
                                        <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
                                            {(["both", "user", "bot"] as TrackMode[]).map((mode) => (
                                                <button
                                                    key={mode}
                                                    type="button"
                                                    onClick={() => setPlaybackMode(mode)}
                                                    className={cn(
                                                        "px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer",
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
                                    "relative w-full overflow-hidden rounded-xl border border-border/80 bg-muted/25 cursor-pointer select-none",
                                    hasSplitTracks ? "h-20" : "h-14"
                                )}
                            >
                                {hasSplitTracks ? (
                                    <>
                                        <div className="absolute inset-x-3 top-2 bottom-1/2 mb-1 flex items-center gap-[2px] opacity-90">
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
                                        <div className="absolute inset-x-3 top-1/2 bottom-2 mt-1 flex items-center gap-[2px] opacity-90">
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
                                    <div className="absolute inset-x-3 inset-y-2 flex items-center gap-[2px]">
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
                                <div className="pointer-events-none absolute inset-x-3 inset-y-1">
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
                                <div className="flex items-center gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => handleSeek(currentTime - 10)}
                                        className="h-8 w-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                                        title="Back 10s"
                                    >
                                        <RotateCcw className="h-4 w-4" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => void togglePlayback()}
                                        className="h-9 w-9 rounded-full flex items-center justify-center bg-orange-500 hover:bg-orange-600 text-white shadow-sm cursor-pointer"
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
                                        className="h-8 w-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                                        title="Forward 10s"
                                    >
                                        <RotateCw className="h-4 w-4" />
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Transcript Card */}
                    <div className="rounded-2xl border border-border bg-card overflow-hidden shadow-2xs">
                        <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <FileText className="h-4 w-4 text-muted-foreground" />
                                <h2 className="text-sm font-semibold text-foreground">Transcript</h2>
                            </div>
                        </div>
                        <div className="h-[460px] flex flex-col">
                            {data.logs?.realtime_feedback_events?.length ? (
                                <CustomerTranscriptPanel
                                    logs={data.logs}
                                    currentTime={currentTime}
                                    compact
                                    onSeekToTime={(t) => handleSeek(t)}
                                />
                            ) : data.transcript_items.length > 0 ? (
                                <div className="p-4 space-y-3 overflow-y-auto flex-1">
                                    {data.transcript_items.map((item, idx) => {
                                        const isUser = item.role === "user";
                                        return (
                                            <div
                                                key={idx}
                                                className={cn(
                                                    "flex flex-col max-w-[82%] space-y-1",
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
                            )}
                        </div>
                    </div>
                </div>

                {/* Right Column: Run Cards & Extracted Details */}
                <aside className="lg:col-span-4 space-y-4">
                    {/* Run Overview Card */}
                    <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs space-y-3">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                            Call Details
                        </h3>
                        <dl className="divide-y divide-border/60 text-xs">
                            <div className="py-2 flex items-center justify-between gap-2">
                                <dt className="text-muted-foreground">Call ID</dt>
                                <dd className="font-mono font-medium text-foreground">#{data.run_id}</dd>
                            </div>
                            <div className="py-2 flex items-center justify-between gap-2">
                                <dt className="text-muted-foreground">Channel</dt>
                                <dd className="font-medium text-foreground capitalize flex items-center gap-1">
                                    <Phone className="h-3 w-3 text-muted-foreground" />
                                    {data.mode || "Telephony"}
                                </dd>
                            </div>
                            <div className="py-2 flex items-center justify-between gap-2">
                                <dt className="text-muted-foreground">Duration</dt>
                                <dd className="font-mono font-medium text-foreground">
                                    {formatReadableDuration(data.duration_seconds)}
                                </dd>
                            </div>
                            {data.workflow_name && (
                                <div className="py-2 flex items-center justify-between gap-2">
                                    <dt className="text-muted-foreground">Agent</dt>
                                    <dd className="font-medium text-foreground text-right truncate max-w-[180px]">
                                        {data.workflow_name}
                                    </dd>
                                </div>
                            )}
                            {data.expires_at && (
                                <div className="py-2 flex items-center justify-between gap-2">
                                    <dt className="text-muted-foreground">Link Expires</dt>
                                    <dd className="font-medium text-amber-600 dark:text-amber-400">
                                        {new Date(data.expires_at).toLocaleString()}
                                    </dd>
                                </div>
                            )}
                        </dl>
                    </div>

                    {/* Extracted Data Card */}
                    {extractedEntries.length > 0 && (
                        <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs space-y-3">
                            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                Extracted Details ({extractedEntries.length})
                            </h3>
                            <dl className="divide-y divide-border/60 text-xs">
                                {extractedEntries.map(([k, v]) => (
                                    <div key={k} className="py-2 space-y-0.5">
                                        <dt className="text-[11px] text-muted-foreground">
                                            {formatKeyLabel(k)}
                                        </dt>
                                        <dd className="font-medium text-foreground break-words">
                                            {typeof v === "object" ? JSON.stringify(v) : String(v)}
                                        </dd>
                                    </div>
                                ))}
                            </dl>
                        </div>
                    )}
                </aside>
            </main>
        </div>
    );
}
