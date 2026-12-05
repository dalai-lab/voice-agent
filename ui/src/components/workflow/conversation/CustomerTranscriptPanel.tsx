"use client";

import React, { useMemo, useState } from "react";
import { Check, Copy, MessageSquare, Search, X } from "lucide-react";
import { conversationItemsFromRealtimeFeedbackEvents } from "@/components/workflow/conversation/adapters/fromRealtimeFeedback";
import { copyTextToClipboard } from "@/lib/clipboard";
import type { WorkflowRunLogs } from "@/components/workflow/conversation";

interface CustomerTranscriptPanelProps {
    logs: WorkflowRunLogs | null;
    agentName?: string;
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

export function CustomerTranscriptPanel({ logs, agentName }: CustomerTranscriptPanelProps) {
    const [searchQuery, setSearchQuery] = useState("");
    const [copied, setCopied] = useState(false);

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
            <div className="flex-1 overflow-y-auto bg-background px-4 py-4 space-y-3">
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

                        return (
                            <div
                                key={msg.id}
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
                                    className={`max-w-[84%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed ${
                                        isAgent
                                            ? "rounded-tl-xs bg-muted/70 text-foreground"
                                            : "rounded-tr-xs bg-blue-500/10 border border-blue-500/20 text-foreground"
                                    }`}
                                >
                                    <p className="break-words">{renderHighlightedText(msg.text, isAgent)}</p>
                                    {timeLabel && (
                                        <div className="mt-1 text-right text-[10px] tabular-nums text-muted-foreground">
                                            {timeLabel}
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
