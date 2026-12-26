"use client";

import { ChevronDown, ChevronUp, PhoneCall, Radio, Volume2, VolumeX } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

interface LiveCallStatusBannerProps {
    phaseLabel: "Ringing" | "On Call" | "Ending";
    createdAt?: string | null;
    variant?: "compact" | "card";
    collapsed?: boolean;
    onToggleCollapse?: () => void;
    // Opt-in Listen Live audio DVR controls
    listening?: boolean;
    isAudioConnected?: boolean;
    dvrStartSec?: number;
    liveEdgeSec?: number;
    callCurrentTimeSec?: number;
    isAtLiveEdge?: boolean;
    onStartListening?: () => void;
    onStopListening?: () => void;
    onSeekToTime?: (sec: number) => void;
    onJumpToLive?: () => void;
}

function formatElapsed(seconds: number): string {
    const safe = Math.max(0, Math.floor(seconds));
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function LiveCallStatusBanner({
    phaseLabel,
    createdAt,
    variant = "card",
    collapsed: controlledCollapsed,
    onToggleCollapse,
    listening = false,
    isAudioConnected = false,
    dvrStartSec = 0,
    liveEdgeSec = 0,
    callCurrentTimeSec = 0,
    isAtLiveEdge = true,
    onStartListening,
    onStopListening,
    onSeekToTime,
    onJumpToLive,
}: LiveCallStatusBannerProps) {
    const [internalCollapsed, setInternalCollapsed] = useState(false);
    const isControlled = controlledCollapsed !== undefined;
    const collapsed = isControlled ? controlledCollapsed : internalCollapsed;
    const handleToggle = () => {
        if (onToggleCollapse) {
            onToggleCollapse();
        } else {
            setInternalCollapsed((prev) => !prev);
        }
    };

    const [elapsedSec, setElapsedSec] = useState<number>(() => {
        if (!createdAt) return 0;
        const startMs = new Date(createdAt).getTime();
        return Number.isFinite(startMs) ? Math.max(0, Math.floor((Date.now() - startMs) / 1000)) : 0;
    });

    useEffect(() => {
        const compute = () => {
            if (!createdAt) return 0;
            const startMs = new Date(createdAt).getTime();
            return Number.isFinite(startMs) ? Math.max(0, Math.floor((Date.now() - startMs) / 1000)) : 0;
        };
        setElapsedSec(compute());
        const id = window.setInterval(() => {
            setElapsedSec(compute());
        }, 1000);
        return () => window.clearInterval(id);
    }, [createdAt]);

    const scrubberRef = useRef<HTMLDivElement | null>(null);
    const dvrSpan = Math.max(0, liveEdgeSec - dvrStartSec);
    const dvrProgress =
        dvrSpan > 0
            ? Math.max(0, Math.min(1, (callCurrentTimeSec - dvrStartSec) / dvrSpan))
            : isAtLiveEdge
              ? 1
              : 0;

    const handleScrub = (e: React.MouseEvent<HTMLDivElement>) => {
        if (!scrubberRef.current || !onSeekToTime || dvrSpan <= 0) return;
        const rect = scrubberRef.current.getBoundingClientRect();
        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        onSeekToTime(dvrStartSec + pct * dvrSpan);
    };

    const isOnCall = phaseLabel === "On Call";
    const isEnding = phaseLabel === "Ending";
    const statusTitle = isEnding
        ? "Ending Call"
        : isOnCall
          ? "Call in Progress"
          : "Dialing / Ringing";
    const statusSub = isEnding
        ? "Saving recording & generating summary..."
        : isOnCall
          ? "Live conversation active · transcript updates automatically"
          : "Waiting for caller to pick up · live updates enabled";

    const listenButton =
        isOnCall && onStartListening && onStopListening ? (
            listening ? (
                <button
                    type="button"
                    onClick={onStopListening}
                    className="h-6 px-2 rounded-md flex items-center gap-1 text-[11px] font-medium bg-zinc-900 dark:bg-zinc-800 hover:bg-zinc-800 dark:hover:bg-zinc-700 text-white shadow-xs transition-colors cursor-pointer shrink-0"
                    title="Stop listening live"
                >
                    <VolumeX className="w-3 h-3 text-orange-400" />
                    <span>{isAudioConnected ? "Listening" : "Connecting"}</span>
                </button>
            ) : (
                <button
                    type="button"
                    onClick={() => void onStartListening()}
                    className="h-6 px-2 rounded-md flex items-center gap-1 text-[11px] font-medium bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 text-white dark:text-white shadow-xs transition-colors cursor-pointer shrink-0"
                    title="Listen to live call audio"
                >
                    <Volume2 className="w-3 h-3" />
                    <span>Listen Live</span>
                </button>
            )
        ) : null;

    if (collapsed) {
        return (
            <div
                className={cn(
                    "flex items-center justify-between gap-2 bg-orange-500/[0.06]",
                    variant === "compact"
                        ? "shrink-0 px-3.5 py-1.5 border-b border-border"
                        : "rounded-lg border border-orange-500/25 px-3.5 py-2"
                )}
            >
                <div className="flex items-center gap-2 min-w-0">
                    <span
                        className={cn(
                            "h-2 w-2 rounded-full shrink-0 animate-pulse",
                            isOnCall ? "bg-orange-500" : "bg-amber-500"
                        )}
                    />
                    <span className="text-xs font-medium text-foreground truncate">{statusTitle}</span>
                    <span className="text-[11px] font-sans tabular-nums text-orange-600 dark:text-orange-400 font-medium shrink-0">
                        {formatElapsed(elapsedSec)}
                    </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    {listenButton}
                    {!isControlled && (
                        <button
                            type="button"
                            onClick={handleToggle}
                            className="h-6 px-2 rounded-md flex items-center gap-1 text-[11px] font-medium bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 text-white dark:text-white shadow-xs transition-colors cursor-pointer shrink-0"
                        >
                            <span>Expand</span>
                            <ChevronDown className="w-3.5 h-3.5" />
                        </button>
                    )}
                </div>
            </div>
        );
    }

    if (variant === "card") {
        return (
            <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-sm font-medium text-foreground">Audio Recording</span>
                        <span
                            className={cn(
                                "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums",
                                isOnCall
                                    ? "bg-orange-500/15 text-orange-600 dark:text-orange-400"
                                    : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                            )}
                        >
                            <span
                                className={cn(
                                    "h-1.5 w-1.5 rounded-full animate-pulse",
                                    isOnCall ? "bg-orange-500" : "bg-amber-500"
                                )}
                            />
                            {phaseLabel} · {formatElapsed(elapsedSec)}
                        </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        {listenButton}
                    </div>
                </div>

                {listening ? (
                    <div className="space-y-2.5">
                        <div
                            ref={scrubberRef}
                            onClick={handleScrub}
                            className={cn(
                                "group relative h-8 flex items-center select-none rounded-lg bg-muted/30 px-3",
                                dvrSpan > 0 ? "cursor-pointer hover:bg-muted/45" : "opacity-60"
                            )}
                            title="Drag or click to seek live audio"
                        >
                            <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden">
                                <div
                                    className="h-full bg-orange-500 rounded-full transition-[width] duration-75"
                                    style={{ width: `${dvrProgress * 100}%` }}
                                />
                            </div>
                            {dvrSpan > 0 && (
                                <div
                                    className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-3 w-3 rounded-full bg-orange-500 ring-2 ring-background shadow-xs"
                                    style={{ left: `calc(${dvrProgress * 100}% )` }}
                                />
                            )}
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <div className="text-xs font-sans tabular-nums text-muted-foreground">
                                <span className="text-foreground font-medium">{formatElapsed(callCurrentTimeSec)}</span>
                                <span className="mx-1 text-border">/</span>
                                <span>{formatElapsed(liveEdgeSec)}</span>
                            </div>
                            <button
                                type="button"
                                onClick={onJumpToLive}
                                className={cn(
                                    "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer",
                                    isAtLiveEdge
                                        ? "bg-orange-500/15 text-orange-600 dark:text-orange-400"
                                        : "bg-orange-500 dark:bg-orange-500 text-white dark:text-white hover:bg-orange-600 dark:hover:bg-orange-600"
                                )}
                                title={isAtLiveEdge ? "At live edge" : "Jump back to live edge"}
                            >
                                <span className="h-1.5 w-1.5 rounded-full bg-current animate-pulse" />
                                <span>LIVE {formatElapsed(liveEdgeSec)}</span>
                            </button>
                        </div>
                    </div>
                ) : (
                    <div className="flex items-center justify-between gap-3 py-1 text-xs text-muted-foreground">
                        <span>{statusSub}</span>
                        <span className="tabular-nums shrink-0">{formatElapsed(elapsedSec)}</span>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div
            className={cn(
                "bg-gradient-to-r from-orange-500/[0.08] via-orange-500/[0.04] to-transparent space-y-2 shrink-0 px-3.5 py-2.5 border-b border-border"
            )}
        >
            <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                    <div
                        className={cn(
                            "relative flex items-center justify-center rounded-full shrink-0",
                            variant === "compact" ? "h-8 w-8" : "h-9 w-9",
                            isOnCall
                                ? "bg-orange-500/15 text-orange-600 dark:text-orange-400"
                                : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                        )}
                    >
                        <span
                            className={cn(
                                "absolute inset-0 rounded-full animate-ping opacity-25",
                                isOnCall ? "bg-orange-500" : "bg-amber-500"
                            )}
                        />
                        {isOnCall ? (
                            <Radio className="w-4 h-4 relative z-10" />
                        ) : (
                            <PhoneCall className="w-4 h-4 relative z-10" />
                        )}
                    </div>

                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-foreground truncate">
                                {statusTitle}
                            </span>
                            <span
                                className={cn(
                                    "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums",
                                    isOnCall
                                        ? "bg-orange-500/15 text-orange-600 dark:text-orange-400"
                                        : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                                )}
                            >
                                <span
                                    className={cn(
                                        "h-1.5 w-1.5 rounded-full animate-pulse",
                                        isOnCall ? "bg-orange-500" : "bg-amber-500"
                                    )}
                                />
                                {formatElapsed(elapsedSec)}
                            </span>
                        </div>
                        <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                            {statusSub}
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                    {listenButton}
                    {!isControlled && (
                        <button
                            type="button"
                            onClick={handleToggle}
                            className="h-6 px-2 rounded-md flex items-center gap-1 text-[11px] font-medium bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 text-white dark:text-white shadow-xs transition-colors cursor-pointer shrink-0"
                        >
                            <span>Mini</span>
                            <ChevronUp className="w-3.5 h-3.5" />
                        </button>
                    )}
                </div>
            </div>

            {listening && (
                <div className="flex items-center gap-2 pt-0.5">
                    <span className="text-[10px] font-sans tabular-nums text-foreground font-medium shrink-0">
                        {formatElapsed(callCurrentTimeSec)}
                    </span>
                    <div
                        ref={scrubberRef}
                        onClick={handleScrub}
                        className={cn(
                            "group relative flex-1 h-4 flex items-center select-none",
                            dvrSpan > 0 ? "cursor-pointer" : "opacity-60"
                        )}
                        title="Drag or click to seek live audio"
                    >
                        <div className="w-full h-1.5 rounded-full bg-muted/70 overflow-hidden">
                            <div
                                className="h-full bg-orange-500 rounded-full transition-[width] duration-75"
                                style={{ width: `${dvrProgress * 100}%` }}
                            />
                        </div>
                        {dvrSpan > 0 && (
                            <div
                                className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-2.5 w-2.5 rounded-full bg-orange-500 ring-2 ring-background"
                                style={{ left: `${dvrProgress * 100}%` }}
                            />
                        )}
                    </div>
                    <button
                        type="button"
                        onClick={onJumpToLive}
                        className={cn(
                            "shrink-0 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer",
                            isAtLiveEdge
                                ? "bg-orange-500/15 text-orange-600 dark:text-orange-400"
                                : "bg-orange-500 dark:bg-orange-500 text-white dark:text-white hover:bg-orange-600 dark:hover:bg-orange-600"
                        )}
                        title={isAtLiveEdge ? "At live edge" : "Jump back to live edge"}
                    >
                        <span className="h-1.5 w-1.5 rounded-full bg-current animate-pulse" />
                        <span>LIVE {formatElapsed(liveEdgeSec)}</span>
                    </button>
                </div>
            )}
        </div>
    );
}
