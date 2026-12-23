import { useEffect, useState } from "react";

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
    const [recoveryGraceSecs, setRecoveryGraceSecs] = useState(getConfig().recovery_grace_secs ?? 0);
    const [maxRecoveryRechecks, setMaxRecoveryRechecks] = useState(getConfig().max_recovery_rechecks ?? 2);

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
            setRecoveryGraceSecs(config.recovery_grace_secs ?? 0);
            setMaxRecoveryRechecks(config.max_recovery_rechecks ?? 2);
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
            recovery_grace_secs: recoveryGraceSecs,
            max_recovery_rechecks: maxRecoveryRechecks,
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
                                <div className="space-y-2">
                                    <Label className="text-sm">Recovery Grace Window (seconds)</Label>
                                    <Label className="text-xs text-muted-foreground">
                                        Wait this many seconds after voicemail is detected before hanging up, allowing live human pickup recovery (0 = instant hangup).
                                    </Label>
                                    <Input
                                        type="number"
                                        step="0.5"
                                        min="0"
                                        max="15"
                                        value={recoveryGraceSecs}
                                        onChange={(e) => {
                                            const v = parseFloat(e.target.value);
                                            setRecoveryGraceSecs(Number.isFinite(v) ? Math.min(15, Math.max(0, v)) : 0);
                                        }}
                                    />
                                </div>
                                {recoveryGraceSecs > 0 && (
                                    <div className="space-y-2">
                                        <Label className="text-sm">Max Recovery Re-Checks</Label>
                                        <Label className="text-xs text-muted-foreground">
                                            Maximum classifier re-evaluations allowed during the grace window before confirming voicemail.
                                        </Label>
                                        <Input
                                            type="number"
                                            step="1"
                                            min="1"
                                            max="5"
                                            value={maxRecoveryRechecks}
                                            onChange={(e) => {
                                                const v = parseInt(e.target.value, 10);
                                                setMaxRecoveryRechecks(Number.isFinite(v) ? Math.min(5, Math.max(1, v)) : 2);
                                            }}
                                        />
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
