"use client";

import { Check, Clock, Copy, Download, ExternalLink, Link2, Loader2, Share2 } from "lucide-react";
import React, { useState } from "react";
import { toast } from "sonner";

import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover";
import { useAuth } from "@/lib/auth";
import { copyTextToClipboard } from "@/lib/clipboard";
import { downloadFile, getSignedUrl } from "@/lib/files";

interface RecordingShareMenuProps {
    runId: number;
    workflowId: number;
    /** Full mixed recording URL/key (preferred when mode is "both") */
    fullAudioUrl?: string | null;
    userAudioUrl?: string | null;
    botAudioUrl?: string | null;
    playbackMode?: "both" | "user" | "bot";
    contactLabel?: string;
    outcomeLabel?: string;
    compact?: boolean;
}

const EXPIRY_OPTIONS: Array<{ label: string; hours: number | null }> = [
    { label: "1 hour", hours: 1 },
    { label: "24 hours", hours: 24 },
    { label: "7 days", hours: 168 },
    { label: "30 days", hours: 720 },
    { label: "Never", hours: null },
];

export function RecordingShareMenu({
    runId,
    workflowId,
    fullAudioUrl,
    userAudioUrl,
    botAudioUrl,
    playbackMode = "both",
    compact = true,
}: RecordingShareMenuProps) {
    const { getAccessToken } = useAuth();
    const [open, setOpen] = useState(false);
    const [expiryHours, setExpiryHours] = useState<number | null>(168); // default 7 days
    const [creating, setCreating] = useState(false);
    const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
    const [copiedPublic, setCopiedPublic] = useState(false);
    const [copiedInternal, setCopiedInternal] = useState(false);

    const activeRawAudio =
        playbackMode === "user"
            ? (userAudioUrl || fullAudioUrl)
            : playbackMode === "bot"
                ? (botAudioUrl || fullAudioUrl)
                : (fullAudioUrl || botAudioUrl || userAudioUrl);

    const handleCreatePublicLink = async (hoursOverride?: number | null) => {
        const targetHours = hoursOverride !== undefined ? hoursOverride : expiryHours;
        setCreating(true);
        try {
            const accessToken = await getAccessToken();
            const res = await fetch(`/api/v1/workflow/runs/${runId}/share-link`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
                },
                body: JSON.stringify({ expires_in_hours: targetHours }),
            });
            if (!res.ok) {
                throw new Error("Failed to create share link");
            }
            const data = (await res.json()) as { share_path: string };
            const fullUrl = `${window.location.origin}${data.share_path}`;
            setGeneratedUrl(fullUrl);
            await copyTextToClipboard(fullUrl);
            setCopiedPublic(true);
            toast.success("Public share link copied to clipboard");
            setTimeout(() => setCopiedPublic(false), 2000);
        } catch {
            toast.error("Failed to create share link");
        } finally {
            setCreating(false);
        }
    };

    const handleCopyInternalCallLink = async () => {
        const callUrl = `${window.location.origin}/workflow/${workflowId}/run/${runId}`;
        await copyTextToClipboard(callUrl);
        setCopiedInternal(true);
        toast.success("Internal call link copied");
        setTimeout(() => setCopiedInternal(false), 1800);
    };

    const handleDownload = async () => {
        if (!activeRawAudio) return;
        if (/^https?:\/\//i.test(activeRawAudio)) {
            const a = document.createElement("a");
            a.href = activeRawAudio;
            a.download = `call-${runId}.wav`;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            document.body.appendChild(a);
            a.click();
            a.remove();
            return;
        }
        const signed = await getSignedUrl(activeRawAudio, false);
        if (signed) {
            const a = document.createElement("a");
            a.href = signed;
            a.download = `call-${runId}.wav`;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            document.body.appendChild(a);
            a.click();
            a.remove();
            return;
        }
        void downloadFile(activeRawAudio);
    };

    return (
        <Popover modal={false} open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    className={
                        compact
                            ? "inline-flex items-center gap-1 h-6 px-2 rounded-md border border-border/80 bg-background hover:bg-muted/70 text-[11px] font-medium text-foreground/85 hover:text-foreground transition-colors cursor-pointer"
                            : "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border border-border bg-background hover:bg-muted/70 text-xs font-medium text-foreground/85 hover:text-foreground transition-colors cursor-pointer"
                    }
                    title="Share call recording & details"
                >
                    <Share2 className="h-3 w-3 text-orange-500" />
                    <span>Share</span>
                </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-3.5 rounded-xl space-y-3">
                <div className="space-y-0.5">
                    <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-foreground">
                            Share Public Call Link
                        </span>
                        <span className="text-[10px] text-muted-foreground">No login required</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                        Includes waveform recording, transcript, outcome &amp; details.
                    </p>
                </div>

                {/* Optional Auto-Expire Selector */}
                <div className="space-y-1.5">
                    <div className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                        <Clock className="h-3 w-3" />
                        <span>Link expires after</span>
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                        {EXPIRY_OPTIONS.map((opt) => {
                            const active = expiryHours === opt.hours;
                            return (
                                <button
                                    key={opt.label}
                                    type="button"
                                    onClick={() => {
                                        setExpiryHours(opt.hours);
                                        setGeneratedUrl(null);
                                    }}
                                    className={`h-7 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
                                        active
                                            ? "border-orange-500/50 bg-orange-500/10 text-orange-600 dark:text-orange-400"
                                            : "border-border bg-background hover:bg-muted/60 text-muted-foreground hover:text-foreground"
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Create & Copy Share Link Button */}
                <button
                    type="button"
                    disabled={creating}
                    onClick={() => void handleCreatePublicLink()}
                    className="w-full h-8 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
                >
                    {creating ? (
                        <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Creating link...</span>
                        </>
                    ) : copiedPublic ? (
                        <>
                            <Check className="h-3.5 w-3.5" />
                            <span>Copied Public Share Link!</span>
                        </>
                    ) : (
                        <>
                            <Link2 className="h-3.5 w-3.5" />
                            <span>Create &amp; Copy Share Link</span>
                        </>
                    )}
                </button>

                {generatedUrl && (
                    <div className="flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2 py-1.5">
                        <input
                            type="text"
                            readOnly
                            value={generatedUrl}
                            onFocus={(e) => e.currentTarget.select()}
                            className="flex-1 min-w-0 bg-transparent text-[11px] font-mono text-muted-foreground focus:outline-none"
                        />
                        <a
                            href={generatedUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="shrink-0 inline-flex h-6 w-6 items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-foreground"
                            title="Preview public page"
                        >
                            <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                    </div>
                )}

                {/* Secondary Actions */}
                <div className="pt-2 border-t border-border/70 flex items-center justify-between gap-2">
                    <button
                        type="button"
                        onClick={() => void handleCopyInternalCallLink()}
                        className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                    >
                        {copiedInternal ? (
                            <Check className="h-3 w-3 text-emerald-500" />
                        ) : (
                            <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedInternal ? "Copied!" : "Copy internal link"}</span>
                    </button>

                    {activeRawAudio && (
                        <button
                            type="button"
                            onClick={() => void handleDownload()}
                            className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                        >
                            <Download className="h-3 w-3" />
                            <span>Download audio</span>
                        </button>
                    )}
                </div>
            </PopoverContent>
        </Popover>
    );
}
