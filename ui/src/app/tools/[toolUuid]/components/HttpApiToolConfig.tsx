"use client";

import { AlertTriangle, Globe, Info, KeyRound, MessageSquare, Sliders, Webhook } from "lucide-react";

import type { RecordingResponseSchema } from "@/client/types.gen";
import { StaticTextWarning, TextOrAudioInput } from "@/components/flow/TextOrAudioInput";
import {
    CredentialSelector,
    type HttpMethod,
    HttpMethodSelector,
    KeyValueEditor,
    type KeyValueItem,
    ParameterEditor,
    PresetParameterEditor,
    type PresetToolParameter,
    type ToolParameter,
    UrlInput,
} from "@/components/http";
import { BodyTemplateEditor } from "@/components/http/body-template-editor";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";

export interface HttpApiToolConfigProps {
    name: string;
    onNameChange: (name: string) => void;
    description: string;
    onDescriptionChange: (description: string) => void;
    httpMethod: HttpMethod;
    onHttpMethodChange: (method: HttpMethod) => void;
    url: string;
    onUrlChange: (url: string) => void;
    credentialUuid: string;
    onCredentialUuidChange: (uuid: string) => void;
    headers: KeyValueItem[];
    onHeadersChange: (headers: KeyValueItem[]) => void;
    parameters: ToolParameter[];
    onParametersChange: (parameters: ToolParameter[]) => void;
    presetParameters: PresetToolParameter[];
    bodyTemplate: Record<string, unknown> | null;
    onBodyTemplateChange: (template: Record<string, unknown> | null) => void;
    useBodyTemplate: boolean;
    onUseBodyTemplateChange: (use: boolean) => void;
    onBodyTemplateValidityChange: (isValid: boolean) => void;
    onPresetParametersChange: (parameters: PresetToolParameter[]) => void;
    timeoutMs: number;
    onTimeoutMsChange: (timeout: number) => void;
    customMessage: string;
    onCustomMessageChange: (message: string) => void;
    customMessageType: 'text' | 'audio';
    onCustomMessageTypeChange: (type: 'text' | 'audio') => void;
    customMessageRecordingId: string;
    onCustomMessageRecordingIdChange: (id: string) => void;
    recordings?: RecordingResponseSchema[];
}

