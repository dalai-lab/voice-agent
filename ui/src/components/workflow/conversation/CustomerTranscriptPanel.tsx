"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, Check, Copy, Download, GitBranch, Loader2, MessageSquare, Search, X } from "lucide-react";
import { conversationItemsFromRealtimeFeedbackEvents } from "@/components/workflow/conversation/adapters/fromRealtimeFeedback";
import { resolveMessageAudioRanges, type SpeechSegment } from "@/components/workflow/conversation/audioTranscriptSync";
import { copyTextToClipboard } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import type { WorkflowRunLogs } from "@/components/workflow/conversation";
import { formatToolDisplayName, ToolLogoBadge } from "./toolVisuals";

interface CustomerTranscriptPanelProps {
    logs: WorkflowRunLogs | null;
    agentName?: string;
    currentTime?: number;
    onSeekToTime?: (seconds: number) => void;
    isAudioLoading?: boolean;
    audioSegments?: SpeechSegment[];
    audioDuration?: number;
    onActiveNodeChange?: (node: { id?: string; name?: string } | null) => void;
    onDownloadTranscript?: () => void;
    transitionToolNames?: Set<string>;
    flowTools?: Array<{ name?: string; icon?: string; icon_color?: string; category?: string }>;
    compact?: boolean;
    flush?: boolean;
    isLive?: boolean;
    livePhase?: "Ringing" | "On Call";
    minSeekableTimeSec?: number;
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
    onActiveNodeChange,
    onDownloadTranscript,
    transitionToolNames,
    flowTools,
    compact = false,
    flush = false,
    isLive = false,
    livePhase,
    minSeekableTimeSec,
}: CustomerTranscriptPanelProps) {
    const [searchQuery, setSearchQuery] = useState("");
    const [copied, setCopied] = useState(false);
    const [autoScrollPaused, setAutoScrollPaused] = useState(false);
    const [scrolledNodeSection, setScrolledNodeSection] = useState<string | null>(null);
    const [pendingSeekMessageId, setPendingSeekMessageId] = useState<string | null>(null);
    const scrollContainerRef = useRef<HTMLDivElement | null>(null);
    const messageRefs = useRef<Map<string, HTMLDivElement>>(new Map());

    const { messages, messageNodeMap, toolCallsAfterMsg } = useMemo(() => {
        const events = logs?.realtime_feedback_events ?? [];
        const items = conversationItemsFromRealtimeFeedbackEvents(events);
        const msgList: Array<Extract<(typeof items)[number], { kind: "message" }>> = [];
        const nodeMap = new Map<string, { id?: string; name?: string }>();
        const tcMap = new Map<string, Array<{ id: string; functionName: string; timestamp?: string; status?: string; arguments?: Record<string, unknown>; result?: unknown }>>();
        let currentNode: { id?: string; name?: string } | null = null;
        let lastMsgId = "__start__";

        for (const item of items) {
            if (item.kind === "node-transition") {
                currentNode = { id: item.nodeId, name: item.nodeName };
                continue;
            }
            if (item.kind === "tool-call") {
                const fnName = item.functionName ?? "tool";
                const normalized = fnName.toLowerCase().replace(/[_-]+/g, " ").trim();
                if (transitionToolNames?.has(normalized) || transitionToolNames?.has(fnName.toLowerCase())) {
                    continue;
                }
                const list = tcMap.get(lastMsgId) ?? [];
                list.push({
                    id: item.id,
                    functionName: fnName,
                    timestamp: item.timestamp,
                    status: item.status,
                    arguments: (item as any).arguments,
                    result: item.result,
                });
                tcMap.set(lastMsgId, list);
                continue;
            }
            if (
                item.kind === "message" &&
                Boolean(item.text?.trim()) &&
                (isLive || item.role !== "user" || item.final !== false)
            ) {
                msgList.push(item);
                lastMsgId = item.id;
                if (currentNode) {
                    nodeMap.set(item.id, currentNode);
                }
            }
        }
        return { messages: msgList, messageNodeMap: nodeMap, toolCallsAfterMsg: tcMap };
    }, [logs, transitionToolNames, isLive]);

    const messageRanges = useMemo(() => {
        const firstEventTs = logs?.realtime_feedback_events?.[0]?.timestamp;
        return resolveMessageAudioRanges(
            messages,
            audioSegments ?? [],
            audioDuration || 0,
            firstEventTs
        );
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

    const activeNode = activeMessageId ? (messageNodeMap.get(activeMessageId) ?? null) : null;

    useEffect(() => {
        onActiveNodeChange?.(activeNode);
    }, [activeNode?.id, activeNode?.name, onActiveNodeChange]);

    useEffect(() => {
        if (!isAudioLoading && pendingSeekMessageId) {
            const range = messageRanges.get(pendingSeekMessageId);
            if (range) {
                onSeekToTime?.(range.start);
            }
            setPendingSeekMessageId(null);
        }
    }, [isAudioLoading, pendingSeekMessageId, messageRanges, onSeekToTime]);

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

    // Auto-scroll to bottom as new live transcript turns / words stream in
    const lastLiveText = messages[messages.length - 1]?.text ?? "";
    useEffect(() => {
        if (!isLive || autoScrollPaused) return;
        const container = scrollContainerRef.current;
        if (!container) return;
        container.scrollTo({
            top: container.scrollHeight,
            behavior: "smooth",
        });
    }, [isLive, messages.length, lastLiveText, autoScrollPaused]);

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
        <div
            className={
                compact || flush
                    ? "flex h-full min-h-0 flex-col overflow-hidden bg-transparent"
                    : "flex h-full min-h-0 flex-col rounded-2xl border border-border/80 bg-card shadow-2xs overflow-hidden"
            }
        >
            {/* Header */}
            {compact ? (
                messages.length > 0 && (
                    <div className="px-3 py-2 flex items-center gap-1.5 shrink-0 border-b border-border/50">
                        <div className="relative flex-1">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/60" />
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Search transcript..."
                                className="h-7 w-full rounded-lg border border-border/50 bg-muted/40 pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground/75 focus:border-border focus:bg-background focus:outline-none transition-colors"
                            />
                            {searchQuery && (
                                <button
                                    type="button"
                                    onClick={() => setSearchQuery("")}
                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                                    aria-label="Clear search"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            )}
                        </div>
                        {onDownloadTranscript && (
                            <button
                                type="button"
                                onClick={onDownloadTranscript}
                                title="Download transcript"
                                aria-label="Download transcript"
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer"
                            >
                                <Download className="h-3.5 w-3.5" />
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={handleCopy}
                            title={copied ? "Copied" : "Copy transcript"}
                            aria-label="Copy transcript"
                            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer"
                        >
                            {copied ? (
                                <Check className="h-3.5 w-3.5 text-emerald-500" />
                            ) : (
                                <Copy className="h-3.5 w-3.5" />
                            )}
                        </button>
                    </div>
                )
            ) : (
                <div className="border-b border-border/70 px-4 py-3 space-y-2.5 shrink-0 bg-card">
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                            <h2 className="text-xs font-semibold text-foreground shrink-0">Transcript</h2>
                            <span className="rounded-full bg-muted/70 px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground tabular-nums shrink-0">
                                {messages.length}
                            </span>
                            {activeNode?.name && (
                                <span
                                    className="inline-flex items-center gap-1 rounded-full bg-orange-500/10 px-2 py-0.5 text-[10px] font-medium text-orange-600 dark:text-orange-400 truncate"
                                    title={`Current stage: ${activeNode.name}`}
                                >
                                    <span className="h-1.5 w-1.5 rounded-full bg-orange-500 shrink-0" />
                                    <span className="truncate">{activeNode.name}</span>
                                </span>
                            )}
                            {isAudioLoading && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-orange-500/10 px-2 py-0.5 text-[10px] font-medium text-orange-500 shrink-0">
                                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                    Loading...
                                </span>
                            )}
                        </div>
                        {messages.length > 0 && (
                            <div className="flex items-center gap-1 shrink-0">
                                {onDownloadTranscript && (
                                    <button
                                        type="button"
                                        onClick={onDownloadTranscript}
                                        title="Download transcript"
                                        aria-label="Download transcript"
                                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer"
                                    >
                                        <Download className="h-3.5 w-3.5" />
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={handleCopy}
                                    title={copied ? "Copied" : "Copy transcript"}
                                    aria-label="Copy transcript"
                                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer"
                                >
                                    {copied ? (
                                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                                    ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                    )}
                                </button>
                            </div>
                        )}
                    </div>

                    {messages.length > 0 && (
                        <div className="relative">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/60" />
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Search messages..."
                                className="h-8 w-full rounded-lg border border-border/50 bg-muted/40 pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground/75 focus:border-border focus:bg-background focus:outline-none transition-colors"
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
            )}

            {scrolledNodeSection && (
                <div className={cn(
                    "shrink-0 bg-card border-b border-orange-500/30 border-l-4 border-l-orange-500 flex items-center justify-between gap-2 text-xs",
                    compact ? "px-3 py-1.5" : "px-4 py-2"
                )}>
                    <div className="flex items-center gap-2 min-w-0">
                        <GitBranch className="h-3.5 w-3.5 text-orange-500 shrink-0" />
                        <span className="font-semibold text-orange-600 dark:text-orange-400 truncate">
                            {scrolledNodeSection}
                        </span>
                    </div>
                    {autoScrollPaused && activeMessageId && (
                        <button
                            type="button"
                            onClick={() => {
                                setAutoScrollPaused(false);
                                const el = messageRefs.current.get(activeMessageId);
                                if (el) scrollMessageIntoCenter(el);
                            }}
                            className="inline-flex items-center gap-1 rounded-full bg-orange-500 px-2.5 py-0.5 text-[10px] font-medium text-white shadow-sm hover:bg-orange-600 transition-colors cursor-pointer shrink-0"
                        >
                            <ArrowDown className="h-2.5 w-2.5" />
                            Resume sync
                        </button>
                    )}
                </div>
            )}

            {/* Minimal SaaS Chat Canvas */}
            <div
                ref={scrollContainerRef}
                onScroll={(e) => {
                    const container = e.currentTarget;
                    const top = container.getBoundingClientRect().top;
                    const headers = container.querySelectorAll('[data-node-section]');
                    let current: string | null = null;
                    headers.forEach((el) => {
                        if (el.getBoundingClientRect().top < top) {
                            current = el.getAttribute('data-node-section');
                        }
                    });
                    if (current !== scrolledNodeSection) {
                        setScrolledNodeSection(current);
                    }
                    if (isLive) {
                        const distFromBottom =
                            container.scrollHeight - container.scrollTop - container.clientHeight;
                        if (distFromBottom < 48) {
                            if (autoScrollPaused) setAutoScrollPaused(false);
                        } else {
                            if (!autoScrollPaused) setAutoScrollPaused(true);
                        }
                    }
                }}
                onWheel={() => {
                    if (activeMessageId || isLive) setAutoScrollPaused(true);
                }}
                onTouchMove={() => {
                    if (activeMessageId) setAutoScrollPaused(true);
                }}
                className={cn(
                    "relative flex-1 overflow-y-auto bg-muted/30 dark:bg-zinc-950/40",
                    compact ? "px-3.5 py-3 space-y-2" : "px-4 py-4 space-y-2.5"
                )}
            >
                {!scrolledNodeSection && autoScrollPaused && activeMessageId && (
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
                        <MessageSquare className={cn("h-5 w-5", isLive ? "text-orange-500 animate-pulse" : "text-muted-foreground/40")} />
                        <p className="text-xs font-medium text-foreground">
                            {messages.length === 0
                                ? isLive
                                    ? livePhase === "Ringing"
                                        ? "Waiting for caller to answer..."
                                        : "Listening for live speech..."
                                    : "No transcript available"
                                : "No matching messages"}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                            {messages.length === 0
                                ? isLive
                                    ? "Live conversation turns will stream here in real time."
                                    : "Conversation turns will appear here once recorded."
                                : "Try a different search term."}
                        </p>
                    </div>
                ) : (
                    filteredMessages.map((msg, idx) => {
                        const isAgent = msg.role === "assistant";
                        const prevRole = idx > 0 ? filteredMessages[idx - 1].role : null;
                        const showSpeaker = prevRole !== msg.role;
                        const timeLabel = formatMessageTime(msg.timestamp);
                        const msgRange = messageRanges.get(msg.id);
                        const offsetSeconds = msgRange?.start ?? null;
                        const endSeconds = msgRange?.end ?? offsetSeconds;
                        const isActive = activeMessageId === msg.id;
                        const isBeforeLiveDvr = Boolean(
                            minSeekableTimeSec !== undefined &&
                            endSeconds !== null &&
                            endSeconds < minSeekableTimeSec
                        );
                        const isClickable = Boolean(
                            onSeekToTime &&
                            offsetSeconds !== null &&
                            endSeconds !== null &&
                            (minSeekableTimeSec === undefined || endSeconds >= minSeekableTimeSec)
                        );
                        const msgNode = messageNodeMap.get(msg.id);
                        const prevNode = idx > 0 ? messageNodeMap.get(filteredMessages[idx - 1].id) : undefined;
                        const showNodeBadge =
                            msgNode?.name &&
                            (idx === 0 || prevNode?.id !== msgNode.id || prevNode?.name !== msgNode.name);

                        return (
                            <React.Fragment key={msg.id}>
                                {showNodeBadge && (
                                    <div
                                        data-node-section={msgNode.name}
                                        className="flex justify-center py-2"
                                    >
                                        <span
                                            className={cn(
                                                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-medium shadow-2xs transition-colors",
                                                activeNode?.name && activeNode.name === msgNode.name
                                                    ? "border-orange-500/40 bg-orange-500/12 text-orange-600 dark:text-orange-400"
                                                    : "border-border/80 bg-card text-foreground/75"
                                            )}
                                        >
                                            {activeNode?.name && activeNode.name === msgNode.name && (
                                                <span className="h-1.5 w-1.5 rounded-full bg-orange-500 animate-pulse" />
                                            )}
                                            {msgNode.name}
                                        </span>
                                    </div>
                                )}
                                <div
                                    ref={(el) => {
                                        if (el) {
                                            messageRefs.current.set(msg.id, el);
                                        } else {
                                            messageRefs.current.delete(msg.id);
                                        }
                                    }}
                                    className={`flex flex-col ${isAgent ? "items-start" : "items-end"} ${showSpeaker && idx > 0 ? "pt-1.5" : ""
                                        }`}
                                >
                                    {showSpeaker && (
                                        <div className="mb-1 px-1 flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                                            <span className="font-medium text-foreground/75">
                                                {isAgent ? "Agent" : "Caller"}
                                            </span>
                                            {timeLabel && (
                                                <span className="tabular-nums opacity-70">{timeLabel}</span>
                                            )}
                                        </div>
                                    )}
                                    <div
                                        onClick={() => {
                                            if (isClickable && offsetSeconds !== null) {
                                                setAutoScrollPaused(false);
                                                const seekTarget =
                                                    minSeekableTimeSec !== undefined
                                                        ? Math.max(minSeekableTimeSec, offsetSeconds)
                                                        : offsetSeconds;
                                                if (isAudioLoading) {
                                                    setPendingSeekMessageId(msg.id);
                                                } else {
                                                    onSeekToTime?.(seekTarget);
                                                }
                                            }
                                        }}
                                        title={
                                            isClickable
                                                ? "Click to play from here"
                                                : isBeforeLiveDvr
                                                    ? "Spoken before Listen Live started"
                                                    : undefined
                                        }
                                        className={cn(
                                            "max-w-[85%] rounded-2xl px-3.5 py-2 text-[13px] leading-relaxed transition-all",
                                            isClickable && "cursor-pointer hover:ring-1 hover:ring-orange-500/40",
                                            isActive
                                                ? "ring-2 ring-orange-500/80 bg-orange-500/18 text-foreground shadow-sm"
                                                : isAgent
                                                    ? "rounded-tl-sm bg-card border border-border/80 text-foreground shadow-2xs"
                                                    : "rounded-tr-sm bg-orange-500/15 border border-orange-500/30 dark:bg-orange-500/20 dark:border-orange-500/35 text-foreground shadow-2xs"
                                        )}
                                    >
                                        <p className="break-words">{renderHighlightedText(msg.text, isAgent)}</p>
                                        {((!showSpeaker && timeLabel) || (pendingSeekMessageId === msg.id && isAudioLoading)) && (
                                            <div className="mt-1 flex items-center justify-end gap-2 text-[10px] tabular-nums text-muted-foreground/75">
                                                {pendingSeekMessageId === msg.id && isAudioLoading && (
                                                    <span className="inline-flex items-center gap-1 text-orange-500 font-medium">
                                                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                                        Loading audio...
                                                    </span>
                                                )}
                                                {!showSpeaker && timeLabel && <span>{timeLabel}</span>}
                                            </div>
                                        )}
                                    </div>
                                </div>
                                {(toolCallsAfterMsg.get(msg.id) ?? []).map((tc) => {
                                    const tcTime = formatMessageTime(tc.timestamp);
                                    const normFn = tc.functionName.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
                                    const matchedTool =
                                        flowTools?.find((t) => {
                                            const tNorm = (t.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
                                            return tNorm === normFn || t.name === tc.functionName;
                                        }) ??
                                        flowTools?.find((t) => {
                                            const tNorm = (t.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
                                            return tNorm.length >= 3 && (normFn.includes(tNorm) || tNorm.includes(normFn));
                                        });
                                    return (
                                        <div key={tc.id} className="flex justify-start py-0.5 max-w-full">
                                            <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-border/60 bg-muted/40 px-2.5 py-1 text-[11px] text-muted-foreground">
                                                <ToolLogoBadge
                                                    name={tc.functionName}
                                                    icon={matchedTool?.icon}
                                                    iconColor={matchedTool?.icon_color}
                                                    category={matchedTool?.category}
                                                    size="sm"
                                                />
                                                <span className="font-medium text-foreground/90 truncate min-w-0">
                                                    {formatToolDisplayName(tc.functionName)}
                                                </span>
                                                <span className={cn(
                                                    "h-1.5 w-1.5 rounded-full shrink-0",
                                                    tc.status === "running" ? "bg-amber-500 animate-pulse" : "bg-emerald-500"
                                                )} />
                                                {tcTime && (
                                                    <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/70">
                                                        {tcTime}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </React.Fragment>
                        );
                    })
                )}
            </div>
        </div>
    );
}
