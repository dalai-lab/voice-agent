"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
    Activity,
    ArrowUpRight,
    Bot,
    Phone,
    Search,
    TrendingUp,
    X,
} from "lucide-react";
import { client } from "@/client/client.gen";
import { useAuth } from "@/lib/auth";
import { getSwrCache, setSwrCache } from "@/lib/swrCache";

interface AgentListItem {
    id: number;
    name: string;
    status: string;
    created_at?: string;
    total_runs?: number;
}

export default function CustomerAgentsPage() {
    const { isAuthenticated } = useAuth();
    const cachedAgents = getSwrCache<AgentListItem[]>("agents_list_v1");
    const [agents, setAgents] = useState<AgentListItem[]>(cachedAgents ?? []);
    const [loading, setLoading] = useState(!cachedAgents);
    const [error, setError] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState("");
    const [statusFilter, setStatusFilter] = useState<"all" | "active" | "setup">("all");

    useEffect(() => {
        if (!isAuthenticated) return;
        let cancelled = false;

        async function loadAgents() {
            const hasCache = Boolean(getSwrCache<AgentListItem[]>("agents_list_v1"));
            try {
                if (!hasCache) setLoading(true);
                const res = await client.get<AgentListItem[]>({
                    url: "/api/v1/workflow/fetch",
                });
                if (!cancelled && res.data) {
                    const list = (Array.isArray(res.data) ? res.data : []).filter((a) => a.status !== "archived");
                    setAgents(list);
                    setSwrCache("agents_list_v1", list);
                }
            } catch (err: any) {
                if (!cancelled && !hasCache) {
                    setError(err?.message || "Failed to load voice agents");
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        }

        loadAgents();
        return () => {
            cancelled = true;
        };
    }, [isAuthenticated]);

    const stats = useMemo(() => {
        const total = agents.length;
        const active = agents.filter((a) => a.status === "active").length;
        const totalCalls = agents.reduce((acc, a) => acc + (a.total_runs ?? 0), 0);
        return { total, active, setup: total - active, totalCalls };
    }, [agents]);

    const filteredAgents = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return agents.filter((a) => {
            const isActive = a.status === "active";
            if (statusFilter === "active" && !isActive) return false;
            if (statusFilter === "setup" && isActive) return false;
            if (q && !a.name.toLowerCase().includes(q) && !String(a.id).includes(q)) return false;
            return true;
        });
    }, [agents, searchQuery, statusFilter]);

    return (
        <div className="w-full px-4 sm:px-6 lg:px-10 py-8 space-y-6 bg-background text-foreground">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-5">
                <div className="space-y-1">
                    <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                        Voice Agents
                    </h1>
                    <p className="text-xs text-muted-foreground">
                        Monitor your deployed voice agents, inspect conversation architecture, and review call activity.
                    </p>
                </div>
                <Link
                    href="/runs"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3.5 py-2 text-xs font-medium text-foreground hover:bg-muted transition-colors self-start sm:self-auto"
                >
                    <Phone className="h-3.5 w-3.5 text-muted-foreground" />
                    All Call History
                </Link>
            </div>

            {/* Unified KPI Strip */}
            <div className="grid grid-cols-3 divide-x divide-border rounded-xl border border-border bg-card">
                <div className="p-4 sm:p-5 space-y-1">
                    <span className="text-xs text-muted-foreground">Total agents</span>
                    <p className="text-2xl font-semibold tabular-nums text-foreground">{stats.total}</p>
                </div>
                <div className="p-4 sm:p-5 space-y-1">
                    <span className="text-xs text-muted-foreground">Active</span>
                    <p className="text-2xl font-semibold tabular-nums text-foreground">{stats.active}</p>
                </div>
                <div className="p-4 sm:p-5 space-y-1">
                    <span className="text-xs text-muted-foreground">Total calls handled</span>
                    <p className="text-2xl font-semibold tabular-nums text-foreground">
                        {stats.totalCalls.toLocaleString()}
                    </p>
                </div>
            </div>

            {/* Filter Tabs & Search */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="border-b border-border flex items-center gap-6">
                    {(
                        [
                            { id: "all", label: "All Agents", count: stats.total },
                            { id: "active", label: "Active", count: stats.active },
                            { id: "setup", label: "In Setup", count: stats.setup },
                        ] as const
                    ).map((tab) => {
                        const active = statusFilter === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => setStatusFilter(tab.id)}
                                className={`pb-2.5 text-xs font-medium transition-colors border-b-2 -mb-px flex items-center gap-1.5 ${
                                    active
                                        ? "border-foreground text-foreground"
                                        : "border-transparent text-muted-foreground hover:text-foreground"
                                }`}
                            >
                                {tab.label}
                                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                                    {tab.count}
                                </span>
                            </button>
                        );
                    })}
                </div>

                <div className="relative w-full sm:w-64">
                    <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search agents..."
                        className="w-full h-9 pl-8 pr-8 rounded-lg border border-border bg-card text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20"
                    />
                    {searchQuery && (
                        <button
                            type="button"
                            onClick={() => setSearchQuery("")}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    )}
                </div>
            </div>

            {error && (
                <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-400">
                    {error}
                </div>
            )}

            {/* Big Card Grid */}
            {loading ? (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    {Array.from({ length: 4 }).map((_, i) => (
                        <div
                            key={i}
                            className="rounded-xl border border-border bg-card p-6 space-y-5 animate-pulse"
                        >
                            <div className="flex items-start justify-between">
                                <div className="flex items-center gap-3.5">
                                    <div className="h-11 w-11 rounded-xl bg-muted" />
                                    <div className="space-y-2">
                                        <div className="h-4 w-44 rounded bg-muted" />
                                        <div className="h-3 w-20 rounded bg-muted" />
                                    </div>
                                </div>
                                <div className="h-6 w-20 rounded-full bg-muted" />
                            </div>
                            <div className="h-16 rounded-lg bg-muted/60" />
                            <div className="h-9 rounded-lg bg-muted/40" />
                        </div>
                    ))}
                </div>
            ) : filteredAgents.length === 0 ? (
                <div className="rounded-xl border border-border bg-card py-16 px-6 text-center space-y-2">
                    <Bot className="h-8 w-8 text-muted-foreground/40 mx-auto" />
                    <p className="text-sm font-medium text-foreground">
                        {agents.length === 0
                            ? "No voice agents deployed yet"
                            : "No agents match your current filter"}
                    </p>
                    <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                        {agents.length === 0
                            ? "Once your voice agents are configured, they will appear here."
                            : "Try clearing your search or switching status tabs."}
                    </p>
                </div>
            ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    {filteredAgents.map((agent) => {
                        const isActive = agent.status === "active";

                        return (
                            <Link
                                key={agent.id}
                                href={`/agents/${agent.id}`}
                                className="group rounded-xl border border-border bg-card p-6 flex flex-col justify-between gap-5 hover:border-foreground/25 hover:shadow-sm transition-all"
                            >
                                {/* Card Header */}
                                <div className="flex items-start justify-between gap-4">
                                    <div className="flex items-center gap-3.5 min-w-0">
                                        <div className="h-11 w-11 rounded-xl border border-border bg-muted/40 flex items-center justify-center shrink-0 group-hover:bg-muted transition-colors">
                                            <Bot className="h-5 w-5 text-foreground/80" />
                                        </div>
                                        <div className="min-w-0">
                                            <h2 className="text-base font-semibold text-foreground truncate">
                                                {agent.name}
                                            </h2>
                                            <p className="text-xs text-muted-foreground font-mono">
                                                Agent #{agent.id}
                                            </p>
                                        </div>
                                    </div>

                                    <span
                                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium shrink-0 ${
                                            isActive
                                                ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                                                : "border-border bg-muted/50 text-muted-foreground"
                                        }`}
                                    >
                                        <span
                                            className={`h-1.5 w-1.5 rounded-full ${
                                                isActive ? "bg-emerald-500" : "bg-muted-foreground/60"
                                            }`}
                                        />
                                        {isActive ? "Active" : "In Setup"}
                                    </span>
                                </div>

                                {/* Metrics Strip */}
                                <div className="grid grid-cols-2 divide-x divide-border rounded-lg border border-border bg-muted/25">
                                    <div className="px-4 py-3 space-y-0.5">
                                        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                            <Activity className="h-3 w-3" />
                                            <span>Calls handled</span>
                                        </div>
                                        <p className="text-lg font-semibold tabular-nums text-foreground">
                                            {(agent.total_runs ?? 0).toLocaleString()}
                                        </p>
                                    </div>
                                    <div className="px-4 py-3 space-y-0.5">
                                        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                            <TrendingUp className="h-3 w-3" />
                                            <span>Share of traffic</span>
                                        </div>
                                        <p className="text-lg font-semibold tabular-nums text-foreground">
                                            {stats.totalCalls > 0
                                                ? `${Math.round(((agent.total_runs ?? 0) / stats.totalCalls) * 100)}%`
                                                : "0%"}
                                        </p>
                                    </div>
                                </div>

                                {/* Footer */}
                                <div className="flex items-center justify-between gap-3 pt-2 border-t border-border/60">
                                    <span className="text-xs text-muted-foreground">
                                        View conversation flow &amp; call logs
                                    </span>

                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-foreground group-hover:translate-x-0.5 transition-transform shrink-0">
                                        Open Agent
                                        <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground group-hover:text-foreground" />
                                    </span>
                                </div>
                            </Link>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