export function HttpApiToolConfig({
    name,
    onNameChange,
    description,
    onDescriptionChange,
    httpMethod,
    onHttpMethodChange,
    url,
    onUrlChange,
    credentialUuid,
    onCredentialUuidChange,
    headers,
    onHeadersChange,
    parameters,
    onParametersChange,
    presetParameters,
    onPresetParametersChange,
    bodyTemplate,
    onBodyTemplateChange,
    useBodyTemplate,
    onUseBodyTemplateChange,
    onBodyTemplateValidityChange,
    timeoutMs,
    onTimeoutMsChange,
    customMessage,
    onCustomMessageChange,
    customMessageType,
    onCustomMessageTypeChange,
    customMessageRecordingId,
    onCustomMessageRecordingIdChange,
    recordings = [],
}: HttpApiToolConfigProps) {
    const systemPrefixes = ["initial_context", "gathered_context", "current_time", "current_weekday"];

    const urlMatches = url.match(/\{\{\s*([^|}\s]+)\s*(?:\|[^}]+)?\}\}/g) || [];
    const urlParams = urlMatches.map((m) => m.replace(/[{}]/g, "").split("|")[0].trim());
    const customUrlParams = Array.from(
        new Set(
            urlParams.filter(
                (p) =>
                    !systemPrefixes.some(
                        (prefix) =>
                            p.startsWith(`${prefix}.`) ||
                            ((prefix === "current_time" || prefix === "current_weekday") &&
                                (p === prefix || p.startsWith(`${prefix}_`)))
                    )
            )
        )
    );

    const declaredParamNames = new Set([
        ...parameters.map((p) => p.name),
        ...presetParameters.map((p) => p.name),
    ]);

    const undeclaredUrlParams = customUrlParams.filter((p) => {
        const baseName = p.split(".")[0];
        return !declaredParamNames.has(baseName);
    });

    const bodyTemplateString = bodyTemplate ? JSON.stringify(bodyTemplate) : "";
    const overlappingParams = customUrlParams.filter((p) => {
        const baseName = p.split(".")[0];
        return (
            bodyTemplateString.includes("{{" + baseName) ||
            bodyTemplateString.includes("{{ " + baseName)
        );
    });

    const supportsBody = ["POST", "PUT", "PATCH"].includes(httpMethod);
    const totalParamsCount = parameters.length + presetParameters.length;

    return (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left Dev Workbench (8 cols): Request Bar + Parameters / Body / Headers / Auth */}
            <div className="lg:col-span-8 space-y-4 min-w-0">
                {/* Unified Method + URL + Timeout Bar */}
                <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <div className="sm:w-28 shrink-0">
                            <HttpMethodSelector value={httpMethod} onChange={onHttpMethodChange} />
                        </div>
                        <div className="flex-1 min-w-0">
                            <UrlInput
                                value={url}
                                onChange={onUrlChange}
                                placeholder="https://api.example.com/v1/appointments"
                                showValidation
                            />
                        </div>
                        <div className="flex items-center gap-1.5 sm:w-28 shrink-0">
                            <Input
                                id="timeout-ms"
                                type="number"
                                value={timeoutMs}
                                onChange={(e) => onTimeoutMsChange(parseInt(e.target.value) || 5000)}
                                min={1000}
                                max={30000}
                                title="Timeout (ms)"
                                className="h-9 text-xs font-mono tabular-nums bg-background"
                            />
                            <span className="text-[11px] text-muted-foreground shrink-0">ms</span>
                        </div>
                    </div>

                    {customUrlParams.length > 0 && (
                        <div className="rounded-lg border border-blue-500/20 bg-blue-500/10 px-3 py-2 text-xs text-blue-500 flex gap-2 items-start">
                            <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                            <span>
                                Path params: <code className="font-mono">{customUrlParams.join(", ")}</code> (LLM args → initial context).
                            </span>
                        </div>
                    )}
                    {undeclaredUrlParams.length > 0 && (
                        <div className="rounded-lg border border-orange-500/30 bg-orange-500/10 px-3 py-2 text-xs text-orange-500 flex gap-2 items-start">
                            <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                            <span>
                                {undeclaredUrlParams.map((p) => `{{${p}}}`).join(", ")}{" "}
                                {undeclaredUrlParams.length === 1 ? "is" : "are"} not declared in Parameters.
                            </span>
                        </div>
                    )}
                    {overlappingParams.length > 0 && (
                        <div className="rounded-lg border border-orange-500/30 bg-orange-500/10 px-3 py-2 text-xs text-orange-500 flex gap-2 items-start">
                            <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                            <span>
                                {overlappingParams.map((p) => `{{${p}}}`).join(", ")}{" "}
                                {overlappingParams.length === 1 ? "is" : "are"} used in both URL and body template.
                            </span>
                        </div>
                    )}
                </div>

                {/* Request Specs Tabs */}
                <div className="rounded-xl border border-border bg-card overflow-hidden">
                    <Tabs defaultValue="parameters" className="w-full">
                        <div className="border-b border-border bg-muted/20 px-4 pt-2">
                            <TabsList className="h-auto bg-transparent p-0 gap-4 flex-wrap justify-start">
                                <TabsTrigger
                                    value="parameters"
                                    className="rounded-none border-b-2 border-transparent px-1 pb-2.5 pt-1.5 text-xs font-medium text-muted-foreground data-[state=active]:border-orange-500 data-[state=active]:text-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none gap-1.5 cursor-pointer"
                                >
                                    <Sliders className="h-3.5 w-3.5" />
                                    Parameters
                                    {totalParamsCount > 0 && (
                                        <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums">
                                            {totalParamsCount}
                                        </span>
                                    )}
                                </TabsTrigger>
                                {supportsBody && (
                                    <TabsTrigger
                                        value="body"
                                        className="rounded-none border-b-2 border-transparent px-1 pb-2.5 pt-1.5 text-xs font-medium text-muted-foreground data-[state=active]:border-orange-500 data-[state=active]:text-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none gap-1.5 cursor-pointer"
                                    >
                                        Body
                                        {useBodyTemplate && (
                                            <span className="h-1.5 w-1.5 rounded-full bg-orange-500" />
                                        )}
                                    </TabsTrigger>
                                )}
                                <TabsTrigger
                                    value="headers"
                                    className="rounded-none border-b-2 border-transparent px-1 pb-2.5 pt-1.5 text-xs font-medium text-muted-foreground data-[state=active]:border-orange-500 data-[state=active]:text-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none gap-1.5 cursor-pointer"
                                >
                                    Headers
                                    {headers.length > 0 && (
                                        <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums">
                                            {headers.length}
                                        </span>
                                    )}
                                </TabsTrigger>
                                <TabsTrigger
                                    value="auth"
                                    className="rounded-none border-b-2 border-transparent px-1 pb-2.5 pt-1.5 text-xs font-medium text-muted-foreground data-[state=active]:border-orange-500 data-[state=active]:text-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none gap-1.5 cursor-pointer"
                                >
                                    <KeyRound className="h-3.5 w-3.5" />
                                    Auth
                                    {credentialUuid && (
                                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                    )}
                                </TabsTrigger>
                                <TabsTrigger
                                    value="filler"
                                    className="rounded-none border-b-2 border-transparent px-1 pb-2.5 pt-1.5 text-xs font-medium text-muted-foreground data-[state=active]:border-orange-500 data-[state=active]:text-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none gap-1.5 cursor-pointer"
                                >
                                    <MessageSquare className="h-3.5 w-3.5" />
                                    Voice Filler
                                </TabsTrigger>
                            </TabsList>
                        </div>

                        <div className="p-5">
                            <TabsContent value="parameters" className="mt-0 space-y-6">
                                <div className="space-y-2">
                                    <div>
                                        <Label className="text-xs font-semibold text-foreground">LLM Parameters</Label>
                                        <p className="text-[11px] text-muted-foreground mt-0.5">
                                            Arguments the AI extracts from the conversation and passes to this endpoint.
                                        </p>
                                    </div>
                                    <ParameterEditor parameters={parameters} onChange={onParametersChange} />
                                </div>

                                <div className="space-y-2 pt-5 border-t border-border/60">
                                    <div>
                                        <Label className="text-xs font-semibold text-foreground">Preset / Context Parameters</Label>
                                        <p className="text-[11px] text-muted-foreground mt-0.5">
                                            Values injected automatically at runtime (e.g. <code className="font-mono">{`{{initial_context.phone_number}}`}</code>), hidden from the LLM.
                                        </p>
                                    </div>
                                    <PresetParameterEditor parameters={presetParameters} onChange={onPresetParametersChange} />
                                </div>
                            </TabsContent>

                            {supportsBody && (
                                <TabsContent value="body" className="mt-0 space-y-4">
                                    <div className="flex items-center justify-between rounded-lg border border-border/70 bg-muted/20 px-3.5 py-2.5">
                                        <div>
                                            <Label className="text-xs font-semibold text-foreground">Custom JSON Body Template</Label>
                                            <p className="text-[11px] text-muted-foreground mt-0.5">
                                                {useBodyTemplate
                                                    ? "Using custom nested JSON template with {{placeholders}}."
                                                    : "Sending declared parameters as a flat JSON object."}
                                            </p>
                                        </div>
                                        <Switch
                                            aria-label="Use body template"
                                            checked={useBodyTemplate}
                                            onCheckedChange={(checked) => {
                                                onUseBodyTemplateChange(checked);
                                                if (!checked) onBodyTemplateValidityChange(true);
                                            }}
                                        />
                                    </div>
                                    <div className={useBodyTemplate ? "" : "hidden"}>
                                        <BodyTemplateEditor
                                            value={bodyTemplate}
                                            onChange={onBodyTemplateChange}
                                            enabled={supportsBody && useBodyTemplate}
                                            onValidityChange={onBodyTemplateValidityChange}
                                            availableParams={Array.from(
                                                new Set(
                                                    [
                                                        ...parameters.map((p) => p.name),
                                                        ...presetParameters.map((p) => p.name),
                                                    ].filter(Boolean)
                                                )
                                            )}
                                        />
                                    </div>
                                </TabsContent>
                            )}

                            <TabsContent value="headers" className="mt-0 space-y-2">
                                <div>
                                    <Label className="text-xs font-semibold text-foreground">Custom HTTP Headers</Label>
                                    <p className="text-[11px] text-muted-foreground mt-0.5">
                                        Static headers sent with every request (use Auth tab for secrets).
                                    </p>
                                </div>
                                <KeyValueEditor
                                    items={headers}
                                    onChange={onHeadersChange}
                                    keyPlaceholder="Header name"
                                    valuePlaceholder="Header value"
                                    addButtonText="Add Header"
                                />
                            </TabsContent>

                            <TabsContent value="auth" className="mt-0 space-y-3">
                                <CredentialSelector value={credentialUuid} onChange={onCredentialUuidChange} />
                            </TabsContent>

                            <TabsContent value="filler" className="mt-0 space-y-3">
                                <div>
                                    <Label className="text-xs font-semibold text-foreground">Pre-Execution Voice Message</Label>
                                    <p className="text-[11px] text-muted-foreground mt-0.5">
                                        Optional phrase or audio played to the caller while the API request runs.
                                    </p>
                                </div>
                                <TextOrAudioInput
                                    type={customMessageType}
                                    onTypeChange={onCustomMessageTypeChange}
                                    recordingId={customMessageRecordingId}
                                    onRecordingIdChange={onCustomMessageRecordingIdChange}
                                    recordings={recordings}
                                >
                                    <>
                                        <StaticTextWarning />
                                        <Textarea
                                            value={customMessage}
                                            onChange={(e) => onCustomMessageChange(e.target.value)}
                                            placeholder="e.g., Let me check that for you, one moment please."
                                            rows={2}
                                            className="text-xs bg-background"
                                        />
                                    </>
                                </TextOrAudioInput>
                            </TabsContent>
                        </div>
                    </Tabs>
                </div>
            </div>

            {/* Right Sticky Inspector Rail (4 cols): Identity, LLM Prompt & Contract Summary */}
            <div className="lg:col-span-4 space-y-4 lg:sticky lg:top-20">
                <div className="rounded-xl border border-border bg-card p-4 space-y-4">
                    <div className="flex items-center gap-2">
                        <span className="h-6 w-6 rounded-md bg-orange-500/10 text-orange-500 flex items-center justify-center">
                            <Globe className="h-3.5 w-3.5" />
                        </span>
                        <div>
                            <h2 className="text-xs font-semibold text-foreground uppercase tracking-wider">
                                Tool Identity
                            </h2>
                        </div>
                    </div>

                    <div className="space-y-1.5">
                        <Label className="text-xs font-medium text-foreground">Tool Name</Label>
                        <Input
                            value={name}
                            onChange={(e) => onNameChange(e.target.value)}
                            placeholder="e.g., Book Appointment"
                            className="h-9 text-xs font-mono bg-background"
                        />
                    </div>

                    <div className="space-y-1.5">
                        <Label className="text-xs font-medium text-foreground">LLM Description</Label>
                        <Textarea
                            value={description}
                            onChange={(e) => onDescriptionChange(e.target.value)}
                            placeholder="Explain when the agent should call this tool and what it returns."
                            rows={4}
                            className="text-xs bg-background leading-relaxed"
                        />
                    </div>
                </div>

                {/* Dev Contract Overview */}
                <div className="rounded-xl border border-border bg-card p-4 space-y-2.5">
                    <div className="flex items-center gap-2">
                        <Webhook className="h-3.5 w-3.5 text-muted-foreground" />
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                            Contract Summary
                        </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                        <div className="rounded-lg bg-muted/30 px-2.5 py-2">
                            <span className="text-[10px] text-muted-foreground block">Method</span>
                            <span className="font-mono font-semibold text-foreground">{httpMethod}</span>
                        </div>
                        <div className="rounded-lg bg-muted/30 px-2.5 py-2">
                            <span className="text-[10px] text-muted-foreground block">Timeout</span>
                            <span className="font-mono font-semibold text-foreground">{timeoutMs}ms</span>
                        </div>
                        <div className="rounded-lg bg-muted/30 px-2.5 py-2">
                            <span className="text-[10px] text-muted-foreground block">Parameters</span>
                            <span className="font-mono font-semibold text-foreground">{totalParamsCount}</span>
                        </div>
                        <div className="rounded-lg bg-muted/30 px-2.5 py-2">
                            <span className="text-[10px] text-muted-foreground block">Auth</span>
                            <span className={`font-semibold ${credentialUuid ? "text-emerald-500" : "text-muted-foreground"}`}>
                                {credentialUuid ? "Configured" : "None"}
                            </span>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
