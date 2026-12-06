"use client";

import {
    ArrowRight,
    Check,
    Copy,
    FileText,
    Loader2,
    Pause,
    Play,
    Sparkles,
} from "lucide-react";
import { useRouter } from "next/navigation";
import React, { useEffect, useRef, useState } from "react";
import { getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet } from "@/client/sdk.gen";
import { WorkflowRunResponseSchema } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import { copyTextToClipboard } from "@/lib/clipboard";
import { getSignedUrl } from "@/lib/files";
import { UniversalPciCell } from "./UniversalPciCell";

interface PciRowDrawerProps {
    run: WorkflowRunResponseSchema;
    schema?: Array<{ name: string; type?: string; description?: string }> | null;
}

export function PciRowDrawer({ run, schema }: PciRowDrawerProps) {
    const router = useRouter();
    const [copiedSummary, setCopiedSummary] = useState(false);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [signedRecordingUrl, setSignedRecordingUrl] = useState<string | null>(null);
    const [resolvedRecordingUrl, setResolvedRecordingUrl] = useState<string | null | undefined>(run.recording_url);
    const [resolvedExtractedData, setResolvedExtractedData] = useState<Record<string, unknown> | null | undefined>(
        run.extracted_data as Record<string, unknown> | null | undefined
    );
    const [isFetchingDetails, setIsFetchingDetails] = useState(false);
    const [isAudioLoading, setIsAudioLoading] = useState(Boolean(run.recording_url));

    useEffect(() => {
        if (run.extracted_data || !run.id || !run.workflow_id) return;
        let cancelled = false;
        setIsFetchingDetails(true);
        getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet({
            path: { workflow_id: run.workflow_id, run_id: run.id },
        })
            .then((res) => {
                if (cancelled || !res.data) return;
                const d = res.data as any;
                if (d.recording_url) setResolvedRecordingUrl(d.recording_url);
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
    }, [run.id, run.workflow_id, run.extracted_data]);

    useEffect(() => {
        let cancelled = false;
        if (resolvedRecordingUrl) {
            setIsAudioLoading(true);
            getSignedUrl(resolvedRecordingUrl)
                .then((url) => {
                    if (!cancelled && url) setSignedRecordingUrl(url);
                })
                .catch(() => {
                    if (!cancelled) setIsAudioLoading(false);
                });
        }
        return () => {
            cancelled = true;
            if (audioRef.current) {
                audioRef.current.pause();
            }
        };
    }, [resolvedRecordingUrl]);

    const toggleAudio = (e: React.MouseEvent) => {
        e.stopPropagation();
        const audio = audioRef.current;
        if (!audio) return;
        if (isPlaying) {
            audio.pause();
            setIsPlaying(false);
        } else {
            audio.play().catch(() => {});
            setIsPlaying(true);
        }
    };

    const formatAudioTime = (secs: number) => {
        if (!Number.isFinite(secs) || secs < 0) return "0:00";
        const m = Math.floor(secs / 60);
        const s = Math.floor(secs % 60);
        return `${m}:${s.toString().padStart(2, "0")}`;
    };

    if (isFetchingDetails) {
        return (
            <div className="p-4 bg-muted/20 border-b border-border/50 text-xs text-muted-foreground flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-500" />
                <span>Loading Post-Call Intelligence...</span>
            </div>
        );
    }

    const extracted = resolvedExtractedData;
    if (!extracted || Object.keys(extracted).length === 0) {
        return (
            <div className="p-4 bg-muted/20 border-b border-border/50 text-xs text-muted-foreground flex items-center justify-between">
                <span>No Post-Call Intelligence extracted for this call yet.</span>
                <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs gap-1.5"
                    onClick={() => router.push(`/workflow/${run.workflow_id}/run/${run.id}`)}
                >
                    View Call Dossier <ArrowRight className="h-3 w-3" />
                </Button>
            </div>
        );
    }

    // Detect summary field
    const summaryKey = Object.keys(extracted).find(
        (k) =>
            k.toLowerCase().includes("summary") ||
            k.toLowerCase().includes("overview") ||
            k.toLowerCase().includes("notes")
    );
    const summaryText = summaryKey && typeof extracted[summaryKey] === "string" ? String(extracted[summaryKey]) : null;

    // Remaining business variables
    const otherEntries = Object.entries(extracted).filter(
        ([key, val]) => {
            if (key === summaryKey) return false;
            const cleanKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
            if (cleanKey.includes("node") || cleanKey.includes("visited")) return false;
            if (cleanKey === "extractedvariables" || cleanKey === "extracteddata") return false;
            if (val && typeof val === "object" && !Array.isArray(val)) {
                const childKeys = Object.keys(val);
                if (childKeys.length > 0 && childKeys.some(ck => ck in extracted)) {
                    return false;
                }
            }
            return true;
        }
    );

    const handleCopySummary = async (e: React.MouseEvent) => {
        e.stopPropagation();
        if (!summaryText) return;
        try {
            await copyTextToClipboard(summaryText);
            setCopiedSummary(true);
            setTimeout(() => setCopiedSummary(false), 2000);
        } catch {
            // fail silent
        }
    };

    return (
        <div className="bg-muted/10 border-b border-border/60 p-4 md:p-5 space-y-4 text-left transition-all animate-in fade-in-50 duration-200">
            {/* Header & Quick Action */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/50 pb-3">
                <div className="flex items-center gap-2.5">
                    <span className="flex items-center justify-center h-6 w-6 rounded-md bg-orange-500/10 text-orange-500 border border-orange-500/20">
                        <Sparkles className="h-3.5 w-3.5" />
                    </span>
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-foreground">
                        Call Intelligence
                    </h4>
                    <span className="text-[11px] font-mono text-muted-foreground">
                        #{run.id}
                    </span>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    {resolvedRecordingUrl && (
                        <div
                            className="inline-flex items-center gap-2.5 px-2.5 py-1 rounded-lg bg-background border border-border/70 shadow-2xs"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <audio
                                ref={audioRef}
                                src={signedRecordingUrl || undefined}
                                preload="metadata"
                                onLoadedMetadata={(e) => {
                                    setDuration(e.currentTarget.duration || 0);
                                    setIsAudioLoading(false);
                                }}
                                onCanPlay={() => setIsAudioLoading(false)}
                                onError={() => setIsAudioLoading(false)}
                                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime || 0)}
                                onEnded={() => {
                                    setIsPlaying(false);
                                    setCurrentTime(0);
                                }}
                            />
                            <button
                                type="button"
                                onClick={toggleAudio}
                                disabled={isAudioLoading || !signedRecordingUrl}
                                className="h-6 w-6 rounded-full bg-orange-500 hover:bg-orange-600 disabled:opacity-70 text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
                                title={isAudioLoading ? "Loading recording..." : isPlaying ? "Pause recording" : "Play recording"}
                            >
                                {isAudioLoading ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                ) : isPlaying ? (
                                    <Pause className="h-3 w-3 fill-current" />
                                ) : (
                                    <Play className="h-3 w-3 fill-current ml-0.5" />
                                )}
                            </button>
                            <input
                                type="range"
                                min={0}
                                max={duration || 0}
                                step={0.1}
                                value={currentTime}
                                disabled={isAudioLoading || !signedRecordingUrl}
                                onChange={(e) => {
                                    const next = parseFloat(e.target.value);
                                    setCurrentTime(next);
                                    if (audioRef.current) {
                                        audioRef.current.currentTime = next;
                                    }
                                }}
                                className="w-24 sm:w-32 h-1 accent-orange-500 cursor-pointer disabled:opacity-50"
                            />
                            <span className="text-[11px] font-mono tabular-nums text-muted-foreground shrink-0">
                                {isAudioLoading ? "Loading..." : `${formatAudioTime(currentTime)} / ${formatAudioTime(duration)}`}
                            </span>
                        </div>
                    )}
                    <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs font-medium gap-1.5 rounded-lg border-border/70 hover:border-orange-500/50 hover:text-orange-500 transition-colors"
                        onClick={() => router.push(`/workflow/${run.workflow_id}/run/${run.id}`)}
                    >
                        <span>Full Call Dossier</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                </div>
            </div>

            {/* Main Content Layout */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* Executive Call Summary (Col 7) */}
                {summaryText && (
                    <div className="lg:col-span-7 rounded-xl border border-border/60 bg-card/80 p-4 space-y-2.5 shadow-2xs">
                        <div className="flex items-center justify-between">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                                <FileText className="h-3 w-3 text-orange-500" />
                                Call Summary
                            </span>
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={handleCopySummary}
                                className="h-6 px-2 text-[10px] font-medium gap-1 text-muted-foreground hover:text-foreground"
                            >
                                {copiedSummary ? (
                                    <>
                                        <Check className="h-3 w-3 text-emerald-500" />
                                        <span>Copied</span>
                                    </>
                                ) : (
                                    <>
                                        <Copy className="h-2.5 w-2.5" />
                                        <span>Copy</span>
                                    </>
                                )}
                            </Button>
                        </div>
                        <p className="text-[13px] text-foreground/90 leading-relaxed font-normal">
                            {summaryText}
                        </p>
                    </div>
                )}

                {/* Structured Key-Value Grid (Col 5) */}
                <div className={`${summaryText ? "lg:col-span-5" : "lg:col-span-12"} rounded-xl border border-border/60 bg-card/80 p-4 shadow-2xs space-y-2.5`}>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                        Extracted Business Data
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-1">
                        {otherEntries.map(([key, val]) => {
                            const fieldDef = schema?.find((s) => s.name === key);
                            return (
                                <div key={key} className="p-2 rounded-lg border border-border/40 bg-muted/20 space-y-1">
                                    <span className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground block truncate">
                                        {key.replace(/_/g, " ")}
                                    </span>
                                    <div>
                                        <UniversalPciCell fieldKey={key} value={val} fieldType={fieldDef?.type} />
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>
        </div>
    );
}

