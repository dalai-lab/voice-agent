"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Bot, Clock, Phone } from "lucide-react";
import { client } from "@/client/client.gen";
import { useAuth } from "@/lib/auth";

interface AgentListItem {
    id: number;
    name: string;
    status: string;
    created_at?: string;
    total_runs?: number;
}

export default function CustomerAgentsPage() {
    const { isAuthenticated } = useAuth();
    const [agents, setAgents] = useState<AgentListItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!isAuthenticated) return;
        let cancelled = false;

        async function loadAgents() {
            try {
                setLoading(true);
                const res = await client.get<AgentListItem[]>({
                    url: "/api/v1/workflow/fetch",
                });
                if (!cancelled && res.data) {
                    setAgents(Array.isArray(res.data) ? res.data : []);
                }
            } catch (err: any) {
                if (!cancelled) {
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

    return (
        <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 bg-background text-foreground">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-5">
                <div className="space-y-1">
                    <div className="flex items-center gap-2.5">
                        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                            Voice Agents
                        </h1>
                        <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                            {agents.length}
                        </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                        Active voice agents, conversation stages, and call history for your workspace.
                    </p>
                </div>
            </div>

            {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {[1, 2].map((i) => (
                        <div key={i} className="h-32 rounded-lg border border-border bg-muted/30" />
                    ))}
                </div>
            ) : error ? (
                <div className="rounded-lg border border-destructive/20 bg-destructive/10 p-4 text-xs font-medium text-destructive">
                    {error}
                </div>
            ) : agents.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-lg border border-border bg-card py-16 px-6 text-center space-y-2">
                    <Bot className="h-7 w-7 text-muted-foreground/40" />
                    <p className="text-sm font-medium text-foreground">No voice agents configured yet</p>
                    <p className="text-xs text-muted-foreground max-w-sm">
                        Your voice agent is being prepared by the Talkar team and will appear here once ready.
                    </p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {agents.map((agent) => {
                        const isActive = agent.status === "active";
                        return (
                            <Link
                                key={agent.id}
                                href={`/agents/${agent.id}`}
                                className="group rounded-lg border border-border bg-card p-5 hover:border-foreground/25 transition-colors flex flex-col justify-between gap-5"
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <div className="space-y-1.5 min-w-0">
                                        <h2 className="text-sm font-semibold text-foreground truncate group-hover:text-primary transition-colors">
                                            {agent.name}
                                        </h2>
                                        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                                            <span
                                                className={`h-1.5 w-1.5 rounded-full ${
                                                    isActive ? "bg-emerald-500" : "bg-zinc-400"
                                                }`}
                                            />
                                            {isActive ? "Active" : "Setup in progress"}
                                        </span>
                                    </div>
                                    <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground group-hover:text-foreground transition-colors shrink-0">
                                        View
                                        <ArrowRight className="h-3.5 w-3.5" />
                                    </span>
                                </div>

                                <div className="flex items-center justify-between border-t border-border/60 pt-3.5 text-xs text-muted-foreground">
                                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                                        <Phone className="h-3.5 w-3.5 text-muted-foreground/70" />
                                        {(agent.total_runs ?? 0).toLocaleString()} {agent.total_runs === 1 ? "call" : "calls"}
                                    </span>
                                    {agent.created_at && (
                                        <span className="inline-flex items-center gap-1.5 tabular-nums">
                                            <Clock className="h-3.5 w-3.5 text-muted-foreground/70" />
                                            {new Date(agent.created_at).toLocaleDateString(undefined, {
                                                day: "numeric",
                                                month: "short",
                                                year: "numeric",
                                            })}
                                        </span>
                                    )}
                                </div>
                            </Link>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
