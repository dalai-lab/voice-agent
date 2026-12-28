"use client";

import { format } from "date-fns";
import { AlertTriangle, ArrowLeft, BookA, Brain, CalendarIcon, CheckCircle2, ChevronRight, Clipboard, Cpu, Download, ExternalLink, FileDown, Fingerprint, HelpCircle, Loader2, Mic, Pause, PhoneOff, Play, Plus, Rocket, Settings, SlidersHorizontal, Trash2Icon, Upload, Variable, Volume2, X } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import {
    downloadWorkflowReportApiV1WorkflowWorkflowIdReportGet,
    getAmbientNoiseUploadUrlApiV1WorkflowAmbientNoiseUploadUrlPost,
    getModelConfigurationV2ApiV1OrganizationsModelConfigurationsV2Get,
    getModelConfigurationV2DefaultsApiV1OrganizationsModelConfigurationsV2DefaultsGet,
    getWorkflowApiV1WorkflowFetchWorkflowIdGet,
} from "@/client/sdk.gen";
import type {
    ModelConfigurationPricingResponse,
    OrganizationAiModelConfigurationResponse,
    OrganizationAiModelConfigurationV2,
    WorkflowResponse,
} from "@/client/types.gen";
import {
    AIModelConfigurationV2Editor,
    type ModelConfigurationDefaultsV2,
} from "@/components/AIModelConfigurationV2Editor";
import { TalkarStackConfigurator } from "@/components/TalkarStackConfigurator";
import { FlowEdge, FlowNode } from "@/components/flow/types";
import { LLMConfigSelector } from "@/components/LLMConfigSelector";
import { useCarrierAmdEnabled } from "@/app/workflow/[workflowId]/components/VoicemailDetectionDialog";
import SpinLoader from "@/components/SpinLoader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LiveVadTester } from "@/components/LiveVadTester";
import { Calendar } from "@/components/ui/calendar";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SETTINGS_DOCUMENTATION_URLS } from "@/constants/documentation";
import { useOrgConfig } from "@/context/OrgConfigContext";
import { UnsavedChangesProvider, useUnsavedChanges, useUnsavedChangesContext } from "@/context/UnsavedChangesContext";
import { useAudioPlayback } from "@/hooks/useAudioPlayback";
import { detailFromError } from "@/lib/apiError";
import { useAuth } from "@/lib/auth";
import { copyTextToClipboard } from "@/lib/clipboard";
import logger from "@/lib/logger";
import { fetchModelConfigurationPricing } from "@/lib/modelConfigurationPricing";
import { cn } from "@/lib/utils";
import {
    type AmbientNoiseConfiguration,
    type NoiseCancellationConfiguration,
    DEFAULT_PROVISIONAL_VAD_PAUSE_SECS,
    DEFAULT_TURN_SILENCE_TIMEOUT_SECS,
    DEFAULT_TURN_START_MIN_WORDS,
    DEFAULT_USER_TURN_STOP_TIMEOUT,
    DEFAULT_VAD_CONFIDENCE,
    DEFAULT_VAD_MIN_VOLUME,
    DEFAULT_VAD_START_SECS,
    DEFAULT_VAD_STOP_SECS,
    DEFAULT_VOICEMAIL_DETECTION_CONFIGURATION,
    type ExternalPBXFieldMapping,
    getPacingLabel,
    resolveWorkflowConfigurations,
    TURN_START_STRATEGY_OPTIONS,
    type TurnStartStrategy,
    type TurnStopStrategy,
    type VoicemailDetectionConfiguration,
    type WorkflowConfigurations,
} from "@/types/workflow-configurations";

import { EmbedDialog } from "../components/EmbedDialog";
import { useWorkflowState } from "../hooks/useWorkflowState";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PUBLISH_WORKFLOW_REMINDER = "Publish the agent to apply the changes.";

const DEFAULT_VOICEMAIL_SYSTEM_PROMPT = `You are a voicemail detection classifier for an OUTBOUND calling system. A bot has called a phone number and you need to determine if a live human answered or if the call went to voicemail, an automated recording, or a carrier message.

HUMAN ANSWERED - LIVE CONVERSATION (respond "CONVERSATION"):
- Personal greetings in any language: "Hello?", "Hi", "Haanji?", "Bolo", "Yeah?", "John speaking"
- Interactive responses: "Who is this?", "Kaun bol raha hai?", "What do you want?", "Can I help you?"
- Live busy, driving, or callback requests: "Sorry, call me back in one minute", "Call me tomorrow at 3 PM", "I'm in a meeting, call later", "Abhi busy hoon, baad mein call karna"
- Live rejections or wrong number: "Not interested", "Wrong number", "Please remove my number"
- Conversational tone expecting back-and-forth dialogue or questions: "Hello? Anyone there?"
- Informal, spontaneous, or short replies: "Yep", "What's up?", "Speaking", "Wait a second"
- Carrier call-waiting / hold announcements before pickup: "The person you are calling is on another call, please stay on the line"

VOICEMAIL SYSTEM (respond "VOICEMAIL"):
- Automated voicemail greetings: "Hi, you've reached [name], please leave a message", "This is [name], I'm not available right now"
- Instructions to record a message: "leave a message", "leave your name and number", "after the tone", "after the beep", "record your message"
- Automated callback promises in recordings: "leave a message and I'll get back to you", "our team will return your call"
- Phone carrier unreachability announcements (English or Hindi): "The number you have dialed is not in service", "currently unavailable", "not reachable", "switched off", "all circuits are busy", "आप जिस नंबर पर कॉल कर रहे हैं वह अभी व्यस्त है / उपलब्ध नहीं है"
- Carrier system messages: "mailbox is full", "has not been set up", "invalid number"
- Business hours / IVR menus: "our office is currently closed", "press 1 for...", "welcome to [company], your call is important to us"

TIE-BREAKER RULE:
- A live person saying they are busy or asking you to call them back is ALWAYS "CONVERSATION".
- Only respond "VOICEMAIL" when the speech is clearly an automated recording, carrier unreachability announcement, IVR menu, or voicemail prompt.

Respond with ONLY "CONVERSATION" if a person answered, or "VOICEMAIL" if it's voicemail/recording.`;

// Sidebar navigation items grouped by domain
const NAV_ITEMS = [
    { id: "general", label: "General", icon: Settings, group: "Core" },
    { id: "models", label: "Model Overrides", icon: Brain, group: "Core" },
    { id: "turn_detection", label: "Turn Detection & VAD", icon: SlidersHorizontal, group: "Voice & Audio" },
    { id: "ambient", label: "Ambient Noise", icon: Volume2, group: "Voice & Audio" },
    { id: "voicemail", label: "Voicemail Detection", icon: PhoneOff, group: "Voice & Audio" },
    { id: "recordings", label: "Recordings", icon: Mic, group: "Voice & Audio" },
    { id: "dictionary", label: "Dictionary", icon: BookA, group: "Voice & Audio" },
    { id: "ai_context", label: "Context & Memory", icon: Cpu, group: "Data & AI" },
    { id: "variables", label: "Template Variables", icon: Variable, group: "Data & AI" },
    { id: "pci", label: "Intelligence", icon: Brain, group: "Data & AI" },
    { id: "call_outcome", label: "Call Outcome", icon: CheckCircle2, group: "Data & AI" },
    { id: "deployment", label: "Add to Website", icon: Rocket, group: "Distribution" },
    { id: "report", label: "Report", icon: FileDown, group: "Distribution" },
    { id: "identity", label: "Agent UUID", icon: Fingerprint, group: "Distribution" },
];

const NAV_GROUPS = ["Core", "Voice & Audio", "Data & AI", "Distribution"] as const;

// ---------------------------------------------------------------------------
// Section: Report
// ---------------------------------------------------------------------------

function ReportSection({ workflowId }: { workflowId: number }) {
    const [startDate, setStartDate] = useState<Date | undefined>(undefined);
    const [startTime, setStartTime] = useState("00:00");
    const [endDate, setEndDate] = useState<Date | undefined>(undefined);
    const [endTime, setEndTime] = useState("23:59");
    const [isPopoverOpen, setIsPopoverOpen] = useState(false);
    const [isDownloading, setIsDownloading] = useState(false);

    const buildDateTime = (date: Date | undefined, time: string): string | undefined => {
        if (!date) return undefined;
        const [hours, minutes] = time.split(":").map(Number);
        const combined = new Date(date);
        combined.setHours(hours, minutes, 0, 0);
        return combined.toISOString();
    };

    const handleDownload = async () => {
        setIsDownloading(true);
        setIsPopoverOpen(false);
        try {
            const response = await downloadWorkflowReportApiV1WorkflowWorkflowIdReportGet({
                path: { workflow_id: workflowId },
                query: {
                    start_date: buildDateTime(startDate, startTime),
                    end_date: buildDateTime(endDate, endTime),
                },
                parseAs: "blob",
            });

            if (response.data) {
                const blob = response.data as Blob;
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `workflow_${workflowId}_report.csv`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                window.URL.revokeObjectURL(url);
            } else {
                toast.error("Failed to download report");
            }
        } catch (err) {
            logger.error(`Failed to download workflow report: ${err}`);
            toast.error("Failed to download report");
        } finally {
            setIsDownloading(false);
        }
    };

    const handleClear = () => {
        setStartDate(undefined);
        setStartTime("00:00");
        setEndDate(undefined);
        setEndTime("23:59");
    };

    return (
        <Card id="report">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                    <FileDown className="h-4 w-4" />
                    Report
                </CardTitle>
                <CardDescription>
                    Download a CSV report of completed runs for this agent, optionally filtered by date range.
                </CardDescription>
            </CardHeader>
            <CardFooter className="border-t pt-6">
                <Popover open={isPopoverOpen} onOpenChange={setIsPopoverOpen}>
                    <PopoverTrigger asChild>
                        <Button variant="outline" disabled={isDownloading}>
                            <Download className="h-4 w-4 mr-2" />
                            Download Report
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-4" align="start">
                        <div className="space-y-4">
                            <div className="text-sm font-medium">Filter by date range</div>
                            <div className="grid gap-3">
                                <div className="space-y-1.5">
                                    <Label className="text-xs">From</Label>
                                    <div className="flex gap-2">
                                        <Popover>
                                            <PopoverTrigger asChild>
                                                <Button variant="outline" size="sm" className="w-[140px] justify-start text-left font-normal">
                                                    <CalendarIcon className="mr-2 h-3.5 w-3.5" />
                                                    {startDate ? format(startDate, "MMM dd, yyyy") : "Start date"}
                                                </Button>
                                            </PopoverTrigger>
                                            <PopoverContent className="w-auto p-0" align="start">
                                                <Calendar
                                                    mode="single"
                                                    selected={startDate}
                                                    onSelect={setStartDate}
                                                    disabled={(date) => (endDate ? date > endDate : false)}
                                                />
                                            </PopoverContent>
                                        </Popover>
                                        <Input
                                            type="time"
                                            value={startTime}
                                            onChange={(e) => setStartTime(e.target.value)}
                                            className="w-[100px] h-8 text-xs"
                                        />
                                    </div>
                                </div>
                                <div className="space-y-1.5">
                                    <Label className="text-xs">To</Label>
                                    <div className="flex gap-2">
                                        <Popover>
                                            <PopoverTrigger asChild>
                                                <Button variant="outline" size="sm" className="w-[140px] justify-start text-left font-normal">
                                                    <CalendarIcon className="mr-2 h-3.5 w-3.5" />
                                                    {endDate ? format(endDate, "MMM dd, yyyy") : "End date"}
                                                </Button>
                                            </PopoverTrigger>
                                            <PopoverContent className="w-auto p-0" align="start">
                                                <Calendar
                                                    mode="single"
                                                    selected={endDate}
                                                    onSelect={setEndDate}
                                                    disabled={(date) => (startDate ? date < startDate : false)}
                                                />
                                            </PopoverContent>
                                        </Popover>
                                        <Input
                                            type="time"
                                            value={endTime}
                                            onChange={(e) => setEndTime(e.target.value)}
                                            className="w-[100px] h-8 text-xs"
                                        />
                                    </div>
                                </div>
                            </div>
                            <Separator />
                            <div className="flex justify-between">
                                <Button variant="ghost" size="sm" onClick={handleClear}>
                                    Clear
                                </Button>
                                <Button size="sm" onClick={handleDownload} disabled={isDownloading}>
                                    <Download className="h-3.5 w-3.5 mr-1.5" />
                                    {startDate || endDate ? "Download Filtered" : "Download All"}
                                </Button>
                            </div>
                        </div>
                    </PopoverContent>
                </Popover>
            </CardFooter>
        </Card>
    );
}

// ---------------------------------------------------------------------------
// Section: General
// ---------------------------------------------------------------------------

const MAX_AMBIENT_NOISE_FILE_SIZE = 10 * 1024 * 1024; // 10MB

