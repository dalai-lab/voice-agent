"use client";

import {
    CheckCircle2,
    Globe,
    Loader2,
    Play,
    Search,
    Sparkles,
    Square,
    Volume2,
    Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { client } from "@/client/client.gen";
import { getModelConfigurationV2ApiV1OrganizationsModelConfigurationsV2Get } from "@/client/sdk.gen";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useUserConfig } from "@/context/UserConfigContext";
import { detailFromError } from "@/lib/apiError";
import { useAuth } from "@/lib/auth";

interface VoiceOption {
    voice_id: string;
    name: string;
    accent: string;
    gender: "Female" | "Male";
    description: string;
    tags: string[];
    previewLang?: string;
}

const SWADESHI_VOICES: VoiceOption[] = [
    { voice_id: "mishka", name: "Ananya", accent: "Indian", gender: "Female", description: "Warm, natural, and reassuring for everyday support & bookings.", tags: ["Support", "Bookings"] },
    { voice_id: "rhea", name: "Kavya", accent: "Indian", gender: "Female", description: "Crisp, articulate, and confident for sales & follow-ups.", tags: ["Sales", "Follow-ups"] },
    { voice_id: "zariya", name: "Neha", accent: "Indian", gender: "Female", description: "Calm, gentle, and composed for healthcare & hospitality.", tags: ["Hospitality", "Care"] },
    { voice_id: "meher", name: "Meera", accent: "Indian", gender: "Female", description: "Polite, welcoming, and clear for front-desk & concierge.", tags: ["Concierge", "Reception"] },
    { voice_id: "kareena", name: "Diya", accent: "Indian", gender: "Female", description: "Energetic, bright, and upbeat for outbound campaigns.", tags: ["Outbound", "Offers"] },
    { voice_id: "inaaya", name: "Sana", accent: "Indian", gender: "Female", description: "Soft, empathetic, and patient for sensitive customer care.", tags: ["Customer Care", "Soft"] },
    { voice_id: "vyom", name: "Arjun", accent: "Indian", gender: "Male", description: "Deep, steady, and authoritative for finance & enterprise.", tags: ["Finance", "Enterprise"] },
    { voice_id: "reyansh", name: "Rohan", accent: "Indian", gender: "Male", description: "Friendly, conversational, and engaging for product demos.", tags: ["Demos", "Sales"] },
    { voice_id: "ahan", name: "Kabir", accent: "Indian", gender: "Male", description: "Calm, trustworthy, and clear for verification & support.", tags: ["Verification", "Support"] },
    { voice_id: "aayan", name: "Vikram", accent: "Indian", gender: "Male", description: "Sharp, dynamic, and persuasive for lead qualification.", tags: ["Qualification", "Outbound"] },
];

const PASSPORT_VOICES: VoiceOption[] = [
    { voice_id: "aura-2-thalia-en", name: "Claire", accent: "US English", gender: "Female", description: "Clear, engaging, and versatile for global sales & support.", tags: ["Sales", "Support"], previewLang: "en" },
    { voice_id: "aura-2-helena-en", name: "Elena", accent: "US English", gender: "Female", description: "Warm, attentive, and polished for hospitality & care.", tags: ["Hospitality", "Care"], previewLang: "en" },
    { voice_id: "aura-2-apollo-en", name: "Marcus", accent: "US English", gender: "Male", description: "Confident, smooth, and persuasive for demos & follow-ups.", tags: ["Demos", "Sales"], previewLang: "en" },
    { voice_id: "aura-2-orion-en", name: "David", accent: "US English", gender: "Male", description: "Calm, composed, and executive for enterprise & finance.", tags: ["Enterprise", "Finance"], previewLang: "en" },
    { voice_id: "aura-2-draco-en", name: "Arthur", accent: "UK English", gender: "Male", description: "Refined British accent for concierge, banking & B2B.", tags: ["British", "B2B"], previewLang: "en" },
    { voice_id: "aura-2-pandora-en", name: "Charlotte", accent: "UK English", gender: "Female", description: "Polished British tone for customer care & bookings.", tags: ["British", "Support"], previewLang: "en" },
    { voice_id: "aura-2-hyperion-en", name: "Liam", accent: "Australian", gender: "Male", description: "Friendly Australian accent for sales & onboarding.", tags: ["Australian", "Sales"], previewLang: "en" },
    { voice_id: "aura-2-celeste-es", name: "Sofia", accent: "Spanish", gender: "Female", description: "Natural Spanish voice for global & LATAM callers.", tags: ["Spanish", "Support"], previewLang: "es" },
    { voice_id: "aura-2-nestor-es", name: "Mateo", accent: "Spanish", gender: "Male", description: "Warm Spanish voice for bookings & follow-ups.", tags: ["Spanish", "Sales"], previewLang: "es" },
    { voice_id: "aura-2-agathe-fr", name: "Camille", accent: "French", gender: "Female", description: "Crisp, natural French voice for European callers.", tags: ["French", "Concierge"], previewLang: "fr" },
    { voice_id: "aura-2-viktoria-de", name: "Hannah", accent: "German", gender: "Female", description: "Clear, professional German voice for enterprise support.", tags: ["German", "Enterprise"], previewLang: "de" },
];

