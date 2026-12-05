"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, Check, Copy, Loader2, MessageSquare, Search, X } from "lucide-react";
import { conversationItemsFromRealtimeFeedbackEvents } from "@/components/workflow/conversation/adapters/fromRealtimeFeedback";
import { alignMessagesToAudioSegments, type SpeechSegment } from "@/components/workflow/conversation/audioTranscriptSync";
import { copyTextToClipboard } from "@/lib/clipboard";
import type { WorkflowRunLogs } from "@/components/workflow/conversation";

interface CustomerTranscriptPanelProps {
    logs: WorkflowRunLogs | null;
    agentName?: string;
    currentTime?: number;
    onSeekToTime?: (seconds: number) => void;
    isAudioLoading?: boolean;
    audioSegments?: SpeechSegment[];
    audioDuration?: number;
}

function formatMessageTime(ts?: string) {
    if (!ts) return "";
    try {
        const d = new Date(ts);
        if (Number.isNaN(d.getTime())) return "";
        return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch {
        return "";
    }
}

export function CustomerTranscriptPanel({
    logs,
    agentName,
    currentTime,
    onSeekToTime,
    isAudioLoading,
    audioSegments,
    audioDuration,
}: CustomerTranscriptPanelProps) {
    const [searchQuery, setSearchQuery] = useState("");
    const [copied, setCopied] = useState(false);
    const [autoScrollPaused, setAutoScrollPaused] = useState(false);
    const [pendingSeek, setPendingSeek] = useState<{ id: string; seconds: number } | null>(null);
    const scrollContainerRef = useRef<HTMLDivElement | null>(null);
    const messageRefs = useRef<Map<string, HTMLDivElement>>(new Map());

    const messages = useMemo(() => {
        const events = logs?.realtime_feedback_events ?? [];
        const items = conversationItemsFromRealtimeFeedbackEvents(events);
        return items.filter(
            (item): item is Extract<typeof item, { kind: "message" }> =>
                item.kind === "message" &&
                Boolean(item.text?.trim()) &&
                (item.role !== "user" || item.final !== false)
        );
    }, [logs]);

    const messageRanges = useMemo(() => {
        if (audioSegments && audioSegments.length > 0) {
            return alignMessagesToAudioSegments(messages, audioSegments, audioDuration || 0);
        }
        // Fallback to timestamp-based offsets if split-track audio segments aren't available
        const map = new Map<string, { start: number; end: number }>();
        const firstEventTs = logs?.realtime_feedback_events?.[0]?.timestamp || messages[0]?.timestamp;
        const callStartMs = firstEventTs ? new Date(firstEventTs).getTime() : NaN;
        if (Number.isNaN(callStartMs)) return map;

        let prevStart = 0;
        for (let i = 0; i < messages.length; i++) {
            const m = messages[i];
            if (!m.timestamp) continue;
            const ms = new Date(m.timestamp).getTime();
            if (Number.isNaN(ms)) continue;
            let start = Math.max(0, (ms - callStartMs) / 1000);
            if (m.role === "user") {
                start = Math.max(prevStart > 0 ? prevStart + 0.2 : 0, start - 2.0);
            }
            const nextMsg = messages[i + 1];
            const nextMs = nextMsg?.timestamp ? new Date(nextMsg.timestamp).getTime() : NaN;
            const end = !Number.isNaN(nextMs) ? Math.max(start, (nextMs - callStartMs) / 1000) : start + 5;
            map.set(m.id, { start, end });
            prevStart = start;
        }
        return map;
    }, [messages, logs, audioSegments, audioDuration]);

    const activeMessageId = useMemo(() => {
        if (currentTime === undefined || currentTime <= 0) return null;
        let activeId: string | null = null;
        for (const m of messages) {
            const range = messageRanges.get(m.id);
            if (range && range.start <= currentTime + 0.15) {
                activeId = m.id;
            }
        }
        return activeId;
    }, [currentTime, messages, messageRanges]);

    useEffect(() => {
        if (!isAudioLoading && pendingSeek) {
            onSeekToTime?.(pendingSeek.seconds);
            setPendingSeek(null);
        }
    }, [isAudioLoading, pendingSeek, onSeekToTime]);

    const scrollMessageIntoCenter = (el: HTMLDivElement) => {
        const container = scrollContainerRef.current;
        if (!container) {
            el.scrollIntoView({ behavior: "smooth", block: "center" });
            return;
        }
        const containerRect = container.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const currentScrollTop = container.scrollTop;
        const targetTop =
            currentScrollTop +
            (elRect.top - containerRect.top) -
            (containerRect.height / 2 - elRect.height / 2);
        container.scrollTo({
            top: Math.max(0, targetTop),
            behavior: "smooth",
        });
    };

    useEffect(() => {
        if (!activeMessageId || autoScrollPaused) return;
        const el = messageRefs.current.get(activeMessageId);
        if (el) {
            scrollMessageIntoCenter(el);
        }
    }, [activeMessageId, autoScrollPaused]);

    const filteredMessages = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return messages;
        return messages.filter((m) => m.text.toLowerCase().includes(q));
    }, [messages, searchQuery]);

    const handleCopy = async () => {
        if (messages.length === 0) return;
        const formatted = messages
            .map((m) => `${m.role === "assistant" ? (agentName || "Agent") : "Caller"}: ${m.text}`)
            .join("\n");
        try {
            await copyTextToClipboard(formatted);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            // ignore clipboard errors
        }
    };

    const renderHighlightedText = (text: string, isAgent: boolean) => {
        const q = searchQuery.trim();
        if (!q) return text;
        const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const parts = text.split(new RegExp(`(${escaped})`, "gi"));
        return parts.map((part, idx) =>
            part.toLowerCase() === q.toLowerCase() ? (
                <mark
                    key={idx}
                    className="rounded bg-amber-500/25 px-0.5 text-foreground"
                >
                    {part}
                </mark>
            ) : (
                <React.Fragment key={idx}>{part}</React.Fragment>
            )
        );
    };

    return (
        <div className="flex h-full min-h-0 flex-col rounded-lg border border-border bg-card overflow-hidden">
            {/* Header */}
            <div className="border-b border-border px-4 py-3 space-y-2.5 shrink-0 bg-card">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <h2 className="text-xs font-semibold text-foreground">Call Transcript</h2>
                        <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                            {messages.length}
                        </span>
                        {isAudioLoading && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-orange-500/10 px-2 py-0.5 text-[10px] font-medium text-orange-500">
                                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                Loading audio...
                            </span>
                        )}
                    </div>
                    {messages.length > 0 && (
                        <button
                            type="button"
                            onClick={handleCopy}
                            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                        >
                            {copied ? (
                                <>
                                    <Check className="h-3 w-3 text-emerald-500" />
                                    <span>Copied</span>
                                </>
                            ) : (
                                <>
                                    <Copy className="h-3 w-3" />
                                    <span>Copy</span>
                                </>
                            )}
                        </button>
                    )}
                </div>

                {messages.length > 0 && (
                    <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/70" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search messages..."
                            className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => setSearchQuery("")}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                                aria-label="Clear search"
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        )}
                    </div>
                )}
            </div>

            {/* Minimal SaaS Chat Canvas */}
            <div
                ref={scrollContainerRef}
                onWheel={() => {
                    if (activeMessageId) setAutoScrollPaused(true);
                }}
                onTouchMove={() => {
                    if (activeMessageId) setAutoScrollPaused(true);
                }}
                className="relative flex-1 overflow-y-auto bg-background px-4 py-4 space-y-3"
            >
                {autoScrollPaused && activeMessageId && (
                    <div className="sticky top-0 z-10 flex justify-center pb-1">
                        <button
                            type="button"
                            onClick={() => {
                                setAutoScrollPaused(false);
                                const el = messageRefs.current.get(activeMessageId);
                                if (el) scrollMessageIntoCenter(el);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-full bg-orange-500 px-3 py-1 text-[11px] font-medium text-white shadow-sm hover:bg-orange-600 transition-colors cursor-pointer"
                        >
                            <ArrowDown className="h-3 w-3" />
                            Resume sync
                        </button>
                    </div>
                )}
                {filteredMessages.length === 0 ? (
                    <div className="flex h-full min-h-[220px] flex-col items-center justify-center px-6 text-center space-y-1.5">
                        <MessageSquare className="h-5 w-5 text-muted-foreground/40" />
                        <p className="text-xs font-medium text-foreground">
                            {messages.length === 0 ? "No transcript available" : "No matching messages"}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                            {messages.length === 0
                                ? "Conversation turns will appear here once recorded."
                                : "Try a different search term."}
                        </p>
                    </div>
                ) : (
                    filteredMessages.map((msg, idx) => {
                        const isAgent = msg.role === "assistant";
                        const prevRole = idx > 0 ? filteredMessages[idx - 1].role : null;
                        const showSpeaker = prevRole !== msg.role;
                        const timeLabel = formatMessageTime(msg.timestamp);
                        const offsetSeconds = messageRanges.get(msg.id)?.start ?? null;
                        const isActive = activeMessageId === msg.id;
                        const isClickable = Boolean(onSeekToTime && offsetSeconds !== null);

                        return (
                            <div
                                key={msg.id}
                                ref={(el) => {
                                    if (el) {
                                        messageRefs.current.set(msg.id, el);
                                    } else {
                                        messageRefs.current.delete(msg.id);
                                    }
                                }}
                                className={`flex flex-col ${isAgent ? "items-start" : "items-end"} ${
                                    showSpeaker && idx > 0 ? "pt-1.5" : ""
                                }`}
                            >
                                {showSpeaker && (
                                    <span className="mb-1 px-1 text-[11px] font-medium text-muted-foreground">
                                        {isAgent ? "Agent" : "Caller"}
                                    </span>
                                )}
                                <div
                                    onClick={() => {
                                        if (isClickable && offsetSeconds !== null) {
                                            setAutoScrollPaused(false);
                                            if (isAudioLoading) {
                                                setPendingSeek({ id: msg.id, seconds: offsetSeconds });
                                            } else {
                                                onSeekToTime?.(offsetSeconds);
                                            }
                                        }
                                    }}
                                    title={isClickable ? "Click to play from here" : undefined}
                                    className={`max-w-[84%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed transition-all ${
                                        isClickable ? "cursor-pointer hover:ring-1 hover:ring-orange-500/40" : ""
                                    } ${
                                        isActive
                                            ? "ring-2 ring-orange-500/80 bg-orange-500/15 text-foreground shadow-sm"
                                            : isAgent
                                                ? "rounded-tl-xs bg-muted/70 text-foreground"
                                                : "rounded-tr-xs bg-orange-500/10 border border-orange-500/20 text-foreground"
                                    }`}
                                >
                                    <p className="break-words">{renderHighlightedText(msg.text, isAgent)}</p>
                                    {(timeLabel || (pendingSeek?.id === msg.id && isAudioLoading)) && (
                                        <div className="mt-1 flex items-center justify-end gap-2 text-[10px] tabular-nums text-muted-foreground">
                                            {pendingSeek?.id === msg.id && isAudioLoading && (
                                                <span className="inline-flex items-center gap-1 text-orange-500 font-medium">
                                                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                                    Loading audio...
                                                </span>
                                            )}
                                            {timeLabel && <span>{timeLabel}</span>}
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })
                )}
            </div>
        </div>
    );
}
