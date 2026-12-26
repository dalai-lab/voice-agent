"use client";

import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { RunDetailContent } from "@/app/workflow/[workflowId]/run/[runId]/RunDetailContent";
import { WorkflowRunResponseSchema } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import { useSidebar } from "@/components/ui/sidebar";
import { getActiveCallBadge, getDispositionBadge } from "@/lib/dispositionLabels";
import { cn } from "@/lib/utils";

const MINI_PAGE_SIZE = 8;

function getMiniRunContact(run: WorkflowRunResponseSchema): string {
    const isOutbound = run.call_type === "outbound";
    const ctx = run.initial_context as Record<string, unknown> | undefined;
    const gathered = run.gathered_context as Record<string, unknown> | undefined;
    const raw = run as Record<string, unknown>;
    const candidate = isOutbound
        ? (raw.called_number ?? ctx?.called_number ?? ctx?.to_number ?? gathered?.customer_phone_number ?? gathered?.called_number ?? raw.phone_number)
        : (raw.caller_number ?? ctx?.caller_number ?? ctx?.from_number ?? gathered?.customer_phone_number ?? gathered?.caller_number ?? raw.phone_number);
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    if (run.mode === "webrtc") return "Web Call";
    return `Call #${run.id}`;
}

function getMiniRunDuration(run: WorkflowRunResponseSchema): string {
    const raw = run as Record<string, unknown>;
    const secs =
        typeof run.cost_info?.call_duration_seconds === "number"
            ? run.cost_info.call_duration_seconds
            : typeof raw.call_duration_seconds === "number"
                ? raw.call_duration_seconds
                : typeof raw.duration === "number"
                    ? raw.duration
                    : null;
    if (secs === null || Number.isNaN(secs)) return "—";
    if (secs <= 0) return "00:00";
    const total = Math.round(secs);
    const mins = Math.floor(total / 60);
    const rem = total % 60;
    return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function getMiniRunOutcome(run: WorkflowRunResponseSchema): { label: string; dotClass: string } {
    const raw = run as Record<string, unknown>;
    if (!run.is_completed) {
        return getActiveCallBadge({
            mode: run.mode,
            gathered_context: run.gathered_context as Record<string, unknown> | null | undefined,
            logs: run.logs as Record<string, unknown> | null | undefined,
        });
    }
    const badge = getDispositionBadge(
        (raw.call_outcome as string | undefined) || (raw.disposition as string | undefined)
    );
    return { label: badge.label, dotClass: badge.dotClass };
}

interface RunDetailSheetProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    run: WorkflowRunResponseSchema | null;
    runs?: WorkflowRunResponseSchema[];
    onSelectRun?: (run: WorkflowRunResponseSchema) => void;
    schema?: Array<{ name: string; type?: string; description?: string }> | null;
}

