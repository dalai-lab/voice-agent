"use client";

import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { ITimezoneOption } from 'react-timezone-select';
import { toast } from 'sonner';

import {
    getCampaignApiV1CampaignCampaignIdGet,
    getCampaignDefaultsApiV1OrganizationsCampaignDefaultsGet,
    listTelephonyConfigurationsApiV1OrganizationsTelephonyConfigsGet,
    updateCampaignApiV1CampaignCampaignIdPatch
} from '@/client/sdk.gen';
import type { CampaignResponse } from '@/client/types.gen';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth';

import CampaignAdvancedSettings, { getTimezoneValue, type TimeSlot } from '../../CampaignAdvancedSettings';

type TelephonyConfigurationListItem = NonNullable<
    Awaited<ReturnType<typeof listTelephonyConfigurationsApiV1OrganizationsTelephonyConfigsGet>>['data']
>['configurations'][number];

export interface CampaignEditContentProps {
    campaignIdProp?: number;
    onBack?: () => void;
    onSaved?: () => void;
}

export function CampaignEditContent({
    campaignIdProp,
    onBack,
    onSaved,
}: CampaignEditContentProps = {}) {
    const { user, getAccessToken, redirectToLogin, loading } = useAuth();
    const router = useRouter();
    const params = useParams();
    const campaignId = campaignIdProp ?? parseInt(params.campaignId as string);

    // Loading state
    const [isLoading, setIsLoading] = useState(true);
    const [campaign, setCampaign] = useState<CampaignResponse | null>(null);

    // Form state
    const [campaignName, setCampaignName] = useState('');
    const [maxConcurrency, setMaxConcurrency] = useState<string>('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);

    // Limits state
    const [orgConcurrentLimit, setOrgConcurrentLimit] = useState<number>(2);
    const [fromNumbersCount, setFromNumbersCount] = useState<number>(0);

    // Telephony config state
    const [telephonyConfigs, setTelephonyConfigs] = useState<TelephonyConfigurationListItem[]>([]);
    const [selectedTelephonyConfigId, setSelectedTelephonyConfigId] = useState<string>('');
    const [isLoadingTelephonyConfigs, setIsLoadingTelephonyConfigs] = useState(true);

    // Retry config state
    const [retryEnabled, setRetryEnabled] = useState(true);
    const [maxRetries, setMaxRetries] = useState<string>('2');
    const [retryDelaySeconds, setRetryDelaySeconds] = useState<string>('120');
    const [retryOnBusy, setRetryOnBusy] = useState(true);
    const [retryOnNoAnswer, setRetryOnNoAnswer] = useState(true);
    const [retryOnVoicemail, setRetryOnVoicemail] = useState(true);

    // Schedule config state
    const [scheduleEnabled, setScheduleEnabled] = useState(false);
    const [scheduleTimezone, setScheduleTimezone] = useState<ITimezoneOption | string>('UTC');
    const [timeSlots, setTimeSlots] = useState<TimeSlot[]>([
        { day_of_week: 0, start_time: '09:00', end_time: '17:00' },
    ]);
    // Circuit breaker config state
    const [circuitBreakerEnabled, setCircuitBreakerEnabled] = useState(true);
    const [circuitBreakerFailureThreshold, setCircuitBreakerFailureThreshold] = useState<string>('50');
    const [circuitBreakerWindowSeconds, setCircuitBreakerWindowSeconds] = useState<string>('120');
    const [circuitBreakerMinCalls, setCircuitBreakerMinCalls] = useState<string>('5');


    // Redirect if not authenticated
    useEffect(() => {
        if (!loading && !user) {
            redirectToLogin();
        }
    }, [loading, user, redirectToLogin]);

    // Fetch campaign and populate form
    const fetchCampaign = useCallback(async () => {
        if (!user) return;
        try {
            const accessToken = await getAccessToken();
            const response = await getCampaignApiV1CampaignCampaignIdGet({
                path: { campaign_id: campaignId },
                headers: { 'Authorization': `Bearer ${accessToken}` },
            });

            if (response.data) {
                const c = response.data;

                // Redirect if campaign is completed or failed
                if (['completed', 'failed'].includes(c.state)) {
                    router.replace(`/campaigns/${campaignId}`);
                    return;
                }

                setCampaign(c);

                // Populate form state
                setCampaignName(c.name);
                setMaxConcurrency(c.max_concurrency ? String(c.max_concurrency) : '');

                // Retry config
                setRetryEnabled(c.retry_config.enabled);
                setMaxRetries(String(c.retry_config.max_retries));
                setRetryDelaySeconds(String(c.retry_config.retry_delay_seconds));
                setRetryOnBusy(c.retry_config.retry_on_busy);
                setRetryOnNoAnswer(c.retry_config.retry_on_no_answer);
                setRetryOnVoicemail(c.retry_config.retry_on_voicemail);

                // Schedule config
                if (c.schedule_config) {
                    setScheduleEnabled(c.schedule_config.enabled);
                    setScheduleTimezone(c.schedule_config.timezone);
                    if (c.schedule_config.slots.length > 0) {
                        setTimeSlots(c.schedule_config.slots.map((s: TimeSlot) => ({ ...s })));
                    }
                }

                // Circuit breaker config
                const cb = (c as unknown as { circuit_breaker?: { enabled: boolean; failure_threshold: number; window_seconds: number; min_calls_in_window: number } }).circuit_breaker;
                if (cb) {
                    setCircuitBreakerEnabled(cb.enabled);
                    setCircuitBreakerFailureThreshold(String(Math.round(cb.failure_threshold * 100)));
                    setCircuitBreakerWindowSeconds(String(cb.window_seconds));
                    setCircuitBreakerMinCalls(String(cb.min_calls_in_window));
                }

                if (c.telephony_configuration_id) {
                    setSelectedTelephonyConfigId(String(c.telephony_configuration_id));
                }
            }
        } catch (error) {
            console.error('Failed to fetch campaign:', error);
            toast.error('Failed to load campaign');
            router.replace(`/campaigns/${campaignId}`);
        } finally {
            setIsLoading(false);
        }
    }, [user, getAccessToken, campaignId, router]);

    // Fetch telephony configurations
    const fetchTelephonyConfigs = useCallback(async () => {
        if (!user) return;
        setIsLoadingTelephonyConfigs(true);
        try {
            const accessToken = await getAccessToken();
            const response = await listTelephonyConfigurationsApiV1OrganizationsTelephonyConfigsGet({
                headers: { 'Authorization': `Bearer ${accessToken}` },
            });
            if (response.data?.configurations) {
                setTelephonyConfigs(response.data.configurations);
            }
        } catch (error) {
            console.error('Failed to fetch telephony configurations:', error);
            toast.error('Failed to load telephony configurations');
        } finally {
            setIsLoadingTelephonyConfigs(false);
        }
    }, [user, getAccessToken]);

    // Fetch campaign limits
    const fetchCampaignDefaults = useCallback(async () => {
        if (!user) return;
        try {
            const accessToken = await getAccessToken();
            const response = await getCampaignDefaultsApiV1OrganizationsCampaignDefaultsGet({
                headers: { 'Authorization': `Bearer ${accessToken}` },
            });

            if (response.data) {
                setOrgConcurrentLimit(response.data.concurrent_call_limit);
                setFromNumbersCount(response.data.from_numbers_count);
            }
        } catch (error) {
            console.error('Failed to fetch campaign limits:', error);
        }
    }, [user, getAccessToken]);

    // Initial load
    useEffect(() => {
        if (user) {
            fetchCampaign();
            fetchTelephonyConfigs();
            fetchCampaignDefaults();
        }
    }, [fetchCampaign, fetchTelephonyConfigs, fetchCampaignDefaults, user]);

    // Sync fromNumbersCount when selected config changes
    useEffect(() => {
        if (selectedTelephonyConfigId && telephonyConfigs.length > 0) {
            const matching = telephonyConfigs.find((cfg) => String(cfg.id) === selectedTelephonyConfigId);
            if (matching?.phone_number_count !== undefined) {
                setFromNumbersCount(matching.phone_number_count);
            }
        }
    }, [selectedTelephonyConfigId, telephonyConfigs]);

    const handleTelephonyConfigChange = (val: string) => {
        setSelectedTelephonyConfigId(val);
        const matching = telephonyConfigs.find((cfg) => String(cfg.id) === val);
        if (matching?.phone_number_count !== undefined) {
            setFromNumbersCount(matching.phone_number_count);
        }
    };

    // Effective concurrency limit
    const effectiveLimit = orgConcurrentLimit;

    // Handle form submission
    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSubmitError(null);

        if (!campaignName.trim()) {
            toast.error('Campaign name is required');
            return;
        }

        if (selectedTelephonyConfigId && fromNumbersCount === 0) {
            toast.error('Selected telephony line has 0 configured phone numbers. Add numbers before saving.');
            return;
        }

        // Validate max_concurrency if provided
        const maxConcurrencyValue = maxConcurrency ? parseInt(maxConcurrency) : null;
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

        // Validate schedule slots if enabled
        if (scheduleEnabled) {
            if (timeSlots.length === 0) {
                toast.error('Add at least one time slot');
                return;
            }
            for (const slot of timeSlots) {
                if (slot.start_time === slot.end_time) {
                    toast.error('Start and end time cannot be identical');
                    return;
                }
            }
        }

        setIsSubmitting(true);

        try {
            const accessToken = await getAccessToken();

            const retryConfig = {
                enabled: retryEnabled,
                max_retries: parseInt(maxRetries) || 2,
                retry_delay_seconds: parseInt(retryDelaySeconds) || 120,
                retry_on_busy: retryOnBusy,
                retry_on_no_answer: retryOnNoAnswer,
                retry_on_voicemail: retryOnVoicemail,
            };

            const timezoneValue = getTimezoneValue(scheduleTimezone);
            const scheduleConfig = scheduleEnabled && timeSlots.length > 0
                ? {
                    enabled: true,
                    timezone: timezoneValue,
                    slots: timeSlots,
                }
                : {
                    enabled: false,
                    timezone: timezoneValue,
                    slots: [{ day_of_week: 0, start_time: '09:00', end_time: '17:00' }],
                };

            const circuitBreakerConfig = {
                enabled: circuitBreakerEnabled,
                failure_threshold: (parseInt(circuitBreakerFailureThreshold) || 50) / 100,
                window_seconds: parseInt(circuitBreakerWindowSeconds) || 120,
                min_calls_in_window: parseInt(circuitBreakerMinCalls) || 5,
            };

            const response = await updateCampaignApiV1CampaignCampaignIdPatch({
                path: { campaign_id: campaignId },
                body: {
                    name: campaignName,
                    retry_config: retryConfig,
                    max_concurrency: maxConcurrencyValue,
                    schedule_config: scheduleConfig,
                    circuit_breaker: circuitBreakerConfig,
                    telephony_configuration_id: selectedTelephonyConfigId ? parseInt(selectedTelephonyConfigId) : null,
                },
                headers: { 'Authorization': `Bearer ${accessToken}` },
            });

            if (response.error) {
                let errorDetail = (response.error as any)?.detail;
                if (Array.isArray(errorDetail)) {
                    errorDetail = errorDetail.map((e: any) => `${e.loc?.join('.') || 'Field'}: ${e.msg}`).join(', ');
                } else if (typeof errorDetail === 'object' && errorDetail !== null) {
                    errorDetail = JSON.stringify(errorDetail);
                }
                const errorMessage = typeof errorDetail === 'string' ? errorDetail : 'Failed to update campaign';
                setSubmitError(errorMessage);
                toast.error(errorMessage);
                return;
            }

            if (response.data) {
                toast.success('Campaign / Event updated successfully');
                if (onSaved) {
                    onSaved();
                } else {
                    router.push(`/campaigns/${campaignId}`);
                }
            }
        } catch (error) {
            console.error('Failed to update campaign / event:', error);
            const errorMessage = 'Failed to update campaign / event';
            setSubmitError(errorMessage);
            toast.error(errorMessage);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleBack = () => {
        if (onBack) {
            onBack();
        } else {
            router.push(`/campaigns/${campaignId}`);
        }
    };

    if (isLoading) {
        return (
            <div className="container mx-auto px-6 py-8 max-w-5xl space-y-6 bg-background">
                <div className="space-y-4">
                    <Skeleton className="h-10 w-48 rounded-lg animate-pulse" />
                    <Skeleton className="h-64 w-full rounded-xl animate-pulse" />
                </div>
            </div>
        );
    }

    if (!campaign) {
        return (
            <div className="container mx-auto px-6 py-8 max-w-5xl space-y-6 bg-background">
                <div className="flex flex-col items-center justify-center text-center py-16 px-6 max-w-sm mx-auto border border-border bg-card rounded-xl shadow-xs">
                    <p className="text-xs text-muted-foreground">Campaign / Event not found</p>
                </div>
            </div>
        );
    }

    return (
        <div className="container mx-auto px-6 py-8 max-w-5xl space-y-6 bg-background text-foreground">
            {/* Header section */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-2 border-b border-border/40">
                <div className="space-y-1">
                    <h1 className="text-2xl font-bold tracking-tight text-foreground">Edit Campaign / Event</h1>
                    <p className="text-xs text-muted-foreground">Modify campaign / event settings, retry behavior, and calling windows</p>
                </div>
                <div className="flex items-center gap-2">
                    <Button
                        variant="outline"
                        onClick={handleBack}
                        className="h-9 text-xs font-semibold rounded-lg"
                    >
                        <ArrowLeft className="h-3.5 w-3.5 mr-1.5" />
                        Back to Campaign / Event
                    </Button>
                </div>
            </div>

            {/* Flat form configuration */}
            <form onSubmit={handleSubmit} className="space-y-6">
                {/* Campaign Name Card */}
                <div className="border border-border bg-card rounded-xl p-5 hover:bg-card/90 transition-all shadow-xs space-y-3">
                    <Label htmlFor="campaign-name" className="text-xs font-bold text-foreground">Campaign / Event Name</Label>
                    <Input
                        id="campaign-name"
                        placeholder="Enter campaign / event name"
                        value={campaignName}
                        onChange={(e) => setCampaignName(e.target.value)}
                        maxLength={255}
                        required
                        className="h-9 rounded-lg border-border bg-background text-xs"
                    />
                </div>

                {/* Telephony Configuration Card */}
                <div className="border border-border bg-card rounded-xl p-5 hover:bg-card/90 transition-all shadow-xs space-y-3">
                    <Label htmlFor="telephony-config" className="text-xs font-bold text-foreground">Telephony Configuration</Label>
                    {!isLoadingTelephonyConfigs && telephonyConfigs.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground bg-muted/20">
                            No telephony configurations found.{' '}
                            <Link
                                href="/telephony-configurations"
                                className="underline text-foreground font-semibold"
                            >
                                Add one
                            </Link>{' '}
                            to configure trunk.
                        </div>
                    ) : (
                        <Select
                            value={selectedTelephonyConfigId}
                            onValueChange={handleTelephonyConfigChange}
                        >
                            <SelectTrigger id="telephony-config" className="h-9 rounded-lg border-border bg-background text-xs">
                                <SelectValue placeholder="Select a telephony configuration" />
                            </SelectTrigger>
                            <SelectContent className="rounded-lg text-xs">
                                {isLoadingTelephonyConfigs ? (
                                    <SelectItem value="loading" disabled>
                                        Loading configurations...
                                    </SelectItem>
                                ) : (
                                    telephonyConfigs.map((config) => (
                                        <SelectItem
                                            key={config.id}
                                            value={config.id.toString()}
                                            className="text-xs"
                                        >
                                            {config.name} ({config.provider})
                                            {config.phone_number_count !== undefined ? ` • ${config.phone_number_count} numbers` : ''}
                                            {config.is_default_outbound ? ' - default' : ''}
                                        </SelectItem>
                                    ))
                                )}
                            </SelectContent>
                        </Select>
                    )}
                </div>

                <CampaignAdvancedSettings
                    maxConcurrency={maxConcurrency}
                    onMaxConcurrencyChange={setMaxConcurrency}
                    effectiveLimit={effectiveLimit}
                    orgConcurrentLimit={orgConcurrentLimit}
                    fromNumbersCount={fromNumbersCount}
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

                {submitError && (
                    <div className="rounded-lg bg-destructive/10 border border-destructive/20 p-3 text-xs text-destructive font-semibold">
                        {submitError}
                    </div>
                )}

                {/* Form Buttons */}
                <div className="flex gap-3 pt-2">
                    <Button
                        type="submit"
                        disabled={isSubmitting || !campaignName.trim()}
                        className="h-9 px-4 rounded-lg bg-cta text-cta-foreground hover:bg-cta/90 shadow-sm font-semibold text-xs cursor-pointer"
                    >
                        {isSubmitting ? 'Saving...' : 'Save Changes'}
                    </Button>
                    <Button
                        type="button"
                        variant="outline"
                        onClick={handleBack}
                        disabled={isSubmitting}
                        className="h-9 px-4 rounded-lg text-xs font-semibold"
                    >
                        Cancel
                    </Button>
                </div>
            </form>
        </div>
    );
}