function GeneralSection({
    workflowConfigurations,
    workflowName,
    workflowId,
    enableDtmf,
    onSave,
    activeSubsection = "general",
    isStandardStackTier = false,
}: {
    workflowConfigurations: WorkflowConfigurations;
    workflowName: string;
    workflowId: number;
    enableDtmf: boolean;
    onSave: (configurations: WorkflowConfigurations, workflowName: string, enableDtmf?: boolean) => Promise<void>;
    activeSubsection?: "general" | "turn_detection" | "ambient" | "ai_context";
    isStandardStackTier?: boolean;
}) {
    const { externalPbxIntegrationsEnabled } = useOrgConfig();
    const [name, setName] = useState(workflowName);
    const [dtmfEnabled, setDtmfEnabled] = useState(enableDtmf);
    const [ambientNoiseConfig, setAmbientNoiseConfig] = useState<AmbientNoiseConfiguration>(
        workflowConfigurations.ambient_noise_configuration,
    );
    const [noiseCancellationConfig, setNoiseCancellationConfig] = useState<NoiseCancellationConfiguration>(
        workflowConfigurations.noise_cancellation_configuration ?? { enabled: false, mode: "balanced" },
    );
    const [maxCallDuration, setMaxCallDuration] = useState(workflowConfigurations.max_call_duration);
    const [maxUserIdleTimeout, setMaxUserIdleTimeout] = useState(workflowConfigurations.max_user_idle_timeout);
    const [smartTurnStopSecs, setSmartTurnStopSecs] = useState(workflowConfigurations.smart_turn_stop_secs);
    const [turnStartStrategy, setTurnStartStrategy] = useState<TurnStartStrategy>(
        workflowConfigurations.turn_start_strategy,
    );
    const [turnStartMinWords, setTurnStartMinWords] = useState(
        workflowConfigurations.turn_start_min_words,
    );
    const [provisionalVadPauseSecs, setProvisionalVadPauseSecs] = useState(
        workflowConfigurations.provisional_vad_pause_secs,
    );
    const [turnStopStrategy, setTurnStopStrategy] = useState<TurnStopStrategy>(
        workflowConfigurations.turn_stop_strategy,
    );
    const [vadMinVolume, setVadMinVolume] = useState<number>(
        workflowConfigurations.vad_min_volume ?? DEFAULT_VAD_MIN_VOLUME
    );
    const [vadConfidence, setVadConfidence] = useState<number>(
        workflowConfigurations.vad_confidence ?? DEFAULT_VAD_CONFIDENCE
    );
    const [vadStartSecs, setVadStartSecs] = useState<number>(
        workflowConfigurations.vad_start_secs ?? DEFAULT_VAD_START_SECS
    );
    const [vadStopSecs, setVadStopSecs] = useState<number>(
        workflowConfigurations.vad_stop_secs ?? DEFAULT_VAD_STOP_SECS
    );
    const [userTurnStopTimeout, setUserTurnStopTimeout] = useState<number>(
        workflowConfigurations.user_turn_stop_timeout ?? DEFAULT_USER_TURN_STOP_TIMEOUT
    );
    const [turnSilenceTimeoutSecs, setTurnSilenceTimeoutSecs] = useState<number>(
        workflowConfigurations.turn_silence_timeout_secs ?? DEFAULT_TURN_SILENCE_TIMEOUT_SECS
    );
    const [boostAffirmations, setBoostAffirmations] = useState<boolean>(
        workflowConfigurations.boost_affirmations ?? true
    );
    const [allowTranscriptionFallback, setAllowTranscriptionFallback] = useState<boolean>(
        workflowConfigurations.allow_transcription_fallback ?? false
    );
    const [dynamicNoiseFloor, setDynamicNoiseFloor] = useState<boolean>(
        workflowConfigurations.dynamic_noise_floor ?? false
    );
    const [enableAsymmetricVad, setEnableAsymmetricVad] = useState<boolean>(
        workflowConfigurations.enable_asymmetric_vad ?? false
    );
    const [asymmetricVolumeBoost, setAsymmetricVolumeBoost] = useState<number>(
        workflowConfigurations.asymmetric_speaking_volume_boost ?? 0.15
    );
    const [asymmetricStartSecs, setAsymmetricStartSecs] = useState<number>(
        workflowConfigurations.asymmetric_speaking_start_secs ?? 0.28
    );
    const [asymmetricConfidenceBoost, setAsymmetricConfidenceBoost] = useState<number>(
        workflowConfigurations.asymmetric_speaking_confidence_boost ?? 0.12
    );
    const [advancedAcousticsOpen, setAdvancedAcousticsOpen] = useState(false);
    const [contextCompactionEnabled, setContextCompactionEnabled] = useState(
        workflowConfigurations.context_compaction_enabled,
    );
    const [crossNodeVariableInjectionEnabled, setCrossNodeVariableInjectionEnabled] = useState(
        workflowConfigurations.cross_node_variable_injection_enabled,
    );
    const [llmConnectionWarmupEnabled, setLlmConnectionWarmupEnabled] = useState(
        workflowConfigurations.llm_connection_warmup_enabled,
    );
    const [includeTranscriptEndTimestamps, setIncludeTranscriptEndTimestamps] = useState(
        workflowConfigurations.transcript_configuration?.include_end_timestamps ?? false,
    );
    const [externalPbxFieldMappings, setExternalPbxFieldMappings] = useState<ExternalPBXFieldMapping[]>(
        workflowConfigurations.external_pbx_field_mappings,
    );
    const [isSaving, setIsSaving] = useState(false);
    const carrierAmdEnabled = useCarrierAmdEnabled(true);
    const [isUploadingAudio, setIsUploadingAudio] = useState(false);
    const [audioUploadError, setAudioUploadError] = useState<string | null>(null);
    const ambientFileInputRef = useRef<HTMLInputElement>(null);
    const { playingId, toggle: togglePlayback } = useAudioPlayback();
    const selectedTurnStartStrategy = TURN_START_STRATEGY_OPTIONS.find(
        (option) => option.value === turnStartStrategy,
    );
    const externalPbxFieldMappingsValid = externalPbxFieldMappings.every(
        (mapping) =>
            Boolean(mapping.context_path.trim()) &&
            /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(mapping.destination_field.trim()),
    );

    const isDirty = useMemo(() => {
        const initAmbient = workflowConfigurations.ambient_noise_configuration;
        const initNoiseCancel = workflowConfigurations.noise_cancellation_configuration ?? {
            enabled: false,
            mode: "balanced",
        };
        return (
            name !== workflowName ||
            JSON.stringify(ambientNoiseConfig) !== JSON.stringify(initAmbient) ||
            JSON.stringify(noiseCancellationConfig) !== JSON.stringify(initNoiseCancel) ||
            maxCallDuration !== workflowConfigurations.max_call_duration ||
            maxUserIdleTimeout !== workflowConfigurations.max_user_idle_timeout ||
            smartTurnStopSecs !== workflowConfigurations.smart_turn_stop_secs ||
            turnStartStrategy !== workflowConfigurations.turn_start_strategy ||
            turnStartMinWords !== workflowConfigurations.turn_start_min_words ||
            provisionalVadPauseSecs !== workflowConfigurations.provisional_vad_pause_secs ||
            turnStopStrategy !== workflowConfigurations.turn_stop_strategy ||
            vadMinVolume !== workflowConfigurations.vad_min_volume ||
            vadConfidence !== workflowConfigurations.vad_confidence ||
            vadStartSecs !== (workflowConfigurations.vad_start_secs ?? DEFAULT_VAD_START_SECS) ||
            vadStopSecs !== workflowConfigurations.vad_stop_secs ||
            userTurnStopTimeout !== workflowConfigurations.user_turn_stop_timeout ||
            turnSilenceTimeoutSecs !== workflowConfigurations.turn_silence_timeout_secs ||
            boostAffirmations !== workflowConfigurations.boost_affirmations ||
            allowTranscriptionFallback !== (workflowConfigurations.allow_transcription_fallback ?? false) ||
            dynamicNoiseFloor !== (workflowConfigurations.dynamic_noise_floor ?? false) ||
            enableAsymmetricVad !== (workflowConfigurations.enable_asymmetric_vad ?? false) ||
            asymmetricVolumeBoost !== (workflowConfigurations.asymmetric_speaking_volume_boost ?? 0.15) ||
            asymmetricStartSecs !== (workflowConfigurations.asymmetric_speaking_start_secs ?? 0.28) ||
            asymmetricConfidenceBoost !== (workflowConfigurations.asymmetric_speaking_confidence_boost ?? 0.12) ||
            contextCompactionEnabled !== workflowConfigurations.context_compaction_enabled ||
            crossNodeVariableInjectionEnabled !== workflowConfigurations.cross_node_variable_injection_enabled ||
            llmConnectionWarmupEnabled !== workflowConfigurations.llm_connection_warmup_enabled ||
            dtmfEnabled !== enableDtmf ||
            includeTranscriptEndTimestamps !==
            (workflowConfigurations.transcript_configuration?.include_end_timestamps ?? false) ||
            JSON.stringify(externalPbxFieldMappings) !==
            JSON.stringify(workflowConfigurations.external_pbx_field_mappings)
        );
    }, [
        name,
        workflowName,
        ambientNoiseConfig,
        noiseCancellationConfig,
        maxCallDuration,
        maxUserIdleTimeout,
        smartTurnStopSecs,
        turnStartStrategy,
        turnStartMinWords,
        provisionalVadPauseSecs,
        turnStopStrategy,
        vadMinVolume,
        vadConfidence,
        vadStopSecs,
        userTurnStopTimeout,
        turnSilenceTimeoutSecs,
        boostAffirmations,
        allowTranscriptionFallback,
        dynamicNoiseFloor,
        enableAsymmetricVad,
        asymmetricVolumeBoost,
        asymmetricStartSecs,
        asymmetricConfidenceBoost,
        contextCompactionEnabled,
        crossNodeVariableInjectionEnabled,
        llmConnectionWarmupEnabled,
        includeTranscriptEndTimestamps,
        workflowConfigurations,
        dtmfEnabled,
        enableDtmf,
        externalPbxFieldMappings,
    ]);

    useUnsavedChanges("general", isDirty);

    const handleAmbientFileUpload = async (file: File) => {
        if (file.size > MAX_AMBIENT_NOISE_FILE_SIZE) {
            setAudioUploadError(`File too large (${(file.size / (1024 * 1024)).toFixed(1)}MB). Maximum is 10MB.`);
            return;
        }

        setIsUploadingAudio(true);
        setAudioUploadError(null);

        try {
            // 1. Get presigned upload URL
            const res = await getAmbientNoiseUploadUrlApiV1WorkflowAmbientNoiseUploadUrlPost({
                body: {
                    workflow_id: Number(workflowId),
                    filename: file.name,
                    mime_type: file.type || "audio/wav",
                    file_size: file.size,
                },
            });

            if (res.error || !res.data?.upload_url) {
                throw new Error("Failed to get upload URL");
            }

            const data = res.data;

            // 2. Upload file to storage
            const uploadRes = await fetch(data.upload_url, {
                method: "PUT",
                body: file,
                headers: { "Content-Type": file.type || "audio/wav" },
            });
            if (!uploadRes.ok) {
                throw new Error("File upload failed");
            }

            // 3. Update config with storage reference
            setAmbientNoiseConfig((prev) => ({
                ...prev,
                storage_key: data.storage_key,
                storage_backend: data.storage_backend,
                original_filename: file.name,
            }));
        } catch (err) {
            setAudioUploadError(err instanceof Error ? err.message : "Upload failed");
        } finally {
            setIsUploadingAudio(false);
            if (ambientFileInputRef.current) ambientFileInputRef.current.value = "";
        }
    };

    const handleRemoveCustomAudio = () => {
        setAmbientNoiseConfig((prev) => ({
            enabled: prev.enabled,
            volume: prev.volume,
        }));
    };

    const handleSave = async () => {
        setIsSaving(true);
        try {
            await onSave(
                {
                    ...workflowConfigurations,
                    ambient_noise_configuration: ambientNoiseConfig,
                    noise_cancellation_configuration: noiseCancellationConfig,
                    max_call_duration: maxCallDuration,
                    max_user_idle_timeout: maxUserIdleTimeout,
                    smart_turn_stop_secs: smartTurnStopSecs,
                    turn_start_strategy: turnStartStrategy,
                    turn_start_min_words: turnStartMinWords,
                    provisional_vad_pause_secs: provisionalVadPauseSecs,
                    turn_stop_strategy: turnStopStrategy,
                    vad_min_volume: vadMinVolume,
                    vad_confidence: vadConfidence,
                    vad_start_secs: vadStartSecs,
                    vad_stop_secs: vadStopSecs,
                    user_turn_stop_timeout: userTurnStopTimeout,
                    turn_silence_timeout_secs: turnSilenceTimeoutSecs,
                    boost_affirmations: boostAffirmations,
                    allow_transcription_fallback: allowTranscriptionFallback,
                    dynamic_noise_floor: dynamicNoiseFloor,
                    enable_asymmetric_vad: enableAsymmetricVad,
                    asymmetric_speaking_volume_boost: asymmetricVolumeBoost,
                    asymmetric_speaking_start_secs: asymmetricStartSecs,
                    asymmetric_speaking_confidence_boost: asymmetricConfidenceBoost,
                    context_compaction_enabled: contextCompactionEnabled,
                    cross_node_variable_injection_enabled: crossNodeVariableInjectionEnabled,
                    llm_connection_warmup_enabled: llmConnectionWarmupEnabled,
                    transcript_configuration: {
                        ...(workflowConfigurations.transcript_configuration ?? {}),
                        include_end_timestamps: includeTranscriptEndTimestamps,
                    },
                    external_pbx_field_mappings: externalPbxFieldMappings,
                },
                name,
                dtmfEnabled
            );
            toast.success(`General settings saved. ${PUBLISH_WORKFLOW_REMINDER}`);
        } catch (error) {
            console.error("Failed to save general settings:", error);
        } finally {
            setIsSaving(false);
        }
    };

    const subsectionMeta = {
        general: {
            title: "General",
            description: "Agent identity, keypad DTMF, call duration limits, and PBX integrations.",
            icon: Settings,
        },
        turn_detection: {
            title: "Turn Detection & VAD",
            description: "Conversational pacing, speech end detection, noise floor, and interruption handling.",
            icon: SlidersHorizontal,
        },
        ambient: {
            title: "Ambient Noise",
            description: "Background ambient audio and volume mixing for natural-sounding calls.",
            icon: Volume2,
        },
        ai_context: {
            title: "Context & Memory",
            description: "Transcript timestamps, context compaction, variable injection, and LLM warmup.",
            icon: Cpu,
        },
    }[activeSubsection];
    const SubsectionIcon = subsectionMeta.icon;

    return (
        <div id={activeSubsection} className="rounded-xl border border-border bg-card text-card-foreground">
            <CardHeader className="border-b border-border/60 px-6 py-4">
                <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1 min-w-0">
                        <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
                            <SubsectionIcon className="h-4 w-4 text-orange-500 shrink-0" />
                            {subsectionMeta.title}
                        </CardTitle>
                        <CardDescription className="text-xs text-muted-foreground">
                            {subsectionMeta.description}
                        </CardDescription>
                    </div>
                    <a
                        href={SETTINGS_DOCUMENTATION_URLS.general}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                    >
                        Docs
                        <ExternalLink className="h-3 w-3" />
                    </a>
                </div>
            </CardHeader>
            <CardContent className="p-6 space-y-5">
                {activeSubsection === "general" && (
                    <>
                        {/* Agent Identity */}
                        <div className="rounded-xl border border-border bg-card/50 p-4 space-y-3">
                            <div className="border-b border-border/60 pb-2.5">
                                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                    Agent Identity
                                </h3>
                                <p className="text-[11px] text-muted-foreground mt-0.5">
                                    Display name used across workflows, call logs, and analytics.
                                </p>
                            </div>
                            <div className="space-y-1.5">
                                <Label htmlFor="workflow_name" className="text-xs font-medium">Agent Name</Label>
                                <Input
                                    id="workflow_name"
                                    value={name}
                                    onChange={(e) => setName(e.target.value)}
                                    placeholder="Enter Agent name"
                                    className="h-9 text-xs bg-background"
                                />
                            </div>
                        </div>

                        {/* Keypad DTMF Input (hidden, preserved for compatibility) */}
                        <div className="hidden" aria-hidden="true">
                            <div className="space-y-4">
                                <div>
                                    <h3 className="text-sm font-medium">Keypad DTMF Input</h3>
                                    <p className="text-xs text-muted-foreground mt-0.5">
                                        Allows callers to enter digits via their phone keypad. Multi-digit inputs like PINs are automatically buffered and submitted when the caller presses # or stops typing for 3 seconds (Supported only on Plivo).
                                    </p>
                                </div>
                                <div className="flex items-center justify-between">
                                    <Label htmlFor="dtmf-enabled" className="text-sm">Enable Keypad Inputs</Label>
                                    <Switch
                                        id="dtmf-enabled"
                                        checked={dtmfEnabled}
                                        onCheckedChange={setDtmfEnabled}
                                    />
                                </div>
                            </div>
                        </div>
                    </>
                )}

                {activeSubsection === "ambient" && (
                    <>
                        {/* Ambient Noise */}
                        <div className="space-y-4">
                            <div>
                                <h3 className="text-sm font-medium">Ambient Noise</h3>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                    Add background ambient noise to make the conversation sound more natural.
                                </p>
                            </div>
                            <div className="flex items-center justify-between">
                                <Label htmlFor="ambient-noise-enabled" className="text-sm">Use Ambient Noise</Label>
                                <Switch
                                    id="ambient-noise-enabled"
                                    disabled={isStandardStackTier}
                                    checked={isStandardStackTier ? false : ambientNoiseConfig.enabled}
                                    onCheckedChange={(checked) =>
                                        setAmbientNoiseConfig((prev) => ({ ...prev, enabled: checked }))
                                    }
                                />
                            </div>
                            {isStandardStackTier && (
                                <p className="text-xs text-amber-600 dark:text-amber-400">
                                    Locked by Standard stack (Swadeshi / Passport). Switch to Pro or Custom in Models to enable Ambient Noise.
                                </p>
                            )}

                            {/* Background Noise Cancellation (Incoming Audio) */}
                            <div className="pt-6 border-t space-y-4">
                                <div>
                                    <h3 className="text-sm font-medium flex items-center">
                                        Background Noise Cancellation
                                        <span className="ml-2 inline-flex rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                                            Experimental
                                        </span>
                                    </h3>
                                    <p className="text-xs text-muted-foreground mt-0.5">
                                        Remove background chatter, traffic, and fan noise from caller audio before speech recognition.
                                    </p>
                                </div>
                                <div className="flex items-center justify-between">
                                    <Label htmlFor="noise-cancellation-enabled" className="text-sm">
                                        Enable Noise Cancellation
                                    </Label>
                                    <Switch
                                        id="noise-cancellation-enabled"
                                        checked={noiseCancellationConfig.enabled}
                                        onCheckedChange={(checked) =>
                                            setNoiseCancellationConfig((prev) => ({ ...prev, enabled: checked }))
                                        }
                                    />
                                </div>
                            </div>
                            {!isStandardStackTier && ambientNoiseConfig.enabled && (
                                <div className="space-y-4">
                                    <div className="space-y-2">
                                        <Label htmlFor="ambient-volume" className="text-xs">Volume</Label>
                                        <Input
                                            id="ambient-volume"
                                            type="number"
                                            step="0.1"
                                            min="0"
                                            max="1"
                                            value={ambientNoiseConfig.volume}
                                            onChange={(e) => {
                                                const value = parseFloat(e.target.value);
                                                if (!isNaN(value)) setAmbientNoiseConfig((prev) => ({ ...prev, volume: value }));
                                            }}
                                        />
                                    </div>

                                    {/* Custom Audio File */}
                                    <div className="space-y-2">
                                        <Label className="text-xs">Custom Audio File</Label>
                                        <p className="text-xs text-muted-foreground">
                                            Upload your own audio file or use the default office ambience.
                                        </p>

                                        {ambientNoiseConfig.storage_key ? (
                                            <div className="flex items-center gap-2 rounded-md border p-2 bg-muted/10">
                                                <code className="text-xs bg-muted px-1.5 py-0.5 rounded font-mono truncate flex-1">
                                                    {ambientNoiseConfig.original_filename || "Custom audio"}
                                                </code>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="ghost"
                                                    className="h-6 w-6 p-0 shrink-0"
                                                    onClick={async () => {
                                                        try {
                                                            await togglePlayback(
                                                                "ambient-noise",
                                                                ambientNoiseConfig.storage_key!,
                                                                ambientNoiseConfig.storage_backend,
                                                            );
                                                        } catch {
                                                            setAudioUploadError("Failed to play audio");
                                                        }
                                                    }}
                                                >
                                                    {playingId === "ambient-noise" ? (
                                                        <Pause className="w-3.5 h-3.5" />
                                                    ) : (
                                                        <Play className="w-3.5 h-3.5" />
                                                    )}
                                                </Button>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="ghost"
                                                    className="h-6 w-6 p-0 shrink-0"
                                                    onClick={handleRemoveCustomAudio}
                                                >
                                                    <X className="w-3.5 h-3.5" />
                                                </Button>
                                            </div>
                                        ) : (
                                            <div>
                                                <input
                                                    ref={ambientFileInputRef}
                                                    type="file"
                                                    accept="audio/*"
                                                    onChange={(e) => {
                                                        const file = e.target.files?.[0];
                                                        if (file) handleAmbientFileUpload(file);
                                                    }}
                                                    className="hidden"
                                                />
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    className="text-sm font-normal"
                                                    onClick={() => ambientFileInputRef.current?.click()}
                                                    disabled={isUploadingAudio}
                                                >
                                                    {isUploadingAudio ? (
                                                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                                    ) : (
                                                        <Upload className="w-4 h-4 mr-2" />
                                                    )}
                                                    {isUploadingAudio ? "Uploading..." : "Upload audio file (max 10MB)"}
                                                </Button>
                                            </div>
                                        )}

                                        {audioUploadError && (
                                            <p className="text-xs text-destructive">{audioUploadError}</p>
                                        )}

                                        {!ambientNoiseConfig.storage_key && (
                                            <p className="text-xs text-muted-foreground italic">
                                                Using default office ambience
                                            </p>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    </>
                )}

                {activeSubsection === "turn_detection" && (
                    <div className="space-y-4">
                        {/* 1. Response Pacing & Turn Completion */}
                        <div className="rounded-xl border border-border bg-card/50 p-4 space-y-4">
                            <div className="border-b border-border/60 pb-2.5">
                                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                    Response Pacing &amp; Turn Completion
                                </h3>
                                <p className="text-[11px] text-muted-foreground mt-0.5">
                                    Control how quickly the agent detects that the caller has finished speaking.
                                </p>
                            </div>

                            {/* Conversational Pacing Slider */}
                            <div className="space-y-2">
                                <div className="flex items-center justify-between">
                                    <Label htmlFor="turn_silence_timeout_secs" className="text-xs font-medium flex items-center gap-1.5">
                                        Silence Before Responding
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <HelpCircle className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                                            </TooltipTrigger>
                                            <TooltipContent className="max-w-xs">
                                                How long the agent pauses after speech before answering. Shorter pauses feel snappier, while longer pauses allow callers who pause mid-sentence to keep speaking.
                                            </TooltipContent>
                                        </Tooltip>
                                    </Label>
                                    <span className="text-xs font-mono font-medium text-orange-500 bg-orange-500/10 border border-orange-500/20 px-2 py-0.5 rounded-md tabular-nums">
                                        {(isStandardStackTier ? Math.max(turnSilenceTimeoutSecs, 1.2) : turnSilenceTimeoutSecs).toFixed(2)}s · {getPacingLabel(isStandardStackTier ? Math.max(turnSilenceTimeoutSecs, 1.2) : turnSilenceTimeoutSecs)}
                                    </span>
                                </div>
                                <input
                                    id="turn_silence_timeout_secs"
                                    type="range"
                                    min={isStandardStackTier ? "1.2" : "0.3"}
                                    max="2.5"
                                    step="0.05"
                                    value={isStandardStackTier ? Math.max(turnSilenceTimeoutSecs, 1.2) : turnSilenceTimeoutSecs}
                                    onChange={(e) => {
                                        const val = parseFloat(e.target.value);
                                        setTurnSilenceTimeoutSecs(val);
                                    }}
                                    className="w-full accent-orange-500 h-1.5 bg-muted rounded-lg cursor-pointer"
                                />
                                <div className="flex justify-between text-[10px] text-muted-foreground px-0.5">
                                    <span>{isStandardStackTier ? "1.2s (Standard Min)" : "0.3s (Snappy)"}</span>
                                    <span>0.8s (Natural)</span>
                                    <span>2.5s (Relaxed)</span>
                                </div>
                                {isStandardStackTier && (
                                    <p className="text-xs text-amber-600 dark:text-amber-400">
                                        Minimum 1.20s enforced by Standard stack. Switch to Pro or Custom in Models for lower latency.
                                    </p>
                                )}
                            </div>

                            {/* Detection Strategy */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-border/60">
                                <div className="space-y-1.5">
                                    <Label htmlFor="turn_stop_strategy" className="text-xs font-medium">Detection Strategy</Label>
                                    <Select
                                        value={turnStopStrategy}
                                        onValueChange={(value: TurnStopStrategy) => setTurnStopStrategy(value)}
                                    >
                                        <SelectTrigger id="turn_stop_strategy" className="h-8 text-xs bg-background">
                                            <SelectValue placeholder="Select strategy" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="transcription" className="text-xs">Transcription-based</SelectItem>
                                            <SelectItem value="turn_analyzer" className="text-xs">Smart Turn Analyzer</SelectItem>
                                        </SelectContent>
                                    </Select>
                                    <p className="text-[11px] text-muted-foreground">
                                        {turnStopStrategy === "transcription"
                                            ? "Ends turn when transcription indicates completion."
                                            : "Uses ML model to detect semantic end of turn."}
                                    </p>
                                </div>

                                {turnStopStrategy === "turn_analyzer" && (
                                    <div className="space-y-1.5">
                                        <Label htmlFor="smart_turn_stop_secs" className="text-xs font-medium">
                                            Incomplete Turn Timeout (s)
                                        </Label>
                                        <Input
                                            id="smart_turn_stop_secs"
                                            type="number"
                                            step="0.5"
                                            min="0.5"
                                            max="10"
                                            value={smartTurnStopSecs}
                                            onChange={(e) => {
                                                const value = parseFloat(e.target.value);
                                                if (!isNaN(value) && value >= 0.5) setSmartTurnStopSecs(value);
                                            }}
                                            className="h-8 text-xs bg-background"
                                        />
                                        <p className="text-[11px] text-muted-foreground">
                                            Max silence before ending an incomplete turn (default: 2s).
                                        </p>
                                    </div>
                                )}
                            </div>

                            {/* Boost Short Affirmations Switch */}
                            <div className="flex items-center justify-between pt-3 border-t border-border/60">
                                <div className="space-y-0.5 pr-4">
                                    <div className="flex items-center gap-1.5">
                                        <Label htmlFor="boost_affirmations" className="text-xs font-medium cursor-pointer">
                                            Boost Short Affirmations
                                        </Label>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <HelpCircle className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                                            </TooltipTrigger>
                                            <TooltipContent className="max-w-xs">
                                                Acoustically biases recognition for short single-word answers (&ldquo;Yes&rdquo;, &ldquo;No&rdquo;, &ldquo;Yeah&rdquo;, &ldquo;Sure&rdquo;, &ldquo;Okay&rdquo;) so callers answering quickly are never ignored.
                                            </TooltipContent>
                                        </Tooltip>
                                    </div>
                                    <p className="text-[11px] text-muted-foreground">
                                        Biases speech models to prioritize short conversational confirmations.
                                    </p>
                                </div>
                                <Switch
                                    id="boost_affirmations"
                                    checked={boostAffirmations}
                                    onCheckedChange={(checked) => setBoostAffirmations(checked)}
                                />
                            </div>
                        </div>

                        {/* 2. Barge-In & Interruption */}
                        <div className="rounded-xl border border-border bg-card/50 p-4 space-y-4">
                            <div className="border-b border-border/60 pb-2.5">
                                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                    Barge-In &amp; Interruption
                                </h3>
                                <p className="text-[11px] text-muted-foreground mt-0.5">
                                    Configure when user speech should interrupt the agent while it is speaking.
                                </p>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="space-y-1.5">
                                    <Label htmlFor="turn_start_strategy" className="text-xs font-medium">Interruption Strategy</Label>
                                    <Select
                                        value={turnStartStrategy}
                                        onValueChange={(value: TurnStartStrategy) => {
                                            setTurnStartStrategy(value);
                                            if (value === "min_words") {
                                                setAllowTranscriptionFallback(false);
                                            }
                                        }}
                                    >
                                        <SelectTrigger id="turn_start_strategy" className="h-8 text-xs bg-background">
                                            <SelectValue placeholder="Select strategy" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {TURN_START_STRATEGY_OPTIONS.map((option) => (
                                                <SelectItem key={option.value} value={option.value} className="text-xs">
                                                    {option.label}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <p className="text-[11px] text-muted-foreground">
                                        {selectedTurnStartStrategy?.description}
                                        {turnStartStrategy === "provisional_vad" && (
                                            <span className="ml-2 inline-flex rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                                                Experimental
                                            </span>
                                        )}
                                    </p>
                                </div>

                                {turnStartStrategy === "min_words" && (
                                    <div className="space-y-1.5">
                                        <Label htmlFor="turn_start_min_words" className="text-xs font-medium">
                                            Minimum Words Before Interruption
                                        </Label>
                                        <Input
                                            id="turn_start_min_words"
                                            type="number"
                                            step="1"
                                            min="1"
                                            max="10"
                                            value={turnStartMinWords}
                                            onChange={(e) => {
                                                const value = parseInt(e.target.value);
                                                if (!isNaN(value) && value >= 1) setTurnStartMinWords(value);
                                            }}
                                            className="h-8 text-xs bg-background"
                                        />
                                        <p className="text-[11px] text-muted-foreground">
                                            Transcribed words needed to interrupt while speaking (default: {DEFAULT_TURN_START_MIN_WORDS}).
                                        </p>
                                    </div>
                                )}

                                {turnStartStrategy === "provisional_vad" && (
                                    <div className="space-y-1.5">
                                        <Label htmlFor="provisional_vad_pause_secs" className="text-xs font-medium">
                                            Provisional Pause (seconds)
                                        </Label>
                                        <Input
                                            id="provisional_vad_pause_secs"
                                            type="number"
                                            step="0.1"
                                            min="0.1"
                                            max="5"
                                            value={provisionalVadPauseSecs}
                                            onChange={(e) => {
                                                const value = parseFloat(e.target.value);
                                                if (!isNaN(value) && value >= 0.1) setProvisionalVadPauseSecs(value);
                                            }}
                                            className="h-8 text-xs bg-background"
                                        />
                                        <p className="text-[11px] text-muted-foreground">
                                            Seconds to pause audio while waiting for transcript confirmation (default: {DEFAULT_PROVISIONAL_VAD_PAUSE_SECS}).
                                        </p>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* 3. Collapsible Advanced Turn & Acoustic Settings */}
                        <Collapsible
                            open={advancedAcousticsOpen}
                            onOpenChange={setAdvancedAcousticsOpen}
                            className="rounded-xl border border-border bg-card/60 shadow-sm overflow-hidden transition-colors"
                        >
                            <CollapsibleTrigger asChild>
                                <button
                                    type="button"
                                    className="flex items-center justify-between w-full px-4 py-3.5 text-left hover:bg-muted/40 transition-colors cursor-pointer group"
                                >
                                    <div className="flex items-center gap-3 min-w-0">
                                        <div className={cn(
                                            "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors",
                                            advancedAcousticsOpen
                                                ? "border-orange-500/30 bg-orange-500/10 text-orange-500"
                                                : "border-border bg-muted/40 text-muted-foreground group-hover:text-foreground"
                                        )}>
                                            <ChevronRight className={cn("h-4 w-4 transition-transform duration-200", advancedAcousticsOpen && "rotate-90")} />
                                        </div>
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2">
                                                <span className="text-xs font-semibold text-foreground">
                                                    Advanced Turn &amp; Acoustic Settings
                                                </span>
                                                <Badge variant="outline" className="text-[10px] font-normal px-1.5 py-0 text-muted-foreground">
                                                    Silero VAD
                                                </Badge>
                                            </div>
                                            <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                                                Silero VAD thresholds, live tester, adaptive noise floor, asymmetric barge-in &amp; fallback timeouts
                                            </p>
                                        </div>
                                    </div>
                                    <span className={cn(
                                        "ml-3 shrink-0 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors",
                                        advancedAcousticsOpen
                                            ? "bg-orange-500/10 text-orange-500"
                                            : "bg-muted text-muted-foreground group-hover:text-foreground"
                                    )}>
                                        {advancedAcousticsOpen ? "Hide" : "Customize"}
                                    </span>
                                </button>
                            </CollapsibleTrigger>
                            <CollapsibleContent className="space-y-4 px-4 pb-4 pt-3 border-t border-border/60 bg-muted/10">
                                {/* Sub-group A: Silero VAD Thresholds & Live Tester */}
                                <div className="rounded-lg border bg-card p-3.5 space-y-4">
                                    <div>
                                        <h4 className="text-xs font-semibold text-foreground">Silero VAD Acoustic Thresholds</h4>
                                        <p className="text-[11px] text-muted-foreground">
                                            Fine-tune raw voice activity sensitivity and test against your microphone below.
                                        </p>
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                        <div className="space-y-1.5">
                                            <div className="flex items-center justify-between">
                                                <div className="flex items-center gap-1">
                                                    <Label htmlFor="vad_min_volume" className="text-xs">
                                                        Volume Floor
                                                    </Label>
                                                    <Tooltip>
                                                        <TooltipTrigger asChild>
                                                            <HelpCircle className="h-3 w-3 text-muted-foreground cursor-help" />
                                                        </TooltipTrigger>
                                                        <TooltipContent className="max-w-xs">
                                                            RMS volume threshold (0.05 – 0.80). Lower values detect quiet speech and soft whispers over PSTN telephone connections.
                                                        </TooltipContent>
                                                    </Tooltip>
                                                </div>
                                                <span className="text-[11px] font-mono text-orange-500 font-medium">
                                                    {vadMinVolume.toFixed(2)}
                                                </span>
                                            </div>
                                            <input
                                                id="vad_min_volume"
                                                type="range"
                                                step="0.01"
                                                min="0.05"
                                                max="0.80"
                                                value={vadMinVolume}
                                                onChange={(e) => {
                                                    const val = parseFloat(e.target.value);
                                                    if (!isNaN(val)) {
                                                        setVadMinVolume(val);
                                                    }
                                                }}
                                                className="w-full accent-orange-500 h-1.5 bg-muted rounded-lg cursor-pointer"
                                            />
                                            <div className="flex justify-between text-[10px] text-muted-foreground px-0.5">
                                                <span>0.05 (Quiet)</span>
                                                <span>0.80</span>
                                            </div>
                                        </div>

                                        <div className="space-y-1.5">
                                            <div className="flex items-center justify-between">
                                                <div className="flex items-center gap-1">
                                                    <Label htmlFor="vad_confidence" className="text-xs">
                                                        Neural Confidence
                                                    </Label>
                                                    <Tooltip>
                                                        <TooltipTrigger asChild>
                                                            <HelpCircle className="h-3 w-3 text-muted-foreground cursor-help" />
                                                        </TooltipTrigger>
                                                        <TooltipContent className="max-w-xs">
                                                            Silero ML probability threshold (0.30 – 0.90). Lower catches faint voice; higher rejects background babble.
                                                        </TooltipContent>
                                                    </Tooltip>
                                                </div>
                                                <span className="text-[11px] font-mono text-orange-500 font-medium">
                                                    {vadConfidence.toFixed(2)}
                                                </span>
                                            </div>
                                            <input
                                                id="vad_confidence"
                                                type="range"
                                                step="0.01"
                                                min="0.30"
                                                max="0.90"
                                                value={vadConfidence}
                                                onChange={(e) => {
                                                    const val = parseFloat(e.target.value);
                                                    if (!isNaN(val)) {
                                                        setVadConfidence(val);
                                                    }
                                                }}
                                                className="w-full accent-orange-500 h-1.5 bg-muted rounded-lg cursor-pointer"
                                            />
                                            <div className="flex justify-between text-[10px] text-muted-foreground px-0.5">
                                                <span>0.30 (Sensitive)</span>
                                                <span>0.90</span>
                                            </div>
                                        </div>

                                        <div className="space-y-1.5">
                                            <div className="flex items-center justify-between">
                                                <div className="flex items-center gap-1">
                                                    <Label htmlFor="vad_start_secs" className="text-xs">
                                                        VAD Start Duration
                                                    </Label>
                                                    <Tooltip>
                                                        <TooltipTrigger asChild>
                                                            <HelpCircle className="h-3 w-3 text-muted-foreground cursor-help" />
                                                        </TooltipTrigger>
                                                        <TooltipContent className="max-w-xs">
                                                            Minimum continuous speech duration before VAD triggers speaking (0.05s – 0.50s). Default: 0.20s.
                                                        </TooltipContent>
                                                    </Tooltip>
                                                </div>
                                                <span className="text-[11px] font-mono text-orange-500 font-medium">
                                                    {vadStartSecs.toFixed(2)}s
                                                </span>
                                            </div>
                                            <input
                                                id="vad_start_secs"
                                                type="range"
                                                step="0.01"
                                                min="0.05"
                                                max="0.50"
                                                value={vadStartSecs}
                                                onChange={(e) => {
                                                    const val = parseFloat(e.target.value);
                                                    if (!isNaN(val)) {
                                                        setVadStartSecs(val);
                                                    }
                                                }}
                                                className="w-full accent-orange-500 h-1.5 bg-muted rounded-lg cursor-pointer"
                                            />
                                            <div className="flex justify-between text-[10px] text-muted-foreground px-0.5">
                                                <span>0.05s</span>
                                                <span>0.50s</span>
                                            </div>
                                        </div>

                                        <div className="space-y-1.5">
                                            <div className="flex items-center justify-between">
                                                <div className="flex items-center gap-1">
                                                    <Label htmlFor="vad_stop_secs" className="text-xs">
                                                        VAD Silence Hold
                                                    </Label>
                                                    <Tooltip>
                                                        <TooltipTrigger asChild>
                                                            <HelpCircle className="h-3 w-3 text-muted-foreground cursor-help" />
                                                        </TooltipTrigger>
                                                        <TooltipContent className="max-w-xs">
                                                            Silence duration before VAD marks speech ended (0.10s – 1.00s). Default: 0.25s.
                                                        </TooltipContent>
                                                    </Tooltip>
                                                </div>
                                                <span className="text-[11px] font-mono text-orange-500 font-medium">
                                                    {vadStopSecs.toFixed(2)}s
                                                </span>
                                            </div>
                                            <input
                                                id="vad_stop_secs"
                                                type="range"
                                                step="0.05"
                                                min="0.10"
                                                max="1.00"
                                                value={vadStopSecs}
                                                onChange={(e) => {
                                                    const val = parseFloat(e.target.value);
                                                    if (!isNaN(val)) {
                                                        setVadStopSecs(val);
                                                    }
                                                }}
                                                className="w-full accent-orange-500 h-1.5 bg-muted rounded-lg cursor-pointer"
                                            />
                                            <div className="flex justify-between text-[10px] text-muted-foreground px-0.5">
                                                <span>0.10s</span>
                                                <span>1.00s</span>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="pt-1">
                                        <LiveVadTester
                                            vadMinVolume={vadMinVolume}
                                            vadConfidence={vadConfidence}
                                            vadStartSecs={vadStartSecs}
                                            dynamicNoiseFloor={dynamicNoiseFloor}
                                            enableAsymmetricVad={enableAsymmetricVad}
                                            asymmetricSpeakingVolumeBoost={asymmetricVolumeBoost}
                                            asymmetricSpeakingStartSecs={asymmetricStartSecs}
                                            asymmetricSpeakingConfidenceBoost={asymmetricConfidenceBoost}
                                            sampleRate={8000}
                                        />
                                    </div>
                                </div>

                                {/* Sub-group B: Noise & Barge-In Protection */}
                                <div className="space-y-3">
                                    <div className="flex items-center justify-between p-3.5 border rounded-lg bg-card">
                                        <div className="space-y-0.5 max-w-[80%]">
                                            <div className="flex items-center gap-2">
                                                <Label htmlFor="dynamic_noise_floor" className="text-xs font-medium cursor-pointer">
                                                    Dynamic Noise Floor Baseline
                                                </Label>
                                                <Badge variant="outline" className="text-[10px] font-normal text-emerald-600 border-emerald-500/30">
                                                    Adaptive VAD
                                                </Badge>
                                            </div>
                                            <p className="text-[11px] text-muted-foreground">
                                                Continuously measures ambient room noise and floats the volume threshold. Enables soft speech in quiet rooms while rejecting fans, traffic, and office chatter.
                                            </p>
                                        </div>
                                        <Switch
                                            id="dynamic_noise_floor"
                                            checked={dynamicNoiseFloor}
                                            onCheckedChange={setDynamicNoiseFloor}
                                        />
                                    </div>

                                    <div className="p-3.5 border rounded-lg bg-card space-y-3">
                                        <div className="flex items-center justify-between">
                                            <div className="space-y-0.5 max-w-[80%]">
                                                <div className="flex items-center gap-2">
                                                    <Label htmlFor="enable_asymmetric_vad" className="text-xs font-medium cursor-pointer">
                                                        Smart Asymmetric Interruption Protection
                                                    </Label>
                                                    <Badge variant="outline" className="text-[10px] font-normal text-blue-600 border-blue-500/30">
                                                        Opt-In
                                                    </Badge>
                                                </div>
                                                <p className="text-[11px] text-muted-foreground">
                                                    Prevents background murmurs from cutting off the agent while keeping 1-word instant barge-in for the caller.
                                                </p>
                                            </div>
                                            <Switch
                                                id="enable_asymmetric_vad"
                                                checked={enableAsymmetricVad}
                                                onCheckedChange={setEnableAsymmetricVad}
                                            />
                                        </div>
                                        {enableAsymmetricVad && (
                                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2.5 border-t">
                                                <div className="space-y-1">
                                                    <div className="flex justify-between text-xs">
                                                        <Label htmlFor="asymmetric_volume_boost">Interruption Vol Boost</Label>
                                                        <span className="font-mono text-orange-500">+{asymmetricVolumeBoost.toFixed(2)}</span>
                                                    </div>
                                                    <input
                                                        id="asymmetric_volume_boost"
                                                        type="range"
                                                        step="0.01"
                                                        min="0.05"
                                                        max="0.35"
                                                        value={asymmetricVolumeBoost}
                                                        onChange={(e) => setAsymmetricVolumeBoost(parseFloat(e.target.value))}
                                                        className="w-full accent-orange-500 h-1.5 bg-muted rounded-lg cursor-pointer"
                                                    />
                                                </div>
                                                <div className="space-y-1">
                                                    <div className="flex justify-between text-xs">
                                                        <Label htmlFor="asymmetric_start_secs">Interruption Duration</Label>
                                                        <span className="font-mono text-orange-500">{asymmetricStartSecs.toFixed(2)}s</span>
                                                    </div>
                                                    <input
                                                        id="asymmetric_start_secs"
                                                        type="range"
                                                        step="0.01"
                                                        min="0.18"
                                                        max="0.45"
                                                        value={asymmetricStartSecs}
                                                        onChange={(e) => setAsymmetricStartSecs(parseFloat(e.target.value))}
                                                        className="w-full accent-orange-500 h-1.5 bg-muted rounded-lg cursor-pointer"
                                                    />
                                                </div>
                                                <div className="space-y-1">
                                                    <div className="flex justify-between text-xs">
                                                        <Label htmlFor="asymmetric_confidence_boost">Confidence Boost</Label>
                                                        <span className="font-mono text-orange-500">+{asymmetricConfidenceBoost.toFixed(2)}</span>
                                                    </div>
                                                    <input
                                                        id="asymmetric_confidence_boost"
                                                        type="range"
                                                        step="0.01"
                                                        min="0.02"
                                                        max="0.25"
                                                        value={asymmetricConfidenceBoost}
                                                        onChange={(e) => setAsymmetricConfidenceBoost(parseFloat(e.target.value))}
                                                        className="w-full accent-orange-500 h-1.5 bg-muted rounded-lg cursor-pointer"
                                                    />
                                                </div>
                                                {allowTranscriptionFallback && (
                                                    <p className="sm:col-span-3 text-[11px] text-amber-600 dark:text-amber-400">
                                                        Recommended: Turn off &ldquo;Allow Transcription Fallback&rdquo; in noisy environments so STT murmurs cannot bypass acoustic gating.
                                                    </p>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {/* Sub-group C: Fallback & Safety Timeouts */}
                                <div className="rounded-lg border bg-card p-3.5 space-y-3.5">
                                    <div className="flex items-center justify-between">
                                        <div className={`space-y-0.5 pr-4 ${turnStartStrategy === "min_words" ? "opacity-50" : ""}`}>
                                            <div className="flex items-center gap-1.5">
                                                <Label
                                                    htmlFor="allow_transcription_fallback"
                                                    className={`text-xs font-medium ${turnStartStrategy === "min_words" ? "cursor-not-allowed" : "cursor-pointer"}`}
                                                >
                                                    STT Transcription Fallback
                                                </Label>
                                                <Tooltip>
                                                    <TooltipTrigger asChild>
                                                        <HelpCircle className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                                                    </TooltipTrigger>
                                                    <TooltipContent className="max-w-xs">
                                                        When enabled, if Silero VAD misses quiet speech, incoming speech-to-text words will still rescue and open the turn. When disabled (Strict Acoustic Mode), turns can ONLY be opened by physical Silero VAD detection, completely ignoring background chatter and ghost transcripts.
                                                    </TooltipContent>
                                                </Tooltip>
                                            </div>
                                            <p className="text-[11px] text-muted-foreground">
                                                {turnStartStrategy === "min_words"
                                                    ? "Disabled when Interruption Strategy is set to Minimum Words."
                                                    : "Allow speech-to-text to rescue missed turns if Silero VAD was silent. Disable for strict noise rejection."}
                                            </p>
                                        </div>
                                        <Switch
                                            id="allow_transcription_fallback"
                                            checked={turnStartStrategy === "min_words" ? false : allowTranscriptionFallback}
                                            disabled={turnStartStrategy === "min_words"}
                                            onCheckedChange={(checked) => setAllowTranscriptionFallback(checked)}
                                        />
                                    </div>

                                    <div className="pt-3 border-t space-y-1.5">
                                        <div className="flex items-center justify-between">
                                            <Label htmlFor="user_turn_stop_timeout" className="text-xs font-medium flex items-center gap-1.5">
                                                Safety Watchdog Timeout
                                                <Tooltip>
                                                    <TooltipTrigger asChild>
                                                        <HelpCircle className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
                                                    </TooltipTrigger>
                                                    <TooltipContent className="max-w-xs">
                                                        Hard ceiling timeout (seconds). Forces the agent to reply if the speech recognizer hangs or fails to emit an end-of-speech token (e.g. on quiet 1-word responses or line static).
                                                    </TooltipContent>
                                                </Tooltip>
                                            </Label>
                                            <div className="flex items-center gap-1.5">
                                                <Input
                                                    id="user_turn_stop_timeout"
                                                    type="number"
                                                    step="0.5"
                                                    min="1.0"
                                                    max="15.0"
                                                    value={userTurnStopTimeout}
                                                    onChange={(e) => {
                                                        const val = parseFloat(e.target.value);
                                                        if (!isNaN(val) && val >= 1.0 && val <= 15.0) {
                                                            setUserTurnStopTimeout(val);
                                                        }
                                                    }}
                                                    className="h-7 w-20 text-xs text-right bg-background"
                                                />
                                                <span className="text-xs text-muted-foreground shrink-0">sec</span>
                                            </div>
                                        </div>
                                        <p className="text-[11px] text-muted-foreground">
                                            Hard ceiling timeout to prevent dead air when callers say short words (1.0s–15.0s).
                                        </p>
                                    </div>
                                </div>
                            </CollapsibleContent>
                        </Collapsible>
                    </div>
                )}

                {activeSubsection === "ai_context" && (
                    <>
                        {/* Transcript */}
                        <div className="space-y-4">
                            <div>
                                <h3 className="text-sm font-medium">Transcript</h3>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                    Include start and stop timestamps for each speaker in the uploaded transcript.
                                </p>
                            </div>
                            <div className="flex items-center justify-between">
                                <Label htmlFor="transcript-end-timestamps-enabled" className="text-sm">
                                    Enhanced Timestamped Transcript
                                </Label>
                                <Switch
                                    id="transcript-end-timestamps-enabled"
                                    checked={includeTranscriptEndTimestamps}
                                    onCheckedChange={setIncludeTranscriptEndTimestamps}
                                />
                            </div>
                            <div className="rounded-md border bg-muted/20 p-3">
                                <pre className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                                    {`[2026-07-06T10:00:00.000Z -> 2026-07-06T10:00:04.800Z] assistant: Can you confirm your date of birth?
[2026-07-06T10:00:06.200Z -> 2026-07-06T10:00:08.700Z] user: January fifth, nineteen ninety.`}
                                </pre>
                            </div>
                        </div>

                        <Separator />

                        {/* Context Compaction */}
                        <div className="space-y-4">
                            <div>
                                <h3 className="text-sm font-medium">Context Compaction</h3>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                    Automatically summarize conversation context when transitioning between nodes. Not applicable in Realtime mode - the speech-to-speech service manages its own conversation state and this setting is ignored.
                                </p>
                            </div>
                            <div className="flex items-center justify-between">
                                <Label htmlFor="context-compaction-enabled" className="text-sm">
                                    Enable Context Compaction
                                </Label>
                                <Switch
                                    id="context-compaction-enabled"
                                    checked={contextCompactionEnabled}
                                    onCheckedChange={setContextCompactionEnabled}
                                />
                            </div>
                        </div>

                        <Separator />

                        {/* Cross-Node Variable Injection Section */}
                        <div className="space-y-4">
                            <div>
                                <h3 className="text-sm font-medium">Cross-Node Variable Injection</h3>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                    When enabled, allows you to reference variables extracted from earlier nodes in prompts using <code>{`{{ gathered_context.* }}`}</code> syntax.
                                </p>
                            </div>
                            <div className="flex items-center justify-between">
                                <Label htmlFor="cross-node-variable-injection-enabled" className="text-sm">
                                    Enable Cross-Node Variable Injection
                                </Label>
                                <Switch
                                    id="cross-node-variable-injection-enabled"
                                    checked={crossNodeVariableInjectionEnabled}
                                    onCheckedChange={setCrossNodeVariableInjectionEnabled}
                                />
                            </div>
                            {crossNodeVariableInjectionEnabled && (
                                <div className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3">
                                    <div className="flex">
                                        <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 mr-2 shrink-0" />
                                        <div className="text-xs text-amber-600/90 dark:text-amber-500/90">
                                            <p className="font-semibold mb-1">Timing Warning</p>
                                            <p>
                                                When this is enabled, the agent will <strong>wait synchronously</strong> for any pending background extraction tasks from the previous node to finish before generating its next reply. This ensures variables like <code>{`{{gathered_context.name}}`}</code> are fully resolved before being spoken, but it may artificially delay the agent&apos;s response time if your extraction model is slow.
                                            </p>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>

                        <Separator />

                        {/* LLM Connection Warmup Section */}
                        <div className="space-y-4">
                            <div>
                                <h3 className="text-sm font-medium">LLM Connection Warmup</h3>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                    Pre-warms the LLM provider's HTTP/TLS connection during the greeting,
                                    eliminating the ~800ms cold-start delay on the first user turn.
                                    Disable only if your provider bills per-request or applies strict
                                    rate limits.
                                </p>
                            </div>
                            <div className="flex items-center justify-between">
                                <Label htmlFor="llm-connection-warmup-enabled" className="text-sm">
                                    Enable LLM Connection Warmup
                                </Label>
                                <Switch
                                    id="llm-connection-warmup-enabled"
                                    checked={llmConnectionWarmupEnabled}
                                    onCheckedChange={setLlmConnectionWarmupEnabled}
                                />
                            </div>
                            {!llmConnectionWarmupEnabled && (
                                <p className="text-xs text-amber-600 dark:text-amber-400">
                                    ⚠ Disabled — the first user turn may experience ~800ms additional latency.
                                </p>
                            )}
                        </div>
                    </>
                )}

                {activeSubsection === "general" && (
                    <>
                        {/* Call Management */}
                        <div className="rounded-xl border border-border bg-card/50 p-4 space-y-4">
                            <div className="border-b border-border/60 pb-2.5">
                                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                    Call Management
                                </h3>
                                <p className="text-[11px] text-muted-foreground mt-0.5">
                                    Configure call duration limits and caller idle timeout settings.
                                </p>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                {/* Max Call Duration */}
                                <div className="rounded-lg border border-border/80 bg-background/70 p-3.5 space-y-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <Label htmlFor="max_call_duration" className="text-xs font-medium">
                                            Max Call Duration
                                        </Label>
                                        <span className="text-[11px] font-mono font-medium text-orange-500 bg-orange-500/10 border border-orange-500/20 px-2 py-0.5 rounded-md tabular-nums">
                                            {maxCallDuration >= 60
                                                ? `${Math.floor(maxCallDuration / 60)}m${maxCallDuration % 60 > 0 ? ` ${maxCallDuration % 60}s` : ""}`
                                                : `${maxCallDuration}s`}
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <Input
                                            id="max_call_duration"
                                            type="number"
                                            min="1"
                                            value={maxCallDuration}
                                            onChange={(e) => {
                                                const value = parseInt(e.target.value);
                                                if (!isNaN(value) && value > 0) setMaxCallDuration(value);
                                            }}
                                            className="h-8 text-xs font-mono bg-background"
                                        />
                                        <span className="text-[11px] text-muted-foreground shrink-0">sec</span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {[
                                            { label: "5m", value: 300 },
                                            { label: "10m", value: 600 },
                                            { label: "15m", value: 900 },
                                            { label: "30m", value: 1800 },
                                        ].map((preset) => (
                                            <button
                                                key={preset.value}
                                                type="button"
                                                onClick={() => setMaxCallDuration(preset.value)}
                                                className={cn(
                                                    "rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                                                    maxCallDuration === preset.value
                                                        ? "border-orange-500/40 bg-orange-500/10 text-orange-500"
                                                        : "border-border/70 bg-muted/30 text-muted-foreground hover:text-foreground hover:bg-muted/60"
                                                )}
                                            >
                                                {preset.label}
                                            </button>
                                        ))}
                                    </div>
                                    <p className="text-[11px] text-muted-foreground">
                                        Hard cap before disconnecting. Default: 600s (10 min).
                                    </p>
                                </div>

                                {/* Max User Idle Timeout */}
                                <div className="rounded-lg border border-border/80 bg-background/70 p-3.5 space-y-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <Label htmlFor="max_user_idle_timeout" className="text-xs font-medium">
                                            Caller Idle Timeout
                                        </Label>
                                        <span className="text-[11px] font-mono font-medium text-orange-500 bg-orange-500/10 border border-orange-500/20 px-2 py-0.5 rounded-md tabular-nums">
                                            {maxUserIdleTimeout}s
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <Input
                                            id="max_user_idle_timeout"
                                            type="number"
                                            min="1"
                                            value={maxUserIdleTimeout}
                                            onChange={(e) => {
                                                const value = parseInt(e.target.value);
                                                if (!isNaN(value) && value > 0) setMaxUserIdleTimeout(value);
                                            }}
                                            className="h-8 text-xs font-mono bg-background"
                                        />
                                        <span className="text-[11px] text-muted-foreground shrink-0">sec</span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {[5, 10, 15, 30].map((presetSec) => (
                                            <button
                                                key={presetSec}
                                                type="button"
                                                onClick={() => setMaxUserIdleTimeout(presetSec)}
                                                className={cn(
                                                    "rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                                                    maxUserIdleTimeout === presetSec
                                                        ? "border-orange-500/40 bg-orange-500/10 text-orange-500"
                                                        : "border-border/70 bg-muted/30 text-muted-foreground hover:text-foreground hover:bg-muted/60"
                                                )}
                                            >
                                                {presetSec}s
                                            </button>
                                        ))}
                                    </div>
                                    <p className="text-[11px] text-muted-foreground">
                                        Silence before prompting or ending. Default: 10s.
                                    </p>
                                </div>
                            </div>
                        </div>

                        {externalPbxIntegrationsEnabled && (
                            <>
                                <Separator />

                                {/* External PBX Field Updates */}
                                <div className="space-y-4">
                                    <div>
                                        <h3 className="text-sm font-medium">External PBX Field Updates</h3>
                                        <p className="text-xs text-muted-foreground mt-0.5">
                                            Optionally copy final gathered-context values into provider-native fields before transfer or hangup.
                                        </p>
                                    </div>
                                    <div className="flex items-center justify-between">
                                        <Label className="text-sm">Field Mappings</Label>
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            onClick={() => setExternalPbxFieldMappings((current) => [
                                                ...current,
                                                { context_path: "", destination_field: "" },
                                            ])}
                                        >
                                            <Plus className="mr-1 h-4 w-4" /> Add mapping
                                        </Button>
                                    </div>
                                    <div className="space-y-2">
                                        {externalPbxFieldMappings.map((mapping, index) => (
                                            <div key={index} className="grid grid-cols-[1fr_1fr_auto] gap-2">
                                                <Input
                                                    aria-label={`Gathered context field ${index + 1}`}
                                                    value={mapping.context_path}
                                                    onChange={(event) => setExternalPbxFieldMappings((current) =>
                                                        current.map((item, itemIndex) =>
                                                            itemIndex === index
                                                                ? { ...item, context_path: event.target.value }
                                                                : item,
                                                        )
                                                    )}
                                                    placeholder="qualified"
                                                />
                                                <Input
                                                    aria-label={`External PBX destination field ${index + 1}`}
                                                    value={mapping.destination_field}
                                                    onChange={(event) => setExternalPbxFieldMappings((current) =>
                                                        current.map((item, itemIndex) =>
                                                            itemIndex === index
                                                                ? { ...item, destination_field: event.target.value }
                                                                : item,
                                                        )
                                                    )}
                                                    placeholder="address3"
                                                />
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    aria-label={`Remove external PBX field mapping ${index + 1}`}
                                                    onClick={() => setExternalPbxFieldMappings((current) =>
                                                        current.filter((_, itemIndex) => itemIndex !== index)
                                                    )}
                                                >
                                                    <Trash2Icon className="h-4 w-4" />
                                                </Button>
                                            </div>
                                        ))}
                                        {externalPbxFieldMappings.length === 0 && (
                                            <p className="text-xs text-muted-foreground">
                                                No external fields will be updated. Context names may be direct extracted-variable names or paths such as extracted_variables.qualified.
                                            </p>
                                        )}
                                        {!externalPbxFieldMappingsValid && (
                                            <p className="text-xs text-destructive">
                                                Each mapping needs a context field and a destination field containing only letters, numbers, and underscores.
                                            </p>
                                        )}
                                    </div>
                                </div>
                            </>
                        )}
                    </>
                )}
            </CardContent>
            <CardFooter className="flex items-center justify-between gap-3 border-t border-border/60 px-6 py-3.5">
                <div className="text-xs text-muted-foreground">
                    {isDirty ? (
                        <span className="inline-flex items-center gap-1.5 text-foreground">
                            <span className="h-1.5 w-1.5 rounded-full bg-orange-500" />
                            Unsaved changes
                        </span>
                    ) : (
                        "Saved"
                    )}
                </div>
                <Button
                    onClick={handleSave}
                    disabled={isSaving || !isDirty || (externalPbxIntegrationsEnabled && !externalPbxFieldMappingsValid)}
                    className="h-8 rounded-lg bg-orange-500 px-3.5 text-xs font-medium text-white hover:bg-orange-600 cursor-pointer disabled:opacity-40"
                >
                    {isSaving ? "Saving..." : "Save changes"}
                </Button>
            </CardFooter>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Section: Template Variables
// ---------------------------------------------------------------------------

function TemplateVariablesSection({
    templateContextVariables,
    onSave,
}: {
    templateContextVariables: Record<string, string>;
    onSave: (variables: Record<string, string>) => Promise<void>;
}) {
    const [contextVars, setContextVars] = useState<Record<string, string>>(templateContextVariables);
    const [newKey, setNewKey] = useState("");
    const [newValue, setNewValue] = useState("");
    const [isSaving, setIsSaving] = useState(false);
    const carrierAmdEnabled = useCarrierAmdEnabled(true);

    const isDirty = useMemo(() => {
        const pendingVars = newKey && newValue ? { ...contextVars, [newKey]: newValue } : contextVars;
        return JSON.stringify(pendingVars) !== JSON.stringify(templateContextVariables);
    }, [contextVars, newKey, newValue, templateContextVariables]);

    useUnsavedChanges("variables", isDirty);

    const handleAdd = () => {
        if (newKey && newValue) {
            setContextVars((prev) => ({ ...prev, [newKey]: newValue }));
        }
        setNewKey("");
        setNewValue("");
    };

    const handleRemove = (key: string) => {
        setContextVars((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
        });
    };

    const handleSave = async () => {
        setIsSaving(true);
        try {
            let varsToSave = contextVars;
            if (newKey && newValue) {
                varsToSave = { ...varsToSave, [newKey]: newValue };
            }
            await onSave(varsToSave);
            toast.success(`Template variables saved. ${PUBLISH_WORKFLOW_REMINDER}`);
        } catch (error) {
            console.error("Failed to save variables:", error);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <Card id="variables">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                    <Variable className="h-4 w-4" />
                    Template Variables
                </CardTitle>
                <CardDescription>
                    Variables available in workflow prompts via {`{{variable_name}}`} syntax for testing the workflow.{" "}
                    <a href={SETTINGS_DOCUMENTATION_URLS.templateVariables} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 underline">Learn more <ExternalLink className="h-3 w-3" /></a>
                </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                {/* Existing Variables */}
                {Object.entries(contextVars).length > 0 && (
                    <div className="space-y-2">
                        <Label className="text-sm font-medium">Current Variables</Label>
                        {Object.entries(contextVars).map(([key, value]) => (
                            <div key={key} className="flex items-center gap-2 rounded-md border p-2">
                                <div className="flex-1 min-w-0">
                                    <div className="text-sm font-medium">{key}</div>
                                    <div className="text-xs text-muted-foreground truncate">{value}</div>
                                </div>
                                <Button size="sm" variant="ghost" onClick={() => handleRemove(key)}>
                                    <Trash2Icon className="h-4 w-4" />
                                </Button>
                            </div>
                        ))}
                    </div>
                )}

                {/* Add New Variable */}
                <div className="space-y-3">
                    <Label className="text-sm font-medium">Add New Variable</Label>
                    <div className="flex gap-2">
                        <div className="flex-1 space-y-1">
                            <Label htmlFor="var-key" className="text-xs">Key</Label>
                            <Input
                                id="var-key"
                                placeholder="Enter variable key"
                                value={newKey}
                                onChange={(e) => setNewKey(e.target.value)}
                            />
                        </div>
                        <div className="flex-1 space-y-1">
                            <Label htmlFor="var-value" className="text-xs">Value</Label>
                            <Input
                                id="var-value"
                                placeholder="Enter variable value"
                                value={newValue}
                                onChange={(e) => setNewValue(e.target.value)}
                            />
                        </div>
                    </div>
                    <Button size="sm" onClick={handleAdd} disabled={!newKey || !newValue}>
                        Add Variable
                    </Button>
                </div>
            </CardContent>
            <CardFooter className="justify-end gap-3 border-t pt-6">
                {isDirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
                <Button onClick={handleSave} disabled={isSaving || !isDirty}>
                    {isSaving ? "Saving..." : "Save Variables"}
                </Button>
            </CardFooter>
        </Card>
    );
}

// ---------------------------------------------------------------------------
// Section: Dictionary
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Section: Post-Call Intelligence
// ---------------------------------------------------------------------------

function PostCallIntelligenceSection({
    postCallSchema,
    onSave,
}: {
    postCallSchema: Record<string, unknown>[] | null;
    onSave: (schema: Record<string, unknown>[] | null) => Promise<void>;
}) {
    const defaultSchemaStr = "[\n  {\n    \"name\": \"summary\",\n    \"type\": \"string\",\n    \"description\": \"A brief summary of the call\"\n  }\n]";
    const hasSchema = Boolean(postCallSchema && Array.isArray(postCallSchema) && postCallSchema.length > 0);
    const initialStr = hasSchema ? JSON.stringify(postCallSchema, null, 2) : defaultSchemaStr;
    const [schemaStr, setSchemaStr] = useState(initialStr);
    const [isEnabled, setIsEnabled] = useState(hasSchema);
    const [isSaving, setIsSaving] = useState(false);
    const carrierAmdEnabled = useCarrierAmdEnabled(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const enabled = Boolean(postCallSchema && Array.isArray(postCallSchema) && postCallSchema.length > 0);
        setIsEnabled(enabled);
        if (enabled && postCallSchema) {
            setSchemaStr(JSON.stringify(postCallSchema, null, 2));
        }
    }, [postCallSchema]);

    const isDirty = isEnabled !== hasSchema || (isEnabled && schemaStr !== initialStr);
    useUnsavedChanges("pci", isDirty);

    const handleSave = async () => {
        setIsSaving(true);
        setError(null);
        try {
            let parsedSchema: Record<string, unknown>[] | null = [];
            if (isEnabled) {
                try {
                    parsedSchema = JSON.parse(schemaStr);
                    if (!Array.isArray(parsedSchema)) {
                        throw new Error("Schema must be an array of objects");
                    }
                } catch (e: any) {
                    setError("Invalid JSON: " + e.message);
                    setIsSaving(false);
                    return;
                }
            }
            await onSave(parsedSchema);
        } catch (error) {
            console.error("Failed to save post-call schema:", error);
            setError("Failed to save. Check console for details.");
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <Card id="pci" className="border border-border bg-card rounded-xl shadow-xs">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                    <Brain className="h-4 w-4" />
                    Post-Call Intelligence
                </CardTitle>
                <CardDescription>
                    Automatically extract structured data using your workflow's Intelligence LLM after the call ends.
                </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
                <div className="flex items-center space-x-2">
                    <Switch
                        id="enable-pci"
                        checked={isEnabled}
                        onCheckedChange={setIsEnabled}
                    />
                    <Label htmlFor="enable-pci">Enable Post-Call Intelligence</Label>
                </div>
                {isEnabled && (
                    <div className="space-y-2">
                        <Label>JSON Schema Array</Label>
                        <p className="text-sm text-muted-foreground">
                            Define the fields to extract. Each object should have a name, type, and description.
                        </p>
                        <Textarea
                            value={schemaStr}
                            onChange={(e) => setSchemaStr(e.target.value)}
                            className="font-mono text-xs h-64"
                            placeholder={defaultSchemaStr}
                        />
                        {error && <p className="text-sm text-red-500">{error}</p>}
                    </div>
                )}
            </CardContent>
            <CardFooter className="bg-muted/50 py-4 px-6 flex justify-end">
                <Button onClick={handleSave} disabled={!isDirty || isSaving} className="min-w-24">
                    {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Save Changes
                </Button>
            </CardFooter>
        </Card>
    );
}

function DictionarySection({
    dictionary,
    onSave,
}: {
    dictionary: string;
    onSave: (dictionary: string) => Promise<void>;
}) {
    const [dictionaryValue, setDictionaryValue] = useState(dictionary);
    const [isSaving, setIsSaving] = useState(false);
    const carrierAmdEnabled = useCarrierAmdEnabled(true);

    const isDirty = dictionaryValue !== dictionary;

    useUnsavedChanges("dictionary", isDirty);

    const handleSave = async () => {
        setIsSaving(true);
        try {
            await onSave(dictionaryValue);
            toast.success(`Dictionary saved. ${PUBLISH_WORKFLOW_REMINDER}`);
        } catch (error) {
            console.error("Failed to save dictionary:", error);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <Card id="dictionary">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                    <BookA className="h-4 w-4" />
                    Dictionary
                </CardTitle>
                <CardDescription>
                    Add words the agent should actively listen for &mdash; company jargon, names,
                    industry terms. May incur extra cost depending on provider.
                </CardDescription>
            </CardHeader>
            <CardContent>
                <Textarea
                    placeholder="Enter words separated by comma (e.g. billing department, tretinoin)"
                    value={dictionaryValue}
                    onChange={(e) => setDictionaryValue(e.target.value)}
                    rows={4}
                    className="resize-none"
                />
            </CardContent>
            <CardFooter className="justify-end gap-3 border-t pt-6">
                {isDirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
                <Button onClick={handleSave} disabled={isSaving || !isDirty}>
                    {isSaving ? "Saving..." : "Save Dictionary"}
                </Button>
            </CardFooter>
        </Card>
    );
}

// ---------------------------------------------------------------------------
// Section: Voicemail Detection
// ---------------------------------------------------------------------------

function VoicemailSection({
    workflowConfigurations,
    workflowName,
    onSave,
}: {
    workflowConfigurations: WorkflowConfigurations;
    workflowName: string;
    onSave: (configurations: WorkflowConfigurations, workflowName: string) => Promise<void>;
}) {
    const getConfig = (): VoicemailDetectionConfiguration => ({
        ...DEFAULT_VOICEMAIL_DETECTION_CONFIGURATION,
        ...workflowConfigurations.voicemail_detection,
    });

    const [enabled, setEnabled] = useState(getConfig().enabled);
    const [useWorkflowLlm, setUseWorkflowLlm] = useState(getConfig().use_workflow_llm);
    const [provider, setProvider] = useState(getConfig().provider || "openai");
    const [model, setModel] = useState(getConfig().model || "gpt-4.1");
    const [apiKey, setApiKey] = useState(getConfig().api_key || "");
    const [systemPrompt, setSystemPrompt] = useState(getConfig().system_prompt || DEFAULT_VOICEMAIL_SYSTEM_PROMPT);
    const [longSpeechTimeout, setLongSpeechTimeout] = useState(getConfig().long_speech_timeout);
    const [voicemailMessage, setVoicemailMessage] = useState(getConfig().voicemail_message || "");
    const [voicemailMessageMaxWaitSecs, setVoicemailMessageMaxWaitSecs] = useState(
        getConfig().voicemail_message_max_wait_secs ?? 12.0
    );
    const [isSaving, setIsSaving] = useState(false);
    const carrierAmdEnabled = useCarrierAmdEnabled(true);

    const isDirty = useMemo(() => {
        const init = {
            ...DEFAULT_VOICEMAIL_DETECTION_CONFIGURATION,
            ...workflowConfigurations.voicemail_detection,
        };
        return (
            enabled !== init.enabled ||
            useWorkflowLlm !== init.use_workflow_llm ||
            provider !== (init.provider || "openai") ||
            model !== (init.model || "gpt-4.1") ||
            apiKey !== (init.api_key || "") ||
            systemPrompt !== (init.system_prompt || DEFAULT_VOICEMAIL_SYSTEM_PROMPT) ||
            longSpeechTimeout !== init.long_speech_timeout ||
            voicemailMessage !== (init.voicemail_message || "") ||
            voicemailMessageMaxWaitSecs !== (init.voicemail_message_max_wait_secs ?? 12.0)
        );
    }, [
        enabled,
        useWorkflowLlm,
        provider,
        model,
        apiKey,
        systemPrompt,
        longSpeechTimeout,
        voicemailMessage,
        voicemailMessageMaxWaitSecs,
        workflowConfigurations,
    ]);

    useUnsavedChanges("voicemail", isDirty);

    const handleSave = async () => {
        setIsSaving(true);
        try {
            const voicemailConfig: VoicemailDetectionConfiguration = {
                enabled,
                use_workflow_llm: useWorkflowLlm,
                provider: useWorkflowLlm ? undefined : provider,
                model: useWorkflowLlm ? undefined : model,
                api_key: useWorkflowLlm ? undefined : apiKey,
                system_prompt:
                    systemPrompt && systemPrompt !== DEFAULT_VOICEMAIL_SYSTEM_PROMPT ? systemPrompt : undefined,
                long_speech_timeout: longSpeechTimeout,
                voicemail_message: voicemailMessage.trim() || undefined,
                voicemail_message_max_wait_secs: voicemailMessage.trim()
                    ? voicemailMessageMaxWaitSecs
                    : undefined,
            };
            await onSave(
                { ...workflowConfigurations, voicemail_detection: voicemailConfig },
                workflowName,
            );
            toast.success(`Voicemail settings saved. ${PUBLISH_WORKFLOW_REMINDER}`);
        } catch (error) {
            console.error("Failed to save voicemail settings:", error);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <Card id="voicemail">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                    <PhoneOff className="h-4 w-4" />
                    Voicemail Detection
                </CardTitle>
                <CardDescription>
                    Automatically detect and end calls when a voicemail system is reached.
                </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                <div className="flex items-center space-x-2 rounded-md border bg-muted/20 p-2">
                    <Switch id="voicemail-enabled" checked={enabled} onCheckedChange={setEnabled} />
                    <Label htmlFor="voicemail-enabled">Enable Voicemail Detection</Label>
                </div>

                {!enabled && carrierAmdEnabled && (
                    <div className="rounded-md border border-muted-foreground/20 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                        Note: Carrier-level AMD is still enabled on your telephony trunk and will hang up on voicemails automatically.
                    </div>
                )}

                {enabled && (
                    <>
                        {/* LLM Configuration */}
                        <div className="space-y-3">
                            <div className="flex items-center space-x-2 rounded-md border bg-muted/20 p-2">
                                <Switch
                                    id="voicemail-use-workflow-llm"
                                    checked={useWorkflowLlm}
                                    onCheckedChange={setUseWorkflowLlm}
                                />
                                <Label htmlFor="voicemail-use-workflow-llm">Use Workflow LLM</Label>
                                <Label className="ml-2 text-xs text-muted-foreground">
                                    Use the LLM configured in your account settings.
                                </Label>
                            </div>

                            {!useWorkflowLlm && (
                                <LLMConfigSelector
                                    provider={provider}
                                    onProviderChange={setProvider}
                                    model={model}
                                    onModelChange={setModel}
                                    apiKey={apiKey}
                                    onApiKeyChange={setApiKey}
                                />
                            )}
                        </div>

                        {/* System Prompt */}
                        <div className="space-y-2">
                            <Label>System Prompt</Label>
                            <p className="text-xs text-muted-foreground">
                                The LLM must respond with either &quot;CONVERSATION&quot; or &quot;VOICEMAIL&quot;.
                            </p>
                            <Textarea
                                value={systemPrompt}
                                onChange={(e) => setSystemPrompt(e.target.value)}
                                className="min-h-[200px] font-mono text-xs"
                            />
                        </div>

                        {/* Timing */}
                        <div className="space-y-2 rounded-md border bg-muted/10 p-3">
                            <Label className="font-medium">Timing</Label>
                            <div className="space-y-2">
                                <Label className="text-sm">Speech Cutoff (seconds)</Label>
                                <p className="text-xs text-muted-foreground">
                                    Trigger classification early if first turn speech exceeds this duration.
                                </p>
                                <Input
                                    type="number"
                                    step="0.5"
                                    min="1"
                                    max="30"
                                    value={longSpeechTimeout}
                                    onChange={(e) => setLongSpeechTimeout(parseFloat(e.target.value) || 8.0)}
                                />
                            </div>
                        </div>

                        {/* Outbound Mailbox Message */}
                        <div className="space-y-3 rounded-md border bg-muted/10 p-3">
                            <div className="space-y-1">
                                <Label htmlFor="settings-voicemail-message" className="font-medium">
                                    Voicemail Message (Outbound Only, Optional)
                                </Label>
                                <p className="text-xs text-muted-foreground">
                                    Leave blank to hang up immediately on voicemail. When set, outbound telephony calls distinguish personal mailboxes from carrier messages, wait via VAD for the greeting to finish, speak this message, and hang up. Ignored on inbound and web calls (and disabled on realtime models).
                                </p>
                            </div>
                            <Textarea
                                id="settings-voicemail-message"
                                placeholder="Hi {{name | fallback:there}}, this is Talkar calling..."
                                value={voicemailMessage}
                                onChange={(e) => setVoicemailMessage(e.target.value)}
                                className="min-h-[84px] text-xs"
                            />
                            {voicemailMessage.trim().length > 0 && (
                                <div className="space-y-3 pt-1">
                                    <div className="space-y-1.5">
                                        <Label htmlFor="settings-voicemail-max-wait" className="text-sm">
                                            Max Wait for Beep (seconds)
                                        </Label>
                                        <p className="text-xs text-muted-foreground">
                                            Maximum time to wait for the mailbox greeting to finish before hanging up (3–25s, default 12s).
                                        </p>
                                        <Input
                                            id="settings-voicemail-max-wait"
                                            type="number"
                                            step="1"
                                            min="3"
                                            max="25"
                                            value={voicemailMessageMaxWaitSecs}
                                            onChange={(e) => {
                                                const val = parseFloat(e.target.value);
                                                setVoicemailMessageMaxWaitSecs(
                                                    Number.isFinite(val) ? Math.min(25, Math.max(3, val)) : 12.0
                                                );
                                            }}
                                        />
                                    </div>
                                    {carrierAmdEnabled && (
                                        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                                            <strong>Carrier AMD Auto-Bypass Active:</strong> Carrier-level Answering Machine Detection is enabled on your telephony trunk. Calls for this agent will automatically bypass Carrier AMD so the AI Voicemail Detector can wait for the beep and leave your custom message. Campaign voicemail retries are also skipped once a message is left.
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </>
                )}
            </CardContent>
            <CardFooter className="justify-end gap-3 border-t pt-6">
                {isDirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
                <Button onClick={handleSave} disabled={isSaving || !isDirty}>
                    {isSaving ? "Saving..." : "Save Voicemail Settings"}
                </Button>
            </CardFooter>
        </Card>
    );
}

// ---------------------------------------------------------------------------
// Section: Agent UUID
// ---------------------------------------------------------------------------

function AgentUuidSection({ workflowUuid }: { workflowUuid: string }) {
    const handleCopy = async () => {
        try {
            await copyTextToClipboard(workflowUuid);
            toast.success("Agent UUID copied");
        } catch {
            toast.error("Failed to copy Agent UUID");
        }
    };

    return (
        <Card id="identity">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                    <Fingerprint className="h-4 w-4" />
                    Agent UUID
                </CardTitle>
                <CardDescription>
                    Stable identifier for this agent. Used in agent-stream URLs and
                    other integrations where a numeric workflow ID isn&apos;t portable.
                </CardDescription>
            </CardHeader>
            <CardContent>
                <button
                    type="button"
                    onClick={handleCopy}
                    title="Click to copy"
                    className="group flex w-full items-center gap-2 rounded-md border bg-muted/20 p-2 text-left font-mono text-xs transition-colors hover:bg-muted/40"
                >
                    <code className="flex-1 truncate">{workflowUuid}</code>
                    <Clipboard className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                </button>
            </CardContent>
            <CardFooter className="border-t pt-6">
                <Button variant="outline" size="sm" onClick={handleCopy}>
                    <Clipboard className="h-3.5 w-3.5 mr-2" />
                    Copy UUID
                </Button>
            </CardFooter>
        </Card>
    );
}

// ---------------------------------------------------------------------------
// Section: Model Overrides
// ---------------------------------------------------------------------------

function withoutModelConfigurationOverrides(configurations: WorkflowConfigurations): WorkflowConfigurations {
    const next = { ...configurations };
    delete next.model_overrides;
    delete next.model_configuration_v2_override;
    return next;
}

function WorkflowModelOverridesSection({
    workflowConfigurations,
    workflowName,
    onSave,
    modelConfigurationDefaults,
    organizationModelConfiguration,
    modelConfigurationPricing,
    modelConfigurationLoading,
    modelConfigurationError,
}: {
    workflowConfigurations: WorkflowConfigurations;
    workflowName: string;
    onSave: (configurations: WorkflowConfigurations, workflowName: string) => Promise<void>;
    modelConfigurationDefaults: ModelConfigurationDefaultsV2 | null;
    organizationModelConfiguration: OrganizationAiModelConfigurationResponse | null;
    modelConfigurationPricing: ModelConfigurationPricingResponse | null;
    modelConfigurationLoading: boolean;
    modelConfigurationError: string | null;
}) {
    const routeParams = useParams();
    const workflowId = Number(routeParams?.workflowId);
    const savedV2Override = workflowConfigurations.model_configuration_v2_override;
    const hasSavedModelOverride = Boolean(savedV2Override || workflowConfigurations.model_overrides);
    const [overrideEnabled, setOverrideEnabled] = useState(Boolean(savedV2Override));
    const [modelOverrideTab, setModelOverrideTab] = useState<"raw" | "stacks">("raw");
    const [isRemovingOverride, setIsRemovingOverride] = useState(false);

    useEffect(() => {
        setOverrideEnabled(Boolean(workflowConfigurations.model_configuration_v2_override));
    }, [workflowConfigurations.model_configuration_v2_override]);

    const hasOrgConfiguration = organizationModelConfiguration?.source === "organization_v2";

    const saveV2Override = async (configuration: OrganizationAiModelConfigurationV2) => {
        const nextConfigurations = withoutModelConfigurationOverrides(workflowConfigurations);
        nextConfigurations.model_configuration_v2_override = configuration;
        await onSave(nextConfigurations, workflowName);
        toast.success(`Model override saved. ${PUBLISH_WORKFLOW_REMINDER}`);
    };

    const removeV2Override = async () => {
        setIsRemovingOverride(true);
        try {
            await onSave(withoutModelConfigurationOverrides(workflowConfigurations), workflowName);
            setOverrideEnabled(false);
            toast.success(`Organization model configuration saved. ${PUBLISH_WORKFLOW_REMINDER}`);
        } finally {
            setIsRemovingOverride(false);
        }
    };

    return (
        <Card id="models">
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                    <Brain className="h-4 w-4" />
                    Model Overrides
                </CardTitle>
                <CardDescription>
                    Override the full organization model configuration for this workflow.{" "}
                    <a href={SETTINGS_DOCUMENTATION_URLS.modelOverrides} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 underline">Learn more <ExternalLink className="h-3 w-3" /></a>
                </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                {modelConfigurationLoading && (
                    <div className="flex items-center gap-2 rounded-md border p-4 text-sm text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Loading model configuration
                    </div>
                )}

                {modelConfigurationError && (
                    <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                        {modelConfigurationError}
                    </div>
                )}

                {!modelConfigurationLoading && !modelConfigurationError && !hasOrgConfiguration && (
                    <div className="flex flex-col gap-3 rounded-md border bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-sm text-muted-foreground">
                            Set up your organization model configuration before overriding it per workflow.
                        </p>
                        <Button type="button" variant="outline" size="sm" asChild>
                            <Link href="/model-configurations">Configure Models</Link>
                        </Button>
                    </div>
                )}

                {!modelConfigurationLoading && !modelConfigurationError && hasOrgConfiguration && modelConfigurationDefaults && organizationModelConfiguration && (
                    <>
                        <div className="flex items-center justify-between rounded-md border p-4">
                            <div className="space-y-0.5">
                                <Label htmlFor="workflow-model-v2-override" className="text-sm font-medium">
                                    Override for this workflow
                                </Label>
                                <p className="text-xs text-muted-foreground">
                                    {overrideEnabled
                                        ? "This workflow uses its own complete model configuration."
                                        : "This workflow uses the organization model configuration."}
                                </p>
                            </div>
                            <Switch
                                id="workflow-model-v2-override"
                                checked={overrideEnabled}
                                onCheckedChange={setOverrideEnabled}
                            />
                        </div>

                        {overrideEnabled ? (
                            <div className="space-y-4">
                                <div className="inline-flex rounded-lg border bg-muted p-1">
                                    <button
                                        type="button"
                                        onClick={() => setModelOverrideTab("raw")}
                                        className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                                            modelOverrideTab === "raw"
                                                ? "bg-background text-foreground shadow-sm"
                                                : "text-muted-foreground hover:text-foreground"
                                        }`}
                                    >
                                        AI Models Configuration
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setModelOverrideTab("stacks")}
                                        className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                                            modelOverrideTab === "stacks"
                                                ? "bg-background text-foreground shadow-sm"
                                                : "text-muted-foreground hover:text-foreground"
                                        }`}
                                    >
                                        Talkar Stacks
                                    </button>
                                </div>

                                {modelOverrideTab === "raw" ? (
                                    <AIModelConfigurationV2Editor
                                        defaults={modelConfigurationDefaults}
                                        configuration={
                                            (savedV2Override as OrganizationAiModelConfigurationV2 | undefined)
                                            || (organizationModelConfiguration.configuration as OrganizationAiModelConfigurationV2 | null)
                                        }
                                        effectiveConfiguration={
                                            savedV2Override
                                                ? null
                                                : organizationModelConfiguration.effective_configuration
                                        }
                                        pricing={modelConfigurationPricing}
                                        submitLabel="Save Model Override"
                                        onSave={saveV2Override}
                                    />
                                ) : (
                                    <TalkarStackConfigurator
                                        defaults={modelConfigurationDefaults}
                                        configuration={
                                            (savedV2Override as OrganizationAiModelConfigurationV2 | undefined)
                                            || (organizationModelConfiguration.configuration as OrganizationAiModelConfigurationV2 | null)
                                        }
                                        effectiveConfiguration={
                                            (savedV2Override as OrganizationAiModelConfigurationV2 | undefined)
                                            || organizationModelConfiguration.effective_configuration
                                        }
                                        onSave={saveV2Override}
                                        workflowId={Number.isFinite(workflowId) ? workflowId : undefined}
                                        onEnableCustom={() => setModelOverrideTab("raw")}
                                    />
                                )}
                            </div>
                        ) : (
                            <div className="rounded-md border bg-muted/20 p-4">
                                <p className="text-sm text-muted-foreground">
                                    Using organization model configuration.
                                </p>
                                {hasSavedModelOverride && (
                                    <Button
                                        type="button"
                                        className="mt-3"
                                        onClick={removeV2Override}
                                        disabled={isRemovingOverride}
                                    >
                                        {isRemovingOverride ? "Saving..." : "Save Organization Configuration"}
                                    </Button>
                                )}
                            </div>
                        )}
                    </>
                )}
            </CardContent>
        </Card>
    );
}

// ---------------------------------------------------------------------------
// Section: Call Outcome
// ---------------------------------------------------------------------------

function CallOutcomeSection({
    workflowConfigurations,
    workflowName,
    onSave,
}: {
    workflowConfigurations: WorkflowConfigurations;
    workflowName: string;
    onSave: (configurations: WorkflowConfigurations, newWorkflowName: string) => Promise<void>;
}) {
    const [mode, setMode] = useState<'auto' | 'custom'>(
        workflowConfigurations.call_outcome_mode ?? 'auto'
    );
    const [prompt, setPrompt] = useState<string>(
        workflowConfigurations.call_outcome_prompt ?? ''
    );
    const [isSaving, setIsSaving] = useState(false);
    const carrierAmdEnabled = useCarrierAmdEnabled(true);

    useEffect(() => {
        setMode(workflowConfigurations.call_outcome_mode ?? 'auto');
        setPrompt(workflowConfigurations.call_outcome_prompt ?? '');
    }, [workflowConfigurations.call_outcome_mode, workflowConfigurations.call_outcome_prompt]);

    const hasChanges =
        mode !== (workflowConfigurations.call_outcome_mode ?? 'auto') ||
        prompt !== (workflowConfigurations.call_outcome_prompt ?? '');

    const handleSave = async () => {
        setIsSaving(true);
        try {
            await onSave(
                {
                    ...workflowConfigurations,
                    call_outcome_mode: mode,
                    call_outcome_prompt: prompt,
                },
                workflowName
            );
            toast.success("Call outcome settings saved", { description: PUBLISH_WORKFLOW_REMINDER });
        } catch (err) {
            console.error("Failed to save call outcome settings:", err);
            toast.error("Failed to save call outcome settings");
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div id="call_outcome" className="rounded-xl border border-border bg-card text-card-foreground">
            <CardHeader className="border-b border-border/60 px-6 py-4">
                <div className="space-y-1">
                    <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
                        <CheckCircle2 className="h-4 w-4 text-orange-500" />
                        Call Outcome Evaluation
                    </CardTitle>
                    <CardDescription className="text-xs">
                        Post-call LLM evaluates the full transcript and classifies connected calls as Completed, Partial, or Failed.
                    </CardDescription>
                </div>
            </CardHeader>
            <CardContent className="p-6 space-y-5">
                <div className="flex items-center justify-between gap-4">
                    <div className="space-y-0.5">
                        <Label className="text-sm font-medium">Evaluation Mode</Label>
                        <p className="text-xs text-muted-foreground">
                            Auto uses this agent&apos;s workflow node goals. Custom lets you write your own criteria.
                        </p>
                    </div>
                    <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-xs shrink-0">
                        <button
                            type="button"
                            onClick={() => setMode('auto')}
                            className={`px-3 py-1.5 rounded-sm font-medium transition-colors ${
                                mode === 'auto'
                                    ? 'bg-background text-foreground shadow-xs'
                                    : 'text-muted-foreground hover:text-foreground'
                            }`}
                        >
                            Auto
                        </button>
                        <button
                            type="button"
                            onClick={() => setMode('custom')}
                            className={`px-3 py-1.5 rounded-sm font-medium transition-colors ${
                                mode === 'custom'
                                    ? 'bg-background text-foreground shadow-xs'
                                    : 'text-muted-foreground hover:text-foreground'
                            }`}
                        >
                            Custom
                        </button>
                    </div>
                </div>

                {mode === 'custom' && (
                    <div className="space-y-2">
                        <Label htmlFor="call_outcome_prompt" className="text-xs font-medium">
                            Custom Evaluation Criteria
                        </Label>
                        <textarea
                            id="call_outcome_prompt"
                            rows={4}
                            maxLength={2000}
                            placeholder="Define criteria for Completed vs Partial vs Failed (e.g. Mark completed only if caller confirmed delivery or rescheduled)..."
                            value={prompt}
                            onChange={(e) => setPrompt(e.target.value)}
                            className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        />
                        <p className="text-[11px] text-muted-foreground">
                            Always outputs one of: <code className="text-foreground">completed</code>, <code className="text-foreground">partial</code>, or <code className="text-foreground">failed</code>.
                        </p>
                    </div>
                )}
            </CardContent>
            <CardFooter className="border-t border-border/60 px-6 py-4 flex justify-end">
                <Button size="sm" onClick={handleSave} disabled={isSaving || !hasChanges}>
                    {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : null}
                    Save Call Outcome Settings
                </Button>
            </CardFooter>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Main Page
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Page wrapper — handles auth & data fetching, then mounts the content
// component only when everything is loaded. This avoids useWorkflowState
// running with empty initial values and overwriting the Zustand store.
// ---------------------------------------------------------------------------

export default function WorkflowSettingsPage() {
    const params = useParams();
    const router = useRouter();
    const { user, redirectToLogin, loading: authLoading } = useAuth();
    const [workflow, setWorkflow] = useState<WorkflowResponse | undefined>(undefined);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const { orgContext } = useOrgConfig();
    const dograhOrgId = orgContext?.organization_id;

    // Redirect Talkar customers away from settings
    useEffect(() => {
        if (!dograhOrgId) return;
        const isAdminBypass = document.cookie.includes('talkar_admin_bypass=true');
        if (isAdminBypass) return;

        fetch(`/api/talkar/customers/status?dograh_org_id=${dograhOrgId}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
                if (data?.status) {
                    // Talkar customer — redirect to overview
                    router.replace('/overview');
                }
            })
            .catch(() => { /* fail open */ });
    }, [dograhOrgId, router]);

    useEffect(() => {
        if (!authLoading && !user) {
            redirectToLogin();
        }
    }, [authLoading, user, redirectToLogin]);

    useEffect(() => {
        const fetchWorkflow = async () => {
            if (!user) return;
            try {
                const response = await getWorkflowApiV1WorkflowFetchWorkflowIdGet({
                    path: { workflow_id: Number(params.workflowId) },
                });
                setWorkflow(response.data);
            } catch (err) {
                setError("Failed to fetch workflow");
                logger.error(`Error fetching workflow settings: ${err}`);
            } finally {
                setLoading(false);
            }
        };
        if (user) fetchWorkflow();
    }, [params.workflowId, user]);

    if (loading || authLoading) return <SpinLoader />;

    if (error || !workflow) {
        return (
            <div className="flex min-h-screen items-center justify-center">
                <div className="text-lg text-destructive">{error || "Workflow not found"}</div>
            </div>
        );
    }

    if (!user) return null;

    return <WorkflowSettingsContent workflow={workflow} user={user} />;
}

// ---------------------------------------------------------------------------
// Content — only mounts once the workflow API response is available, so
// useWorkflowState always initialises with real data.
// ---------------------------------------------------------------------------

function WorkflowSettingsContent({
    workflow,
    user,
}: {
    workflow: WorkflowResponse;
    user: { id: string; email?: string };
}) {
    return (
        <UnsavedChangesProvider>
            <WorkflowSettingsInner workflow={workflow} user={user} />
        </UnsavedChangesProvider>
    );
}

function WorkflowSettingsInner({
    workflow,
    user,
}: {
    workflow: WorkflowResponse;
    user: { id: string; email?: string };
}) {
    const router = useRouter();
    const { dirtySections, confirmNavigate } = useUnsavedChangesContext();

    const [isEmbedDialogOpen, setIsEmbedDialogOpen] = useState(false);
    const [activeSection, setActiveSection] = useState("general");
    const [modelConfigurationDefaults, setModelConfigurationDefaults] = useState<ModelConfigurationDefaultsV2 | null>(null);
    const [organizationModelConfiguration, setOrganizationModelConfiguration] = useState<OrganizationAiModelConfigurationResponse | null>(null);
    const [modelConfigurationPricing, setModelConfigurationPricing] = useState<ModelConfigurationPricingResponse | null>(null);
    const [modelConfigurationLoading, setModelConfigurationLoading] = useState(true);
    const [modelConfigurationError, setModelConfigurationError] = useState<string | null>(null);
    const hasFetchedModelConfiguration = useRef(false);

    const workflowId = workflow.id;

    const initialFlow = useMemo(
        () => ({
            nodes: workflow.workflow_definition.nodes as FlowNode[],
            edges: workflow.workflow_definition.edges as FlowEdge[],
            viewport: { x: 0, y: 0, zoom: 0 },
        }),
        [workflow],
    );

    const initialTemplateContextVariables = useMemo(
        () => (workflow.template_context_variables as Record<string, string>) || {},
        [workflow],
    );

    const initialWorkflowConfigurations = useMemo(
        () => (
            workflow.workflow_configurations
                ? (workflow.workflow_configurations as WorkflowConfigurations)
                : undefined
        ),
        [workflow],
    );

    const initialPostCallSchema = useMemo(
        () => (workflow.post_call_schema as Record<string, unknown>[] | null) || null,
        [workflow],
    );

    const {
        workflowName,
        workflowConfigurations,
        textChatInactivityTimeoutConstraints,
        templateContextVariables,
        dictionary,
        postCallSchema,
        saveWorkflowConfigurations,
        saveTemplateContextVariables,
        saveDictionary,
        savePostCallSchema,
    } = useWorkflowState({
        initialWorkflowName: workflow.name,
        workflowId,
        initialFlow,
        initialTemplateContextVariables,
        initialWorkflowConfigurations,
        initialPostCallSchema,
        user,
    });
    const resolvedWorkflowConfigurationsForRender = workflowConfigurations
        ? resolveWorkflowConfigurations(workflowConfigurations)
        : null;

    useEffect(() => {
        if (hasFetchedModelConfiguration.current) return;
        hasFetchedModelConfiguration.current = true;

        const loadModelConfiguration = async () => {
            setModelConfigurationLoading(true);
            setModelConfigurationError(null);
            const [defaultsResult, configurationResult, pricingResult] = await Promise.all([
                getModelConfigurationV2DefaultsApiV1OrganizationsModelConfigurationsV2DefaultsGet(),
                getModelConfigurationV2ApiV1OrganizationsModelConfigurationsV2Get(),
                fetchModelConfigurationPricing(),
            ]);

            if (defaultsResult.error) {
                setModelConfigurationError(detailFromError(defaultsResult.error, "Failed to load model configuration defaults"));
                setModelConfigurationLoading(false);
                return;
            }
            if (configurationResult.error) {
                setModelConfigurationError(detailFromError(configurationResult.error, "Failed to load model configuration"));
                setModelConfigurationLoading(false);
                return;
            }

            setModelConfigurationDefaults(defaultsResult.data as ModelConfigurationDefaultsV2);
            setOrganizationModelConfiguration(configurationResult.data || null);
            setModelConfigurationPricing(pricingResult);
            setModelConfigurationLoading(false);
        };

        loadModelConfiguration();
    }, []);

    // Intersection observer for active sidebar link
    useEffect(() => {
        const ids = NAV_ITEMS.map((n) => n.id);
        const observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) {
                        setActiveSection(entry.target.id);
                        break;
                    }
                }
            },
            { rootMargin: "-20% 0px -60% 0px" },
        );
        ids.forEach((id) => {
            const el = document.getElementById(id);
            if (el) observer.observe(el);
        });
        return () => observer.disconnect();
    }, []);

    return (
        <div className="min-h-screen bg-background text-foreground">
            {/* Sticky Header */}
            <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur-xs">
                <div className="w-full px-4 sm:px-6 lg:px-10 py-3.5 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => confirmNavigate(() => router.push(`/workflow/${workflowId}`))}
                            className="h-8 px-2.5 text-xs gap-1.5 rounded-lg border-border/70 shrink-0"
                        >
                            <ArrowLeft className="h-3.5 w-3.5" />
                            Editor
                        </Button>
                        <div className="h-5 w-px bg-border/70 shrink-0" />
                        <div className="min-w-0">
                            <div className="flex items-center gap-2">
                                <h1 className="text-sm font-semibold text-foreground tracking-tight truncate">
                                    {workflowName || workflow.name}
                                </h1>
                                {dirtySections.size > 0 && (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-orange-500/10 border border-orange-500/25 px-2 py-0.5 text-[10px] font-semibold text-orange-500 shrink-0">
                                        <span className="h-1.5 w-1.5 rounded-full bg-orange-500" />
                                        Unsaved
                                    </span>
                                )}
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                                Agent Configuration &amp; Settings
                            </p>
                        </div>
                    </div>
                </div>
            </header>

            {/* Mobile horizontal section pills */}
            <div className="md:hidden sticky top-[61px] z-10 border-b border-border bg-background/95 backdrop-blur-xs px-4 py-2 overflow-x-auto">
                <div className="flex items-center gap-1.5">
                    {NAV_ITEMS.map((item) => {
                        const Icon = item.icon;
                        const isActive = activeSection === item.id;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                onClick={() => setActiveSection(item.id)}
                                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${isActive
                                    ? "bg-orange-500/10 text-orange-500 border border-orange-500/30"
                                    : "text-muted-foreground hover:text-foreground"
                                    }`}
                            >
                                <Icon className="h-3.5 w-3.5" />
                                {item.label}
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Left Grouped Nav + Content Workspace */}
            <div className="w-full flex gap-8 px-4 sm:px-6 lg:px-10 py-6">
                {/* Sticky Grouped Left Sidebar Navigation */}
                <aside className="hidden md:block w-56 shrink-0">
                    <div className="sticky top-20 space-y-5">
                        {NAV_GROUPS.map((groupName) => {
                            const items = NAV_ITEMS.filter((n) => n.group === groupName);
                            return (
                                <div key={groupName} className="space-y-1">
                                    <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                                        {groupName}
                                    </p>
                                    {items.map((item) => {
                                        const Icon = item.icon;
                                        const isDirty = dirtySections.has(item.id);
                                        const isActive = activeSection === item.id;
                                        return (
                                            <button
                                                key={item.id}
                                                type="button"
                                                onClick={() => setActiveSection(item.id)}
                                                className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${isActive
                                                    ? "bg-orange-500/10 text-orange-500 font-semibold"
                                                    : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                                                    }`}
                                            >
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <Icon className="h-3.5 w-3.5 shrink-0" />
                                                    <span className="truncate">{item.label}</span>
                                                </div>
                                                {isDirty && (
                                                    <span className="h-1.5 w-1.5 rounded-full bg-orange-500 shrink-0" />
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                            );
                        })}
                    </div>
                </aside>

                {/* Right Content Panels */}
                <div className="min-w-0 flex-1">
                    {resolvedWorkflowConfigurationsForRender && (
                        <div className="space-y-6">
                            {/* General, Turn Detection, Ambient Noise, Context & Memory */}
                            {(activeSection === "general" ||
                                activeSection === "turn_detection" ||
                                activeSection === "ambient" ||
                                activeSection === "ai_context") && (
                                    <GeneralSection
                                        workflowConfigurations={resolvedWorkflowConfigurationsForRender}
                                        workflowName={workflowName || workflow.name}
                                        workflowId={workflowId}
                                        enableDtmf={(workflow as any).enable_dtmf ?? false}
                                        onSave={saveWorkflowConfigurations}
                                        activeSubsection={activeSection}
                                        isStandardStackTier={
                                            ((
                                                (resolvedWorkflowConfigurationsForRender.model_configuration_v2_override as Record<string, unknown> | undefined) ??
                                                (organizationModelConfiguration?.configuration as Record<string, unknown> | null | undefined) ??
                                                (organizationModelConfiguration?.effective_configuration as Record<string, unknown> | undefined)
                                            )?.stack_tier) === "standard"
                                        }
                                    />
                                )}

                            {/* Models Override Section */}
                            {activeSection === "models" && (
                                <WorkflowModelOverridesSection
                                    workflowConfigurations={resolvedWorkflowConfigurationsForRender}
                                    workflowName={workflowName}
                                    onSave={saveWorkflowConfigurations}
                                    modelConfigurationDefaults={modelConfigurationDefaults}
                                    organizationModelConfiguration={organizationModelConfiguration}
                                    modelConfigurationPricing={modelConfigurationPricing}
                                    modelConfigurationLoading={modelConfigurationLoading}
                                    modelConfigurationError={modelConfigurationError}
                                />
                            )}

                            {/* Template Variables Section */}
                            {activeSection === "variables" && (
                                <TemplateVariablesSection
                                    templateContextVariables={templateContextVariables}
                                    onSave={saveTemplateContextVariables}
                                />
                            )}

                            {/* Dictionary Section */}
                            {activeSection === "dictionary" && (
                                <DictionarySection dictionary={dictionary} onSave={saveDictionary} />
                            )}

                            {/* PCI Section */}
                            {activeSection === "pci" && (
                                <PostCallIntelligenceSection
                                    postCallSchema={postCallSchema}
                                    onSave={savePostCallSchema}
                                />
                            )}

                            {/* Call Outcome Section */}
                            {activeSection === "call_outcome" && (
                                <CallOutcomeSection
                                    workflowConfigurations={resolvedWorkflowConfigurationsForRender}
                                    workflowName={workflowName}
                                    onSave={saveWorkflowConfigurations}
                                />
                            )}

                            {/* Voicemail Classifier Section */}
                            {activeSection === "voicemail" && (
                                <VoicemailSection
                                    workflowConfigurations={resolvedWorkflowConfigurationsForRender}
                                    workflowName={workflowName}
                                    onSave={saveWorkflowConfigurations}
                                />
                            )}

                            {/* Recordings Section */}
                            {activeSection === "recordings" && (
                                <div id="recordings" className="rounded-xl border border-border bg-card text-card-foreground">
                                    <CardHeader className="border-b border-border/60 px-6 py-4">
                                        <div className="flex items-start justify-between gap-4">
                                            <div className="space-y-1 min-w-0">
                                                <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
                                                    <Mic className="h-4 w-4 text-orange-500 shrink-0" />
                                                    Recordings
                                                </CardTitle>
                                                <CardDescription className="text-xs text-muted-foreground">
                                                    Recordings are managed at the organization level and shared across all agents. Use <code className="rounded bg-muted px-1 text-[11px]">@</code> in prompt fields to insert them.
                                                </CardDescription>
                                            </div>
                                            <a
                                                href={SETTINGS_DOCUMENTATION_URLS.recordings}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                                            >
                                                Docs
                                                <ExternalLink className="h-3 w-3" />
                                            </a>
                                        </div>
                                    </CardHeader>
                                    <CardFooter className="border-t border-border/60 px-6 py-3.5 justify-end">
                                        <Button variant="outline" asChild className="rounded-lg h-8 text-xs">
                                            <Link href="/recordings">
                                                Go to Recordings
                                                <ExternalLink className="ml-1.5 h-3.5 w-3.5" />
                                            </Link>
                                        </Button>
                                    </CardFooter>
                                </div>
                            )}

                            {/* Deployment Widget Section */}
                            {activeSection === "deployment" && (
                                <div id="deployment" className="rounded-xl border border-border bg-card text-card-foreground">
                                    <CardHeader className="border-b border-border/60 px-6 py-4">
                                        <div className="flex items-start justify-between gap-4">
                                            <div className="space-y-1 min-w-0">
                                                <CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
                                                    <Rocket className="h-4 w-4 text-orange-500 shrink-0" />
                                                    Add to Website
                                                </CardTitle>
                                                <CardDescription className="text-xs text-muted-foreground">
                                                    Configure an embeddable widget to add this voice agent to your website.
                                                </CardDescription>
                                            </div>
                                            <a
                                                href={SETTINGS_DOCUMENTATION_URLS.deployment}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                                            >
                                                Docs
                                                <ExternalLink className="h-3 w-3" />
                                            </a>
                                        </div>
                                    </CardHeader>
                                    <CardFooter className="border-t border-border/60 px-6 py-3.5 justify-end">
                                        <Button
                                            onClick={() => setIsEmbedDialogOpen(true)}
                                            className="rounded-lg h-8 px-3.5 text-xs font-medium bg-orange-500 hover:bg-orange-600 text-white cursor-pointer"
                                        >
                                            Configure Widget
                                        </Button>
                                    </CardFooter>
                                </div>
                            )}

                            {/* Report Section */}
                            {activeSection === "report" && (
                                <ReportSection workflowId={workflowId} />
                            )}

                            {/* Identity Key Section */}
                            {activeSection === "identity" && workflow.workflow_uuid && (
                                <AgentUuidSection workflowUuid={workflow.workflow_uuid} />
                            )}
                        </div>
                    )}
                </div>
            </div>

            {/* Dialogs for complex sections */}
            {resolvedWorkflowConfigurationsForRender && (
                <EmbedDialog
                    open={isEmbedDialogOpen}
                    onOpenChange={setIsEmbedDialogOpen}
                    workflowId={workflowId}
                    workflowName={workflowName || workflow.name}
                    workflowConfigurations={resolvedWorkflowConfigurationsForRender}
                    textChatInactivityTimeoutConstraints={textChatInactivityTimeoutConstraints}
                    onSaveWorkflowConfigurations={saveWorkflowConfigurations}
                />
            )}
        </div>
    );
}
