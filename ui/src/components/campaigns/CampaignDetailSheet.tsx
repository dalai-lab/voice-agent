"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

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
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const triggerFadeOutClose = useCallback(() => {
        setVisible(false);
        if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
        closeTimerRef.current = setTimeout(() => {
            onOpenChange(false);
        }, 150);
    }, [onOpenChange]);

    // Push hash (#campaign=<id>) without changing pathname so Next.js never unmounts /campaigns
    useEffect(() => {
        if (open && campaignId) {
            if (closeTimerRef.current) {
                clearTimeout(closeTimerRef.current);
                closeTimerRef.current = null;
            }
            if (typeof window !== "undefined") {
                const targetHash = `#campaign=${campaignId}`;
                if (window.location.hash === targetHash) {
                    pushedHashRef.current = true;
                } else if (!pushedHashRef.current) {
                    window.History.prototype.pushState.call(
                        window.history,
                        { talkarCampaignOverlay: true },
                        "",
                        `${window.location.pathname}${window.location.search}${targetHash}`
                    );
                    pushedHashRef.current = true;
                } else {
                    window.History.prototype.replaceState.call(
                        window.history,
                        { talkarCampaignOverlay: true },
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
    }, [open, campaignId]);

    // Browser Back button pops #campaign=<id> -> close overlay smoothly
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

    if (!open || !campaignId) return null;

    const leftOffset = isMobile
        ? "0px"
        : state === "collapsed"
            ? "var(--sidebar-width-icon)"
            : "var(--sidebar-width)";

    return (
        <div
            style={{ left: leftOffset }}
            className={cn(
                "fixed top-0 right-0 bottom-0 z-30 bg-background border-l border-border/60 overflow-y-auto transition-opacity duration-150 ease-out",
                visible ? "opacity-100" : "opacity-0 pointer-events-none"
            )}
        >
            <CampaignDetailContent
                key={campaignId}
                campaignIdProp={campaignId}
                onBack={handleClose}
            />
        </div>
    );
}