const PREVIEW_LANGUAGES: Array<{ code: string; label: string }> = [
    { code: "en", label: "English" },
    { code: "hi", label: "Hindi" },
    { code: "or", label: "Odia" },
    { code: "bn", label: "Bengali" },
    { code: "ta", label: "Tamil" },
    { code: "te", label: "Telugu" },
    { code: "mr", label: "Marathi" },
    { code: "gu", label: "Gujarati" },
    { code: "kn", label: "Kannada" },
    { code: "ml", label: "Malayalam" },
    { code: "pa", label: "Punjabi" },
];

const ORB_GRADIENTS = [
    "from-amber-400 via-orange-500 to-rose-500",
    "from-sky-400 via-blue-500 to-indigo-600",
    "from-emerald-400 via-teal-500 to-cyan-600",
    "from-violet-400 via-purple-500 to-fuchsia-600",
    "from-rose-400 via-pink-500 to-orange-500",
];

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function getStackSummary(config: Record<string, unknown> | null) {
    const byok = asRecord(config?.byok);
    const pipeline = asRecord(byok.pipeline);
    const llm = asRecord(pipeline.llm);
    const tts = asRecord(pipeline.tts);
    const stt = asRecord(pipeline.stt);
    const tier = config?.stack_tier;

    const ttsProvider = typeof tts.provider === "string" ? tts.provider : "deepgram";
    const sttProvider = typeof stt.provider === "string" ? stt.provider : "deepgram";
    const llmProvider = typeof llm.provider === "string" ? llm.provider : "sarvam";
    const currentVoice = typeof tts.voice === "string" ? tts.voice : "";

    let stackName = "Custom";
    let listener = sttProvider;
    let voiceEngine = ttsProvider;
    let brain = llmProvider === "sarvam" ? "Guru" : llmProvider;
    const isPro = tier === "pro";

    if (llmProvider === "sarvam" && ttsProvider === "smallest" && sttProvider === "sarvam") {
        stackName = isPro ? "Swadeshi Pro" : "Swadeshi";
        listener = "Samajh";
        voiceEngine = "Awaaz";
        brain = "Guru";
    } else if (llmProvider === "sarvam" && ttsProvider === "deepgram" && sttProvider === "deepgram") {
        stackName = isPro ? "Passport Pro" : "Passport";
        listener = "Clarity";
        voiceEngine = "Echo";
        brain = "Guru";
    }

    return {
        stackName,
        listener,
        voiceEngine,
        brain,
        isPro,
        isStandard: tier === "standard",
        ttsProvider,
        currentVoice,
    };
}

