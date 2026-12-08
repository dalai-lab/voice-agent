"use client";

import { format } from 'date-fns';
import {
    ArrowLeft,
    ArrowUpRight,
    Bot,
    CalendarIcon,
    Clock,
    Copy,
    Download,
    FileSpreadsheet,
    Loader2,
    Pause,
    Pencil,
    Phone,
    PhoneCall,
    Play,
    RefreshCw,
    Search,
    ShieldCheck,
    SlidersHorizontal,
    X,
} from 'lucide-react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';

import {
    downloadCampaignReportApiV1CampaignCampaignIdReportGet,
    getCampaignApiV1CampaignCampaignIdGet,
    getCampaignSourceDownloadUrlApiV1CampaignCampaignIdSourceDownloadUrlGet,
    initiateCallApiV1TelephonyInitiateCallPost,
    pauseCampaignApiV1CampaignCampaignIdPausePost,
    redialCampaignApiV1CampaignCampaignIdRedialPost,
    resumeCampaignApiV1CampaignCampaignIdResumePost,
    startCampaignApiV1CampaignCampaignIdStartPost,
} from '@/client/sdk.gen';
import type { CampaignResponse } from '@/client/types.gen';
import { CampaignAnalytics } from '@/components/analytics/CampaignAnalytics';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Checkbox } from '@/components/ui/checkbox';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { CampaignRuns } from '@/components/workflow-runs';
import { useTalkarCustomer } from '@/context/TalkarCustomerContext';
import { useOrganizationTimezone } from '@/hooks/useOrganizationTimezone';
import { useAuth } from '@/lib/auth';
import { parseCsvPreview, type CsvPreviewData } from '@/lib/csvPreview';
import { formatDate, formatDateTime } from '@/lib/dateTime';

