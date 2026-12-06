"use client";

import { CheckCircle2, Globe, Loader2, Sparkles, SlidersHorizontal, Zap } from "lucide-react";
import { useState } from "react";

import { client } from "@/client/client.gen";
import type { OrganizationAiModelConfigurationV2 } from "@/client/types.gen";
import type { ModelConfigurationDefaultsV2 } from "@/components/AIModelConfigurationV2Editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { detailFromError } from "@/lib/apiError";

type StackId = "swadeshi" | "swadeshi_pro" | "passport" | "passport_pro";

interface TalkarStackConfiguratorProps {
    defaults: ModelConfigurationDefaultsV2;
    configuration: OrganizationAiModelConfigurationV2 | Record<string, unknown> | null | undefined;
    effectiveConfiguration: OrganizationAiModelConfigurationV2 | Record<string, unknown>;
    onSave: (configuration: OrganizationAiModelConfigurationV2) => Promise<void>;
    workflowId?: number;
    onEnableCustom?: () => void;
}

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function detectActiveStack(
    config: OrganizationAiModelConfigurationV2 | Record<string, unknown> | null | undefined
): StackId | "custom" {
    const root = asRecord(config);
    const byok = asRecord(root.byok);
    if (root.mode !== "byok" || byok.mode !== "pipeline") {
        return "custom";
    }
    const pipeline = asRecord(byok.pipeline);
    const llmProvider = asRecord(pipeline.llm).provider;
    const ttsProvider = asRecord(pipeline.tts).provider;
    const sttProvider = asRecord(pipeline.stt).provider;
    const tier = root.stack_tier;
    if (tier !== "standard" && tier !== "pro") {
        return "custom";
    }

    if (llmProvider === "sarvam" && ttsProvider === "smallest" && sttProvider === "sarvam") {
        return tier === "pro" ? "swadeshi_pro" : "swadeshi";
    }
    if (llmProvider === "sarvam" && ttsProvider === "deepgram" && sttProvider === "deepgram") {
        return tier === "pro" ? "passport_pro" : "passport";
    }
    return "custom";
}

const STACK_CARDS: Array<{
    id: StackId;
    title: string;
    tier: "Standard" | "Pro";
    description: string;
    listener: string;
    voice: string;
    brain: string;
    latency: string;
    ambient: string;
    icon: "india" | "global";
}> = [
    {
        id: "swadeshi",
        title: "Swadeshi",
        tier: "Standard",
        description: "India-first stack for Hindi, Hinglish & Indian English.",
        listener: "Samajh",
        voice: "Awaaz",
        brain: "Guru",
        latency: "Standard (≥ 1.2s)",
        ambient: "Off",
        icon: "india",
    },
    {
        id: "swadeshi_pro",
        title: "Swadeshi Pro",
        tier: "Pro",
        description: "Ultra-low latency India-first stack with ambient audio.",
        listener: "Samajh",
        voice: "Awaaz",
        brain: "Guru",
        latency: "Low Latency",
        ambient: "On",
        icon: "india",
    },
    {
        id: "passport",
        title: "Passport",
        tier: "Standard",
        description: "International stack for US, UK, UAE & global callers.",
        listener: "Clarity",
        voice: "Echo",
        brain: "Guru",
        latency: "Standard (≥ 1.2s)",
        ambient: "Off",
        icon: "global",
    },
    {
        id: "passport_pro",
        title: "Passport Pro",
        tier: "Pro",
        description: "Ultra-low latency international stack with ambient audio.",
        listener: "Clarity",
        voice: "Echo",
        brain: "Guru",
        latency: "Low Latency",
        ambient: "On",
        icon: "global",
    },
];

