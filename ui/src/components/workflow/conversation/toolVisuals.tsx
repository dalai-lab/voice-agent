"use client";

import React from "react";
import { getToolIconColor, renderToolIcon } from "@/app/tools/config";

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
    iconColor,
    size = "sm",
}: {
    name?: string | null;
    icon?: string | null;
    category?: string | null;
    iconColor?: string | null;
    size?: "xs" | "sm";
}) {
    const dim = size === "xs" ? "h-4 w-4 rounded" : "h-8 w-8 rounded-lg";
    const iconDim = size === "xs" ? "h-2.5 w-2.5" : "h-4 w-4";
    const resolvedColor = iconColor || getToolIconColor(category || icon || "");
    return (
        <span
            title={formatToolDisplayName(name)}
            style={resolvedColor ? { color: resolvedColor } : undefined}
            className={`inline-flex shrink-0 items-center justify-center border border-border bg-background shadow-2xs ${dim}`}
        >
            {renderToolIcon(icon || category || "", iconDim)}
        </span>
    );
}