const STATUS_STYLE: Record<string, { label: string; dot: string; pill: string }> = {
    created: {
        label: 'Draft',
        dot: 'bg-zinc-400',
        pill: 'border-border bg-muted/40 text-muted-foreground',
    },
    syncing: {
        label: 'Preparing',
        dot: 'bg-orange-500 animate-pulse',
        pill: 'border-orange-500/25 bg-orange-500/10 text-orange-600 dark:text-orange-400',
    },
    running: {
        label: 'Running',
        dot: 'bg-orange-500 animate-pulse',
        pill: 'border-orange-500/25 bg-orange-500/10 text-orange-600 dark:text-orange-400',
    },
    paused: {
        label: 'Paused',
        dot: 'bg-amber-500',
        pill: 'border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-400',
    },
    completed: {
        label: 'Completed',
        dot: 'bg-emerald-500',
        pill: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    },
    failed: {
        label: 'Failed',
        dot: 'bg-rose-500',
        pill: 'border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400',
    },
};

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export default function CampaignDetailPage() {
    const { user, getAccessToken, redirectToLogin, loading } = useAuth();
    const organizationTimezone = useOrganizationTimezone();
    const { isTalkarCustomer, isAdminBypass } = useTalkarCustomer();
    const isAdmin =
        isAdminBypass ||
        (typeof window !== 'undefined' && document.cookie.includes('talkar_admin_bypass=true')) ||
        (!isTalkarCustomer && !(typeof window !== 'undefined' && document.cookie.includes('talkar_customer=true')));
    const router = useRouter();
    const params = useParams();
    const searchParams = useSearchParams();
    const campaignId = parseInt(params.campaignId as string, 10);

    useEffect(() => {
        if (!loading && !user) {
            redirectToLogin();
        }
    }, [loading, user, redirectToLogin]);

    const [campaign, setCampaign] = useState<CampaignResponse | null>(null);
    const [isLoadingCampaign, setIsLoadingCampaign] = useState(true);
    const [mainView, setMainView] = useState<'calls' | 'analytics'>('calls');
    const [showAllLogs, setShowAllLogs] = useState(false);

    const [isExecutingAction, setIsExecutingAction] = useState(false);
    const [isDownloadingReport, setIsDownloadingReport] = useState(false);

    // Report date range state
    const [reportStartDate, setReportStartDate] = useState<Date | undefined>(undefined);
    const [reportStartTime, setReportStartTime] = useState('00:00');
    const [reportEndDate, setReportEndDate] = useState<Date | undefined>(undefined);
    const [reportEndTime, setReportEndTime] = useState('23:59');
    const [isReportPopoverOpen, setIsReportPopoverOpen] = useState(false);

    // Redial dialog state
    const [isRedialDialogOpen, setIsRedialDialogOpen] = useState(false);
    const [redialName, setRedialName] = useState('');
    const [redialOnVoicemail, setRedialOnVoicemail] = useState(true);
    const [redialOnNoAnswer, setRedialOnNoAnswer] = useState(true);
    const [redialOnBusy, setRedialOnBusy] = useState(true);
    const [redialOnFailed, setRedialOnFailed] = useState(true);
    const [isRedialing, setIsRedialing] = useState(false);

    // Test call / dry-run dialog
    const [isTestCallOpen, setIsTestCallOpen] = useState(false);
    const [testPhoneNumber, setTestPhoneNumber] = useState('');
    const [isSendingTestCall, setIsSendingTestCall] = useState(false);

    // Contacts CSV preview modal
    const [isContactsPreviewOpen, setIsContactsPreviewOpen] = useState(false);
    const [isLoadingContactsPreview, setIsLoadingContactsPreview] = useState(false);
    const [contactsPreview, setContactsPreview] = useState<CsvPreviewData | null>(null);
    const [contactsSearch, setContactsSearch] = useState('');
    const [contactsPage, setContactsPage] = useState(1);
    const CONTACTS_PAGE_SIZE = 50;

    const fetchCampaign = useCallback(
        async (silent = false) => {
            if (!user) return;
            if (!silent) setIsLoadingCampaign(true);
            try {
                const accessToken = await getAccessToken();
                const response = await getCampaignApiV1CampaignCampaignIdGet({
                    path: { campaign_id: campaignId },
                    headers: { Authorization: `Bearer ${accessToken}` },
                });
                if (response.data) {
                    setCampaign(response.data);
                }
            } catch (error) {
                console.error('Failed to fetch campaign:', error);
                if (!silent) toast.error('Failed to load campaign details');
            } finally {
                if (!silent) setIsLoadingCampaign(false);
            }
        },
        [user, getAccessToken, campaignId]
    );

    useEffect(() => {
        fetchCampaign();
    }, [fetchCampaign]);

    useEffect(() => {
        if (!campaign || !['running', 'syncing'].includes(campaign.state)) return;
        const interval = setInterval(() => {
            fetchCampaign(true);
        }, 3000);
        return () => clearInterval(interval);
    }, [campaign?.state, fetchCampaign]);

    const handleSendTestCall = async () => {
        const trimmed = testPhoneNumber.trim();
        if (!trimmed || !campaign) {
            toast.error('Enter a phone number with country code (e.g. +919876543210)');
            return;
        }
        setIsSendingTestCall(true);
        try {
            const accessToken = await getAccessToken();
            const res = await initiateCallApiV1TelephonyInitiateCallPost({
                body: {
                    workflow_id: campaign.workflow_id,
                    phone_number: trimmed,
                },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (res.error) {
                toast.error(extractError(res.error, 'Failed to initiate test call'));
            } else {
                toast.success(`Test call initiated to ${trimmed}`);
                setIsTestCallOpen(false);
            }
        } catch {
            toast.error('Failed to initiate test call');
        } finally {
            setIsSendingTestCall(false);
        }
    };

    const handleOpenContactsPreview = async () => {
        if (!user || !campaign || campaign.source_type !== 'csv') return;
        setIsContactsPreviewOpen(true);
        setContactsSearch('');
        setContactsPage(1);
        if (contactsPreview) return;

        setIsLoadingContactsPreview(true);
        try {
            const accessToken = await getAccessToken();
            const response = await getCampaignSourceDownloadUrlApiV1CampaignCampaignIdSourceDownloadUrlGet({
                path: { campaign_id: campaignId },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (!response.data?.download_url) {
                toast.error('Failed to load contact list');
                return;
            }
            const fileRes = await fetch(response.data.download_url);
            if (!fileRes.ok) {
                toast.error('Failed to fetch CSV file');
                return;
            }
            const text = await fileRes.text();
            setContactsPreview(parseCsvPreview(text));
        } catch {
            toast.error('Failed to load contact list');
        } finally {
            setIsLoadingContactsPreview(false);
        }
    };

    const handleDownloadCsv = async () => {
        if (!user || !campaign || campaign.source_type !== 'csv') return;
        try {
            const accessToken = await getAccessToken();
            const response = await getCampaignSourceDownloadUrlApiV1CampaignCampaignIdSourceDownloadUrlGet({
                path: { campaign_id: campaignId },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (response.data?.download_url) {
                window.open(response.data.download_url, '_blank');
            } else {
                toast.error('Failed to get download URL');
            }
        } catch {
            toast.error('Failed to download contact list');
        }
    };

    const buildDateTime = (date: Date | undefined, time: string): string | undefined => {
        if (!date) return undefined;
        const [hours, minutes] = time.split(':').map(Number);
        const combined = new Date(date);
        combined.setHours(hours, minutes, 0, 0);
        return combined.toISOString();
    };

    const handleDownloadReport = async () => {
        if (!user) return;
        setIsDownloadingReport(true);
        setIsReportPopoverOpen(false);
        try {
            const accessToken = await getAccessToken();
            const startDate = buildDateTime(reportStartDate, reportStartTime);
            const endDate = buildDateTime(reportEndDate, reportEndTime);

            const response = await downloadCampaignReportApiV1CampaignCampaignIdReportGet({
                path: { campaign_id: campaignId },
                query: { start_date: startDate, end_date: endDate },
                headers: { Authorization: `Bearer ${accessToken}` },
                parseAs: 'blob',
            });

            if (response.data) {
                const blob = response.data as Blob;
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `campaign_${campaignId}_report.csv`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                window.URL.revokeObjectURL(url);
            } else {
                toast.error('Failed to download report');
            }
        } catch {
            toast.error('Failed to download report');
        } finally {
            setIsDownloadingReport(false);
        }
    };

    const handleClearDateRange = () => {
        setReportStartDate(undefined);
        setReportStartTime('00:00');
        setReportEndDate(undefined);
        setReportEndTime('23:59');
    };

    const extractError = (err: unknown, fallback: string) => {
        if (typeof err === 'string') return err;
        if (err && typeof err === 'object') {
            return (err as { detail?: string }).detail || fallback;
        }
        return fallback;
    };

    const handleStart = async () => {
        if (!user) return;
        setIsExecutingAction(true);
        try {
            const accessToken = await getAccessToken();
            const response = await startCampaignApiV1CampaignCampaignIdStartPost({
                path: { campaign_id: campaignId },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (response.data) {
                setCampaign(response.data);
                toast.success('Campaign started');
            } else if (response.error) {
                toast.error(extractError(response.error, 'Failed to start campaign'));
            }
        } catch {
            toast.error('Failed to start campaign');
        } finally {
            setIsExecutingAction(false);
        }
    };

    const handleResume = async () => {
        if (!user) return;
        setIsExecutingAction(true);
        try {
            const accessToken = await getAccessToken();
            const response = await resumeCampaignApiV1CampaignCampaignIdResumePost({
                path: { campaign_id: campaignId },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (response.data) {
                setCampaign(response.data);
                toast.success('Campaign resumed');
            } else if (response.error) {
                toast.error(extractError(response.error, 'Failed to resume campaign'));
            }
        } catch {
            toast.error('Failed to resume campaign');
        } finally {
            setIsExecutingAction(false);
        }
    };

    const handlePause = async () => {
        if (!user) return;
        setIsExecutingAction(true);
        try {
            const accessToken = await getAccessToken();
            const response = await pauseCampaignApiV1CampaignCampaignIdPausePost({
                path: { campaign_id: campaignId },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (response.data) {
                setCampaign(response.data);
                toast.success('Campaign paused');
            }
        } catch {
            toast.error('Failed to pause campaign');
        } finally {
            setIsExecutingAction(false);
        }
    };

    const openRedialDialog = () => {
        if (!campaign) return;
        setRedialName(`${campaign.name} (Follow-up)`);
        setRedialOnVoicemail(true);
        setRedialOnNoAnswer(true);
        setRedialOnBusy(true);
        setRedialOnFailed(true);
        setIsRedialDialogOpen(true);
    };

    const handleRedial = async () => {
        if (!user || !campaign) return;
        if (!redialOnVoicemail && !redialOnNoAnswer && !redialOnBusy && !redialOnFailed) {
            toast.error('Select at least one call outcome to follow up');
            return;
        }
        setIsRedialing(true);
        try {
            const accessToken = await getAccessToken();
            const response = await redialCampaignApiV1CampaignCampaignIdRedialPost({
                path: { campaign_id: campaignId },
                body: {
                    name: redialName || null,
                    retry_on_voicemail: redialOnVoicemail,
                    retry_on_no_answer: redialOnNoAnswer,
                    retry_on_busy: redialOnBusy,
                    retry_on_failed: redialOnFailed,
                },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            if (response.data) {
                toast.success('Follow-up campaign created');
                setIsRedialDialogOpen(false);
                router.push(`/campaigns/${response.data.id}`);
            } else if (response.error) {
                toast.error(extractError(response.error, 'Failed to create follow-up campaign'));
            }
        } catch {
            toast.error('Failed to create follow-up campaign');
        } finally {
            setIsRedialing(false);
        }
    };

    if (isLoadingCampaign) {
        return (
            <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
                <div className="h-16 rounded-lg bg-muted/60 animate-pulse" />
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    <div className="lg:col-span-2 h-96 rounded-lg bg-muted/60 animate-pulse" />
                    <div className="h-96 rounded-lg bg-muted/60 animate-pulse" />
                </div>
            </div>
        );
    }

    if (!campaign) {
        return (
            <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 text-center space-y-3">
                <p className="text-sm font-medium text-foreground">Campaign not found</p>
                <Button variant="outline" size="sm" onClick={() => router.push('/campaigns')}>
                    Back to Campaigns
                </Button>
            </div>
        );
    }

    const statusInfo = STATUS_STYLE[campaign.state] ?? {
        label: campaign.state,
        dot: 'bg-zinc-400',
        pill: 'border-border bg-muted/40 text-muted-foreground',
    };
    const canEdit = ['created', 'running', 'paused'].includes(campaign.state);
    const activeCount = campaign.active_count ?? 0;
    const totalContacts = campaign.total_rows && campaign.total_rows > 0 ? campaign.total_rows : 0;

    // Unique contact-level progress (matching backend lead accounting)
    const connectedContacts = campaign.connected_leads_count ?? campaign.completed_calls_count ?? 0;
    const rawUnreached = campaign.unreached_leads_count ?? campaign.failed_rows ?? 0;
    const unreachedContacts =
        totalContacts > 0
            ? Math.min(rawUnreached, Math.max(0, totalContacts - connectedContacts))
            : rawUnreached;
    const retriesInCooldown = campaign.scheduled_retries_count ?? 0;
    const resolvedContacts = Math.min(totalContacts, connectedContacts + unreachedContacts);
    const remainingContacts = Math.max(
        0,
        totalContacts - connectedContacts - unreachedContacts - activeCount - retriesInCooldown
    );

    const overallPct =
        totalContacts > 0 ? Math.min(100, Math.round((resolvedContacts / totalContacts) * 100)) : 0;
    const connectedPct = totalContacts > 0 ? Math.min(100, (connectedContacts / totalContacts) * 100) : 0;
    const activePct =
        totalContacts > 0 ? Math.min(100 - connectedPct, (activeCount / totalContacts) * 100) : 0;
    const retriesPct =
        totalContacts > 0
            ? Math.min(100 - connectedPct - activePct, (retriesInCooldown / totalContacts) * 100)
            : 0;
    const unreachedPct =
        totalContacts > 0
            ? Math.min(100 - connectedPct - activePct - retriesPct, (unreachedContacts / totalContacts) * 100)
            : 0;

    // Call-attempt level metrics
    const connectedDials = campaign.completed_calls_count ?? 0;
    const failedDials = campaign.failed_calls_count ?? 0;
    const unansweredDials = campaign.unanswered_calls_count ?? 0;
    const retryAttempts = campaign.retry_attempts_count ?? 0;
    const totalDials = Math.max(
        campaign.executed_count ?? 0,
        connectedDials + failedDials + unansweredDials + activeCount
    );
    const initialDials = Math.max(0, totalDials - retryAttempts);

    const CUSTOMER_EVENT_LABELS: Record<string, string> = {
        campaign_started: 'Campaign started',
        campaign_paused_manual: 'Campaign paused',
        campaign_resumed_manual: 'Campaign resumed',
        campaign_cancelled: 'Campaign stopped',
        campaign_completed: 'Campaign completed',
        campaign_failed: 'Campaign stopped due to an error',
        circuit_breaker_tripped: 'Auto-paused by safety limit',
        schedule_window_closed: 'Paused outside calling hours',
        schedule_window_opened: 'Resumed within calling hours',
    };
    const sortedLogs = (campaign.logs ?? [])
        .filter((entry) =>
            isAdmin
                ? entry.level === 'error' || entry.level === 'warning' || (entry.event && entry.event in CUSTOMER_EVENT_LABELS)
                : Boolean(entry.event && entry.event in CUSTOMER_EVENT_LABELS)
        )
        .slice()
        .reverse();
    const visibleLogs = showAllLogs ? sortedLogs : sortedLogs.slice(0, 5);

    return (
        <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6 bg-background text-foreground">
            {/* Top Bar */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-border pb-5">
                <div className="space-y-1.5">
                    <button
                        type="button"
                        onClick={() => router.push('/campaigns')}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                    >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        Campaigns
                    </button>
                    <div className="flex flex-wrap items-center gap-3">
                        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                            {campaign.name}
                        </h1>
                        <span
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusInfo.pill}`}
                        >
                            <span className={`h-1.5 w-1.5 rounded-full ${statusInfo.dot}`} />
                            {statusInfo.label}
                        </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                        Created {formatDate(campaign.created_at, organizationTimezone)}
                    </p>
                </div>

                {/* Export / File Controls */}
                <div className="flex flex-wrap items-center gap-2">
                    <Button
                        variant="outline"
                        onClick={() => setIsTestCallOpen(true)}
                        className="h-9 px-3.5 rounded-lg text-xs font-medium cursor-pointer"
                    >
                        <Phone className="h-3.5 w-3.5 mr-1.5" />
                        Test Call
                    </Button>
                    <Button
                        variant="outline"
                        onClick={() => router.push(`/campaigns/new?cloneFrom=${campaign.id}`)}
                        className="h-9 px-3.5 rounded-lg text-xs font-medium cursor-pointer"
                    >
                        <Copy className="h-3.5 w-3.5 mr-1.5" />
                        Clone
                    </Button>
                    {campaign.source_type === 'csv' && (
                        <Button
                            variant="outline"
                            onClick={handleOpenContactsPreview}
                            className="h-9 px-3.5 rounded-lg text-xs font-medium cursor-pointer"
                        >
                            <FileSpreadsheet className="h-3.5 w-3.5 mr-1.5" />
                            Contacts
                        </Button>
                    )}

                    <Popover open={isReportPopoverOpen} onOpenChange={setIsReportPopoverOpen}>
                        <PopoverTrigger asChild>
                            <Button
                                variant="outline"
                                disabled={isDownloadingReport}
                                className="h-9 px-3.5 rounded-lg text-xs font-medium cursor-pointer"
                            >
                                <Download className="h-3.5 w-3.5 mr-1.5" />
                                Export Report
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-4 rounded-lg border border-border shadow-md" align="end">
                            <div className="space-y-4">
                                <div className="text-xs font-medium text-foreground">Filter by date range</div>
                                <div className="grid gap-3">
                                    <div className="space-y-1">
                                        <Label className="text-[11px] text-muted-foreground">From</Label>
                                        <div className="flex gap-2">
                                            <Popover>
                                                <PopoverTrigger asChild>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        className="w-[136px] h-8 rounded-md justify-start text-left font-normal text-xs"
                                                    >
                                                        <CalendarIcon className="mr-1.5 h-3 w-3 text-muted-foreground" />
                                                        {reportStartDate ? format(reportStartDate, 'MMM dd, yyyy') : 'Start date'}
                                                    </Button>
                                                </PopoverTrigger>
                                                <PopoverContent className="w-auto p-0 rounded-lg border border-border" align="start">
                                                    <Calendar
                                                        mode="single"
                                                        selected={reportStartDate}
                                                        onSelect={setReportStartDate}
                                                        disabled={(date) => (reportEndDate ? date > reportEndDate : false)}
                                                    />
                                                </PopoverContent>
                                            </Popover>
                                            <Input
                                                type="time"
                                                value={reportStartTime}
                                                onChange={(e) => setReportStartTime(e.target.value)}
                                                className="w-[100px] h-8 rounded-md text-xs"
                                            />
                                        </div>
                                    </div>
                                    <div className="space-y-1">
                                        <Label className="text-[11px] text-muted-foreground">To</Label>
                                        <div className="flex gap-2">
                                            <Popover>
                                                <PopoverTrigger asChild>
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        className="w-[136px] h-8 rounded-md justify-start text-left font-normal text-xs"
                                                    >
                                                        <CalendarIcon className="mr-1.5 h-3 w-3 text-muted-foreground" />
                                                        {reportEndDate ? format(reportEndDate, 'MMM dd, yyyy') : 'End date'}
                                                    </Button>
                                                </PopoverTrigger>
                                                <PopoverContent className="w-auto p-0 rounded-lg border border-border" align="start">
                                                    <Calendar
                                                        mode="single"
                                                        selected={reportEndDate}
                                                        onSelect={setReportEndDate}
                                                        disabled={(date) => (reportStartDate ? date < reportStartDate : false)}
                                                    />
                                                </PopoverContent>
                                            </Popover>
                                            <Input
                                                type="time"
                                                value={reportEndTime}
                                                onChange={(e) => setReportEndTime(e.target.value)}
                                                className="w-[100px] h-8 rounded-md text-xs"
                                            />
                                        </div>
                                    </div>
                                </div>
                                <Separator />
                                <div className="flex justify-between items-center">
                                    <Button variant="ghost" size="sm" onClick={handleClearDateRange} className="h-8 text-xs">
                                        Clear
                                    </Button>
                                    <Button
                                        size="sm"
                                        onClick={handleDownloadReport}
                                        disabled={isDownloadingReport}
                                        className="h-8 rounded-md text-xs bg-orange-500 hover:bg-orange-600 text-white"
                                    >
                                        <Download className="h-3 w-3 mr-1" />
                                        {reportStartDate || reportEndDate ? 'Download Filtered' : 'Download All'}
                                    </Button>
                                </div>
                            </div>
                        </PopoverContent>
                    </Popover>
                </div>
            </div>

            {/* 2-Column Smart Workspace */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                {/* Left 2 Columns: Progress + Calls / Analytics */}
                <div className="lg:col-span-2 space-y-6 min-w-0">
                    {/* Segmented Health & Progress Card */}
                    <div className="rounded-lg border border-border bg-card overflow-hidden divide-y divide-border">
                        <div className="p-5 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <span className="text-sm font-medium text-foreground">
                                        Outreach Progress
                                    </span>
                                    {activeCount > 0 && (
                                        <span className="inline-flex items-center gap-1.5 rounded-full bg-orange-500/10 border border-orange-500/20 px-2 py-0.5 text-[11px] font-medium text-orange-600 dark:text-orange-400">
                                            <span className="h-1.5 w-1.5 rounded-full bg-orange-500 animate-[pulse_3s_ease-in-out_infinite]" />
                                            {activeCount} live
                                        </span>
                                    )}
                                </div>
                                <span className="text-sm font-semibold tabular-nums text-foreground">
                                    {overallPct}%
                                </span>
                            </div>

                            {/* Segmented Bar */}
                            <div className="h-3.5 w-full rounded-lg border border-border/60 bg-muted/70 p-0.5 overflow-hidden flex gap-0.5">
                                {connectedPct > 0 && (
                                    <div
                                        className="h-full rounded-[5px] bg-emerald-500 transition-all duration-300"
                                        style={{ width: `${connectedPct}%` }}
                                    />
                                )}
                                {activePct > 0 && (
                                    <div
                                        className="h-full rounded-[5px] bg-sky-500 animate-[pulse_3s_ease-in-out_infinite] transition-all duration-300"
                                        style={{ width: `${activePct}%` }}
                                    />
                                )}
                                {retriesPct > 0 && (
                                    <div
                                        className="h-full rounded-[5px] bg-amber-500 transition-all duration-300"
                                        style={{ width: `${retriesPct}%` }}
                                    />
                                )}
                                {unreachedPct > 0 && (
                                    <div
                                        className="h-full rounded-[5px] bg-rose-500 transition-all duration-300"
                                        style={{ width: `${unreachedPct}%` }}
                                    />
                                )}
                            </div>

                            <div className="flex flex-wrap items-center gap-4 text-[11px] text-muted-foreground">
                                <span className="inline-flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                                    Answered ({connectedContacts})
                                </span>
                                {activeCount > 0 && (
                                    <span className="inline-flex items-center gap-1.5">
                                        <span className="h-2 w-2 rounded-full bg-sky-500" />
                                        In Progress ({activeCount})
                                    </span>
                                )}
                                {retriesInCooldown > 0 && (
                                    <span className="inline-flex items-center gap-1.5">
                                        <span className="h-2 w-2 rounded-full bg-amber-500" />
                                        Retry Queued ({retriesInCooldown})
                                    </span>
                                )}
                                <span className="inline-flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-rose-500" />
                                    Unreached ({unreachedContacts})
                                </span>
                                <span className="inline-flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-muted-foreground/30" />
                                    Remaining ({remainingContacts})
                                </span>
                            </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border">
                            <div className="p-4 space-y-0.5">
                                <span className="text-xs text-muted-foreground">Total contacts</span>
                                <p className="text-xl font-semibold tabular-nums text-foreground">
                                    {totalContacts.toLocaleString()}
                                </p>
                                <p className="text-[11px] text-muted-foreground tabular-nums">
                                    {resolvedContacts.toLocaleString()} finished
                                </p>
                            </div>
                            <div className="p-4 space-y-0.5">
                                <span className="text-xs text-muted-foreground">Answered</span>
                                <p className="text-xl font-semibold tabular-nums text-foreground">
                                    {connectedContacts.toLocaleString()}
                                </p>
                                <p className="text-[11px] text-muted-foreground tabular-nums">
                                    {retriesInCooldown > 0 ? `${retriesInCooldown} in retry queue` : 'Unique contacts'}
                                </p>
                            </div>
                            <div className="p-4 space-y-0.5">
                                <span className="text-xs text-muted-foreground">Unreached</span>
                                <p className="text-xl font-semibold tabular-nums text-foreground">
                                    {unreachedContacts.toLocaleString()}
                                </p>
                                <p className="text-[11px] text-muted-foreground tabular-nums">
                                    {failedDials} failed · {unansweredDials} unanswered
                                </p>
                            </div>
                            <div className="p-4 space-y-0.5">
                                <span className="text-xs text-muted-foreground">Total dials</span>
                                <p className="text-xl font-semibold tabular-nums text-foreground">
                                    {totalDials.toLocaleString()}
                                </p>
                                <p className="text-[11px] text-muted-foreground tabular-nums">
                                    {initialDials} initial · {retryAttempts} redials
                                </p>
                            </div>
                        </div>
                    </div>

                    {/* Live Status & Schedule Strip */}
                    <div className="rounded-lg border border-border bg-card px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div className="flex flex-wrap items-center gap-5 tabular-nums">
                            <div className="flex items-center gap-2">
                                <span className={`h-2 w-2 rounded-full ${activeCount > 0 ? 'bg-orange-500 animate-pulse' : 'bg-zinc-400'}`} />
                                <span className="text-muted-foreground">In-Flight:</span>
                                <span className="font-semibold text-foreground">{activeCount}</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <span className="text-muted-foreground">Remaining:</span>
                                <span className="font-semibold text-foreground">
                                    {Math.max(0, totalContacts - resolvedContacts).toLocaleString()}
                                </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <span className="text-muted-foreground">Retries Queued:</span>
                                <span className="font-semibold text-foreground">{retriesInCooldown}</span>
                            </div>
                            {(() => {
                                const remaining = Math.max(0, totalContacts - resolvedContacts);
                                const avgSec = (campaign as CampaignResponse & { avg_connected_duration_seconds?: number }).avg_connected_duration_seconds ?? 0;
                                const concurrency = Math.max(1, campaign.max_concurrency ?? 1);
                                if (remaining <= 0 || avgSec <= 0) return null;
                                const etaMinutes = Math.max(1, Math.ceil((remaining * avgSec) / concurrency / 60));
                                const etaLabel = etaMinutes >= 60
                                    ? `~${Math.floor(etaMinutes / 60)}h ${etaMinutes % 60}m`
                                    : `~${etaMinutes}m`;
                                return (
                                    <div className="flex items-center gap-1.5">
                                        <span className="text-muted-foreground">Est. Remaining:</span>
                                        <span className="font-semibold text-foreground">{etaLabel}</span>
                                    </div>
                                );
                            })()}
                        </div>
                        <div className="flex items-center gap-1.5 text-muted-foreground">
                            <span>Calling Hours:</span>
                            <span className="font-medium text-foreground">
                                {campaign.schedule_config?.enabled && campaign.schedule_config.slots?.length
                                    ? `${campaign.schedule_config.slots.length} window${campaign.schedule_config.slots.length > 1 ? 's' : ''} (${organizationTimezone})`
                                    : `24/7 (${organizationTimezone})`}
                            </span>
                        </div>
                    </div>

                    {/* Calls / Analytics Switcher */}
                    <div className="space-y-4">
                        <div className="border-b border-border flex items-center gap-6">
                            {(
                                [
                                    { id: 'calls', label: 'Call History' },
                                    { id: 'analytics', label: 'Performance Analytics' },
                                ] as const
                            ).map((tab) => {
                                const active = mainView === tab.id;
                                return (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        onClick={() => setMainView(tab.id)}
                                        className={`pb-2.5 text-xs font-medium transition-colors border-b-2 -mb-px cursor-pointer ${
                                            active
                                                ? 'border-orange-500 text-foreground'
                                                : 'border-transparent text-muted-foreground hover:text-foreground'
                                        }`}
                                    >
                                        {tab.label}
                                    </button>
                                );
                            })}
                        </div>

                        {mainView === 'calls' ? (
                            <CampaignRuns
                                campaignId={campaignId}
                                workflowId={campaign.workflow_id}
                                searchParams={searchParams}
                                campaignState={campaign.state}
                            />
                        ) : (
                            <CampaignAnalytics
                                campaignId={campaignId}
                                campaign={campaign}
                                showContactOutcomes
                            />
                        )}
                    </div>
                </div>

                {/* Right Column: Controls, Setup & Activity Sidebar */}
                <aside className="lg:col-span-1 lg:sticky lg:top-6 space-y-5">
                    {/* Direct Primary Action Buttons */}
                    {(['created', 'running', 'paused', 'completed', 'failed'].includes(campaign.state)) && (
                        <div className="flex flex-col gap-2">
                            {campaign.state === 'created' && (
                                <Button
                                    onClick={handleStart}
                                    disabled={isExecutingAction}
                                    className="w-full h-10 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold shadow-sm cursor-pointer"
                                >
                                    {isExecutingAction ? (
                                        <>
                                            <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                            Starting...
                                        </>
                                    ) : (
                                        <>
                                            <Play className="h-3.5 w-3.5 mr-1.5 fill-current" />
                                            Start Campaign
                                        </>
                                    )}
                                </Button>
                            )}

                            {campaign.state === 'running' && (
                                <Button
                                    onClick={handlePause}
                                    disabled={isExecutingAction}
                                    className="w-full h-10 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold shadow-sm cursor-pointer"
                                >
                                    {isExecutingAction ? (
                                        <>
                                            <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                            Pausing...
                                        </>
                                    ) : (
                                        <>
                                            <Pause className="h-3.5 w-3.5 mr-1.5 fill-current" />
                                            Pause Campaign
                                        </>
                                    )}
                                </Button>
                            )}

                            {campaign.state === 'paused' && (
                                <Button
                                    onClick={handleResume}
                                    disabled={isExecutingAction}
                                    className="w-full h-10 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold shadow-sm cursor-pointer"
                                >
                                    {isExecutingAction ? (
                                        <>
                                            <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                            Resuming...
                                        </>
                                    ) : (
                                        <>
                                            <Play className="h-3.5 w-3.5 mr-1.5 fill-current" />
                                            Resume Campaign
                                        </>
                                    )}
                                </Button>
                            )}

                            {['completed', 'failed', 'paused'].includes(campaign.state) && (
                                <Button
                                    variant="outline"
                                    onClick={openRedialDialog}
                                    className="w-full h-10 rounded-lg text-xs font-medium cursor-pointer"
                                >
                                    <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                                    Redial Unreached
                                </Button>
                            )}
                        </div>
                    )}

                    {/* Setup & Rules Card */}
                    <div className="rounded-lg border border-border bg-card overflow-hidden">
                        <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                            <span className="text-xs font-medium text-foreground">Campaign Setup</span>
                            {canEdit && (
                                <button
                                    type="button"
                                    onClick={() => router.push(`/campaigns/${campaignId}/edit`)}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
                                >
                                    <Pencil className="h-3 w-3" />
                                    Edit
                                </button>
                            )}
                        </div>

                        <div className="divide-y divide-border text-xs">
                            <div className="px-4 py-3 flex items-center justify-between gap-3">
                                <span className="inline-flex items-center gap-2 text-muted-foreground">
                                    <Bot className="h-3.5 w-3.5" />
                                    Voice Agent
                                </span>
                                <button
                                    type="button"
                                    onClick={() => router.push(`/agents/${campaign.workflow_id}`)}
                                    className="inline-flex items-center gap-1 font-medium text-foreground hover:underline truncate cursor-pointer"
                                >
                                    {campaign.workflow_name}
                                    <ArrowUpRight className="h-3 w-3 text-muted-foreground shrink-0" />
                                </button>
                            </div>

                            <div className="px-4 py-3 flex items-center justify-between gap-3">
                                <span className="inline-flex items-center gap-2 text-muted-foreground">
                                    <PhoneCall className="h-3.5 w-3.5" />
                                    Simultaneous Calls
                                </span>
                                <span className="font-medium text-foreground tabular-nums">
                                    {campaign.max_concurrency ? `${campaign.max_concurrency} calls` : 'Auto'}
                                </span>
                            </div>

                            <div className="px-4 py-3 flex items-center justify-between gap-3">
                                <span className="inline-flex items-center gap-2 text-muted-foreground">
                                    <SlidersHorizontal className="h-3.5 w-3.5" />
                                    Auto-Retries
                                </span>
                                <span className="font-medium text-foreground">
                                    {campaign.retry_config?.enabled
                                        ? `${campaign.retry_config.max_retries}x · ${Math.round(
                                              (campaign.retry_config.retry_delay_seconds ?? 120) / 60
                                          )}m wait`
                                        : 'Off'}
                                </span>
                            </div>

                            <div className="px-4 py-3 flex items-center justify-between gap-3">
                                <span className="inline-flex items-center gap-2 text-muted-foreground">
                                    <ShieldCheck className="h-3.5 w-3.5" />
                                    Safety Auto-Pause
                                </span>
                                <span className="font-medium text-foreground">
                                    {campaign.circuit_breaker?.enabled
                                        ? `${Math.round((campaign.circuit_breaker.failure_threshold ?? 0.5) * 100)}% limit`
                                        : 'Off'}
                                </span>
                            </div>

                            {campaign.source_type === 'csv' && campaign.source_id && (
                                <div className="px-4 py-3 flex items-center justify-between gap-3">
                                    <span className="inline-flex items-center gap-2 text-muted-foreground">
                                        <FileSpreadsheet className="h-3.5 w-3.5" />
                                        Contact File
                                    </span>
                                    <span className="font-medium text-foreground truncate max-w-[160px]" title={campaign.source_id}>
                                        {campaign.source_id.split('/').pop()}
                                    </span>
                                </div>
                            )}

                            {campaign.started_at && (
                                <div className="px-4 py-3 flex items-center justify-between gap-3">
                                    <span className="text-muted-foreground">Started</span>
                                    <span className="font-medium text-foreground tabular-nums">
                                        {formatDateTime(campaign.started_at, organizationTimezone)}
                                    </span>
                                </div>
                            )}

                            {campaign.completed_at && (
                                <div className="px-4 py-3 flex items-center justify-between gap-3">
                                    <span className="text-muted-foreground">Completed</span>
                                    <span className="font-medium text-foreground tabular-nums">
                                        {formatDateTime(campaign.completed_at, organizationTimezone)}
                                    </span>
                                </div>
                            )}

                            <div className="px-4 py-3 space-y-2">
                                <span className="inline-flex items-center gap-2 text-muted-foreground">
                                    <Clock className="h-3.5 w-3.5" />
                                    Calling Hours
                                </span>
                                {campaign.schedule_config?.enabled && campaign.schedule_config.slots?.length ? (
                                    <div className="rounded-md border border-border/60 bg-muted/20 divide-y divide-border/50">
                                        {campaign.schedule_config.slots.map((slot, i) => (
                                            <div
                                                key={i}
                                                className="flex items-center justify-between px-2.5 py-1.5 text-[11px]"
                                            >
                                                <span className="font-medium text-muted-foreground">
                                                    {DAYS[slot.day_of_week] ?? `D${slot.day_of_week}`}
                                                </span>
                                                <span className="font-mono text-foreground tabular-nums">
                                                    {slot.start_time} – {slot.end_time}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <p className="font-medium text-foreground">Anytime (24/7)</p>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Recent Activity Card */}
                    <div className="rounded-lg border border-border bg-card overflow-hidden">
                        <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                            <span className="text-xs font-medium text-foreground">Activity</span>
                            <span className="text-[11px] text-muted-foreground tabular-nums">
                                {sortedLogs.length} {sortedLogs.length === 1 ? 'event' : 'events'}
                            </span>
                        </div>

                        {sortedLogs.length === 0 ? (
                            <div className="p-6 text-center text-xs text-muted-foreground">
                                No activity recorded yet.
                            </div>
                        ) : (
                            <div className="divide-y divide-border">
                                {visibleLogs.map((entry, idx) => (
                                    <div key={`${entry.ts}-${idx}`} className="px-4 py-3 flex items-start gap-2.5">
                                        <span
                                            className={`mt-1.5 h-1.5 w-1.5 rounded-full shrink-0 ${
                                                entry.level === 'error'
                                                    ? 'bg-rose-500'
                                                    : entry.level === 'warning'
                                                    ? 'bg-amber-500'
                                                    : 'bg-emerald-500'
                                            }`}
                                        />
                                        <div className="min-w-0 flex-1 space-y-0.5">
                                            <p className="text-xs text-foreground leading-snug break-words">
                                                {isAdmin
                                                    ? entry.message || (entry.event && CUSTOMER_EVENT_LABELS[entry.event]) || 'Event'
                                                    : (entry.event && CUSTOMER_EVENT_LABELS[entry.event]) || 'Campaign updated'}
                                            </p>
                                            <p className="text-[11px] text-muted-foreground tabular-nums">
                                                {formatDateTime(entry.ts, organizationTimezone)}
                                            </p>
                                        </div>
                                    </div>
                                ))}
                                {sortedLogs.length > 5 && (
                                    <button
                                        type="button"
                                        onClick={() => setShowAllLogs((prev) => !prev)}
                                        className="w-full py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted/30 transition-colors cursor-pointer"
                                    >
                                        {showAllLogs ? 'Show less' : `Show all ${sortedLogs.length} events`}
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                </aside>
            </div>

            {/* Redial Dialog */}
            <Dialog open={isRedialDialogOpen} onOpenChange={setIsRedialDialogOpen}>
                <DialogContent className="max-w-md rounded-lg bg-card border border-border p-6">
                    <DialogHeader className="space-y-1.5">
                        <DialogTitle className="text-base font-semibold text-foreground">
                            Redial Unreached Contacts
                        </DialogTitle>
                        <DialogDescription className="text-xs text-muted-foreground leading-relaxed">
                            Creates a follow-up campaign for contacts who weren&apos;t reached. Anyone who already
                            answered is skipped.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 py-2">
                        <div className="space-y-1.5">
                            <Label htmlFor="redial-name" className="text-xs font-medium">
                                Follow-up Campaign Name
                            </Label>
                            <Input
                                id="redial-name"
                                value={redialName}
                                onChange={(e) => setRedialName(e.target.value)}
                                className="h-9 text-xs"
                            />
                        </div>
                        <div className="space-y-2">
                            <Label className="text-xs font-medium">Include contacts whose last call was</Label>
                            <div className="grid grid-cols-2 gap-2.5">
                                {[
                                    { id: 'r-noanswer', label: 'No Answer', checked: redialOnNoAnswer, set: setRedialOnNoAnswer },
                                    { id: 'r-busy', label: 'Busy Signal', checked: redialOnBusy, set: setRedialOnBusy },
                                    { id: 'r-vm', label: 'Voicemail', checked: redialOnVoicemail, set: setRedialOnVoicemail },
                                    { id: 'r-fail', label: 'Failed', checked: redialOnFailed, set: setRedialOnFailed },
                                ].map((item) => (
                                    <label
                                        key={item.id}
                                        htmlFor={item.id}
                                        className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs cursor-pointer hover:bg-muted/30"
                                    >
                                        <Checkbox
                                            id={item.id}
                                            checked={item.checked}
                                            onCheckedChange={(v) => item.set(Boolean(v))}
                                        />
                                        <span>{item.label}</span>
                                    </label>
                                ))}
                            </div>
                        </div>
                    </div>
                    <DialogFooter className="gap-2">
                        <Button variant="outline" onClick={() => setIsRedialDialogOpen(false)} className="h-9 text-xs">
                            Cancel
                        </Button>
                        <Button
                            onClick={handleRedial}
                            disabled={isRedialing}
                            className="h-9 px-4 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-medium cursor-pointer"
                        >
                            {isRedialing ? 'Creating...' : 'Create Follow-up'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            {/* Test Call / Dry-Run Dialog */}
            <Dialog open={isTestCallOpen} onOpenChange={setIsTestCallOpen}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Test Call (Dry-Run)</DialogTitle>
                        <DialogDescription>
                            Place a single test call using this campaign&apos;s voice agent before launching or resuming.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-3 py-2">
                        <div className="space-y-1.5">
                            <Label htmlFor="test-phone-input" className="text-xs">
                                Phone Number (with country code)
                            </Label>
                            <Input
                                id="test-phone-input"
                                type="tel"
                                placeholder="+919876543210"
                                value={testPhoneNumber}
                                onChange={(e) => setTestPhoneNumber(e.target.value)}
                                className="h-9 text-sm"
                            />
                        </div>
                    </div>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setIsTestCallOpen(false)}
                            disabled={isSendingTestCall}
                        >
                            Cancel
                        </Button>
                        <Button
                            onClick={handleSendTestCall}
                            disabled={isSendingTestCall || !testPhoneNumber.trim()}
                        >
                            {isSendingTestCall ? 'Calling...' : 'Place Test Call'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Contacts CSV Viewer Modal */}
            <Dialog open={isContactsPreviewOpen} onOpenChange={setIsContactsPreviewOpen}>
                <DialogContent className="sm:max-w-4xl max-h-[85vh] flex flex-col">
                    <DialogHeader>
                        <div className="flex flex-wrap items-center justify-between gap-3 pr-6">
                            <div>
                                <DialogTitle className="flex items-center gap-2">
                                    <FileSpreadsheet className="h-4 w-4 text-orange-500" />
                                    Contact List
                                </DialogTitle>
                                <DialogDescription className="mt-1">
                                    {contactsPreview
                                        ? `${contactsPreview.totalRows.toLocaleString()} contacts · ${contactsPreview.validCount.toLocaleString()} valid${contactsPreview.invalidCount > 0 ? ` · ${contactsPreview.invalidCount.toLocaleString()} invalid` : ''}`
                                        : 'Inspect uploaded CSV leads and variables'}
                                </DialogDescription>
                            </div>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={handleDownloadCsv}
                                className="h-8 text-xs gap-1.5"
                            >
                                <Download className="h-3.5 w-3.5" />
                                Download CSV
                            </Button>
                        </div>
                    </DialogHeader>

                    {isLoadingContactsPreview ? (
                        <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                            <Loader2 className="h-5 w-5 animate-spin text-orange-500" />
                            Loading contacts...
                        </div>
                    ) : !contactsPreview || contactsPreview.headers.length === 0 ? (
                        <div className="py-12 text-center text-xs text-muted-foreground">
                            No contacts found in this CSV.
                        </div>
                    ) : (() => {
                        const q = contactsSearch.trim().toLowerCase();
                        const filteredRows = q
                            ? contactsPreview.rows.filter((r) => r.some((cell) => cell.toLowerCase().includes(q)))
                            : contactsPreview.rows;
                        const totalPages = Math.max(1, Math.ceil(filteredRows.length / CONTACTS_PAGE_SIZE));
                        const safePage = Math.min(contactsPage, totalPages);
                        const pageRows = filteredRows.slice(
                            (safePage - 1) * CONTACTS_PAGE_SIZE,
                            safePage * CONTACTS_PAGE_SIZE
                        );

                        return (
                            <div className="flex flex-col gap-3 min-h-0 flex-1">
                                <div className="relative">
                                    <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                                    <Input
                                        value={contactsSearch}
                                        onChange={(e) => {
                                            setContactsSearch(e.target.value);
                                            setContactsPage(1);
                                        }}
                                        placeholder="Search contacts across any column..."
                                        className="h-8 pl-8 pr-8 text-xs"
                                    />
                                    {contactsSearch && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setContactsSearch('');
                                                setContactsPage(1);
                                            }}
                                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                        >
                                            <X className="h-3.5 w-3.5" />
                                        </button>
                                    )}
                                </div>

                                <div className="rounded-lg border border-border overflow-auto max-h-[50vh]">
                                    <table className="w-full text-left border-collapse text-xs">
                                        <thead className="sticky top-0 bg-muted/90 backdrop-blur-xs border-b border-border z-10">
                                            <tr>
                                                <th className="py-2 px-3 text-[10px] font-medium text-muted-foreground w-12">#</th>
                                                {contactsPreview.headers.map((h, idx) => (
                                                    <th key={`${h}-${idx}`} className="py-2 px-3 text-[11px] font-medium text-muted-foreground whitespace-nowrap">
                                                        {h}
                                                    </th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-border/60">
                                            {pageRows.length === 0 ? (
                                                <tr>
                                                    <td colSpan={contactsPreview.headers.length + 1} className="py-8 text-center text-xs text-muted-foreground">
                                                        No matching contacts
                                                    </td>
                                                </tr>
                                            ) : (
                                                pageRows.map((row, idx) => (
                                                    <tr key={idx} className="hover:bg-muted/25">
                                                        <td className="py-1.5 px-3 text-[11px] text-muted-foreground tabular-nums">
                                                            {(safePage - 1) * CONTACTS_PAGE_SIZE + idx + 1}
                                                        </td>
                                                        {contactsPreview.headers.map((_, colIdx) => (
                                                            <td key={colIdx} className="py-1.5 px-3 whitespace-nowrap max-w-[220px] truncate text-foreground">
                                                                {row[colIdx] || <span className="text-muted-foreground/50">—</span>}
                                                            </td>
                                                        ))}
                                                    </tr>
                                                ))
                                            )}
                                        </tbody>
                                    </table>
                                </div>

                                {filteredRows.length > CONTACTS_PAGE_SIZE && (
                                    <div className="flex items-center justify-between text-xs text-muted-foreground pt-1">
                                        <span className="tabular-nums">
                                            Showing {(safePage - 1) * CONTACTS_PAGE_SIZE + 1}–{Math.min(safePage * CONTACTS_PAGE_SIZE, filteredRows.length)} of {filteredRows.length.toLocaleString()}
                                        </span>
                                        <div className="flex items-center gap-1.5">
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                className="h-7 text-xs"
                                                disabled={safePage <= 1}
                                                onClick={() => setContactsPage((p) => Math.max(1, p - 1))}
                                            >
                                                Previous
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                className="h-7 text-xs"
                                                disabled={safePage >= totalPages}
                                                onClick={() => setContactsPage((p) => Math.min(totalPages, p + 1))}
                                            >
                                                Next
                                            </Button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })()}
                </DialogContent>
            </Dialog>
        </div>
    );
}
