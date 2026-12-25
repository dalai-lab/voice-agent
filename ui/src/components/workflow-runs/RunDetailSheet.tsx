"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { RunDetailContent } from "@/app/workflow/[workflowId]/run/[runId]/RunDetailContent";
import { WorkflowRunResponseSchema } from "@/client/types.gen";
import { Button } from "@/components/ui/button";
import { useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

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
    const pushedHashRef = useRef(false);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const currentIndex = useMemo(() => {
        if (!run || runs.length === 0) return -1;
        return runs.findIndex((r) => r.id === run.id);
    }, [run, runs]);

    const prevRun = currentIndex > 0 ? runs[currentIndex - 1] : null;
    const nextRun = currentIndex >= 0 && currentIndex < runs.length - 1 ? runs[currentIndex + 1] : null;

    const triggerFadeOutClose = useCallback(() => {
        setVisible(false);
        if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
        closeTimerRef.current = setTimeout(() => {
            onOpenChange(false);
        }, 150);
    }, [onOpenChange]);

    // Fade in on open & push hash history (#run=<id>) without changing pathname
    useEffect(() => {
        if (open && run) {
            if (closeTimerRef.current) {
                clearTimeout(closeTimerRef.current);
                closeTimerRef.current = null;
            }
            if (typeof window !== "undefined") {
                const targetHash = `#run=${run.id}`;
                if (!pushedHashRef.current) {
                    window.History.prototype.pushState.call(
                        window.history,
                        { talkarRunOverlay: true },
                        "",
                        `${window.location.pathname}${window.location.search}${targetHash}`
                    );
                    pushedHashRef.current = true;
                } else if (window.location.hash !== targetHash) {
                    window.History.prototype.replaceState.call(
                        window.history,
                        { talkarRunOverlay: true },
                        "",
                        `${window.location.pathname}${window.location.search}${targetHash}`
                    );
                }
            }
            const raf = requestAnimationFrame(() => setVisible(true));
            return () => cancelAnimationFrame(raf);
        } else {
            setVisible(false);
            pushedHashRef.current = false;
        }
    }, [open, run]);

    // Browser Back button pops #run=<id> -> close overlay smoothly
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
        };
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

    if (!open || !run) return null;

    const leftOffset = isMobile
        ? "0px"
        : state === "collapsed"
            ? "var(--sidebar-width-icon)"
            : "var(--sidebar-width)";

    const pager =
        runs.length > 1 && onSelectRun ? (
            <div className="inline-flex items-center rounded-lg border border-border bg-background p-0.5">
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
                <span className="px-2 text-[11px] tabular-nums text-muted-foreground">
                    {currentIndex + 1} / {runs.length}
                </span>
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
            </div>
        ) : null;

    return (
        <div
            style={{ left: leftOffset }}
            className={cn(
                "fixed top-0 right-0 bottom-0 z-40 bg-background border-l border-border/60 overflow-hidden transition-opacity duration-150 ease-out",
                visible ? "opacity-100" : "opacity-0 pointer-events-none"
            )}
        >
            <RunDetailContent
                key={`${run.workflow_id}-${run.id}`}
                workflowIdProp={run.workflow_id}
                runIdProp={run.id}
                embedded
                onBack={handleClose}
                headerSlot={pager}
            />
        </div>
    );
}
