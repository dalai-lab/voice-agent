"use client";

import { ArrowLeft, CheckCircle2, ChevronDown, ChevronUp, Circle, Loader2, SlidersHorizontal } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { ITimezoneOption } from 'react-timezone-select';
import { toast } from 'sonner';

import {
    createCampaignApiV1CampaignCreatePost,
    getCampaignApiV1CampaignCampaignIdGet,
    getCampaignDefaultsApiV1OrganizationsCampaignDefaultsGet,
    getWorkflowApiV1WorkflowFetchWorkflowIdGet,
    getWorkflowsSummaryApiV1WorkflowSummaryGet,
    listTelephonyConfigurationsApiV1OrganizationsTelephonyConfigsGet,
} from '@/client/sdk.gen';
import type { TelephonyConfigurationListItem, WorkflowSummaryResponse } from '@/client/types.gen';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { useAuth } from '@/lib/auth';

import CampaignAdvancedSettings, { getTimezoneValue, type TimeSlot } from '../CampaignAdvancedSettings';
import CsvUploadSelector from '../CsvUploadSelector';

export default function NewCampaignPage() {
    const { user, getAccessToken, redirectToLogin, loading } = useAuth();
    const router = useRouter();
    const searchParams = useSearchParams();
    const cloneFromId = searchParams.get('cloneFrom');

    // Form state
    const [campaignName, setCampaignName] = useState('');
    const [selectedWorkflowId, setSelectedWorkflowId] = useState<string>('');
    const [sourceType, setSourceType] = useState<'csv'>('csv');
    const [sourceId, setSourceId] = useState('');
    const [selectedFileName, setSelectedFileName] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [createError, setCreateError] = useState<string | null>(null);
    const [clonedFromName, setClonedFromName] = useState<string | null>(null);

    // Workflows state
    const [workflows, setWorkflows] = useState<WorkflowSummaryResponse[]>([]);
    const [agentVariables, setAgentVariables] = useState<string[]>([]);
    const [isLoadingWorkflows, setIsLoadingWorkflows] = useState(true);

    // Telephony configurations state
    const [telephonyConfigs, setTelephonyConfigs] = useState<TelephonyConfigurationListItem[]>([]);
    const [selectedTelephonyConfigId, setSelectedTelephonyConfigId] = useState<string>('');
    const [isLoadingTelephonyConfigs, setIsLoadingTelephonyConfigs] = useState(true);

    // Advanced settings state
    const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);
    const [orgConcurrentLimit, setOrgConcurrentLimit] = useState<number>(2);
    const [fromNumbersCount, setFromNumbersCount] = useState<number>(0);
    const [maxConcurrency, setMaxConcurrency] = useState<string>('');
    // Retry config state
    const [retryEnabled, setRetryEnabled] = useState(true);
    const [maxRetries, setMaxRetries] = useState<string>('2');
    const [retryDelaySeconds, setRetryDelaySeconds] = useState<string>('120');
    const [retryOnBusy, setRetryOnBusy] = useState(true);
    const [retryOnNoAnswer, setRetryOnNoAnswer] = useState(true);
    const [retryOnVoicemail, setRetryOnVoicemail] = useState(true);
    // Schedule config state
    const [scheduleEnabled, setScheduleEnabled] = useState(false);
    const [scheduleTimezone, setScheduleTimezone] = useState<ITimezoneOption | string>(() => {
        try {
            return Intl.DateTimeFormat().resolvedOptions().timeZone;
        } catch {
            return 'UTC';
        }
    });
    const [timeSlots, setTimeSlots] = useState<TimeSlot[]>([
        { day_of_week: 0, start_time: '09:00', end_time: '17:00' },
    ]);
    // Circuit breaker config state
    const [circuitBreakerEnabled, setCircuitBreakerEnabled] = useState(true);
    const [circuitBreakerFailureThreshold, setCircuitBreakerFailureThreshold] = useState<string>('50');
    const [circuitBreakerWindowSeconds, setCircuitBreakerWindowSeconds] = useState<string>('120');
    const [circuitBreakerMinCalls, setCircuitBreakerMinCalls] = useState<string>('5');

    useEffect(() => {
        if (!loading && !user) {
            redirectToLogin();
        }
    }, [loading, user, redirectToLogin]);

    useEffect(() => {
        if (!user || !cloneFromId) return;
        const parsedId = Number(cloneFromId);
        if (!Number.isFinite(parsedId) || parsedId <= 0) return;

        let cancelled = false;
        (async () => {
            try {
                const accessToken = await getAccessToken();
                const res = await getCampaignApiV1CampaignCampaignIdGet({
                    path: { campaign_id: parsedId },
                    headers: { Authorization: `Bearer ${accessToken}` },
                });
                if (cancelled || !res.data) return;
                const c = res.data;
                setClonedFromName(c.name);
                setCampaignName(`${c.name} (Copy)`);
                if (c.workflow_id) setSelectedWorkflowId(String(c.workflow_id));
                if (c.telephony_configuration_id) setSelectedTelephonyConfigId(String(c.telephony_configuration_id));
                if (c.source_type === 'csv' && c.source_id) {
                    setSourceId(c.source_id);
                    const fileLabel = c.source_id.split('/').pop() || `${c.name} contacts.csv`;
                    setSelectedFileName(fileLabel);
                }
                if (c.max_concurrency != null) setMaxConcurrency(String(c.max_concurrency));
                if (c.retry_config) {
                    setRetryEnabled(Boolean(c.retry_config.enabled));
                    if (c.retry_config.max_retries != null) setMaxRetries(String(c.retry_config.max_retries));
                    if (c.retry_config.retry_delay_seconds != null) setRetryDelaySeconds(String(c.retry_config.retry_delay_seconds));
                    if (c.retry_config.retry_on_busy != null) setRetryOnBusy(Boolean(c.retry_config.retry_on_busy));
                    if (c.retry_config.retry_on_no_answer != null) setRetryOnNoAnswer(Boolean(c.retry_config.retry_on_no_answer));
                    if (c.retry_config.retry_on_voicemail != null) setRetryOnVoicemail(Boolean(c.retry_config.retry_on_voicemail));
                }
                if (c.schedule_config) {
                    setScheduleEnabled(Boolean(c.schedule_config.enabled));
                    if (c.schedule_config.timezone) setScheduleTimezone(c.schedule_config.timezone);
                    if (c.schedule_config.slots?.length) setTimeSlots(c.schedule_config.slots);
                }
                if (c.circuit_breaker) {
                    setCircuitBreakerEnabled(Boolean(c.circuit_breaker.enabled));
                    if (c.circuit_breaker.failure_threshold != null) {
                        setCircuitBreakerFailureThreshold(String(Math.round(c.circuit_breaker.failure_threshold * 100)));
                    }
                    if (c.circuit_breaker.window_seconds != null) setCircuitBreakerWindowSeconds(String(c.circuit_breaker.window_seconds));
                    if (c.circuit_breaker.min_calls_in_window != null) setCircuitBreakerMinCalls(String(c.circuit_breaker.min_calls_in_window));
                }
                if (c.schedule_config?.enabled || c.max_concurrency != null) {
                    setShowAdvancedSettings(true);
                }
            } catch {
                toast.error('Failed to load source campaign settings');
            }
        })();
        return () => { cancelled = true; };
    }, [user, cloneFromId, getAccessToken]);

    const fetchWorkflows = useCallback(async () => {
        if (!user) return;
        try {
            const accessToken = await getAccessToken();
            const response = await getWorkflowsSummaryApiV1WorkflowSummaryGet({
                headers: { Authorization: `Bearer ${accessToken}` },
                query: { status: 'active' },
            });
            if (response.data) {
                setWorkflows(response.data);
            }
        } catch (error) {
            console.error('Failed to fetch workflows:', error);
            toast.error('Failed to load voice agents');
        } finally {
            setIsLoadingWorkflows(false);
        }
    }, [user, getAccessToken]);

    const fetchTelephonyConfigs = useCallback(async () => {
        if (!user) return;
        try {
            const accessToken = await getAccessToken();
            const response = await listTelephonyConfigurationsApiV1OrganizationsTelephonyConfigsGet({
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (response.data) {
                const configs = response.data.configurations ?? [];
                setTelephonyConfigs(configs);
                const defaultConfig = configs.find((c) => c.is_default_outbound) ?? configs[0];
                if (defaultConfig) {
                    setSelectedTelephonyConfigId((prev) => prev || String(defaultConfig.id));
                }
            }
        } catch (error) {
            console.error('Failed to fetch telephony configurations:', error);
            toast.error('Failed to load phone lines');
        } finally {
            setIsLoadingTelephonyConfigs(false);
        }
    }, [user, getAccessToken]);

    const fetchCampaignDefaults = useCallback(async () => {
        if (!user) return;
        try {
            const accessToken = await getAccessToken();
            const response = await getCampaignDefaultsApiV1OrganizationsCampaignDefaultsGet({
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (response.data) {
                setOrgConcurrentLimit(response.data.concurrent_call_limit);
                setFromNumbersCount(response.data.from_numbers_count);

                if (cloneFromId) return;

                const last = (
                    response.data as {
                        last_campaign_settings?: {
                            retry_config?: {
                                enabled: boolean;
                                max_retries: number;
                                retry_delay_seconds: number;
                                retry_on_busy: boolean;
                                retry_on_no_answer: boolean;
                                retry_on_voicemail: boolean;
                            };
                            max_concurrency?: number | null;
                            schedule_config?: {
                                enabled: boolean;
                                timezone: string;
                                slots: TimeSlot[];
                            } | null;
                            circuit_breaker?: {
                                enabled: boolean;
                                failure_threshold: number;
                                window_seconds: number;
                                min_calls_in_window: number;
                            } | null;
                        } | null;
                    }
                ).last_campaign_settings;

                if (last) {
                    if (last.retry_config) {
                        setRetryEnabled(last.retry_config.enabled);
                        setMaxRetries(String(last.retry_config.max_retries));
                        setRetryDelaySeconds(String(last.retry_config.retry_delay_seconds));
                        setRetryOnBusy(last.retry_config.retry_on_busy);
                        setRetryOnNoAnswer(last.retry_config.retry_on_no_answer);
                        setRetryOnVoicemail(last.retry_config.retry_on_voicemail);
                    } else {
                        const retryConfig = response.data.default_retry_config;
                        setRetryEnabled(retryConfig.enabled);
                        setMaxRetries(String(retryConfig.max_retries));
                        setRetryDelaySeconds(String(retryConfig.retry_delay_seconds));
                        setRetryOnBusy(retryConfig.retry_on_busy);
                        setRetryOnNoAnswer(retryConfig.retry_on_no_answer);
                        setRetryOnVoicemail(retryConfig.retry_on_voicemail);
                    }
                    if (last.max_concurrency) {
                        setMaxConcurrency(String(last.max_concurrency));
                    }
                    if (last.schedule_config) {
                        setScheduleEnabled(last.schedule_config.enabled);
                        setScheduleTimezone(last.schedule_config.timezone);
                        setTimeSlots(last.schedule_config.slots);
                    }
                    if (last.circuit_breaker) {
                        setCircuitBreakerEnabled(last.circuit_breaker.enabled);
                        setCircuitBreakerFailureThreshold(
                            String(Math.round(last.circuit_breaker.failure_threshold * 100))
                        );
                        setCircuitBreakerWindowSeconds(String(last.circuit_breaker.window_seconds));
                        setCircuitBreakerMinCalls(String(last.circuit_breaker.min_calls_in_window));
                    }
                } else {
                    const retryConfig = response.data.default_retry_config;
                    setRetryEnabled(retryConfig.enabled);
                    setMaxRetries(String(retryConfig.max_retries));
                    setRetryDelaySeconds(String(retryConfig.retry_delay_seconds));
                    setRetryOnBusy(retryConfig.retry_on_busy);
                    setRetryOnNoAnswer(retryConfig.retry_on_no_answer);
                    setRetryOnVoicemail(retryConfig.retry_on_voicemail);
                }
            }
        } catch (error) {
            console.error('Failed to fetch campaign limits:', error);
        }
    }, [user, getAccessToken]);

    useEffect(() => {
        if (user) {
            fetchWorkflows();
            fetchCampaignDefaults();
            fetchTelephonyConfigs();
        }
    }, [fetchWorkflows, fetchCampaignDefaults, fetchTelephonyConfigs, user]);

    const selectedTelephonyConfig = telephonyConfigs.find(
        (c) => String(c.id) === selectedTelephonyConfigId
    );
    const availableFromNumbersCount =
        selectedTelephonyConfig?.phone_number_count ?? fromNumbersCount;
    const effectiveLimit = orgConcurrentLimit;

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setCreateError(null);

        if (!campaignName || !selectedWorkflowId || !sourceId || !selectedTelephonyConfigId) {
            toast.error('Please complete all required fields');
            return;
        }

        if (availableFromNumbersCount === 0) {
            toast.error('Selected telephony line has 0 configured phone numbers. Add numbers before launching.');
            return;
        }

        const maxConcurrencyValue = maxConcurrency ? parseInt(maxConcurrency, 10) : null;
        if (maxConcurrencyValue !== null) {
            if (isNaN(maxConcurrencyValue) || maxConcurrencyValue < 1 || maxConcurrencyValue > 100) {
                toast.error('Max concurrent calls must be between 1 and 100');
                return;
            }
            if (maxConcurrencyValue > effectiveLimit) {
                toast.error(`Max concurrent calls cannot exceed organization limit (${effectiveLimit})`);
                return;
            }
        }

        setIsSubmitting(true);

        try {
            const accessToken = await getAccessToken();

            const retryConfig = {
                enabled: retryEnabled,
                max_retries: parseInt(maxRetries, 10) || 2,
                retry_delay_seconds: parseInt(retryDelaySeconds, 10) || 120,
                retry_on_busy: retryOnBusy,
                retry_on_no_answer: retryOnNoAnswer,
                retry_on_voicemail: retryOnVoicemail,
            };

            const timezoneValue = getTimezoneValue(scheduleTimezone);
            const scheduleConfig =
                scheduleEnabled && timeSlots.length > 0
                    ? {
                          enabled: true,
                          timezone: timezoneValue,
                          slots: timeSlots,
                      }
                    : undefined;

            const circuitBreakerConfig = {
                enabled: circuitBreakerEnabled,
                failure_threshold: (parseInt(circuitBreakerFailureThreshold, 10) || 50) / 100,
                window_seconds: parseInt(circuitBreakerWindowSeconds, 10) || 120,
                min_calls_in_window: parseInt(circuitBreakerMinCalls, 10) || 5,
            };

            const response = await createCampaignApiV1CampaignCreatePost({
                body: {
                    name: campaignName,
                    workflow_id: parseInt(selectedWorkflowId, 10),
                    source_type: sourceType,
                    source_id: sourceId,
                    telephony_configuration_id: parseInt(selectedTelephonyConfigId, 10),
                    retry_config: retryConfig,
                    max_concurrency: maxConcurrencyValue,
                    schedule_config: scheduleConfig,
                    circuit_breaker: circuitBreakerConfig,
                },
                headers: { Authorization: `Bearer ${accessToken}` },
            });

            if (response.error) {
                let errorDetail = (response.error as any)?.detail;
                if (Array.isArray(errorDetail)) {
                    errorDetail = errorDetail
                        .map((err: any) => `${err.loc?.join('.') || 'Field'}: ${err.msg}`)
                        .join(', ');
                } else if (typeof errorDetail === 'object' && errorDetail !== null) {
                    errorDetail = JSON.stringify(errorDetail);
                }
                const errorMessage =
                    typeof errorDetail === 'string' ? errorDetail : 'Failed to create campaign';
                setCreateError(errorMessage);
                toast.error(errorMessage);
                return;
            }

            if (response.data) {
                toast.success('Campaign created successfully');
                router.push(`/campaigns/${response.data.id}`);
            }
        } catch (error: unknown) {
            console.error('Failed to create campaign:', error);
            const errorMessage = 'Failed to create campaign';
            setCreateError(errorMessage);
            toast.error(errorMessage);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleFileUploaded = (fileKey: string, fileName: string) => {
        setSourceId(fileKey);
        setSelectedFileName(fileName);
        setCreateError(null);
    };

    const selectedWorkflow = workflows.find((w) => String(w.id) === selectedWorkflowId);

    useEffect(() => {
        if (!selectedWorkflowId || !user) {
            setAgentVariables([]);
            return;
        }
        let cancelled = false;
        const SYSTEM_VARS = new Set([
            'current_time',
            'current_weekday',
            'called_number',
            'caller_number',
            'phone_number',
            'gathered_context',
            'initial_context',
        ]);
        const regex = /\{\{\s*(?:initial_context\.)?([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\|[^}]*)?\}\}/g;
        const scanStrings = (val: unknown, found: Set<string>) => {
            if (typeof val === 'string') {
                let match: RegExpExecArray | null;
                regex.lastIndex = 0;
                while ((match = regex.exec(val)) !== null) {
                    const varName = match[1];
                    if (varName && !SYSTEM_VARS.has(varName)) {
                        found.add(varName);
                    }
                }
            } else if (Array.isArray(val)) {
                val.forEach((item) => scanStrings(item, found));
            } else if (val && typeof val === 'object') {
                Object.values(val as Record<string, unknown>).forEach((v) => scanStrings(v, found));
            }
        };

        (async () => {
            try {
                const accessToken = await getAccessToken();
                const res = await getWorkflowApiV1WorkflowFetchWorkflowIdGet({
                    headers: { Authorization: `Bearer ${accessToken}` },
                    path: { workflow_id: parseInt(selectedWorkflowId, 10) },
                });
                if (cancelled) return;
                const wf = res.data as Record<string, any> | undefined;
                const found = new Set<string>();
                const tplVars = wf?.template_context_variables;
                if (tplVars && typeof tplVars === 'object') {
                    Object.keys(tplVars).forEach((k) => {
                        const clean = k.trim();
                        if (clean && !SYSTEM_VARS.has(clean)) found.add(clean);
                    });
                }
                const nodes = wf?.workflow_definition?.nodes;
                if (Array.isArray(nodes)) {
                    for (const node of nodes) {
                        if (node?.data) scanStrings(node.data, found);
                    }
                }
                const vmMsg = wf?.workflow_configurations?.voicemail_detection?.voicemail_message;
                if (typeof vmMsg === 'string' && vmMsg.trim()) {
                    scanStrings(vmMsg, found);
                }
                setAgentVariables(Array.from(found));
            } catch {
                if (!cancelled) setAgentVariables([]);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [selectedWorkflowId, user, getAccessToken]);
    const isReady = Boolean(campaignName && selectedWorkflowId && sourceId && selectedTelephonyConfigId);

    return (
        <div className="w-full px-4 sm:px-6 lg:px-10 py-8 space-y-6 bg-background text-foreground">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-5">
                <div className="space-y-1">
                    <button
                        type="button"
                        onClick={() => router.push('/campaigns')}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer mb-1"
                    >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        Back to Campaigns
                    </button>
                    <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                        New Campaign
                    </h1>
                    <p className="text-xs text-muted-foreground">
                        Set up your voice agent, upload your contact list, and configure calling rules.
                    </p>
                </div>
            </div>

            {isLoadingWorkflows || isLoadingTelephonyConfigs ? (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                    <div className="lg:col-span-2 space-y-5">
                        <Skeleton className="h-44 w-full rounded-lg" />
                        <Skeleton className="h-48 w-full rounded-lg" />
                        <Skeleton className="h-36 w-full rounded-lg" />
                    </div>
                    <Skeleton className="h-64 w-full rounded-lg" />
                </div>
            ) : (
            <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                {/* Left Column: Main Configuration */}
                <div className="lg:col-span-2 space-y-5">
                    {/* Step 1: Campaign Basics */}
                    {clonedFromName && (
                        <div className="rounded-lg border border-orange-500/30 bg-orange-500/10 px-4 py-2.5 text-xs text-foreground flex items-center justify-between gap-2">
                            <span>
                                Cloned settings and contact list from <strong>{clonedFromName}</strong>. Keep the attached CSV or upload a new one.
                            </span>
                        </div>
                    )}
                    <section className="rounded-lg border border-border bg-card p-5 space-y-5">
                        <div className="border-b border-border pb-3">
                            <h2 className="text-sm font-medium text-foreground">1. Campaign Details</h2>
                            <p className="text-xs text-muted-foreground mt-0.5">
                                Choose a name, the voice agent that will handle calls, and your outbound phone line.
                            </p>
                        </div>

                        <div className="space-y-4">
                            <div className="space-y-1.5">
                                <Label htmlFor="campaign-name" className="text-xs font-medium text-foreground">
                                    Campaign Name
                                </Label>
                                <Input
                                    id="campaign-name"
                                    value={campaignName}
                                    onChange={(e) => setCampaignName(e.target.value)}
                                    placeholder="e.g., December Service Reminders"
                                    className="h-9 text-xs bg-background"
                                    required
                                />
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="space-y-1.5">
                                    <Label htmlFor="voice-agent" className="text-xs font-medium text-foreground">
                                        Voice Agent
                                    </Label>
                                    <Select
                                        value={selectedWorkflowId}
                                        onValueChange={setSelectedWorkflowId}
                                        disabled={isLoadingWorkflows}
                                    >
                                        <SelectTrigger id="voice-agent" className="w-full h-9 text-xs bg-background">
                                            <SelectValue
                                                placeholder={isLoadingWorkflows ? 'Loading agents...' : 'Select an agent'}
                                            />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {workflows.map((wf) => (
                                                <SelectItem key={wf.id} value={String(wf.id)} className="text-xs">
                                                    {wf.name}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>

                                <div className="space-y-1.5">
                                    <Label htmlFor="phone-line" className="text-xs font-medium text-foreground">
                                        Outbound Phone Line
                                    </Label>
                                    <Select
                                        value={selectedTelephonyConfigId}
                                        onValueChange={setSelectedTelephonyConfigId}
                                        disabled={isLoadingTelephonyConfigs}
                                    >
                                        <SelectTrigger id="phone-line" className="w-full h-9 text-xs bg-background">
                                            <SelectValue
                                                placeholder={isLoadingTelephonyConfigs ? 'Loading lines...' : 'Select phone line'}
                                            />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {telephonyConfigs.map((cfg) => (
                                                <SelectItem key={cfg.id} value={String(cfg.id)} className="text-xs">
                                                    {cfg.name} ({cfg.phone_number_count ?? 0} numbers)
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* Step 2: Contact List */}
                    <section className="rounded-lg border border-border bg-card p-5 space-y-4">
                        <div className="border-b border-border pb-3">
                            <h2 className="text-sm font-medium text-foreground">2. Contact List</h2>
                            <p className="text-xs text-muted-foreground mt-0.5">
                                Upload a CSV file containing the phone numbers and details for this campaign.
                            </p>
                        </div>

                        <CsvUploadSelector
                            onFileUploaded={handleFileUploaded}
                            selectedFileName={selectedFileName}
                            agentVariables={agentVariables}
                            hasSelectedAgent={Boolean(selectedWorkflowId)}
                        />
                    </section>

                    {/* Step 3: Calling Rules & Schedule */}
                    <section className="rounded-lg border border-border bg-card overflow-hidden">
                        <button
                            type="button"
                            onClick={() => setShowAdvancedSettings((prev) => !prev)}
                            className="w-full flex items-center justify-between px-5 py-4 text-left hover:bg-muted/30 transition-colors cursor-pointer"
                        >
                            <div className="flex items-center gap-3">
                                <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
                                <div>
                                    <h2 className="text-sm font-medium text-foreground">
                                        3. Calling Rules &amp; Schedule
                                    </h2>
                                    <p className="text-xs text-muted-foreground mt-0.5">
                                        Configure call concurrency, automatic retries, active hours, and safety limits.
                                    </p>
                                </div>
                            </div>
                            <div className="flex items-center gap-2.5 shrink-0">
                                <span
                                    role="button"
                                    tabIndex={0}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setMaxConcurrency('');
                                        setRetryEnabled(true);
                                        setMaxRetries('2');
                                        setRetryDelaySeconds('120');
                                        setRetryOnBusy(true);
                                        setRetryOnNoAnswer(true);
                                        setRetryOnVoicemail(true);
                                        setScheduleEnabled(false);
                                        setTimeSlots([{ day_of_week: 0, start_time: '09:00', end_time: '17:00' }]);
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setMaxConcurrency('');
                                            setRetryEnabled(true);
                                            setMaxRetries('2');
                                            setRetryDelaySeconds('120');
                                            setRetryOnBusy(true);
                                            setRetryOnNoAnswer(true);
                                            setRetryOnVoicemail(true);
                                            setScheduleEnabled(false);
                                            setTimeSlots([{ day_of_week: 0, start_time: '09:00', end_time: '17:00' }]);
                                        }
                                    }}
                                    className="rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                                >
                                    Use Defaults
                                </span>
                                {showAdvancedSettings ? (
                                    <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" />
                                ) : (
                                    <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                                )}
                            </div>
                        </button>

                        {showAdvancedSettings && (
                            <div className="border-t border-border p-5">
                                <CampaignAdvancedSettings
                                    maxConcurrency={maxConcurrency}
                                    onMaxConcurrencyChange={setMaxConcurrency}
                                    effectiveLimit={effectiveLimit}
                                    orgConcurrentLimit={orgConcurrentLimit}
                                    fromNumbersCount={availableFromNumbersCount}
                                    retryEnabled={retryEnabled}
                                    onRetryEnabledChange={setRetryEnabled}
                                    maxRetries={maxRetries}
                                    onMaxRetriesChange={setMaxRetries}
                                    retryDelaySeconds={retryDelaySeconds}
                                    onRetryDelaySecondsChange={setRetryDelaySeconds}
                                    retryOnBusy={retryOnBusy}
                                    onRetryOnBusyChange={setRetryOnBusy}
                                    retryOnNoAnswer={retryOnNoAnswer}
                                    onRetryOnNoAnswerChange={setRetryOnNoAnswer}
                                    retryOnVoicemail={retryOnVoicemail}
                                    onRetryOnVoicemailChange={setRetryOnVoicemail}
                                    scheduleEnabled={scheduleEnabled}
                                    onScheduleEnabledChange={setScheduleEnabled}
                                    scheduleTimezone={scheduleTimezone}
                                    onScheduleTimezoneChange={setScheduleTimezone}
                                    timeSlots={timeSlots}
                                    onTimeSlotsChange={setTimeSlots}
                                    circuitBreakerEnabled={circuitBreakerEnabled}
                                    onCircuitBreakerEnabledChange={setCircuitBreakerEnabled}
                                    circuitBreakerFailureThreshold={circuitBreakerFailureThreshold}
                                    onCircuitBreakerFailureThresholdChange={setCircuitBreakerFailureThreshold}
                                    circuitBreakerWindowSeconds={circuitBreakerWindowSeconds}
                                    onCircuitBreakerWindowSecondsChange={setCircuitBreakerWindowSeconds}
                                    circuitBreakerMinCalls={circuitBreakerMinCalls}
                                    onCircuitBreakerMinCallsChange={setCircuitBreakerMinCalls}
                                />
                            </div>
                        )}
                    </section>
                </div>

                {/* Right Column: Sticky Summary & Launch */}
                <aside className="lg:col-span-1 lg:sticky lg:top-6 space-y-4">
                    <div className="rounded-lg border border-border bg-card p-5 space-y-5">
                        <div className="border-b border-border pb-3">
                            <h3 className="text-sm font-medium text-foreground">Summary</h3>
                            <p className="text-xs text-muted-foreground mt-0.5">
                                Review your setup before creating the campaign.
                            </p>
                        </div>

                        {/* Checklist */}
                        <div className="space-y-3 text-xs">
                            <div className="flex items-start gap-2.5">
                                {campaignName ? (
                                    <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                                ) : (
                                    <Circle className="h-4 w-4 text-muted-foreground/40 shrink-0 mt-0.5" />
                                )}
                                <div className="min-w-0">
                                    <p className="text-muted-foreground text-[11px]">Campaign</p>
                                    <p className="font-medium text-foreground truncate">
                                        {campaignName || 'Not named yet'}
                                    </p>
                                </div>
                            </div>

                            <div className="flex items-start gap-2.5">
                                {selectedWorkflowId ? (
                                    <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                                ) : (
                                    <Circle className="h-4 w-4 text-muted-foreground/40 shrink-0 mt-0.5" />
                                )}
                                <div className="min-w-0">
                                    <p className="text-muted-foreground text-[11px]">Voice Agent</p>
                                    <p className="font-medium text-foreground truncate">
                                        {selectedWorkflow?.name || 'Not selected'}
                                    </p>
                                </div>
                            </div>

                            <div className="flex items-start gap-2.5">
                                {selectedTelephonyConfigId ? (
                                    <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                                ) : (
                                    <Circle className="h-4 w-4 text-muted-foreground/40 shrink-0 mt-0.5" />
                                )}
                                <div className="min-w-0">
                                    <p className="text-muted-foreground text-[11px]">Phone Line</p>
                                    <p className="font-medium text-foreground truncate">
                                        {selectedTelephonyConfig
                                            ? `${selectedTelephonyConfig.name} (${selectedTelephonyConfig.phone_number_count ?? 0} numbers)`
                                            : 'Not selected'}
                                    </p>
                                </div>
                            </div>

                            <div className="flex items-start gap-2.5">
                                {sourceId ? (
                                    <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                                ) : (
                                    <Circle className="h-4 w-4 text-muted-foreground/40 shrink-0 mt-0.5" />
                                )}
                                <div className="min-w-0">
                                    <p className="text-muted-foreground text-[11px]">Contact List</p>
                                    <p className="font-medium text-foreground truncate">
                                        {selectedFileName || 'No CSV uploaded'}
                                    </p>
                                </div>
                            </div>
                        </div>

                        {/* Active Rules Snapshot */}
                        <div className="rounded-lg border border-border bg-muted/25 p-3 space-y-1.5 text-[11px]">
                            <div className="flex items-center justify-between">
                                <span className="text-muted-foreground">Concurrency</span>
                                <span className="font-medium text-foreground tabular-nums">
                                    {maxConcurrency || effectiveLimit} calls
                                </span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-muted-foreground">Auto-retries</span>
                                <span className="font-medium text-foreground">
                                    {retryEnabled ? `Up to ${maxRetries}x` : 'Off'}
                                </span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-muted-foreground">Schedule</span>
                                <span className="font-medium text-foreground">
                                    {scheduleEnabled ? 'Custom hours' : 'Anytime'}
                                </span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-muted-foreground">Safety pause</span>
                                <span className="font-medium text-foreground">
                                    {circuitBreakerEnabled ? `${circuitBreakerFailureThreshold}% threshold` : 'Off'}
                                </span>
                            </div>
                        </div>

                        {createError && (
                            <div className="rounded-lg bg-rose-500/10 border border-rose-500/20 p-3 text-xs text-rose-700 dark:text-rose-400">
                                {createError}
                            </div>
                        )}

                        <div className="space-y-2 pt-1">
                            <Button
                                type="submit"
                                disabled={isSubmitting || !isReady}
                                className="w-full h-9 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-medium cursor-pointer"
                            >
                                {isSubmitting ? (
                                    <>
                                        <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                        Creating Campaign...
                                    </>
                                ) : (
                                    'Create Campaign'
                                )}
                            </Button>
                            <Button
                                type="button"
                                variant="outline"
                                onClick={() => router.push('/campaigns')}
                                disabled={isSubmitting}
                                className="w-full h-9 rounded-lg text-xs font-medium"
                            >
                                Cancel
                            </Button>
                        </div>
                    </div>
                </aside>
            </form>
            )}
        </div>
    );
}
