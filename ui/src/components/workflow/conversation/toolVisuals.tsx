"use client";

import React from "react";
import { Wrench } from "lucide-react";
import { renderToolIcon } from "@/app/tools/config";

export function formatToolDisplayName(rawName?: string | null): string {
    if (!rawName) return "External Tool";
    return rawName
        .replace(/[_-]+/g, " ")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .trim()
        .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function ToolLogoBadge({
    name,
    icon,
    category,
    size = "sm",
}: {
    name?: string | null;
    icon?: string | null;
    category?: string | null;
    size?: "xs" | "sm";
}) {
    const dim = size === "xs" ? "h-4 w-4 rounded" : "h-8 w-8 rounded-lg";
    const iconDim = size === "xs" ? "h-2.5 w-2.5" : "h-4 w-4";
    return (
        <span
            title={formatToolDisplayName(name)}
            className={`inline-flex shrink-0 items-center justify-center border border-border bg-background text-foreground shadow-2xs ${dim}`}
        >
            {icon || category ? renderToolIcon(icon || category || "", iconDim) : <Wrench className={iconDim} />}
        </span>
    );
}
