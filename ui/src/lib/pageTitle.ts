"use client";

import { useEffect, useRef } from "react";

export const SITE_NAME = "Talkar";
export const DEFAULT_TITLE = "Talkar — 24/7 AI Voice Agents & Phone Operations";

/**
 * Single unified route-to-title registry.
 * Ordered from most specific to least specific prefix.
 * Edit labels or builders here to update browser tab titles across the entire app.
 */
export const ROUTE_TITLES: Array<{ match: string | RegExp; title: string }> = [
    // Campaigns
    { match: "/campaigns/new", title: "Create Campaign" },
    { match: /^\/campaigns\/\d+\/edit/, title: "Edit Campaign" },
    { match: /^\/campaigns\/\d+/, title: "Campaign Details" },
    { match: "/campaigns", title: "Campaigns" },

    // Workflows & Calls
    { match: "/workflow/create", title: "Create Workflow" },
    { match: /^\/workflow\/\d+\/run\/\d+/, title: "Call Details" },
    { match: /^\/workflow\/\d+\/runs/, title: "Call History" },
    { match: /^\/workflow\/\d+\/settings/, title: "Workflow Settings" },
    { match: /^\/workflow\/\d+\/intelligence/, title: "Post-Call Intelligence" },
    { match: /^\/workflow\/\d+\/analytics/, title: "Workflow Analytics" },
    { match: /^\/workflow\/\d+/, title: "Workflow Editor" },
    { match: "/workflow", title: "Workflows" },

    // Agents
    { match: /^\/agents\/\d+/, title: "Agent Details" },
    { match: "/agents", title: "Voice Agents" },

    // Core Dashboard
    { match: "/runs", title: "Call History" },
    { match: "/overview", title: "Overview" },
    { match: "/reports", title: "Reports" },
    { match: "/voice-studio", title: "Voice Studio" },
    { match: "/recordings", title: "Recordings" },
    { match: "/files", title: "Files & Documents" },
    { match: "/automation", title: "Automations" },

    // Tools & Configurations
    { match: /^\/tools\/[^/]+/, title: "Tool Details" },
    { match: "/tools", title: "Tools" },
    { match: /^\/telephony-configurations\/[^/]+/, title: "Telephony Configuration" },
    { match: "/telephony-configurations", title: "Telephony" },
    { match: "/model-configurations", title: "Model Configurations" },
    { match: "/models", title: "Models" },
    { match: "/api-keys", title: "API Keys" },

    // Billing & Usage
    { match: /^\/invoice\/[^/]+/, title: "Invoice" },
    { match: "/wallet", title: "Wallet & Billing" },
    { match: "/billing", title: "Billing" },
    { match: "/usage", title: "Usage" },

    // Account & Support
    { match: "/settings", title: "Settings" },
    { match: "/support", title: "Support" },
    { match: "/onboarding/select-plan", title: "Select Plan" },
    { match: "/onboarding", title: "Account Setup" },

    // Superadmin
    { match: "/superadmin/runs", title: "Admin Call Logs" },
    { match: "/superadmin", title: "Superadmin" },

    // Public / Marketing / Auth
    { match: "/use-cases/home-services", title: "Home Services Use Case" },
    { match: "/use-cases/hotel", title: "Hospitality Use Case" },
    { match: "/use-cases/legal", title: "Legal Use Case" },
    { match: "/use-cases/medical", title: "Healthcare Use Case" },
    { match: "/use-cases/sales", title: "Sales Use Case" },
    { match: "/use-cases", title: "Use Cases" },
    { match: "/plans", title: "Plans & Pricing" },
    { match: "/integrations", title: "Integrations" },
    { match: "/share", title: "Shared Call Recording" },
    { match: "/after-sign-in", title: "Signing In..." },
    { match: "/auth/login", title: "Sign In" },
    { match: "/auth/signup", title: "Create Account" },
    { match: "/auth/verify-email", title: "Verify Email" },
    { match: "/auth", title: "Sign In" },
    { match: "/handler", title: "Account" },
    { match: "/privacy-policy", title: "Privacy Policy" },
    { match: "/terms-of-service", title: "Terms of Service" },
];