export function RunDetailSheet({
    open,
    onOpenChange,
    run,
    runs = [],
    onSelectRun,
}: RunDetailSheetProps) {
    const { state, isMobile } = useSidebar();
    const [visible, setVisible] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [miniPage, setMiniPage] = useState(0);
    const pushedHashRef = useRef(false);
    const closingRef = useRef(false);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const menuHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const currentIndex = useMemo(() => {
        if (!run || runs.length === 0) return -1;
        return runs.findIndex((r) => r.id === run.id);
    }, [run, runs]);

    const prevRun = currentIndex > 0 ? runs[currentIndex - 1] : null;
    const nextRun = currentIndex >= 0 && currentIndex < runs.length - 1 ? runs[currentIndex + 1] : null;

    const triggerFadeOutClose = useCallback(() => {
        if (closingRef.current) return;
        closingRef.current = true;
        setVisible(false);
        if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
        closeTimerRef.current = setTimeout(() => {
            closingRef.current = false;
            onOpenChange(false);
        }, 150);
    }, [onOpenChange]);

    // Apple-style horizontal slide-in on open & push hash history (#run=<id>) without changing pathname
    useEffect(() => {
        if (open && run) {
            closingRef.current = false;
            if (closeTimerRef.current) {
                clearTimeout(closeTimerRef.current);
                closeTimerRef.current = null;
            }
            if (typeof window !== "undefined") {
                const targetHash = `#run=${run.id}`;
                const targetUrl = `${window.location.pathname}${window.location.search}${targetHash}`;
                if (window.location.hash === targetHash) {
                    pushedHashRef.current = true;
                } else if (!pushedHashRef.current) {
                    window.History.prototype.pushState.call(window.history, null, "", targetUrl);
                    pushedHashRef.current = true;
                } else {
                    window.History.prototype.replaceState.call(window.history, null, "", targetUrl);
                }
            }
            const raf = requestAnimationFrame(() => setVisible(true));
            return () => cancelAnimationFrame(raf);
        } else {
            setVisible(false);
            pushedHashRef.current = false;
        }
    }, [open, run]);

    // Browser Back button pops #run=<id> -> fade out smoothly
    useEffect(() => {
        if (!open) return;
        const onPopState = () => {
            if (!window.location.hash.startsWith("#run=")) {
                pushedHashRef.current = false;
                triggerFadeOutClose();
            }
        };
        window.addEventListener("popstate", onPopState);
        return () => window.removeEventListener("popstate", onPopState);
    }, [open, triggerFadeOutClose]);

    const handleClose = useCallback(() => {
        if (typeof window !== "undefined" && pushedHashRef.current && window.location.hash.startsWith("#run=")) {
            pushedHashRef.current = false;
            window.history.back();
            triggerFadeOutClose();
            return;
        }
        triggerFadeOutClose();
    }, [triggerFadeOutClose]);

    useEffect(() => {
        return () => {
            if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
            if (menuHoverTimerRef.current) clearTimeout(menuHoverTimerRef.current);
        };
    }, []);

    const totalMiniPages = Math.max(1, Math.ceil(runs.length / MINI_PAGE_SIZE));
    const safeMiniPage = Math.min(miniPage, totalMiniPages - 1);
    const miniPageRuns = useMemo(() => {
        const start = safeMiniPage * MINI_PAGE_SIZE;
        return runs.slice(start, start + MINI_PAGE_SIZE);
    }, [runs, safeMiniPage]);

    const openMiniMenu = useCallback(() => {
        if (menuHoverTimerRef.current) {
            clearTimeout(menuHoverTimerRef.current);
            menuHoverTimerRef.current = null;
        }
        if (currentIndex >= 0) {
            setMiniPage(Math.floor(currentIndex / MINI_PAGE_SIZE));
        }
        setMenuOpen(true);
    }, [currentIndex]);

    const scheduleCloseMiniMenu = useCallback(() => {
        if (menuHoverTimerRef.current) clearTimeout(menuHoverTimerRef.current);
        menuHoverTimerRef.current = setTimeout(() => {
            setMenuOpen(false);
        }, 160);
    }, []);

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                handleClose();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [open, handleClose]);

    if (!open || !run || typeof document === "undefined") return null;

    const leftOffset = isMobile
        ? "0px"
        : state === "collapsed"
            ? "2.75rem"
            : "14.25rem";

    const pager =
        runs.length > 1 && onSelectRun ? (
            <div
                className="relative inline-flex items-center rounded-lg border border-border bg-background p-0.5"
                onMouseLeave={scheduleCloseMiniMenu}
            >
                <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7 cursor-pointer"
                    disabled={!prevRun}
                    onClick={() => prevRun && onSelectRun(prevRun)}
                    title="Previous call"
                >
                    <ChevronLeft className="h-3.5 w-3.5" />
                </Button>
                <button
                    type="button"
                    onMouseEnter={openMiniMenu}
                    onClick={() => (menuOpen ? setMenuOpen(false) : openMiniMenu())}
                    className={cn(
                        "px-2 py-1 rounded-md text-[11px] tabular-nums transition-colors cursor-pointer",
                        menuOpen
                            ? "bg-muted text-foreground font-medium"
                            : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                    )}
                    title="Hover or click to jump to any call"
                >
                    {currentIndex + 1} / {runs.length}
                </button>
                <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7 cursor-pointer"
                    disabled={!nextRun}
                    onClick={() => nextRun && onSelectRun(nextRun)}
                    title="Next call"
                >
                    <ChevronRight className="h-3.5 w-3.5" />
                </Button>

                {menuOpen && (
                    <div
                        onMouseEnter={openMiniMenu}
                        onMouseLeave={scheduleCloseMiniMenu}
                        className="absolute right-0 top-full mt-1.5 w-80 rounded-xl border border-border bg-popover/95 backdrop-blur-md shadow-xl z-50 overflow-hidden animate-in fade-in-0 zoom-in-95 duration-150"
                    >
                        <div className="px-3 py-2 border-b border-border/70 bg-muted/30 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                                <span className="text-[11px] font-semibold text-foreground">
                                    Call History
                                </span>
                                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                                    {runs.length}
                                </span>
                            </div>
                            {totalMiniPages > 1 && (
                                <div className="inline-flex items-center gap-1">
                                    <button
                                        type="button"
                                        disabled={safeMiniPage === 0}
                                        onClick={() => setMiniPage((p) => Math.max(0, p - 1))}
                                        className="h-6 w-6 inline-flex items-center justify-center rounded-md border border-border/70 bg-background text-foreground hover:bg-muted disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                                        title="Previous page"
                                    >
                                        <ChevronLeft className="h-3 w-3" />
                                    </button>
                                    <span className="px-1.5 text-[10px] tabular-nums text-muted-foreground">
                                        {safeMiniPage + 1} / {totalMiniPages}
                                    </span>
                                    <button
                                        type="button"
                                        disabled={safeMiniPage >= totalMiniPages - 1}
                                        onClick={() => setMiniPage((p) => Math.min(totalMiniPages - 1, p + 1))}
                                        className="h-6 w-6 inline-flex items-center justify-center rounded-md border border-border/70 bg-background text-foreground hover:bg-muted disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                                        title="Next page"
                                    >
                                        <ChevronRight className="h-3 w-3" />
                                    </button>
                                </div>
                            )}
                        </div>

                        <div className="max-h-72 overflow-y-auto divide-y divide-border/50">
                            {miniPageRuns.map((item, idx) => {
                                const globalIdx = safeMiniPage * MINI_PAGE_SIZE + idx;
                                const isActive = item.id === run.id;
                                const contact = getMiniRunContact(item);
                                const duration = getMiniRunDuration(item);
                                const outcome = getMiniRunOutcome(item);
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        onClick={() => {
                                            onSelectRun(item);
                                            setMenuOpen(false);
                                        }}
                                        className={cn(
                                            "w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer",
                                            isActive
                                                ? "bg-orange-500/10 text-foreground"
                                                : "hover:bg-muted/60 text-foreground"
                                        )}
                                    >
                                        <div className="min-w-0 flex items-center gap-2">
                                            <span className="w-5 shrink-0 text-[10px] tabular-nums text-muted-foreground">
                                                {globalIdx + 1}
                                            </span>
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="text-xs font-medium truncate">
                                                        {contact}
                                                    </span>
                                                    <span className="text-[10px] text-muted-foreground tabular-nums shrink-0">
                                                        #{item.id}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-1.5 mt-0.5">
                                                    <span
                                                        className={cn(
                                                            "h-1.5 w-1.5 rounded-full shrink-0",
                                                            outcome.dotClass
                                                        )}
                                                    />
                                                    <span className="text-[10px] text-muted-foreground truncate">
                                                        {outcome.label}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>

                                        <div className="flex items-center gap-1.5 shrink-0">
                                            <span className="text-[11px] tabular-nums text-muted-foreground">
                                                {duration}
                                            </span>
                                            {isActive && (
                                                <Check className="h-3.5 w-3.5 text-orange-500 shrink-0" />
                                            )}
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>
        ) : null;

    return createPortal(
        <div
            style={{ left: leftOffset }}
            className={cn(
                "fixed top-0 right-0 bottom-0 z-40 bg-background border-l border-border/70 overflow-hidden transition-opacity duration-150 ease-out",
                visible ? "opacity-100" : "opacity-0 pointer-events-none"
            )}
        >
            <Suspense fallback={<div className="p-6" />}>
                <RunDetailContent
                    key={`${run.workflow_id}-${run.id}`}
                    workflowIdProp={run.workflow_id}
                    runIdProp={run.id}
                    embedded
                    onBack={handleClose}
                    headerSlot={pager}
                />
            </Suspense>
        </div>,
        document.body
    );
}
