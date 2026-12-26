"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { client } from "@/client/client.gen";
import type { RealtimeFeedbackEvent } from "@/components/workflow/conversation/types";
import { useAuth } from "@/lib/auth";

interface UseLiveCallStreamOptions {
    workflowId?: number | string | null;
    runId?: number | string | null;
    enabled: boolean;
    onCallEnded?: () => void;
}

export function useLiveCallStream({
    workflowId,
    runId,
    enabled,
    onCallEnded,
}: UseLiveCallStreamOptions) {
    const { getAccessToken } = useAuth();
    const [finalEvents, setFinalEvents] = useState<RealtimeFeedbackEvent[]>([]);
    const [interimUserEvent, setInterimUserEvent] = useState<RealtimeFeedbackEvent | null>(null);
    const [interimBotEvent, setInterimBotEvent] = useState<RealtimeFeedbackEvent | null>(null);
    const [isCallEnding, setIsCallEnding] = useState(false);

    const onCallEndedRef = useRef(onCallEnded);
    onCallEndedRef.current = onCallEnded;

    useEffect(() => {
        setFinalEvents([]);
        setInterimUserEvent(null);
        setInterimBotEvent(null);
        setIsCallEnding(false);

        if (!enabled || !workflowId || !runId) return;

        const controller = new AbortController();
        let active = true;

        (async () => {
            try {
                const token = await getAccessToken();
                if (!active) return;
                const baseUrl = (client.getConfig().baseUrl || "").replace(/\/$/, "");
                const url = `${baseUrl}/api/v1/workflow/${workflowId}/runs/${runId}/live-stream`;
                const res = await fetch(url, {
                    method: "GET",
                    headers: token ? { Authorization: `Bearer ${token}` } : {},
                    signal: controller.signal,
                });
                if (!res.ok || !res.body) return;

                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buffer = "";
                let seenSeq = 0;

                const handlePayload = (rawJson: string, eventName: string) => {
                    let parsed: any;
                    try {
                        parsed = JSON.parse(rawJson);
                    } catch {
                        return;
                    }

                    const seq = typeof parsed?.seq === "number" ? parsed.seq : 0;
                    if (seq > 0 && seq <= seenSeq) return;
                    if (seq > 0) seenSeq = seq;

                    if (eventName === "call_ending" || parsed?.type === "rtf-call-ending") {
                        setIsCallEnding(true);
                        setInterimUserEvent(null);
                        setInterimBotEvent(null);
                        return;
                    }

                    if (eventName === "call_ended" || parsed?.type === "rtf-call-ended") {
                        setIsCallEnding(true);
                        setInterimUserEvent(null);
                        setInterimBotEvent(null);
                        onCallEndedRef.current?.();
                        controller.abort();
                        return;
                    }

                    if (parsed?.type === "rtf-backlog" && Array.isArray(parsed.events)) {
                        setFinalEvents(parsed.events as RealtimeFeedbackEvent[]);
                        return;
                    }

                    const ev = parsed as RealtimeFeedbackEvent;
                    if (ev.type === "rtf-user-transcription") {
                        if ((ev.payload as any)?.final === false) {
                            setInterimUserEvent(ev);
                            return;
                        }
                        setInterimUserEvent(null);
                        setFinalEvents((prev) => [...prev, ev]);
                        return;
                    }

                    if (ev.type === "rtf-bot-text") {
                        if ((ev.payload as any)?.streaming === true) {
                            setInterimBotEvent((prev) => {
                                const chunk = String((ev.payload as any)?.text || "");
                                if (!prev) return ev;
                                const prevText = String((prev.payload as any)?.text || "");
                                return {
                                    ...ev,
                                    payload: {
                                        ...(ev.payload as any),
                                        text: `${prevText} ${chunk}`.trim(),
                                    },
                                };
                            });
                            return;
                        }
                        setInterimBotEvent(null);
                        setFinalEvents((prev) => [...prev, ev]);
                        return;
                    }

                    setFinalEvents((prev) => [...prev, ev]);
                };

                while (active) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });

                    let sepIdx: number;
                    while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
                        const frame = buffer.slice(0, sepIdx);
                        buffer = buffer.slice(sepIdx + 2);
                        if (!frame.trim() || frame.startsWith(":")) continue;

                        let eventName = "message";
                        const dataLines: string[] = [];
                        for (const line of frame.split("\n")) {
                            if (line.startsWith("event:")) {
                                eventName = line.slice(6).trim();
                            } else if (line.startsWith("data:")) {
                                dataLines.push(line.slice(5).trimStart());
                            }
                        }
                        if (dataLines.length > 0) {
                            handlePayload(dataLines.join("\n"), eventName);
                        }
                    }
                }
            } catch {
                // Ignore abort / transient stream errors
            }
        })();

        return () => {
            active = false;
            controller.abort();
        };
    }, [enabled, workflowId, runId, getAccessToken]);

    const liveEvents = useMemo(() => {
        const out = [...finalEvents];
        if (interimUserEvent) out.push(interimUserEvent);
        if (interimBotEvent) out.push(interimBotEvent);
        return out;
    }, [finalEvents, interimUserEvent, interimBotEvent]);

    return { liveEvents, isCallEnding };
}