export function truncateTitlePart(value?: string | null, maxLength = 42): string | null {
    const clean = value?.trim();
    if (!clean) return null;
    if (clean.length <= maxLength) return clean;
    return `${clean.slice(0, maxLength - 1).trimEnd()}…`;
}

function humanizePathname(pathname: string): string | null {
    const segments = pathname.split("/").filter(Boolean);
    if (segments.length === 0) return null;
    const last = segments[segments.length - 1];
    if (!last || /^\d+$/.test(last)) return null;
    return last
        .split("-")
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");
}

export function formatPageTitle(pageTitle?: string | null): string {
    const clean = pageTitle?.trim();
    if (!clean) return DEFAULT_TITLE;
    if (clean === DEFAULT_TITLE || clean.endsWith(`| ${SITE_NAME}`)) return clean;
    return `${clean} | ${SITE_NAME}`;
}

export function resolveRouteTitle(pathname: string): string {
    if (!pathname || pathname === "/") return DEFAULT_TITLE;
    for (const entry of ROUTE_TITLES) {
        if (typeof entry.match === "string") {
            if (pathname === entry.match || pathname.startsWith(`${entry.match}/`)) {
                return formatPageTitle(entry.title);
            }
        } else if (entry.match.test(pathname)) {
            return formatPageTitle(entry.title);
        }
    }
    const fallback = humanizePathname(pathname);
    return fallback ? formatPageTitle(fallback) : DEFAULT_TITLE;
}

// ---------------------------------------------------------------------------
// Unified Dynamic Title Builders (edit formatting across the entire app here)
// ---------------------------------------------------------------------------

export function buildRunTitle(opts: {
    runId?: string | number | null;
    workflowName?: string | null;
    phoneNumber?: string | null;
    isLive?: boolean;
}): string {
    const idPart = opts.runId ? `Call #${opts.runId}` : "Call Details";
    const prefix = opts.isLive ? "● Live " : "";
    const detail = truncateTitlePart(opts.workflowName) || truncateTitlePart(opts.phoneNumber, 24);
    return detail ? `${prefix}${idPart} · ${detail}` : `${prefix}${idPart}`;
}

export function buildCampaignTitle(opts: {
    campaignId?: string | number | null;
    name?: string | null;
    state?: string | null;
    tab?: "calls" | "contacts" | "analytics";
}): string {
    const cleanName = truncateTitlePart(opts.name);
    const idSuffix = opts.campaignId ? ` (#${opts.campaignId})` : "";
    const base = cleanName ? `${cleanName}${idSuffix}` : opts.campaignId ? `Campaign #${opts.campaignId}` : "Campaign Details";
    const liveBadge = opts.state === "running" ? " · Live" : opts.state === "syncing" ? " · Preparing" : "";
    const tabLabel = opts.tab === "contacts" ? " · Contacts" : opts.tab === "analytics" ? " · Config & Insights" : "";
    return `${base}${liveBadge}${tabLabel}`;
}

export function buildCampaignEditTitle(opts: {
    campaignId?: string | number | null;
    name?: string | null;
}): string {
    const cleanName = truncateTitlePart(opts.name);
    if (cleanName && opts.campaignId) return `Edit ${cleanName} (#${opts.campaignId})`;
    if (opts.campaignId) return `Edit Campaign #${opts.campaignId}`;
    return "Edit Campaign";
}

export function buildAgentTitle(opts: {
    agentId?: string | number | null;
    name?: string | null;
}): string {
    const cleanName = truncateTitlePart(opts.name);
    if (cleanName) return cleanName;
    if (opts.agentId !== undefined && opts.agentId !== null && `${opts.agentId}` !== "NaN") {
        return `Agent #${opts.agentId}`;
    }
    return "Agent Details";
}

