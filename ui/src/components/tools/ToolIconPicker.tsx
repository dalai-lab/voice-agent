"use client";

import { ChevronDown, Search, Wrench } from "lucide-react";
import React, { useMemo, useState } from "react";
import * as simpleIcons from "simple-icons";

import { Input } from "@/components/ui/input";

export interface SimpleIconEntry {
    slug: string;
    title: string;
    hex: string;
    path: string;
}

let cachedBySlug: Map<string, SimpleIconEntry> | null = null;
let cachedAllIcons: SimpleIconEntry[] | null = null;

function ensureIconIndex() {
    if (cachedBySlug && cachedAllIcons) {
        return { bySlug: cachedBySlug, all: cachedAllIcons };
    }
    const bySlug = new Map<string, SimpleIconEntry>();
    const all: SimpleIconEntry[] = [];

    for (const [key, val] of Object.entries(simpleIcons)) {
        if (!key.startsWith("si") || !val || typeof val !== "object") continue;
        const entry = val as unknown as SimpleIconEntry;
        if (entry.slug && entry.path && entry.title) {
            bySlug.set(entry.slug.toLowerCase(), entry);
            all.push(entry);
        }
    }

    cachedBySlug = bySlug;
    cachedAllIcons = all;
    return { bySlug, all };
}

export function getSimpleIconBySlug(slug?: string | null): SimpleIconEntry | null {
    if (!slug) return null;
    const { bySlug } = ensureIconIndex();
    return bySlug.get(slug.trim().toLowerCase()) ?? null;
}

export function BrandSvgIcon({
    icon,
    className = "h-4 w-4",
}: {
    icon: SimpleIconEntry;
    className?: string;
}) {
    return (
        <svg
            viewBox="0 0 24 24"
            fill="currentColor"
            className={className}
            aria-label={icon.title}
        >
            <path d={icon.path} />
        </svg>
    );
}

const POPULAR_SLUGS = [
    "whatsapp",
    "telegram",
    "facebook",
    "instagram",
    "meta",
    "slack",
    "n8n",
    "googlesheets",
    "googlecalendar",
    "gmail",
    "hubspot",
    "zoho",
    "salesforce",
    "stripe",
    "razorpay",
    "shopify",
    "notion",
    "airtable",
    "twilio",
    "discord",
    "openai",
    "zapier",
    "make",
    "zendesk",
];

interface ToolIconPickerProps {
    icon: string;
    iconColor: string;
    onChange: (icon: string, iconColor: string) => void;
    compact?: boolean;
}

export function ToolIconPicker({
    icon,
    iconColor,
    onChange,
    compact = false,
}: ToolIconPickerProps) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");

    const selectedBrand = useMemo(() => getSimpleIconBySlug(icon), [icon]);

    const filteredIcons = useMemo(() => {
        const { bySlug, all } = ensureIconIndex();
        const q = query.trim().toLowerCase();
        if (!q) {
            return POPULAR_SLUGS.map((s) => bySlug.get(s)).filter(
                (x): x is SimpleIconEntry => Boolean(x)
            );
        }
        const results: SimpleIconEntry[] = [];
        for (const item of all) {
            if (
                item.title.toLowerCase().includes(q) ||
                item.slug.toLowerCase().includes(q)
            ) {
                results.push(item);
                if (results.length >= 48) break;
            }
        }
        return results;
    }, [query]);

    return (
        <div className="relative">
            <button
                type="button"
                onClick={(e) => {
                    e.stopPropagation();
                    setOpen((v) => !v);
                }}
                title="Choose brand logo"
                className={
                    compact
                        ? "h-8 w-8 rounded-lg flex items-center justify-center transition-transform hover:scale-105 cursor-pointer ring-1 ring-border/60"
                        : "h-9 w-full rounded-lg border border-border bg-background px-3 flex items-center justify-between gap-2 text-xs hover:bg-muted/40 transition-colors cursor-pointer"
                }
                style={
                    compact
                        ? { backgroundColor: `${iconColor || "#3B82F6"}18`, color: iconColor || "#3B82F6" }
                        : undefined
                }
            >
                {compact ? (
                    selectedBrand ? (
                        <BrandSvgIcon icon={selectedBrand} className="h-4 w-4" />
                    ) : (
                        <Wrench className="h-4 w-4" />
                    )
                ) : (
                    <>
                        <span className="flex items-center gap-2 min-w-0">
                            <span
                                className="h-5 w-5 rounded flex items-center justify-center shrink-0"
                                style={{
                                    backgroundColor: `${iconColor || "#3B82F6"}18`,
                                    color: iconColor || "#3B82F6",
                                }}
                            >
                                {selectedBrand ? (
                                    <BrandSvgIcon icon={selectedBrand} className="h-3.5 w-3.5" />
                                ) : (
                                    <Wrench className="h-3.5 w-3.5" />
                                )}
                            </span>
                            <span className="truncate text-foreground font-medium">
                                {selectedBrand ? selectedBrand.title : icon || "Default Icon"}
                            </span>
                        </span>
                        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    </>
                )}
            </button>

            {open && (
                <>
                    <div
                        className="fixed inset-0 z-40"
                        onClick={(e) => {
                            e.stopPropagation();
                            setOpen(false);
                        }}
                    />
                    <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute left-0 mt-1.5 w-72 rounded-xl border border-border bg-popover p-2.5 shadow-xl z-50 space-y-2"
                    >
                        <div className="relative">
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                            <Input
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                placeholder="Search 3,000+ brand logos..."
                                autoFocus
                                className="h-8 pl-8 text-xs bg-background"
                            />
                        </div>

                        <div className="flex items-center justify-between px-1">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                                {query.trim() ? "Matches" : "Popular"}
                            </span>
                            <button
                                type="button"
                                onClick={() => {
                                    onChange("globe", "#3B82F6");
                                    setOpen(false);
                                }}
                                className="text-[10px] text-muted-foreground hover:text-foreground cursor-pointer"
                            >
                                Reset to Default
                            </button>
                        </div>

                        <div className="grid grid-cols-4 gap-1.5 max-h-56 overflow-y-auto pr-0.5">
                            {filteredIcons.map((item) => {
                                const isSelected = item.slug === icon;
                                const color = `#${item.hex}`;
                                return (
                                    <button
                                        key={item.slug}
                                        type="button"
                                        onClick={() => {
                                            onChange(item.slug, color);
                                            setOpen(false);
                                        }}
                                        title={item.title}
                                        className={`flex flex-col items-center justify-center gap-1 rounded-lg border p-2 transition-colors cursor-pointer ${
                                            isSelected
                                                ? "border-orange-500 bg-orange-500/10"
                                                : "border-transparent hover:border-border hover:bg-muted/60"
                                        }`}
                                    >
                                        <span style={{ color }}>
                                            <BrandSvgIcon icon={item} className="h-4 w-4" />
                                        </span>
                                        <span className="text-[9px] text-muted-foreground truncate w-full text-center">
                                            {item.title}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}
