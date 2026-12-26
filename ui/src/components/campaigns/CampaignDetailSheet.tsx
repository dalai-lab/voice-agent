"use client";

import React, { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { CampaignDetailContent } from "@/app/campaigns/[campaignId]/CampaignDetailContent";
import { useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

interface CampaignDetailSheetProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    campaignId: number | null;
}

export function CampaignDetailSheet({
    open,
    onOpenChange,
    campaignId,
}: CampaignDetailSheetProps) {
    const { state, isMobile } = useSidebar();
    const [visible, setVisible] = useState(false);
    const pushedHashRef = useRef(false);
    const closingRef = useRef(false);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

    // Apple-style horizontal slide-in on open & push hash (#campaign=<id>) without unmounting /campaigns
    useEffect(() => {
        if (open && campaignId) {
            closingRef.current = false;
            if (closeTimerRef.current) {
                clearTimeout(closeTimerRef.current);
                closeTimerRef.current = null;
            }
            if (typeof window !== "undefined") {
                const targetHash = `#campaign=${campaignId}`;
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
    }, [open, campaignId]);

    // Browser Back button pops #campaign=<id> -> fade out smoothly
    useEffect(() => {
        if (!open) return;
        const onPopState = () => {
            if (!window.location.hash.startsWith("#campaign=")) {
                pushedHashRef.current = false;
                triggerFadeOutClose();
            }
        };
        window.addEventListener("popstate", onPopState);
        return () => window.removeEventListener("popstate", onPopState);
    }, [open, triggerFadeOutClose]);

    const handleClose = useCallback(() => {
        if (typeof window !== "undefined" && pushedHashRef.current && window.location.hash.startsWith("#campaign=")) {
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
            // Only close on Escape if no inner RunDetailSheet / CampaignEditSheet is open
            if (
                e.key === "Escape" &&
                !window.location.hash.startsWith("#run=") &&
                !window.location.hash.startsWith("#edit-campaign=")
            ) {
                handleClose();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [open, handleClose]);

    if (!open || !campaignId || typeof document === "undefined") return null;

    const leftOffset = isMobile
        ? "0px"
        : state === "collapsed"
            ? "2.75rem"
            : "14.25rem";

    return createPortal(
        <div
            style={{ left: leftOffset }}
            className={cn(
                "fixed top-0 right-0 bottom-0 z-30 bg-background border-l border-border/70 overflow-y-auto transition-opacity duration-150 ease-out",
                visible ? "opacity-100" : "opacity-0 pointer-events-none"
            )}
        >
            <Suspense fallback={<div className="p-6" />}>
                <CampaignDetailContent
                    key={campaignId}
                    campaignIdProp={campaignId}
                    onBack={handleClose}
                />
            </Suspense>
        </div>,
        document.body
    );
}