export function buildWorkflowTitle(opts: {
    workflowId?: string | number | null;
    name?: string | null;
    section?: "Editor" | "Call History" | "Settings" | "Analytics" | "Intelligence";
}): string {
    const cleanName = truncateTitlePart(opts.name);
    const base = cleanName || (opts.workflowId ? `Workflow #${opts.workflowId}` : "Workflow Editor");
    return opts.section && opts.section !== "Editor" ? `${base} · ${opts.section}` : base;
}

export function buildRunsListTitle(tab?: "all" | "completed" | "in_progress" | "telephony" | "web"): string {
    switch (tab) {
        case "completed":
            return "Completed Calls";
        case "in_progress":
            return "In Progress Calls";
        case "telephony":
            return "Telephony Calls";
        case "web":
            return "Web Calls";
        default:
            return "Call History";
    }
}

export function buildCampaignsListTitle(statusFilter?: "all" | "active" | "paused" | "completed" | "draft"): string {
    switch (statusFilter) {
        case "active":
            return "Active Campaigns";
        case "paused":
            return "Paused Campaigns";
        case "completed":
            return "Completed Campaigns";
        case "draft":
            return "Draft Campaigns";
        default:
            return "Campaigns";
    }
}

export function buildReportsTitle(tab?: "overview" | "campaigns"): string {
    return tab === "campaigns" ? "Reports · Campaigns" : "Reports";
}

export function buildSettingsTitle(tab?: "general" | "account" | "notifications" | string): string {
    switch (tab) {
        case "account":
            return "Settings · Account";
        case "notifications":
            return "Settings · Notifications";
        case "general":
            return "Settings · General";
        default:
            return "Settings";
    }
}

export function buildToolTitle(opts: { name?: string | null; toolUuid?: string | null }): string {
    const cleanName = truncateTitlePart(opts.name);
    return cleanName ? `${cleanName} · Tools` : "Tool Details";
}

export function buildInvoiceTitle(invoiceId?: string | number | null): string {
    return invoiceId ? `Invoice #${invoiceId}` : "Invoice";
}

// ---------------------------------------------------------------------------
// Stack-based document.title manager (handles nested overlays cleanly)
// ---------------------------------------------------------------------------

const overrideStack: Array<{ id: symbol; title: string }> = [];
let currentBaseTitle = DEFAULT_TITLE;

function applyEffectiveTitle() {
    if (typeof document === "undefined") return;
    const top = overrideStack[overrideStack.length - 1];
    document.title = top ? formatPageTitle(top.title) : currentBaseTitle;
}

/**
 * Syncs document.title from the current pathname whenever no dynamic override is active.
 */
export function syncRouteTitle(pathname: string) {
    currentBaseTitle = resolveRouteTitle(pathname);
    applyEffectiveTitle();
}

/**
 * React hook for detail views, overlays, and dynamic pages to set a rich browser tab title.
 * Updates in-place without stack churn when async metadata resolves, and automatically
 * restores the underlying sheet/route title on close or unmount.
 */
export function useDocumentTitle(title?: string | null) {
    const idRef = useRef<symbol | null>(null);

    useEffect(() => {
        const clean = title?.trim();
        if (!clean) {
            if (idRef.current) {
                const idx = overrideStack.findIndex((entry) => entry.id === idRef.current);
                if (idx !== -1) overrideStack.splice(idx, 1);
                idRef.current = null;
                applyEffectiveTitle();
            }
            return;
        }

        if (!idRef.current) {
            idRef.current = Symbol("doc-title");
            overrideStack.push({ id: idRef.current, title: clean });
        } else {
            const existing = overrideStack.find((entry) => entry.id === idRef.current);
            if (existing) {
                existing.title = clean;
            } else {
                overrideStack.push({ id: idRef.current, title: clean });
            }
        }
        applyEffectiveTitle();
    }, [title]);

    useEffect(() => {
        return () => {
            if (idRef.current) {
                const idx = overrideStack.findIndex((entry) => entry.id === idRef.current);
                if (idx !== -1) overrideStack.splice(idx, 1);
                idRef.current = null;
                applyEffectiveTitle();
            }
        };
    }, []);
}
