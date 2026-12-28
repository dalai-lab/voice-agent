import { useEffect, useState } from "react";

import {
    getTelephonyConfigurationByIdApiV1OrganizationsTelephonyConfigsConfigIdGet,
    listTelephonyConfigurationsApiV1OrganizationsTelephonyConfigsGet,
} from "@/client/sdk.gen";
import { LLMConfigSelector } from "@/components/LLMConfigSelector";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
    DEFAULT_VOICEMAIL_DETECTION_CONFIGURATION,
    type VoicemailDetectionConfiguration,
    type WorkflowConfigurations,
} from "@/types/workflow-configurations";

// Must match VoicemailDetector.DEFAULT_SYSTEM_PROMPT in pipecat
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

interface VoicemailDetectionDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    workflowConfigurations: WorkflowConfigurations;
    onSave: (configurations: WorkflowConfigurations) => void;
}

export function useCarrierAmdEnabled(active: boolean = true): boolean {
    const [carrierAmdEnabled, setCarrierAmdEnabled] = useState(false);

    useEffect(() => {
        if (!active) return;
        let cancelled = false;
        (async () => {
            try {
                const listRes = await listTelephonyConfigurationsApiV1OrganizationsTelephonyConfigsGet({});
                const configs = listRes.data?.configurations ?? [];
                const target = configs.find((c) => c.is_default_outbound) ?? configs[0];
                if (!target || cancelled) return;
                const detailRes = await getTelephonyConfigurationByIdApiV1OrganizationsTelephonyConfigsConfigIdGet({
                    path: { config_id: target.id },
                });
                if (!cancelled) {
                    setCarrierAmdEnabled(Boolean((detailRes.data as { amd_enabled?: boolean } | undefined)?.amd_enabled));
                }
            } catch {
                // Non-fatal: leave false if telephony config is unavailable
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [active]);

    return carrierAmdEnabled;
}

export const VoicemailDetectionDialog = ({
    open,
    onOpenChange,
    workflowConfigurations,
    onSave,
}: VoicemailDetectionDialogProps) => {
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
    const carrierAmdEnabled = useCarrierAmdEnabled(open);

    // Sync state from props whenever the dialog opens
    useEffect(() => {
        if (open) {
            const config = {
                ...DEFAULT_VOICEMAIL_DETECTION_CONFIGURATION,
                ...workflowConfigurations.voicemail_detection,
            };
            setEnabled(config.enabled);
            setUseWorkflowLlm(config.use_workflow_llm);
            setProvider(config.provider || "openai");
            setModel(config.model || "gpt-4.1");
            setApiKey(config.api_key || "");
            setSystemPrompt(config.system_prompt || DEFAULT_VOICEMAIL_SYSTEM_PROMPT);
            setLongSpeechTimeout(config.long_speech_timeout);
            setVoicemailMessage(config.voicemail_message || "");
            setVoicemailMessageMaxWaitSecs(config.voicemail_message_max_wait_secs ?? 12.0);
        }
    }, [open, workflowConfigurations]);

    const handleOpenChange = (newOpen: boolean) => {
        onOpenChange(newOpen);
    };

    const handleSave = () => {
        const voicemailConfig: VoicemailDetectionConfiguration = {
            enabled,
            use_workflow_llm: useWorkflowLlm,
            provider: useWorkflowLlm ? undefined : provider,
            model: useWorkflowLlm ? undefined : model,
            api_key: useWorkflowLlm ? undefined : apiKey,
            system_prompt: systemPrompt && systemPrompt !== DEFAULT_VOICEMAIL_SYSTEM_PROMPT ? systemPrompt : undefined,
            long_speech_timeout: longSpeechTimeout,
            voicemail_message: voicemailMessage.trim() || undefined,
            voicemail_message_max_wait_secs: voicemailMessage.trim()
                ? voicemailMessageMaxWaitSecs
                : undefined,
        };

        onSave({
            ...workflowConfigurations,
            voicemail_detection: voicemailConfig,
        });
        onOpenChange(false);
    };

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Voicemail Detection</DialogTitle>
                    <DialogDescription>
                        Configure voicemail detection to automatically detect and end calls
                        when a voicemail system is reached.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4">
                    <div className="flex items-center space-x-2 p-2 border rounded-md bg-muted/20">
                        <Switch
                            id="voicemail-enabled"
                            checked={enabled}
                            onCheckedChange={setEnabled}
                        />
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
                                <div className="flex items-center space-x-2 p-2 border rounded-md bg-muted/20">
                                    <Switch
                                        id="voicemail-use-workflow-llm"
                                        checked={useWorkflowLlm}
                                        onCheckedChange={setUseWorkflowLlm}
                                    />
                                    <Label htmlFor="voicemail-use-workflow-llm">Use Workflow LLM</Label>
                                    <Label className="text-xs text-muted-foreground ml-2">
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
                            <div className="grid gap-2">
                                <Label>System Prompt</Label>
                                <Label className="text-xs text-muted-foreground">
                                    Prompt for voicemail classification.
                                    The LLM must respond with either &quot;CONVERSATION&quot; or &quot;VOICEMAIL&quot;.
                                </Label>
                                <Textarea
                                    value={systemPrompt}
                                    onChange={(e) => setSystemPrompt(e.target.value)}
                                    className="min-h-[200px] font-mono text-xs"
                                />
                            </div>

                            {/* Timing Configuration */}
                            <div className="grid gap-4 p-3 border rounded-md bg-muted/10">
                                <Label className="font-medium">Timing</Label>
                                <div className="space-y-2">
                                    <Label className="text-sm">Speech Cutoff (seconds)</Label>
                                    <Label className="text-xs text-muted-foreground">
                                        Trigger classification early if first turn speech exceeds this duration.
                                    </Label>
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
                            <div className="grid gap-2 p-3 border rounded-md bg-muted/10">
                                <Label htmlFor="voicemail-message" className="font-medium">
                                    Voicemail Message (Outbound Only, Optional)
                                </Label>
                                <Label className="text-xs text-muted-foreground">
                                    Leave blank to hang up immediately on voicemail. When set, outbound telephony calls distinguish personal mailboxes from carrier messages, wait via VAD for the greeting to finish, speak this message, and hang up. Ignored on inbound and web calls (and disabled on realtime models).
                                </Label>
                                <Textarea
                                    id="voicemail-message"
                                    placeholder="Hi {{name | fallback:there}}, this is Talkar calling..."
                                    value={voicemailMessage}
                                    onChange={(e) => setVoicemailMessage(e.target.value)}
                                    className="min-h-[84px] text-xs"
                                />

                                {voicemailMessage.trim().length > 0 && (
                                    <div className="space-y-3 pt-1">
                                        <div className="space-y-1.5">
                                            <Label htmlFor="voicemail-max-wait" className="text-sm">
                                                Max Wait for Beep (seconds)
                                            </Label>
                                            <Label className="text-xs text-muted-foreground">
                                                Maximum time to wait for the mailbox greeting to finish before hanging up (3–25s, default 12s).
                                            </Label>
                                            <Input
                                                id="voicemail-max-wait"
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
                </div>

                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)}>
                        Cancel
                    </Button>
                    <Button onClick={handleSave}>Save</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};