export function TalkarStackConfigurator({
    configuration,
    effectiveConfiguration,
    workflowId,
    onEnableCustom,
}: TalkarStackConfiguratorProps) {
    const [savingStack, setSavingStack] = useState<StackId | null>(null);
    const [localError, setLocalError] = useState<string | null>(null);
    const [appliedStackOverride, setAppliedStackOverride] = useState<StackId | null>(null);

    const activeStack =
        appliedStackOverride ?? detectActiveStack(configuration ?? effectiveConfiguration);

    const handleApplyStack = async (stack: StackId) => {
        setLocalError(null);
        setSavingStack(stack);
        try {
            const res = await client.post({
                url: "/api/v1/organizations/model-configurations/v2/apply-stack",
                body: workflowId ? { stack, workflow_id: workflowId } : { stack },
                headers: { "Content-Type": "application/json" },
            });
            if (res.error) {
                throw new Error(detailFromError(res.error, "Failed to apply stack"));
            }
            setAppliedStackOverride(stack);
        } catch (err) {
            setLocalError(err instanceof Error ? err.message : "Failed to apply stack");
        } finally {
            setSavingStack(null);
        }
    };

    const activeLabel =
        STACK_CARDS.find((s) => s.id === activeStack)?.title ?? "Custom";

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4">
                <div>
                    <h2 className="text-sm font-semibold text-foreground">Talkar Branded Stacks</h2>
                    <p className="text-xs text-muted-foreground">
                        Standard enforces relaxed latency (≥ 1.2s) &amp; ambient noise off. Pro unlocks low latency &amp; ambient noise.
                    </p>
                </div>
                <div className="flex items-center gap-4">
                    <div className="flex items-center gap-2">
                        <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                        <span className="text-xs font-medium text-foreground">Custom Stack</span>
                        <Switch
                            checked={activeStack === "custom"}
                            onCheckedChange={(checked) => {
                                if (checked && onEnableCustom) {
                                    onEnableCustom();
                                }
                            }}
                        />
                    </div>
                    <Badge variant={activeStack === "custom" ? "secondary" : "default"}>
                        Active: {activeLabel}
                    </Badge>
                </div>
            </div>

            {localError && (
                <div className="rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-xs font-semibold text-destructive">
                    {localError}
                </div>
            )}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {STACK_CARDS.map((card) => {
                    const isActive = activeStack === card.id;
                    const isPro = card.tier === "Pro";
                    return (
                        <Card
                            key={card.id}
                            className={isActive ? "border-primary ring-1 ring-primary/30" : ""}
                        >
                            <CardHeader className="pb-3">
                                <div className="flex items-center justify-between gap-2">
                                    <CardTitle className="flex items-center gap-2 text-base">
                                        {card.icon === "india" ? (
                                            <Sparkles className="h-4 w-4 text-amber-500" />
                                        ) : (
                                            <Globe className="h-4 w-4 text-sky-500" />
                                        )}
                                        {card.title}
                                        {isPro && (
                                            <Badge variant="secondary" className="gap-1 text-[10px]">
                                                <Zap className="h-2.5 w-2.5 text-amber-500" /> Pro
                                            </Badge>
                                        )}
                                    </CardTitle>
                                    {isActive && (
                                        <Badge variant="default" className="gap-1">
                                            <CheckCircle2 className="h-3 w-3" /> Active
                                        </Badge>
                                    )}
                                </div>
                                <CardDescription className="text-xs">
                                    {card.description}
                                </CardDescription>
                            </CardHeader>
                            <CardContent className="space-y-3 text-xs">
                                <div className="space-y-1.5 rounded-md bg-muted/50 p-3">
                                    <div className="flex justify-between">
                                        <span className="text-muted-foreground">Listener</span>
                                        <span className="font-semibold text-foreground">{card.listener}</span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-muted-foreground">Voice</span>
                                        <span className="font-semibold text-foreground">{card.voice}</span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-muted-foreground">Brain</span>
                                        <span className="font-semibold text-foreground">{card.brain}</span>
                                    </div>
                                    <div className="mt-1.5 border-t border-border/60 pt-1.5 flex justify-between">
                                        <span className="text-muted-foreground">Latency</span>
                                        <span className="font-semibold text-foreground">{card.latency}</span>
                                    </div>
                                    <div className="flex justify-between">
                                        <span className="text-muted-foreground">Ambient Noise</span>
                                        <span className="font-semibold text-foreground">{card.ambient}</span>
                                    </div>
                                </div>
                                <Button
                                    className="w-full"
                                    variant={isActive ? "secondary" : "default"}
                                    disabled={savingStack !== null}
                                    onClick={() => handleApplyStack(card.id)}
                                >
                                    {savingStack === card.id ? (
                                        <>
                                            <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                                            Activating {card.title}...
                                        </>
                                    ) : isActive ? (
                                        `Re-apply ${card.title}`
                                    ) : (
                                        `Activate ${card.title}`
                                    )}
                                </Button>
                            </CardContent>
                        </Card>
                    );
                })}
            </div>
        </div>
    );
}