export default function VoiceStudioPage() {
    const auth = useAuth();
    const { refreshConfig } = useUserConfig();
    const hasFetched = useRef(false);

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [config, setConfig] = useState<Record<string, unknown> | null>(null);
    const [selectedVoice, setSelectedVoice] = useState<string>("");
    const [searchQuery, setSearchQuery] = useState("");
    const [genderFilter, setGenderFilter] = useState<"All" | "Female" | "Male">("All");
    const [previewLang, setPreviewLang] = useState<string>("en");
    const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);

    useEffect(() => {
        return () => {
            if (audioRef.current) {
                audioRef.current.pause();
                audioRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        if (auth.loading || !auth.user || hasFetched.current) return;
        hasFetched.current = true;

        const load = async () => {
            setLoading(true);
            setError(null);
            try {
                const cfgRes = await getModelConfigurationV2ApiV1OrganizationsModelConfigurationsV2Get();
                if (cfgRes.error || !cfgRes.data) {
                    setError(detailFromError(cfgRes.error, "Failed to load Voice Studio configuration"));
                    setLoading(false);
                    return;
                }
                const activeCfg = asRecord(cfgRes.data.configuration ?? cfgRes.data.effective_configuration);
                setConfig(activeCfg);
                const summary = getStackSummary(activeCfg);
                setSelectedVoice(summary.currentVoice);
            } catch (err) {
                setError(err instanceof Error ? err.message : "Failed to load Voice Studio");
            } finally {
                setLoading(false);
            }
        };

        void load();
    }, [auth.loading, auth.user]);

    const summary = useMemo(() => getStackSummary(config), [config]);

    const curatedVoices = useMemo(() => {
        return summary.ttsProvider === "deepgram" ? PASSPORT_VOICES : SWADESHI_VOICES;
    }, [summary.ttsProvider]);

    const currentVoiceLabel = useMemo(() => {
        const match = curatedVoices.find((v) => v.voice_id === summary.currentVoice);
        return match ? match.name : summary.currentVoice || "Default Voice";
    }, [curatedVoices, summary.currentVoice]);

    const selectedVoiceLabel = useMemo(() => {
        const match = curatedVoices.find((v) => v.voice_id === selectedVoice);
        return match ? match.name : selectedVoice;
    }, [curatedVoices, selectedVoice]);

    const filteredVoices = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return curatedVoices.filter((v) => {
            if (genderFilter !== "All" && v.gender !== genderFilter) return false;
            if (!q) return true;
            return (
                v.name.toLowerCase().includes(q) ||
                v.accent.toLowerCase().includes(q) ||
                v.gender.toLowerCase().includes(q) ||
                v.description.toLowerCase().includes(q) ||
                v.tags.some((t) => t.toLowerCase().includes(q))
            );
        });
    }, [curatedVoices, searchQuery, genderFilter]);

    const handleTogglePreview = (e: React.MouseEvent, voice: VoiceOption) => {
        e.stopPropagation();
        const voiceId = voice.voice_id;
        if (playingVoiceId === voiceId) {
            audioRef.current?.pause();
            audioRef.current = null;
            setPlayingVoiceId(null);
            return;
        }
        if (audioRef.current) {
            audioRef.current.pause();
        }
        const langCode = voice.previewLang ?? previewLang;
        const audio = new Audio(`/voice-previews/${encodeURIComponent(voiceId)}/${encodeURIComponent(langCode)}.mp3`);
        audioRef.current = audio;
        setPlayingVoiceId(voiceId);
        audio.onended = () => setPlayingVoiceId(null);
        audio.onerror = () => setPlayingVoiceId(null);
        void audio.play().catch(() => setPlayingVoiceId(null));
    };

    const handleSaveVoice = async () => {
        if (!selectedVoice) return;
        setSaving(true);
        setError(null);
        setNotice(null);
        try {
            const res = await client.post({
                url: "/api/v1/organizations/model-configurations/v2/set-voice",
                body: { voice: selectedVoice },
                headers: { "Content-Type": "application/json" },
            });
            if (res.error || !res.data) {
                throw new Error(detailFromError(res.error, "Failed to update organization voice"));
            }
            const nextCfg = asRecord((res.data as any).configuration ?? (res.data as any).effective_configuration);
            setConfig(nextCfg);
            await refreshConfig();
            setNotice(`Voice updated to "${selectedVoiceLabel}" for all agents.`);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Failed to save voice");
        } finally {
            setSaving(false);
        }
    };

    if (loading) {
        return (
            <div className="container mx-auto max-w-6xl space-y-6 px-6 py-8">
                <Skeleton className="h-10 w-64" />
                <Skeleton className="h-28 w-full rounded-2xl" />
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                    <Skeleton className="h-48 w-full rounded-2xl" />
                    <Skeleton className="h-48 w-full rounded-2xl" />
                    <Skeleton className="h-48 w-full rounded-2xl" />
                </div>
            </div>
        );
    }

    const hasUnsavedChange = Boolean(selectedVoice && selectedVoice !== summary.currentVoice);

    return (
        <div className="container mx-auto max-w-6xl space-y-6 px-6 py-8 pb-28">
            {/* Hero / Active Stack Banner */}
            <div className="relative overflow-hidden rounded-2xl border bg-gradient-to-br from-card via-card to-muted/40 p-6 shadow-sm">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                            <h1 className="text-2xl font-bold tracking-tight text-foreground">Voice Studio</h1>
                            <Badge variant="secondary" className="gap-1.5 px-2.5 py-0.5 text-xs font-semibold">
                                {summary.stackName.startsWith("Passport") ? (
                                    <Globe className="h-3.5 w-3.5 text-sky-500" />
                                ) : (
                                    <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                                )}
                                {summary.stackName}
                                {summary.isPro && <Zap className="h-3 w-3 text-amber-500" />}
                            </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">
                            Preview voices in 11 languages and set the default AI voice for every agent in your workspace.
                        </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-background/80 px-4 py-2.5 text-xs backdrop-blur-sm">
                        <div className="flex items-center gap-2">
                            <Volume2 className="h-4 w-4 text-primary" />
                            <div>
                                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Active Voice</div>
                                <div className="font-semibold text-foreground">{currentVoiceLabel}</div>
                            </div>
                        </div>
                        <div className="h-6 w-px bg-border" />
                        <div>
                            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Stack</div>
                            <div className="font-semibold text-foreground">
                                {summary.listener} · {summary.voiceEngine} · {summary.brain}
                            </div>
                        </div>
                        <div className="h-6 w-px bg-border hidden sm:block" />
                        <div className="hidden sm:block">
                            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Speed</div>
                            <div className="font-semibold text-foreground">
                                {summary.isStandard ? "Standard" : "Low Latency"}
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {error && (
                <div className="rounded-xl border border-destructive/20 bg-destructive/10 p-3.5 text-xs font-semibold text-destructive">
                    {error}
                </div>
            )}
            {notice && (
                <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-3.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                    {notice}
                </div>
            )}

            {/* Controls Bar */}
            <div className="flex flex-col gap-3 rounded-xl border bg-card p-3.5">
                {summary.ttsProvider !== "deepgram" && (
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-medium text-muted-foreground mr-1">Preview Language:</span>
                        {PREVIEW_LANGUAGES.map((lang) => (
                            <button
                                key={lang.code}
                                type="button"
                                onClick={() => {
                                    audioRef.current?.pause();
                                    setPlayingVoiceId(null);
                                    setPreviewLang(lang.code);
                                }}
                                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                                    previewLang === lang.code
                                        ? "border-primary bg-primary text-primary-foreground"
                                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                                }`}
                            >
                                {lang.label}
                            </button>
                        ))}
                    </div>
                )}

                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-t border-border/60 pt-3">
                    <div className="flex items-center gap-2">
                        <div className="inline-flex rounded-lg border bg-muted p-0.5">
                            {(["All", "Female", "Male"] as const).map((g) => (
                                <button
                                    key={g}
                                    type="button"
                                    onClick={() => setGenderFilter(g)}
                                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                                        genderFilter === g
                                            ? "bg-background text-foreground shadow-sm"
                                            : "text-muted-foreground hover:text-foreground"
                                    }`}
                                >
                                    {g}
                                </button>
                            ))}
                        </div>
                        <span className="text-xs text-muted-foreground">
                            {filteredVoices.length} {filteredVoices.length === 1 ? "voice" : "voices"}
                        </span>
                    </div>
                    <div className="relative w-full sm:w-64">
                        <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                        <Input
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search name, tone, use-case..."
                            className="h-8 pl-8 text-xs"
                        />
                    </div>
                </div>
            </div>

            {/* Rich Voice Cards Grid */}
            {filteredVoices.length === 0 ? (
                <div className="rounded-2xl border bg-card py-14 text-center text-xs text-muted-foreground">
                    No voices found matching your filter.
                </div>
            ) : (
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                    {filteredVoices.map((voice, idx) => {
                        const isSelected = selectedVoice === voice.voice_id;
                        const isActive = summary.currentVoice === voice.voice_id;
                        const isPlaying = playingVoiceId === voice.voice_id;
                        const gradient = ORB_GRADIENTS[idx % ORB_GRADIENTS.length];

                        return (
                            <div
                                key={voice.voice_id}
                                role="button"
                                tabIndex={0}
                                onClick={() => setSelectedVoice(voice.voice_id)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") setSelectedVoice(voice.voice_id);
                                }}
                                className={`flex cursor-pointer flex-col justify-between gap-4 rounded-xl border bg-card p-4 transition-colors ${
                                    isSelected
                                        ? "border-primary ring-1 ring-primary/30"
                                        : "hover:border-primary/40"
                                }`}
                            >
                                {/* Top Row: Orb + Badges */}
                                <div className="flex items-start justify-between gap-3">
                                    <div className="flex items-center gap-3">
                                        <div
                                            className={`h-10 w-10 shrink-0 rounded-full bg-gradient-to-br ${gradient}`}
                                        />
                                        <div>
                                            <div className="text-base font-semibold tracking-tight text-foreground">
                                                {voice.name}
                                            </div>
                                            <div className="text-[11px] font-medium text-muted-foreground">
                                                {voice.accent} · {voice.gender}
                                            </div>
                                        </div>
                                    </div>

                                    {isActive ? (
                                        <Badge variant="default" className="gap-1 text-[10px]">
                                            <CheckCircle2 className="h-3 w-3" /> Active
                                        </Badge>
                                    ) : isSelected ? (
                                        <Badge variant="secondary" className="text-[10px]">
                                            Selected
                                        </Badge>
                                    ) : null}
                                </div>

                                {/* Description + Tags */}
                                <div className="space-y-2.5">
                                    <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                                        {voice.description}
                                    </p>
                                    <div className="flex flex-wrap gap-1.5">
                                        {voice.tags.map((tag) => (
                                            <span
                                                key={tag}
                                                className="rounded-md bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
                                            >
                                                {tag}
                                            </span>
                                        ))}
                                    </div>
                                </div>

                                {/* Bottom Action Row */}
                                <div className="flex items-center justify-between border-t border-border/60 pt-3">
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant={isPlaying ? "default" : "outline"}
                                        onClick={(e) => handleTogglePreview(e, voice)}
                                        className="h-8 gap-1.5 rounded-lg px-3 text-xs"
                                    >
                                        {isPlaying ? (
                                            <>
                                                <Square className="h-3 w-3 fill-current" /> Stop
                                            </>
                                        ) : (
                                            <>
                                                <Play className="h-3 w-3 fill-current" /> Preview
                                            </>
                                        )}
                                    </Button>

                                    <span className="text-[11px] font-semibold text-primary">
                                        {isActive ? "In Use" : isSelected ? "Ready to Save" : "Select"}
                                    </span>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* Floating Save Bar when a new voice is selected */}
            {hasUnsavedChange && (
                <div className="fixed bottom-5 left-1/2 z-50 flex w-[92%] max-w-xl -translate-x-1/2 items-center justify-between gap-4 rounded-2xl border bg-background/95 px-5 py-3 shadow-xl backdrop-blur-md">
                    <div className="text-xs">
                        <span className="text-muted-foreground">Selected voice: </span>
                        <span className="font-semibold text-foreground">{selectedVoiceLabel}</span>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setSelectedVoice(summary.currentVoice)}
                            disabled={saving}
                            className="h-8 text-xs"
                        >
                            Cancel
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            onClick={handleSaveVoice}
                            disabled={saving}
                            className="h-8 text-xs"
                        >
                            {saving ? (
                                <>
                                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                                    Applying...
                                </>
                            ) : (
                                "Apply"
                            )}
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
}
