'use client';

import {
    ArrowDownLeft,
    ArrowRight,
    ArrowUpRight,
    Bot,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronLeft,
    ClipboardList,
    Clock,
    Copy,
    Download,
    ExternalLink,
    FileText,
    Flag,
    Globe,
    IndianRupee,
    Info,
    Loader2,
    MessageSquare,
    MinusCircle,
    Pause,
    Phone,
    Play,
    RotateCcw,
    RotateCw,
    Sparkles,
    Volume2,
} from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import posthog from 'posthog-js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import WorkflowLayout from '@/app/workflow/WorkflowLayout';
import { client } from '@/client/client.gen';
import {
    getWorkflowApiV1WorkflowFetchWorkflowIdGet,
    getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet,
} from '@/client/sdk.gen';
import { MediaPreviewButton, MediaPreviewDialog } from '@/components/MediaPreviewDialog';
import { RecordingShareMenu } from '@/components/workflow-runs/RecordingShareMenu';
import { LiveCallStatusBanner } from '@/components/workflow-runs/LiveCallStatusBanner';
import { OnboardingTooltip } from '@/components/onboarding/OnboardingTooltip';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ConversationRailFrame, RealtimeFeedback, WorkflowRunLogs } from '@/components/workflow/conversation';
import { CustomerTranscriptPanel } from '@/components/workflow/conversation/CustomerTranscriptPanel';
import { CallFlowSyncCard, type FlowEdge, type FlowNode } from '@/components/workflow/conversation/CallFlowSyncCard';
import { extractSpeechSegments, resolveMessageAudioRanges, type SpeechSegment } from '@/components/workflow/conversation/audioTranscriptSync';
import { conversationItemsFromRealtimeFeedbackEvents } from '@/components/workflow/conversation/adapters/fromRealtimeFeedback';
import { PostHogEvent } from '@/constants/posthog-events';
import { WORKFLOW_RUN_MODES } from '@/constants/workflowRunModes';
import { useOrgConfig } from '@/context/OrgConfigContext';
import { useLiveCallAudio } from '@/hooks/useLiveCallAudio';
import { useLiveCallStream } from '@/hooks/useLiveCallStream';
import { useOrganizationTimezone } from '@/hooks/useOrganizationTimezone';
import { formatDispositionLabel, getActiveCallBadge, getDispositionBadge, resolveCanonicalOutcome } from '@/lib/dispositionLabels';
import { isPostCallAnalyzing } from '@/lib/postCallStatus';
import { buildRunTitle, useDocumentTitle } from '@/lib/pageTitle';
import { useAuth } from '@/lib/auth';
import { fetchUsageByRuns, formatInrFromPaise } from '@/lib/usageCost';
import { copyTextToClipboard } from '@/lib/clipboard';
import { formatDateTime } from '@/lib/dateTime';
import { downloadFile, getSignedUrl } from '@/lib/files';
import { consumeAudioHandoff, getSwrCache, setSwrCache } from '@/lib/swrCache';
import { cn } from '@/lib/utils';
import { useTalkarCustomer } from '@/context/TalkarCustomerContext';
import {
    ExecutiveSummaryHero,
    UniversalIntelligenceGrid,
    QaScorecardSection,
    NodeJourneySection,
    CallRoutingBanner,
} from './components';

interface WorkflowRunResponse {
    mode: string;
    call_type?: string | null;
    phone_number?: string | null;
    called_number?: string | null;
    caller_number?: string | null;
    created_at: string | null;
    is_completed: boolean;
    transcript_url: string | null;
    recording_url: string | null;
    user_recording_url: string | null;
    bot_recording_url: string | null;
    cost_info: {
        dograh_token_usage?: number | null;
        call_duration_seconds?: number | null;
    } | null;
    initial_context: Record<string, string | number | boolean | object> | null;
    gathered_context: Record<string, string | number | boolean | object> | null;
    logs: WorkflowRunLogs | null;
    annotations: Record<string, unknown> | null;
    extracted_data: Record<string, unknown> | null;
    post_call_data?: Record<string, unknown> | null;
}

const RUN_SHELL_HEIGHT_CLASS = "h-[calc(100svh-49px)] md:h-[100svh] min-h-[calc(100svh-49px)] md:min-h-[100svh] max-h-[calc(100svh-49px)] md:max-h-[100svh]";
const WAVEFORM_BAR_COUNT = 96;
type SplitTrackPlaybackMode = 'both' | 'user' | 'bot';

function formatDuration(seconds?: number | null) {
    if (seconds == null || Number.isNaN(seconds)) return '—';
    const total = Math.max(0, Math.round(seconds));
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hrs > 0) {
        return mins > 0 ? `${hrs} hr ${mins} min` : `${hrs} hr`;
    }
    if (mins === 0) return `${secs} sec`;
    if (secs === 0) return `${mins} min`;
    return `${mins} min ${secs} sec`;
}

function getTranscriptMetrics(logs: WorkflowRunLogs | null, gatheredContext: Record<string, string | number | boolean | object> | null) {
    const events = logs?.realtime_feedback_events ?? [];
    const userTurns = events.filter((event) => event.type === 'rtf-user-transcription' && event.payload.final).length;
    const botTurns = events.filter((event) => event.type === 'rtf-bot-text').length;
    const toolCalls = events.filter((event) => event.type === 'rtf-function-call-end').length;
    const nodeNames = new Set(
        events
            .map((event) => event.payload.node_name)
            .filter((nodeName): nodeName is string => Boolean(nodeName))
    );
    const visitedNodes = Array.isArray(gatheredContext?.nodes_visited)
        ? gatheredContext.nodes_visited.length
        : nodeNames.size;

    return { userTurns, botTurns, toolCalls, visitedNodes };
}

function MetricCard({ label, value }: { label: string; value: string }) {
    return (
        <div className="rounded-xl border border-border bg-secondary/20 p-4 flex flex-col gap-1.5">
            <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">{label}</p>
            <p className="text-lg font-black text-foreground">{value}</p>
        </div>
    );
}

function CopyDebugIdButton({ label, value }: { label: string; value: string }) {
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
        try {
            await copyTextToClipboard(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            toast.error(`Failed to copy ${label}`);
        }
    };

    return (
        <div className="flex items-center gap-2 rounded-lg border border-border bg-secondary/40 px-2.5 py-1 text-[10px] font-bold">
            <span className="text-muted-foreground uppercase tracking-wider">{label}:</span>
            <span className="font-mono text-foreground">{value}</span>
            <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-4 w-4 shrink-0 hover:bg-muted text-muted-foreground hover:text-foreground"
                onClick={handleCopy}
                aria-label={`Copy ${label.toLowerCase()}`}
            >
                {copied ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
            </Button>
        </div>
    );
}

function buildWaveformPeaks(audioBuffer: AudioBuffer) {
    const channel = audioBuffer.getChannelData(0);
    const samplesPerBar = Math.max(1, Math.floor(channel.length / WAVEFORM_BAR_COUNT));

    return Array.from({ length: WAVEFORM_BAR_COUNT }, (_, index) => {
        const start = index * samplesPerBar;
        const end = Math.min(start + samplesPerBar, channel.length);
        let sum = 0;

        for (let i = start; i < end; i += 1) {
            sum += channel[i] * channel[i];
        }

        const rms = Math.sqrt(sum / Math.max(1, end - start));
        return Math.max(0.08, Math.min(1, rms * 5));
    });
}

async function loadWaveformPeaks(url: string, role: 'user' | 'assistant') {
    const response = await fetch(url);
    const audioData = await response.arrayBuffer();
    const AudioContextConstructor =
        window.AudioContext ||
        (window as typeof window & { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;

    if (!AudioContextConstructor) return null;

    const audioContext = new AudioContextConstructor();
    try {
        const decoded = await audioContext.decodeAudioData(audioData);
        return {
            peaks: buildWaveformPeaks(decoded),
            segments: extractSpeechSegments(decoded, role),
            duration: decoded.duration,
        };
    } finally {
        void audioContext.close();
    }
}

function getAudioDuration(audio: HTMLAudioElement | null) {
    return audio && Number.isFinite(audio.duration) ? audio.duration : 0;
}

function getAudioTimelineState(audios: HTMLAudioElement[]) {
    const duration = Math.max(0, ...audios.map((audio) => getAudioDuration(audio)));
    const currentTime = Math.max(0, ...audios.map((audio) => audio.currentTime));

    return { duration, currentTime };
}

function syncAudioCurrentTime(audio: HTMLAudioElement, startTime: number) {
    const duration = getAudioDuration(audio);
    audio.currentTime = Math.min(startTime, duration || startTime);
}

function formatPlayerTime(seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function WaveformLane({
    peaks,
    track,
    position,
    isActive,
    progress,
}: {
    peaks: number[] | null;
    track: 'user' | 'bot';
    position: 'top' | 'bottom';
    isActive: boolean;
    progress: number;
}) {
    return (
        <div
            className={cn(
                'absolute left-3 right-3 flex gap-0.5 transition-opacity duration-200',
                isActive ? 'opacity-100' : 'opacity-25',
                position === 'top' ? 'top-5 h-12 items-end' : 'bottom-5 h-12 items-start'
            )}
        >
            {peaks ? (
                peaks.map((peak, index) => {
                    const barPos = peaks.length > 1 ? index / (peaks.length - 1) : 0;
                    const isPlayed = barPos <= progress;
                    const colorClass =
                        track === 'user'
                            ? isPlayed
                                ? 'bg-blue-500'
                                : 'bg-blue-500/30'
                            : isPlayed
                                ? 'bg-orange-500'
                                : 'bg-orange-500/30';
                    return (
                        <span
                            key={`${track}-${index}`}
                            className={cn('min-h-1 flex-1 rounded-full transition-colors duration-100', colorClass)}
                            style={{ height: `${Math.round(peak * 100)}%` }}
                        />
                    );
                })
            ) : (
                <div className="my-auto h-px w-full bg-border" />
            )}
        </div>
    );
}

function SplitTracksSection({
    userRecordingUrl,
    botRecordingUrl,
    fullRecordingUrl,
    runId,
    workflowId,
    contactLabel,
    outcomeLabel,
    onTimeUpdate,
    seekRequest,
    onLoadingChange,
    onSegmentsReady,
}: {
    userRecordingUrl: string;
    botRecordingUrl: string;
    fullRecordingUrl?: string | null;
    runId?: number;
    workflowId?: number;
    contactLabel?: string;
    outcomeLabel?: string;
    onTimeUpdate?: (time: number) => void;
    seekRequest?: { time: number; seq: number } | null;
    onLoadingChange?: (loading: boolean) => void;
    onSegmentsReady?: (segments: SpeechSegment[], duration: number) => void;
}) {
    const userAudioRef = useRef<HTMLAudioElement | null>(null);
    const botAudioRef = useRef<HTMLAudioElement | null>(null);
    const timelineRef = useRef<HTMLDivElement | null>(null);
    const [signedUrls, setSignedUrls] = useState<{ user: string | null; bot: string | null }>({
        user: null,
        bot: null,
    });
    const [peaks, setPeaks] = useState<{ user: number[] | null; bot: number[] | null }>({
        user: null,
        bot: null,
    });
    const [isLoading, setIsLoading] = useState(true);
    const [tracksMetaReady, setTracksMetaReady] = useState({ user: false, bot: false });
    useEffect(() => {
        onLoadingChange?.(isLoading || !tracksMetaReady.user || !tracksMetaReady.bot);
    }, [isLoading, tracksMetaReady, onLoadingChange]);
    const [isPlaying, setIsPlaying] = useState(false);
    const [progress, setProgress] = useState(0);
    const [currentTimeSec, setCurrentTimeSec] = useState(0);
    const [totalDurationSec, setTotalDurationSec] = useState(0);
    const [playbackRate, setPlaybackRate] = useState(1);
    const [hoverState, setHoverState] = useState<{ pct: number; time: number } | null>(null);
    const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
    const [playbackMode, setPlaybackMode] = useState<SplitTrackPlaybackMode>('both');
    const [isDragging, setIsDragging] = useState(false);

    const canPlay =
        playbackMode === 'both'
            ? Boolean(signedUrls.user && signedUrls.bot)
            : playbackMode === 'user'
                ? Boolean(signedUrls.user)
                : Boolean(signedUrls.bot);

    const getPlaybackAudios = (mode: SplitTrackPlaybackMode) => {
        const audios: HTMLAudioElement[] = [];

        if (mode !== 'bot' && userAudioRef.current) {
            audios.push(userAudioRef.current);
        }

        if (mode !== 'user' && botAudioRef.current) {
            audios.push(botAudioRef.current);
        }

        return audios;
    };

    useEffect(() => {
        let isActive = true;
        const userAudio = userAudioRef.current;
        const botAudio = botAudioRef.current;

        userAudio?.pause();
        botAudio?.pause();
        setSignedUrls({ user: null, bot: null });
        setPeaks({ user: null, bot: null });
        setTracksMetaReady({ user: false, bot: false });
        setIsPlaying(false);
        setProgress(0);
        setPlaybackMode('both');
        setIsLoading(true);

        async function loadTracks() {
            try {
                const [userUrl, botUrl] = await Promise.all([
                    getSignedUrl(userRecordingUrl, true),
                    getSignedUrl(botRecordingUrl, true),
                ]);
                if (!isActive) return;

                setSignedUrls({ user: userUrl, bot: botUrl });
                // Enable streaming playback immediately once signed URLs arrive
                if (isActive) setIsLoading(false);
                if (!userUrl || !botUrl) return;

                const [userData, botData] = await Promise.all([
                    loadWaveformPeaks(userUrl, 'user'),
                    loadWaveformPeaks(botUrl, 'assistant'),
                ]);

                if (isActive) {
                    setPeaks({
                        user: userData?.peaks ?? null,
                        bot: botData?.peaks ?? null,
                    });
                    const combinedSegments = [
                        ...(userData?.segments ?? []),
                        ...(botData?.segments ?? []),
                    ].sort((a, b) => a.start - b.start);
                    const maxDuration = Math.max(
                        userData?.duration ?? 0,
                        botData?.duration ?? 0
                    );
                    onSegmentsReady?.(combinedSegments, maxDuration);
                }
            } catch (error) {
                console.error('Error loading split track waveforms:', error);
            } finally {
                if (isActive) {
                    setIsLoading(false);
                }
            }
        }

        void loadTracks();

        return () => {
            isActive = false;
            userAudio?.pause();
            botAudio?.pause();
        };
    }, [userRecordingUrl, botRecordingUrl]);

    useEffect(() => {
        if (!isPlaying) return;

        let frameId: number;
        const updateProgress = () => {
            const activeAudios: HTMLAudioElement[] = [];

            if (playbackMode !== 'bot' && userAudioRef.current) {
                activeAudios.push(userAudioRef.current);
            }

            if (playbackMode !== 'user' && botAudioRef.current) {
                activeAudios.push(botAudioRef.current);
            }

            const { duration, currentTime } = getAudioTimelineState(activeAudios);

            setProgress(duration > 0 ? Math.min(1, currentTime / duration) : 0);
            setCurrentTimeSec(currentTime);
            if (duration > 0) setTotalDurationSec(duration);
            onTimeUpdate?.(currentTime);
            frameId = window.requestAnimationFrame(updateProgress);
        };

        frameId = window.requestAnimationFrame(updateProgress);
        return () => window.cancelAnimationFrame(frameId);
    }, [isPlaying, playbackMode, onTimeUpdate]);

    useEffect(() => {
        if (!seekRequest || !canPlay || !tracksMetaReady.user || !tracksMetaReady.bot) return;
        const activeAudios = getPlaybackAudios(playbackMode);
        if (activeAudios.length === 0) return;

        let cancelled = false;
        const { duration } = getAudioTimelineState(activeAudios);
        const targetTime = Math.max(0, duration > 0 ? Math.min(duration, seekRequest.time) : seekRequest.time);

        const waitForSeekAndBuffer = (audio: HTMLAudioElement) =>
            new Promise<void>((resolve) => {
                const maxTime = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : targetTime;
                const clamped = Math.min(targetTime, maxTime);

                const onReady = () => {
                    audio.removeEventListener('seeked', onReady);
                    audio.removeEventListener('canplay', onReady);
                    resolve();
                };

                if (Math.abs(audio.currentTime - clamped) < 0.05 && audio.readyState >= 3) {
                    resolve();
                    return;
                }

                audio.addEventListener('seeked', onReady, { once: true });
                audio.addEventListener('canplay', onReady, { once: true });
                audio.currentTime = clamped;
                window.setTimeout(onReady, 800);
            });

        const runSeek = async () => {
            if (!isPlaying) {
                userAudioRef.current?.pause();
                botAudioRef.current?.pause();
            }
            await Promise.all(
                [userAudioRef.current, botAudioRef.current]
                    .filter((a): a is HTMLAudioElement => Boolean(a))
                    .map(waitForSeekAndBuffer)
            );
            if (cancelled) return;
            [userAudioRef.current, botAudioRef.current].forEach((audio) => {
                if (!audio) return;
                const maxTime = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : targetTime;
                const clamped = Math.min(targetTime, maxTime);
                if (Math.abs(audio.currentTime - clamped) > 0.1) {
                    audio.currentTime = clamped;
                }
            });
            setProgress(duration > 0 ? Math.min(1, targetTime / duration) : 0);
            setCurrentTimeSec(targetTime);
            if (duration > 0) setTotalDurationSec(duration);
            onTimeUpdate?.(targetTime);
            if (!isPlaying) {
                try {
                    await Promise.all(activeAudios.map((audio) => audio.play()));
                    if (!cancelled) setIsPlaying(true);
                } catch {
                    if (!cancelled) setIsPlaying(false);
                }
            }
        };

        void runSeek();
        return () => {
            cancelled = true;
        };
    }, [seekRequest, tracksMetaReady]);

    const pauseTracks = () => {
        userAudioRef.current?.pause();
        botAudioRef.current?.pause();
        setIsPlaying(false);
    };

    const handleTrackEnded = () => {
        const activeAudios = getPlaybackAudios(playbackMode);
        const activeTracksDone = activeAudios.length > 0 && activeAudios.every((audio) => audio.ended);

        if (activeTracksDone) {
            setIsPlaying(false);
            setProgress(1);
        }
    };

    const handlePlaybackModeChange = async (nextMode: SplitTrackPlaybackMode) => {
        if (nextMode === playbackMode) return;

        const { currentTime } = getAudioTimelineState(getPlaybackAudios(playbackMode));
        const nextAudios = getPlaybackAudios(nextMode);
        const { duration } = getAudioTimelineState(nextAudios);
        const startTime = duration > 0 && currentTime >= duration - 0.1 ? 0 : currentTime;

        userAudioRef.current?.pause();
        botAudioRef.current?.pause();
        nextAudios.forEach((audio) => syncAudioCurrentTime(audio, startTime));
        setPlaybackMode(nextMode);
        setProgress(duration > 0 ? Math.min(1, startTime / duration) : 0);

        if (!isPlaying) return;

        if (nextAudios.length === 0) {
            setIsPlaying(false);
            return;
        }

        try {
            await Promise.all(nextAudios.map((audio) => audio.play()));
            setIsPlaying(true);
        } catch (error) {
            pauseTracks();
            console.error('Error switching split track playback:', error);
        }
    };

    const handleTrackButtonClick = (track: 'user' | 'bot') => {
        const nextMode = playbackMode === track ? 'both' : track;
        void handlePlaybackModeChange(nextMode);
    };

    const togglePlayback = async () => {
        const playbackAudios = getPlaybackAudios(playbackMode);
        if (!canPlay || playbackAudios.length === 0) return;

        if (isPlaying) {
            pauseTracks();
            return;
        }

        const { duration, currentTime } = getAudioTimelineState(playbackAudios);
        const startTime = duration > 0 && currentTime >= duration - 0.1 ? 0 : currentTime;

        userAudioRef.current?.pause();
        botAudioRef.current?.pause();
        playbackAudios.forEach((audio) => {
            syncAudioCurrentTime(audio, startTime);
            audio.defaultPlaybackRate = playbackRate;
            audio.playbackRate = playbackRate;
        });

        try {
            await Promise.all(playbackAudios.map((audio) => audio.play()));
            setIsPlaying(true);
        } catch (error) {
            pauseTracks();
            console.error('Error playing split tracks:', error);
        }
    };

    useEffect(() => {
        [userAudioRef.current, botAudioRef.current].forEach((audio) => {
            if (!audio) return;
            audio.defaultPlaybackRate = playbackRate;
            audio.playbackRate = playbackRate;
        });
    }, [playbackRate, signedUrls, isPlaying]);

    const handleCycleSpeed = () => {
        const speeds = [1, 1.25, 1.5, 2, 0.75];
        const next = speeds[(speeds.indexOf(playbackRate) + 1) % speeds.length];
        setPlaybackRate(next);
        [userAudioRef.current, botAudioRef.current].forEach((audio) => {
            if (!audio) return;
            audio.defaultPlaybackRate = next;
            audio.playbackRate = next;
        });
    };

    const handleSkipBy = (deltaSec: number) => {
        if (!canPlay) return;
        const playbackAudios = getPlaybackAudios(playbackMode);
        const { duration, currentTime } = getAudioTimelineState(playbackAudios);
        if (duration <= 0) return;
        const nextTime = Math.max(0, Math.min(duration, currentTime + deltaSec));
        if (userAudioRef.current) userAudioRef.current.currentTime = nextTime;
        if (botAudioRef.current) botAudioRef.current.currentTime = nextTime;
        setProgress(nextTime / duration);
        setCurrentTimeSec(nextTime);
        onTimeUpdate?.(nextTime);
    };

    const handleSeek = (clientX: number) => {
        if (!timelineRef.current || !canPlay) return;

        const rect = timelineRef.current.getBoundingClientRect();
        const x = Math.max(0, Math.min(clientX - rect.left, rect.width));
        const percentage = x / rect.width;

        const playbackAudios = getPlaybackAudios(playbackMode);
        const { duration } = getAudioTimelineState(playbackAudios);

        if (duration > 0) {
            const newTime = percentage * duration;
            if (userAudioRef.current) userAudioRef.current.currentTime = newTime;
            if (botAudioRef.current) botAudioRef.current.currentTime = newTime;
            setProgress(percentage);
            setCurrentTimeSec(newTime);
            setTotalDurationSec(duration);
            onTimeUpdate?.(newTime);
        }
    };

    const handleMouseDown = (e: React.MouseEvent) => {
        setIsDragging(true);
        handleSeek(e.clientX);
    };

    useEffect(() => {
        if (!isDragging) return;

        const handleMouseMove = (e: MouseEvent) => {
            handleSeek(e.clientX);
        };

        const handleMouseUp = () => {
            setIsDragging(false);
        };

        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp);
        return () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
        };
    }, [isDragging, canPlay, playbackMode]);

    const progressPercent = Math.round(progress * 1000) / 10;
    const userTrackActive = playbackMode !== 'bot';
    const botTrackActive = playbackMode !== 'user';
    const playbackTargetLabel = playbackMode === 'both' ? 'split tracks' : `${playbackMode} track`;

    return (
        <div className="rounded-lg border border-border bg-card p-5 space-y-4">
            <audio
                ref={userAudioRef}
                src={signedUrls.user ?? undefined}
                preload="auto"
                className="hidden"
                onLoadedMetadata={(e) => {
                    setTracksMetaReady((prev) => ({ ...prev, user: true }));
                    const d = e.currentTarget.duration;
                    if (Number.isFinite(d) && d > 0) {
                        setTotalDurationSec((prev) => Math.max(prev, d));
                    }
                }}
                onEnded={handleTrackEnded}
            />
            <audio
                ref={botAudioRef}
                src={signedUrls.bot ?? undefined}
                preload="auto"
                className="hidden"
                onLoadedMetadata={(e) => {
                    setTracksMetaReady((prev) => ({ ...prev, bot: true }));
                    const d = e.currentTarget.duration;
                    if (Number.isFinite(d) && d > 0) {
                        setTotalDurationSec((prev) => Math.max(prev, d));
                    }
                }}
                onEnded={handleTrackEnded}
            />
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
                <div className="flex items-center gap-2.5">
                    <span className="text-sm font-medium text-foreground">Audio Recording</span>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground capitalize">
                        {playbackTargetLabel}
                    </span>
                </div>
                <div className="flex items-center gap-2.5">
                    <div className="flex items-center gap-0.5 border border-border bg-muted/40 rounded-lg p-0.5">
                        <button
                            type="button"
                            onClick={() => handleTrackButtonClick('user')}
                            className={cn(
                                'inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer',
                                userTrackActive ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                            )}
                        >
                            <span className={cn('h-1.5 w-1.5 rounded-full', userTrackActive ? 'bg-blue-500' : 'bg-muted-foreground/40')} />
                            Caller
                        </button>
                        <button
                            type="button"
                            onClick={() => handleTrackButtonClick('bot')}
                            className={cn(
                                'inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer',
                                botTrackActive ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                            )}
                        >
                            <span className={cn('h-1.5 w-1.5 rounded-full', botTrackActive ? 'bg-orange-500' : 'bg-muted-foreground/40')} />
                            Agent
                        </button>
                    </div>
                    <div className="relative">
                        <button
                            type="button"
                            onClick={() => setDownloadMenuOpen((prev) => !prev)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 border border-border bg-background hover:bg-muted text-xs font-medium text-foreground rounded-lg transition-colors cursor-pointer"
                        >
                            <Download className="w-3.5 h-3.5 text-muted-foreground" />
                            <span>Download</span>
                            <ChevronDown className={cn("w-3 h-3 text-muted-foreground transition-transform", downloadMenuOpen && "rotate-180")} />
                        </button>
                        {downloadMenuOpen && (
                            <>
                                <div
                                    className="fixed inset-0 z-20"
                                    onClick={() => setDownloadMenuOpen(false)}
                                />
                                <div className="absolute right-0 mt-1.5 w-48 rounded-lg border border-border bg-popover p-1 shadow-lg z-30">
                                    {fullRecordingUrl && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setDownloadMenuOpen(false);
                                                downloadFile(fullRecordingUrl);
                                            }}
                                            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs text-foreground hover:bg-muted transition-colors cursor-pointer text-left"
                                        >
                                            <Download className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                                            <span>Full Recording</span>
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setDownloadMenuOpen(false);
                                            downloadFile(userRecordingUrl);
                                        }}
                                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs text-foreground hover:bg-muted transition-colors cursor-pointer text-left"
                                    >
                                        <span className="h-2 w-2 rounded-full bg-blue-500 shrink-0" />
                                        <span>Caller Track</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setDownloadMenuOpen(false);
                                            downloadFile(botRecordingUrl);
                                        }}
                                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs text-foreground hover:bg-muted transition-colors cursor-pointer text-left"
                                    >
                                        <span className="h-2 w-2 rounded-full bg-orange-500 shrink-0" />
                                        <span>Agent Track</span>
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </div>

            {/* Dual-Track Interactive Waveform */}
            <div
                ref={timelineRef}
                className={cn(
                    "group relative h-28 w-full overflow-hidden rounded-xl border border-border/80 bg-muted/25 transition-colors select-none",
                    canPlay ? "cursor-pointer hover:border-orange-500/40" : "opacity-60 cursor-not-allowed"
                )}
                onMouseDown={canPlay ? handleMouseDown : undefined}
                onMouseMove={(e) => {
                    if (!timelineRef.current || !canPlay || totalDurationSec <= 0) return;
                    const rect = timelineRef.current.getBoundingClientRect();
                    const x = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
                    const pct = x / rect.width;
                    setHoverState({ pct: pct * 100, time: pct * totalDurationSec });
                }}
                onMouseLeave={() => setHoverState(null)}
            >
                <div className="pointer-events-none absolute left-3 top-2 z-10 text-[9px] font-semibold uppercase tracking-wider text-blue-500/80">
                    Caller
                </div>
                <div className="pointer-events-none absolute left-3 bottom-1.5 z-10 text-[9px] font-semibold uppercase tracking-wider text-orange-500/80">
                    Agent
                </div>
                <div className="absolute left-3 right-3 top-1/2 h-px bg-border/60" />
                <WaveformLane peaks={peaks.user} track="user" position="top" isActive={userTrackActive} progress={progress} />
                <WaveformLane peaks={peaks.bot} track="bot" position="bottom" isActive={botTrackActive} progress={progress} />

                {hoverState && canPlay && (
                    <div
                        className="pointer-events-none absolute inset-y-2 z-10 w-px bg-foreground/30"
                        style={{ left: `calc(12px + (100% - 24px) * ${hoverState.pct / 100})` }}
                    >
                        <span className="absolute -top-1 -translate-x-1/2 rounded bg-popover border border-border px-1.5 py-0.5 text-[10px] font-sans tabular-nums text-foreground shadow-xs">
                            {formatPlayerTime(hoverState.time)}
                        </span>
                    </div>
                )}

                {canPlay && (
                    <div className="pointer-events-none absolute inset-x-3 inset-y-2 z-10">
                        <div
                            className="absolute top-0 bottom-0 w-0.5 bg-orange-500 shadow-[0_0_8px_rgba(249,115,22,0.5)]"
                            style={{ left: `${progressPercent}%` }}
                        >
                            <span className="absolute -top-1 -left-[3.5px] h-2.5 w-2.5 rounded-full bg-orange-500 ring-2 ring-background" />
                        </div>
                    </div>
                )}

                {isLoading && (
                    <div className="absolute inset-0 z-20 flex items-center justify-center bg-background/80 backdrop-blur-[2px] text-xs text-muted-foreground font-medium gap-1.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-orange-500" /> Loading waveforms
                    </div>
                )}
            </div>

            {/* Bottom Transport Controls */}
            <div className="flex items-center justify-between gap-3 pt-0.5">
                <div className="min-w-[92px] text-xs font-sans tabular-nums text-muted-foreground">
                    <span className="text-foreground font-medium">{formatPlayerTime(currentTimeSec)}</span>
                    <span className="mx-1 text-border">/</span>
                    <span>{formatPlayerTime(totalDurationSec)}</span>
                </div>

                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => handleSkipBy(-10)}
                        disabled={!canPlay}
                        title="Back 10s"
                        className="h-8 w-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 transition-colors cursor-pointer"
                    >
                        <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <button
                        type="button"
                        onClick={togglePlayback}
                        disabled={!canPlay}
                        className={cn(
                            'h-10 w-10 flex items-center justify-center rounded-full transition-all cursor-pointer shrink-0',
                            canPlay
                                ? 'bg-orange-500 text-white hover:bg-orange-600 shadow-sm hover:scale-[1.03]'
                                : 'bg-muted text-muted-foreground cursor-not-allowed'
                        )}
                    >
                        {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
                    </button>
                    <button
                        type="button"
                        onClick={() => handleSkipBy(10)}
                        disabled={!canPlay}
                        title="Forward 10s"
                        className="h-8 w-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 transition-colors cursor-pointer"
                    >
                        <RotateCw className="h-3.5 w-3.5" />
                    </button>
                </div>

                <div className="min-w-[92px] flex justify-end">
                    <button
                        type="button"
                        onClick={handleCycleSpeed}
                        disabled={!canPlay}
                        title="Playback speed"
                        className="h-7 px-2.5 rounded-md border border-border bg-background hover:bg-muted text-[11px] font-mono font-medium text-foreground disabled:opacity-40 transition-colors cursor-pointer tabular-nums"
                    >
                        {playbackRate}x
                    </button>
                </div>
            </div>
        </div>
    );
}

function RunMetricsSection({
    costInfo,
    logs,
    gatheredContext,
    isAdmin = true,
}: {
    costInfo: WorkflowRunResponse['cost_info'];
    logs: WorkflowRunLogs | null;
    gatheredContext: Record<string, string | number | boolean | object> | null;
    isAdmin?: boolean;
}) {
    const metrics = getTranscriptMetrics(logs, gatheredContext);

    return (
        <div className={`grid grid-cols-2 ${isAdmin ? 'md:grid-cols-5' : 'md:grid-cols-4'} divide-y md:divide-y-0 md:divide-x divide-border rounded-lg border border-border bg-card text-left`}>
            <div className="p-4 space-y-1">
                <div className="text-xs font-medium text-muted-foreground">Duration</div>
                <div className="text-xl font-semibold tracking-tight tabular-nums text-foreground">{formatDuration(costInfo?.call_duration_seconds)}</div>
            </div>
            <div className="p-4 space-y-1">
                <div className="text-xs font-medium text-muted-foreground">Caller messages</div>
                <div className="text-xl font-semibold tracking-tight tabular-nums text-foreground">{metrics.userTurns}</div>
            </div>
            <div className="p-4 space-y-1">
                <div className="text-xs font-medium text-muted-foreground">Agent responses</div>
                <div className="text-xl font-semibold tracking-tight tabular-nums text-foreground">{metrics.botTurns}</div>
            </div>
            <div className="p-4 space-y-1">
                <div className="text-xs font-medium text-muted-foreground">Actions triggered</div>
                <div className="text-xl font-semibold tracking-tight tabular-nums text-foreground">{metrics.toolCalls}</div>
            </div>
            {isAdmin && (
                <div className="p-4 space-y-1 col-span-2 md:col-span-1">
                    <div className="text-xs font-medium text-muted-foreground">Visited nodes</div>
                    <div className="text-xl font-semibold tracking-tight tabular-nums text-foreground">{metrics.visitedNodes}</div>
                </div>
            )}
        </div>
    );
}

function BusinessJsonViewer({
    title,
    context,
    isAdmin = true,
}: {
    title: string;
    context: Record<string, string | number | boolean | object> | null;
    isAdmin?: boolean;
}) {
    const [viewMode, setViewMode] = useState<'cards' | 'json'>('cards');
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
        if (!context) return;
        try {
            await copyTextToClipboard(JSON.stringify(context, null, 2));
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            toast.error('Failed to copy context');
        }
    };

    if (!context || Object.keys(context).length === 0) {
        return (
            <div className="border border-border/70 bg-card/60 backdrop-blur-md rounded-xl p-5 shadow-xs space-y-2 text-left">
                <div className="flex items-center gap-2 border-b border-border/40 pb-2.5">
                    <Sparkles className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">{title}</h3>
                </div>
                <p className="text-xs text-muted-foreground font-medium pt-1">No data available for this section.</p>
            </div>
        );
    }

    const entries = Object.entries(context).filter(([key]) => {
        const cleanKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (cleanKey === 'extractedvariables' || cleanKey === 'extracteddata' || cleanKey === 'callphase') return false;
        if (!isAdmin) {
            if (cleanKey.includes('node') || cleanKey.includes('visited')) return false;
        }
        return true;
    });

    return (
        <div className="border border-border/70 bg-card/60 backdrop-blur-md rounded-xl p-5 shadow-xs space-y-3.5 text-left">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 pb-2.5">
                <div className="flex items-center gap-2">
                    <Sparkles className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">{title}</h3>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-secondary/80 text-muted-foreground border border-border/60">
                        {entries.length} {entries.length === 1 ? 'field' : 'fields'}
                    </span>
                </div>

                <div className="flex items-center gap-2">
                    {/* View Switcher: Cards vs Raw JSON */}
                    <div className="flex items-center gap-1 border border-border bg-secondary/40 rounded-lg p-0.5">
                        <button
                            type="button"
                            onClick={() => setViewMode('cards')}
                            className={cn(
                                'px-2 py-0.5 text-[10px] font-bold rounded-md transition-colors cursor-pointer',
                                viewMode === 'cards' ? 'bg-background text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
                            )}
                        >
                            Cards View
                        </button>
                        <button
                            type="button"
                            onClick={() => setViewMode('json')}
                            className={cn(
                                'px-2 py-0.5 text-[10px] font-bold rounded-md transition-colors cursor-pointer',
                                viewMode === 'json' ? 'bg-background text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
                            )}
                        >
                            Raw JSON
                        </button>
                    </div>

                    <Button variant="ghost" size="sm" onClick={handleCopy} className="h-7 gap-1 px-2 text-[10px] font-bold">
                        {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                        {copied ? 'Copied' : 'Copy'}
                    </Button>
                </div>
            </div>

            {viewMode === 'cards' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {entries.map(([key, val]) => (
                        <div key={key} className="p-3 rounded-lg border border-border/60 bg-background/60 space-y-1 hover:border-border transition-colors">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-foreground/70 dark:text-muted-foreground">
                                {key.replace(/_/g, ' ')}
                            </span>
                            <div className="text-xs font-semibold text-foreground break-words">
                                {typeof val === 'boolean' ? (
                                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${val ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/80 dark:text-emerald-300' : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/80 dark:text-rose-300'}`}>
                                        {String(val)}
                                    </span>
                                ) : typeof val === 'object' && val !== null ? (
                                    <pre className="text-[11px] font-mono text-muted-foreground bg-muted/40 p-2 rounded border border-border/40 overflow-x-auto max-h-32">
                                        {JSON.stringify(val, null, 2)}
                                    </pre>
                                ) : (
                                    <span>{String(val)}</span>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            ) : (
                <pre className="text-xs bg-slate-950 text-slate-100 border border-slate-800 p-3.5 rounded-lg overflow-auto max-h-72 font-mono leading-relaxed shadow-inner">
                    {JSON.stringify(context, null, 2)}
                </pre>
            )}
        </div>
    );
}


function resolveRunNumbers(run: WorkflowRunResponse | null) {
    if (!run) return { callerNumber: null, calledNumber: null };
    const isOutbound = run.call_type === 'outbound';
    const init = (run.initial_context || {}) as Record<string, any>;
    const gathered = (run.gathered_context || {}) as Record<string, any>;

    let caller: any =
        run.caller_number ||
        init.caller_number ||
        init.from_number ||
        init.from;

    if (!caller && !isOutbound) {
        caller =
            gathered.customer_phone_number ||
            gathered.caller_number ||
            init.phone_number ||
            run.phone_number;
    }
    if (!caller) {
        caller = run.phone_number || init.phone_number || null;
    }

    let called: any =
        run.called_number ||
        init.called_number ||
        init.to_number ||
        init.to;

    if (!called && isOutbound) {
        called =
            gathered.customer_phone_number ||
            gathered.called_number ||
            init.phone_number ||
            run.phone_number;
    }

    return {
        callerNumber: caller && typeof caller === 'string' && caller.trim() ? caller.trim() : null,
        calledNumber: called && typeof called === 'string' && called.trim() ? called.trim() : null,
    };
}

export interface RunDetailContentProps {
    workflowIdProp?: string | number;
    runIdProp?: string | number;
    embedded?: boolean;
    onBack?: () => void;
    headerSlot?: React.ReactNode;
}

export function RunDetailContent({
    workflowIdProp,
    runIdProp,
    embedded = false,
    onBack,
    headerSlot,
}: RunDetailContentProps = {}) {
    const routeParams = useParams();
    const params = useMemo(
        () => ({
            workflowId: workflowIdProp !== undefined ? String(workflowIdProp) : (routeParams?.workflowId as string | undefined),
            runId: runIdProp !== undefined ? String(runIdProp) : (routeParams?.runId as string | undefined),
        }),
        [workflowIdProp, runIdProp, routeParams?.workflowId, routeParams?.runId]
    );
    const router = useRouter();
    const cachedRunDetail = getSwrCache<Record<string, any>>(`run_detail_v1:${String(params.runId || '')}`);
    const [isLoading, setIsLoading] = useState(!cachedRunDetail);
    const auth = useAuth();
    const { orgContext } = useOrgConfig();
    const organizationTimezone = useOrganizationTimezone();
    const [workflowRun, setWorkflowRun] = useState<WorkflowRunResponse | null>(() => {
        if (!cachedRunDetail) return null;
        return {
            mode: cachedRunDetail.mode ?? '',
            call_type: cachedRunDetail.call_type ?? null,
            phone_number: cachedRunDetail.phone_number ?? null,
            called_number: cachedRunDetail.called_number ?? null,
            caller_number: cachedRunDetail.caller_number ?? null,
            created_at: cachedRunDetail.created_at ?? null,
            is_completed: cachedRunDetail.is_completed ?? false,
            transcript_url: cachedRunDetail.transcript_url ?? null,
            recording_url: cachedRunDetail.recording_url ?? null,
            user_recording_url: cachedRunDetail.user_recording_url ?? null,
            bot_recording_url: cachedRunDetail.bot_recording_url ?? null,
            cost_info: cachedRunDetail.cost_info ?? null,
            initial_context: cachedRunDetail.initial_context ?? null,
            gathered_context: cachedRunDetail.gathered_context ?? null,
            logs: cachedRunDetail.logs ?? null,
            annotations: cachedRunDetail.annotations ?? null,
            extracted_data: cachedRunDetail.extracted_data ?? null,
            usage_info: cachedRunDetail.usage_info ?? null,
        };
    });
    const workflowIdNum = Number(params.workflowId);
    const cachedWorkflowMeta = Number.isFinite(workflowIdNum)
        ? getSwrCache<{ name?: string | null; post_call_schema?: Array<{ name: string; type?: string; description?: string }> | null }>(
            `workflow_meta_v1:${workflowIdNum}`
        )
        : null;
    const cachedCostMap = getSwrCache<Record<string, number>>('runs_cost_v1');
    const cachedRunCost = cachedCostMap?.[String(params.runId)] ?? null;
    const [runCostPaise, setRunCostPaise] = useState<number | null>(cachedRunCost);
    const [costReady, setCostReady] = useState<boolean>(cachedRunCost !== null);
    const [workflowName, setWorkflowName] = useState<string | null>(cachedWorkflowMeta?.name ?? null);
    const [mobilePane, setMobilePane] = useState<'overview' | 'transcript'>('overview');
    useDocumentTitle(
        buildRunTitle({
            runId: params.runId,
            workflowName,
            phoneNumber:
                workflowRun?.call_type === 'inbound'
                    ? (workflowRun?.caller_number || workflowRun?.phone_number || workflowRun?.called_number)
                    : (workflowRun?.called_number || workflowRun?.phone_number || workflowRun?.caller_number),
            isLive: workflowRun ? !workflowRun.is_completed : false,
        })
    );
    const [postCallSchema, setPostCallSchema] = useState<Array<{ name: string; type?: string; description?: string }> | null>(
        cachedWorkflowMeta?.post_call_schema ?? null
    );
    const customizeButtonRef = useRef<HTMLButtonElement>(null);

    const { isTalkarCustomer, isAdminBypass } = useTalkarCustomer();
    const isAdmin = isAdminBypass || (typeof window !== 'undefined' && document.cookie.includes('talkar_admin_bypass=true')) || (!isTalkarCustomer && !(typeof window !== 'undefined' && document.cookie.includes('talkar_customer=true')));

    useEffect(() => {
        const orgId = orgContext?.organization_id;
        const rid = Number(params.runId);
        if (!orgId || !Number.isFinite(rid) || rid <= 0) {
            setCostReady(true);
            return;
        }
        let cancelled = false;
        fetchUsageByRuns(orgId, [rid])
            .then((res) => {
                if (!cancelled && res?.per_run_paise) {
                    const nextCost = res.per_run_paise[String(rid)] ?? null;
                    setRunCostPaise(nextCost);
                    if (nextCost !== null) {
                        const prevMap = getSwrCache<Record<string, number>>('runs_cost_v1') ?? {};
                        setSwrCache('runs_cost_v1', { ...prevMap, [String(rid)]: nextCost });
                    }
                }
            })
            .finally(() => {
                if (!cancelled) setCostReady(true);
            });
        return () => {
            cancelled = true;
        };
    }, [orgContext?.organization_id, params.runId]);

    // Redirect if not authenticated
    useEffect(() => {
        if (!auth.loading && !auth.isAuthenticated) {
            auth.redirectToLogin();
        }
    }, [auth]);

    const { openPreview, dialog } = MediaPreviewDialog();

    useEffect(() => {
        const fetchWorkflowRun = async () => {
            if (!auth.isAuthenticated || auth.loading) return;

            const workflowId = Number(params.workflowId);
            const runId = Number(params.runId);
            const hasCached = Boolean(getSwrCache(`run_detail_v1:${runId}`));
            if (!hasCached) {
                setIsLoading(true);
                setWorkflowName(null);
            }

            try {
                // Fetch workflow metadata independently so it never blocks run detail rendering
                const workflowPromise = getWorkflowApiV1WorkflowFetchWorkflowIdGet({
                    path: { workflow_id: workflowId },
                })
                    .then((workflowResponse) => {
                        const wfName = workflowResponse.data?.name ?? null;
                        const schema = Array.isArray(workflowResponse.data?.post_call_schema)
                            ? (workflowResponse.data.post_call_schema as Array<{ name: string; type?: string; description?: string }>)
                            : null;
                        setWorkflowName(wfName);
                        if (schema) setPostCallSchema(schema);
                        setSwrCache(`workflow_meta_v1:${workflowId}`, {
                            name: wfName,
                            post_call_schema: schema,
                        });
                        return wfName;
                    })
                    .catch(() => workflowName);

                const runResponse = await getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet({
                    path: {
                        workflow_id: workflowId,
                        run_id: runId,
                    },
                });

                const runData: WorkflowRunResponse = {
                    mode: runResponse.data?.mode ?? '',
                    call_type: runResponse.data?.call_type ?? null,
                    phone_number: (runResponse.data as any)?.phone_number ?? null,
                    called_number: (runResponse.data as any)?.called_number ?? null,
                    caller_number: (runResponse.data as any)?.caller_number ?? null,
                    created_at: runResponse.data?.created_at ?? null,
                    is_completed: runResponse.data?.is_completed ?? false,
                    transcript_url: runResponse.data?.transcript_url ?? null,
                    recording_url: runResponse.data?.recording_url ?? null,
                    user_recording_url: runResponse.data?.user_recording_url ?? null,
                    bot_recording_url: runResponse.data?.bot_recording_url ?? null,
                    cost_info: runResponse.data?.cost_info ?? null,
                    initial_context: runResponse.data?.initial_context as Record<string, string> | null ?? null,
                    gathered_context: runResponse.data?.gathered_context as Record<string, string> | null ?? null,
                    logs: runResponse.data?.logs as WorkflowRunLogs | null ?? null,
                    annotations: runResponse.data?.annotations as Record<string, unknown> | null ?? null,
                    extracted_data: runResponse.data?.extracted_data as Record<string, unknown> | null ?? null,
                };
                if (runResponse.data) {
                    setSwrCache(`run_detail_v1:${runId}`, runResponse.data as Record<string, unknown>);
                }
                setWorkflowRun(runData);
                posthog.capture(PostHogEvent.WORKFLOW_RUN_DETAILS_VIEWED, {
                    workflow_id: workflowId,
                    workflow_name: workflowName ?? null,
                    run_id: runId,
                    is_completed: runData.is_completed,
                    has_recording: !!runData.recording_url,
                    has_split_recordings: !!runData.user_recording_url && !!runData.bot_recording_url,
                    has_transcript: !!runData.transcript_url,
                });
                void workflowPromise;
            } finally {
                setIsLoading(false);
            }
        };
        fetchWorkflowRun();
    }, [params.workflowId, params.runId, auth]);

    // Auto-poll every 3s while post-call AI outcome & summary is still running
    const hasPostCallSummary = Boolean(
        workflowRun?.gathered_context?.call_summary ||
        workflowRun?.gathered_context?.summary ||
        workflowRun?.gathered_context?.outcome_summary ||
        workflowRun?.gathered_context?.outcome_reason
    );
    const shouldPollPostCall = isPostCallAnalyzing(
        workflowRun,
        hasPostCallSummary ? "ready" : null
    );

    useEffect(() => {
        if (!shouldPollPostCall || !auth.isAuthenticated || auth.loading) return;
        const workflowId = Number(params.workflowId);
        const runId = Number(params.runId);
        let cancelled = false;
        const interval = setInterval(() => {
            getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet({
                path: { workflow_id: workflowId, run_id: runId },
            })
                .then((res) => {
                    if (!cancelled && res.data) {
                        setSwrCache(`run_detail_v1:${runId}`, res.data as Record<string, unknown>);
                        setWorkflowRun((prev) => ({
                            ...(prev ?? {}),
                            mode: res.data?.mode ?? prev?.mode ?? '',
                            call_type: res.data?.call_type ?? prev?.call_type ?? null,
                            phone_number: (res.data as any)?.phone_number ?? prev?.phone_number ?? null,
                            called_number: (res.data as any)?.called_number ?? prev?.called_number ?? null,
                            caller_number: (res.data as any)?.caller_number ?? prev?.caller_number ?? null,
                            created_at: res.data?.created_at ?? prev?.created_at ?? null,
                            is_completed: res.data?.is_completed ?? prev?.is_completed ?? false,
                            transcript_url: res.data?.transcript_url ?? prev?.transcript_url ?? null,
                            recording_url: res.data?.recording_url ?? prev?.recording_url ?? null,
                            user_recording_url: res.data?.user_recording_url ?? prev?.user_recording_url ?? null,
                            bot_recording_url: res.data?.bot_recording_url ?? prev?.bot_recording_url ?? null,
                            cost_info: res.data?.cost_info ?? prev?.cost_info ?? null,
                            initial_context: (res.data?.initial_context as Record<string, string> | null) ?? prev?.initial_context ?? null,
                            gathered_context: (res.data?.gathered_context as Record<string, string> | null) ?? prev?.gathered_context ?? null,
                            logs: (res.data?.logs as WorkflowRunLogs | null) ?? prev?.logs ?? null,
                            annotations: (res.data?.annotations as Record<string, unknown> | null) ?? prev?.annotations ?? null,
                            extracted_data: (res.data?.extracted_data as Record<string, unknown> | null) ?? prev?.extracted_data ?? null,
                        }));
                    }
                })
                .catch(() => { });
        }, 3000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [shouldPollPostCall, params.workflowId, params.runId, auth.isAuthenticated, auth.loading]);

    let returnValue = null;
    const isTextChatRun = workflowRun?.mode === WORKFLOW_RUN_MODES.TEXTCHAT;
    const detailRetryAbortRef = useRef(false);
    useEffect(() => {
        detailRetryAbortRef.current = false;
        return () => {
            detailRetryAbortRef.current = true;
        };
    }, [params.runId]);

    const { liveEvents, isCallEnding } = useLiveCallStream({
        workflowId: params.workflowId,
        runId: params.runId,
        enabled: Boolean(
            auth.isAuthenticated &&
            !auth.loading &&
            workflowRun &&
            !workflowRun.is_completed &&
            !isTextChatRun
        ),
        onCallEnded: () => {
            const workflowIdNum = Number(params.workflowId);
            const runIdNum = Number(params.runId);
            if (!Number.isFinite(workflowIdNum) || !Number.isFinite(runIdNum)) return;
            void (async () => {
                for (const delay of [0, 500, 1000, 1500, 2000, 2500, 3000, 4500]) {
                    if (detailRetryAbortRef.current) return;
                    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
                    if (detailRetryAbortRef.current) return;
                    try {
                        const res = await getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet({
                            path: { workflow_id: workflowIdNum, run_id: runIdNum },
                        });
                        if (!detailRetryAbortRef.current && res.data) {
                            setSwrCache(`run_detail_v1:${runIdNum}`, res.data as Record<string, unknown>);
                            setWorkflowRun((prev) => ({
                                ...(prev ?? {}),
                                ...(res.data as any),
                            }));
                            const hasLogs = Boolean((res.data.logs as any)?.realtime_feedback_events?.length);
                            if (res.data.is_completed && hasLogs) return;
                        }
                    } catch {
                        // ignore transient retry errors
                    }
                }
            })();
        },
    });
    const activeLogsForTranscript = useMemo<WorkflowRunLogs | null>(() => {
        const hasPersistedLogs = Boolean(workflowRun?.logs?.realtime_feedback_events?.length);
        if (
            workflowRun &&
            (!workflowRun.is_completed || !hasPersistedLogs) &&
            !isTextChatRun &&
            liveEvents.length > 0
        ) {
            return { realtime_feedback_events: liveEvents };
        }
        return workflowRun?.logs ?? null;
    }, [workflowRun, isTextChatRun, liveEvents]);
    const liveAudio = useLiveCallAudio({
        workflowId: params.workflowId,
        runId: params.runId,
        enabled: Boolean(
            auth.isAuthenticated &&
            !auth.loading &&
            workflowRun &&
            !workflowRun.is_completed &&
            !isTextChatRun
        ),
    });
    const showRunDetailsView = Boolean(workflowRun);
    const userSplitRecordingUrl = workflowRun?.user_recording_url ?? null;
    const botSplitRecordingUrl = workflowRun?.bot_recording_url ?? null;
    const hasSplitTracks = Boolean(userSplitRecordingUrl && botSplitRecordingUrl);
    const [audioCurrentTime, setAudioCurrentTime] = useState(0);
    const [seekRequest, setSeekRequest] = useState<{ time: number; seq: number } | null>(() => {
        const rid = Number(params.runId);
        if (!Number.isFinite(rid) || rid <= 0) return null;
        const handoff = consumeAudioHandoff(rid);
        if (handoff && handoff.isPlaying) {
            return { time: handoff.currentTime, seq: 1 };
        }
        return null;
    });
    const [isAudioLoading, setIsAudioLoading] = useState(false);
    const [audioSegments, setAudioSegments] = useState<SpeechSegment[]>([]);
    const [audioDuration, setAudioDuration] = useState(0);
    const [flowNodes, setFlowNodes] = useState<FlowNode[]>([]);
    const [flowEdges, setFlowEdges] = useState<FlowEdge[]>([]);
    const [activeFlowNode, setActiveFlowNode] = useState<{ id?: string; name?: string } | null>(null);
    const [adminTranscriptView, setAdminTranscriptView] = useState<'customer' | 'default'>('customer');

    useEffect(() => {
        if (!auth.isAuthenticated || !params.workflowId) return;
        let cancelled = false;
        client
            .get<{ nodes?: FlowNode[]; edges?: FlowEdge[] }>({
                url: `/api/v1/workflow/${params.workflowId}/customer-overview`,
            })
            .then((res) => {
                if (!cancelled && res.data) {
                    const payload = res.data as { nodes?: FlowNode[]; edges?: FlowEdge[] };
                    setFlowNodes(payload.nodes ?? []);
                    setFlowEdges(payload.edges ?? []);
                }
            })
            .catch(() => { });
        return () => {
            cancelled = true;
        };
    }, [auth.isAuthenticated, params.workflowId]);

    const { visitedNodeIds, visitedNodeNames, nodeStartTimes } = useMemo(() => {
        const ids = new Set<string>();
        const names = new Set<string>();
        const startTimes = new Map<string, number>();
        const events = workflowRun?.logs?.realtime_feedback_events ?? [];
        const items = conversationItemsFromRealtimeFeedbackEvents(events);
        const msgList: Array<Extract<(typeof items)[number], { kind: "message" }>> = [];
        const msgNodeMap = new Map<string, { id?: string; name?: string }>();
        let currentNode: { id?: string; name?: string } | null = null;

        for (const item of items) {
            if (item.kind === "node-transition") {
                currentNode = { id: item.nodeId, name: item.nodeName };
                if (item.nodeId) ids.add(item.nodeId);
                if (item.nodeName) names.add(item.nodeName.toLowerCase());
                continue;
            }
            if (
                item.kind === "message" &&
                Boolean(item.text?.trim()) &&
                (item.role !== "user" || item.final !== false)
            ) {
                msgList.push(item);
                if (currentNode) msgNodeMap.set(item.id, currentNode);
            }
        }

        if (msgList.length > 0 && (audioSegments.length > 0 || msgList.some((m) => m.audioStartMs != null))) {
            const firstEventTs = events[0]?.timestamp;
            const ranges = resolveMessageAudioRanges(msgList, audioSegments, audioDuration, firstEventTs);
            for (const m of msgList) {
                const node = msgNodeMap.get(m.id);
                const range = ranges.get(m.id);
                if (!node || !range) continue;
                if (node.id && !startTimes.has(node.id)) {
                    startTimes.set(node.id, range.start);
                }
                if (node.name && !startTimes.has(node.name.toLowerCase())) {
                    startTimes.set(node.name.toLowerCase(), range.start);
                }
            }
        }
        return { visitedNodeIds: ids, visitedNodeNames: names, nodeStartTimes: startTimes };
    }, [workflowRun?.logs, audioSegments, audioDuration]);
    const workflowId = String(params.workflowId);
    const runId = String(params.runId);

    if (isLoading || (Boolean(orgContext?.organization_id) && !costReady)) {
        const INTERNAL_CONTEXT_KEY_RE = /^(uuid|call_uuid|request_uuid|plivo|provider|runtime_configuration|trigger_mode|telephony_|agent_identifier|workflow_uuid|call_sid|stream_sid|account_sid|workflow_run_id|workflow_id|organization_id|trace_url|token|auth|api_key|caller_number|called_number|is_outbound|campaign_id)/i;
        const initialContextEntries: Array<[string, unknown]> = [];
        if (workflowRun?.initial_context && typeof workflowRun.initial_context === "object") {
            for (const [k, v] of Object.entries(workflowRun.initial_context)) {
                if (v === null || v === undefined || v === "") continue;
                if (!isAdmin && INTERNAL_CONTEXT_KEY_RE.test(k)) continue;
                initialContextEntries.push([k, v]);
            }
        }

        returnValue = (
            <div className="flex h-full w-full min-h-0 min-w-0 overflow-hidden bg-background">
                {/* Left Column Skeleton (matches fixed top bar + scrollable max-w-4xl cards) */}
                <div className="min-w-0 flex-1 flex flex-col h-full min-h-0 overflow-hidden">
                    {/* Fixed Top Navigation & Actions Bar Skeleton */}
                    <div className="shrink-0 border-b border-border bg-background">
                        <div className="mx-auto w-full max-w-4xl px-6 py-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                            <div className="space-y-2 min-w-0">
                                <div className="flex items-center gap-2">
                                    <Skeleton className="h-7 w-24 rounded-lg" />
                                    <Skeleton className="h-5 w-16 rounded-md" />
                                    <Skeleton className="h-4 w-24 rounded-full" />
                                    <Skeleton className="h-4 w-12 rounded-full" />
                                </div>
                                <Skeleton className="h-6 w-48" />
                            </div>
                            <Skeleton className="h-8 w-24 rounded-lg shrink-0" />
                        </div>
                    </div>

                    {/* Scrollable Body Skeleton */}
                    <div className="flex-1 overflow-hidden">
                        <div className="mx-auto w-full max-w-4xl px-6 py-6 space-y-5">
                            {/* From / To + 5-Metric Grid Card */}
                            <div className="rounded-xl border border-border bg-card overflow-hidden">
                                <div className="grid grid-cols-2 divide-x divide-border border-b border-border">
                                    <div className="p-4 space-y-2">
                                        <Skeleton className="h-3 w-10" />
                                        <Skeleton className="h-5 w-36" />
                                    </div>
                                    <div className="p-4 space-y-2">
                                        <Skeleton className="h-3 w-8" />
                                        <Skeleton className="h-5 w-36" />
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-border">
                                    {[1, 2, 3, 4, 5].map((i) => (
                                        <div key={i} className="p-3.5 space-y-1.5">
                                            <Skeleton className="h-2.5 w-16" />
                                            <Skeleton className="h-4 w-20" />
                                        </div>
                                    ))}
                                </div>
                            </div>

                            {/* Call Outcome | Termination 2-Column Card */}
                            <div className="rounded-xl border border-border bg-card grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-border">
                                <div className="p-4 space-y-2.5">
                                    <Skeleton className="h-3 w-20" />
                                    <div className="flex items-center gap-2">
                                        <Skeleton className="h-6 w-28 rounded-full" />
                                        <Skeleton className="h-6 w-24 rounded-full" />
                                    </div>
                                </div>
                                <div className="p-4 space-y-2.5">
                                    <Skeleton className="h-3 w-20" />
                                    <Skeleton className="h-6 w-28 rounded-full" />
                                </div>
                            </div>

                            {/* Summary Skeleton */}
                            <div className="space-y-2 px-1">
                                <Skeleton className="h-3 w-16" />
                                <Skeleton className="h-3.5 w-full" />
                                <Skeleton className="h-3.5 w-4/5" />
                            </div>

                            {/* Audio Recording Card Skeleton */}
                            <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <Skeleton className="h-4 w-28" />
                                        <Skeleton className="h-5 w-20 rounded-md" />
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <Skeleton className="h-7 w-28 rounded-md" />
                                        <Skeleton className="h-7 w-20 rounded-md" />
                                    </div>
                                </div>
                                <Skeleton className="h-20 w-full rounded-xl" />
                                <div className="flex items-center justify-between">
                                    <Skeleton className="h-3.5 w-20" />
                                    <div className="flex items-center gap-2">
                                        <Skeleton className="h-7 w-7 rounded-full" />
                                        <Skeleton className="h-9 w-9 rounded-full" />
                                        <Skeleton className="h-7 w-7 rounded-full" />
                                    </div>
                                    <Skeleton className="h-7 w-10 rounded-md" />
                                </div>
                            </div>

                            {/* Call Cost Card Skeleton */}
                            <div className="rounded-xl border border-border bg-card p-4 space-y-2.5">
                                <div className="flex items-center justify-between">
                                    <Skeleton className="h-3.5 w-20" />
                                    <Skeleton className="h-5 w-24 rounded-full" />
                                </div>
                                <div className="grid grid-cols-3 gap-4 pt-1">
                                    <Skeleton className="h-8 w-full rounded-md" />
                                    <Skeleton className="h-8 w-full rounded-md" />
                                    <Skeleton className="h-8 w-full rounded-md" />
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Right Call Transcript Rail Skeleton */}
                <div className="hidden lg:flex lg:w-[380px] xl:w-[420px] shrink-0 border-l border-border flex-col bg-background">
                    <div className="p-4 border-b border-border space-y-3">
                        <div className="flex items-center justify-between">
                            <Skeleton className="h-4 w-28" />
                            <div className="flex items-center gap-1.5">
                                <Skeleton className="h-7 w-7 rounded-md" />
                                <Skeleton className="h-7 w-7 rounded-md" />
                            </div>
                        </div>
                        <Skeleton className="h-8 w-full rounded-lg" />
                    </div>
                    <div className="flex-1 p-4 space-y-4 overflow-hidden">
                        <div className="space-y-1.5 max-w-[85%]">
                            <Skeleton className="h-3 w-12" />
                            <Skeleton className="h-16 w-64 rounded-xl" />
                        </div>
                        <div className="space-y-1.5 max-w-[85%] ml-auto flex flex-col items-end">
                            <Skeleton className="h-3 w-12" />
                            <Skeleton className="h-10 w-40 rounded-xl" />
                        </div>
                        <div className="space-y-1.5 max-w-[85%]">
                            <Skeleton className="h-3 w-12" />
                            <Skeleton className="h-14 w-60 rounded-xl" />
                        </div>
                        <div className="space-y-1.5 max-w-[85%] ml-auto flex flex-col items-end">
                            <Skeleton className="h-3 w-12" />
                            <Skeleton className="h-12 w-48 rounded-xl" />
                        </div>
                    </div>
                </div>
            </div>
        );
    }
    else if (showRunDetailsView) {
        const { callerNumber, calledNumber } = resolveRunNumbers(workflowRun);

        const isPostCallConfigured = Boolean(
            postCallSchema && Array.isArray(postCallSchema) && postCallSchema.length > 0
        );

        // 1. Post-Call Intelligence Data (True PCI from schema / post_call_data)
        const postCallData = (() => {
            if (!isPostCallConfigured && !workflowRun?.post_call_data) {
                return null;
            }
            if (workflowRun?.post_call_data && Object.keys(workflowRun.post_call_data).length > 0) {
                return workflowRun.post_call_data;
            }
            if (isPostCallConfigured && workflowRun?.extracted_data) {
                const schemaNames = new Set(
                    postCallSchema!.map((s) => s.name.toLowerCase().replace(/[^a-z0-9]/g, ''))
                );
                const result: Record<string, unknown> = {};
                for (const [key, val] of Object.entries(workflowRun.extracted_data)) {
                    const clean = key.toLowerCase().replace(/[^a-z0-9]/g, '');
                    if (schemaNames.has(clean)) {
                        result[key] = val;
                    }
                }
                return Object.keys(result).length > 0 ? result : null;
            }
            return null;
        })();
        const hasPostCallIntelligence = Boolean(postCallData && Object.keys(postCallData).length > 0);

        // 2. In-Call Extracted Variables (Live Node Variables from gathered_context)
        const inCallVariables = (() => {
            const vars: Record<string, unknown> = {};
            const gathered = workflowRun?.gathered_context;

            if (gathered && typeof gathered === 'object') {
                const nested = (gathered.extracted_variables || gathered['extracted variables']) as Record<string, unknown> | undefined;
                if (nested && typeof nested === 'object') {
                    Object.assign(vars, nested);
                }
                for (const [key, val] of Object.entries(gathered)) {
                    const clean = key.toLowerCase().replace(/[^a-z0-9]/g, '');
                    if (
                        clean.includes('nodesvisited') ||
                        clean.includes('calldisposition') ||
                        clean.includes('mappedcalldisposition') ||
                        clean.includes('calltags') ||
                        clean.includes('traceurl') ||
                        clean === 'extractedvariables' ||
                        clean === 'extracteddata' ||
                        clean === 'callphase' ||
                        clean === 'provider' ||
                        clean === 'callid' ||
                        clean === 'isretrycall' ||
                        clean === 'retryreason'
                    ) {
                        continue;
                    }
                    if (postCallData) {
                        const isPciKey = Object.keys(postCallData).some(
                            (pk) => pk.toLowerCase().replace(/[^a-z0-9]/g, '') === clean
                        );
                        if (isPciKey) continue;
                    }
                    if (val && typeof val === 'object' && !Array.isArray(val)) {
                        continue;
                    }
                    vars[key] = val;
                }
            }

            // Fallback for calls where gathered_context is not structured as nested map
            if (Object.keys(vars).length === 0 && workflowRun?.extracted_data && !hasPostCallIntelligence) {
                for (const [key, val] of Object.entries(workflowRun.extracted_data)) {
                    const clean = key.toLowerCase().replace(/[^a-z0-9]/g, '');
                    if (
                        clean.includes('node') ||
                        clean.includes('visited') ||
                        clean === 'extractedvariables' ||
                        clean === 'extracteddata' ||
                        clean === 'callphase' ||
                        clean === 'provider' ||
                        clean === 'callid'
                    ) {
                        continue;
                    }
                    vars[key] = val;
                }
            }

            return Object.keys(vars).length > 0 ? vars : null;
        })();
        const hasExtractionVariables = Boolean(inCallVariables && Object.keys(inCallVariables).length > 0);

        // 3. Executive Summary (strictly explicit summary keys, not random *_notes fields)
        const summarySource = (hasPostCallIntelligence ? postCallData : null) || inCallVariables || workflowRun?.extracted_data;
        const summaryKey = summarySource
            ? Object.keys(summarySource).find((k) => {
                const clean = k.toLowerCase().replace(/[\s_-]/g, "");
                return clean === "callsummary" || clean === "summary" || clean === "conversationsummary";
            })
            : undefined;
        const summaryText =
            summaryKey && typeof summarySource?.[summaryKey] === 'string'
                ? String(summarySource[summaryKey])
                : null;

        const analyzingPostCall = isPostCallAnalyzing(
            workflowRun,
            summaryText || (typeof workflowRun?.gathered_context?.outcome_reason === 'string' ? workflowRun.gathered_context.outcome_reason : null)
        );

        const callDisp = resolveCanonicalOutcome(workflowRun?.gathered_context) || undefined;
        const terminationReason =
            workflowRun?.gathered_context?.termination_reason as string | undefined;
        const outcomeReason =
            workflowRun?.gathered_context?.outcome_reason as string | undefined;
        const goalAchieved =
            typeof workflowRun?.gathered_context?.goal_achieved === "boolean"
                ? (workflowRun.gathered_context.goal_achieved as boolean)
                : undefined;
        const metrics = getTranscriptMetrics(workflowRun?.logs ?? null, workflowRun?.gathered_context ?? null);

        const formatDetailLabel = (raw: string) =>
            raw
                .replace(/[_-]+/g, " ")
                .replace(/([a-z])([A-Z])/g, "$1 $2")
                .replace(/\b\w/g, (c) => c.toUpperCase());

        const collectEntries = (
            obj: Record<string, unknown> | null | undefined,
            seen: Set<string>
        ): Array<[string, unknown]> => {
            const entries: Array<[string, unknown]> = [];
            if (!obj) return entries;
            for (const [k, v] of Object.entries(obj)) {
                if (v === null || v === undefined || v === "") continue;
                const clean = k.toLowerCase().replace(/[\s_-]/g, "");
                if (summaryText && (clean === "callsummary" || clean === "summary" || clean === "conversationsummary")) continue;
                if (seen.has(clean)) continue;
                seen.add(clean);
                entries.push([k, v]);
            }
            return entries;
        };
        const seenKeys = new Set<string>();
        const postCallEntries = hasPostCallIntelligence ? collectEntries(postCallData, seenKeys) : [];
        const inCallEntries = hasExtractionVariables ? collectEntries(inCallVariables, seenKeys) : [];
        const totalCapturedCount = postCallEntries.length + inCallEntries.length;

        const INTERNAL_CONTEXT_KEY_RE = /^(uuid|call_uuid|request_uuid|plivo|provider|runtime_configuration|trigger_mode|telephony_|agent_identifier|workflow_uuid|call_sid|stream_sid|account_sid|workflow_run_id|workflow_id|organization_id|trace_url|token|auth|api_key|caller_number|called_number|is_outbound|campaign_id)/i;
        const initialContextEntries: Array<[string, unknown]> = [];
        if (workflowRun?.initial_context && typeof workflowRun.initial_context === "object") {
            for (const [k, v] of Object.entries(workflowRun.initial_context)) {
                if (v === null || v === undefined || v === "") continue;
                if (!isAdmin && INTERNAL_CONTEXT_KEY_RE.test(k)) continue;
                initialContextEntries.push([k, v]);
            }
        }

        returnValue = (
            <div className={`flex flex-col lg:flex-row ${RUN_SHELL_HEIGHT_CLASS} min-h-0 w-full overflow-hidden bg-background`}>
                {/* Mobile / Tablet Pane Switcher (< lg) */}
                <div className="lg:hidden shrink-0 border-b border-border bg-background/95 backdrop-blur-xs px-4 py-2 flex items-center justify-between gap-3">
                    <div className="inline-flex w-full rounded-xl bg-muted/60 p-1">
                        <button
                            type="button"
                            onClick={() => setMobilePane('overview')}
                            className={cn(
                                "flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition-all cursor-pointer",
                                mobilePane === 'overview'
                                    ? "bg-orange-500 dark:bg-orange-500 text-white dark:text-white font-semibold shadow-xs"
                                    : "text-muted-foreground hover:text-foreground font-medium"
                            )}
                        >
                            <span>Overview</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setMobilePane('transcript')}
                            className={cn(
                                "flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition-all cursor-pointer",
                                mobilePane === 'transcript'
                                    ? "bg-orange-500 dark:bg-orange-500 text-white dark:text-white font-semibold shadow-xs"
                                    : "text-muted-foreground hover:text-foreground font-medium"
                            )}
                        >
                            <span>Transcript</span>
                            {workflowRun && !workflowRun.is_completed && !isTextChatRun && (
                                <span className="h-1.5 w-1.5 rounded-full bg-orange-500 animate-pulse" />
                            )}
                        </button>
                    </div>
                </div>

                {/* Main Overview Workspace */}
                <div className={cn(
                    "min-w-0 flex-1 flex-col h-full min-h-0 overflow-hidden",
                    mobilePane === 'overview' ? "flex" : "hidden lg:flex"
                )}>
                    {/* Fixed Top Navigation & Actions Bar */}
                    <div className="shrink-0 border-b border-border/80 bg-background/95 backdrop-blur-xs">
                        <div className="mx-auto w-full max-w-[1400px] px-4 sm:px-6 lg:px-8 py-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between text-left">
                            <div className="space-y-1 min-w-0">
                                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                    {onBack ? (
                                        <button
                                            type="button"
                                            onClick={onBack}
                                            className="group inline-flex items-center gap-1 rounded-lg bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 px-2.5 py-1 text-xs font-medium text-white dark:text-white shadow-xs transition-all cursor-pointer"
                                        >
                                            <ChevronLeft className="h-3.5 w-3.5 text-white group-hover:-translate-x-0.5 transition-transform" />
                                            Call History
                                        </button>
                                    ) : (
                                        <Link
                                            href="/runs"
                                            className="group inline-flex items-center gap-1 rounded-lg bg-orange-500 dark:bg-orange-500 hover:bg-orange-600 dark:hover:bg-orange-600 px-2.5 py-1 text-xs font-medium text-white dark:text-white shadow-xs transition-all"
                                        >
                                            <ChevronLeft className="h-3.5 w-3.5 text-white group-hover:-translate-x-0.5 transition-transform" />
                                            Call History
                                        </Link>
                                    )}
                                    <span className="rounded-md bg-muted/80 px-2 py-0.5 text-[11px] font-mono tabular-nums text-foreground/90 font-medium">
                                        #{runId}
                                    </span>
                                    <span className="inline-flex items-center gap-1.5 rounded-full bg-muted/50 px-2.5 py-0.5 text-[11px] font-medium text-foreground/80">
                                        <span className={`h-1.5 w-1.5 rounded-full ${isTextChatRun ? 'bg-sky-500' : getDispositionBadge(callDisp).dotClass}`} />
                                        {isTextChatRun ? 'Text Chat' : getDispositionBadge(callDisp).label}
                                    </span>
                                </div>
                                <h1 className="text-base sm:text-lg font-semibold tracking-tight text-foreground truncate">
                                    {workflowName || "Voice Agent"}
                                </h1>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                                {headerSlot}
                                {!isTextChatRun && (workflowRun?.recording_url || userSplitRecordingUrl || botSplitRecordingUrl) && Number.isFinite(Number(params.runId)) && Number.isFinite(Number(params.workflowId)) && (
                                    <RecordingShareMenu
                                        runId={Number(params.runId)}
                                        workflowId={Number(params.workflowId)}
                                        fullAudioUrl={workflowRun?.recording_url}
                                        userAudioUrl={userSplitRecordingUrl}
                                        botAudioUrl={botSplitRecordingUrl}
                                        outcomeLabel={getDispositionBadge(callDisp).label}
                                        compact={false}
                                    />
                                )}
                                {isAdmin && workflowRun?.gathered_context?.trace_url && (
                                    <Button asChild variant="outline" size="sm" className="h-8 text-xs font-medium gap-1.5">
                                        <a href={String(workflowRun.gathered_context.trace_url)} target="_blank" rel="noopener noreferrer">
                                            <ExternalLink className="w-3.5 h-3.5 text-muted-foreground" />
                                            Trace
                                        </a>
                                    </Button>
                                )}
                                {isAdmin && (
                                    <Button asChild variant="outline" size="sm" ref={customizeButtonRef as any} className="h-8 text-xs font-medium">
                                        <Link href={`/workflow/${params.workflowId}`}>Customize Agent</Link>
                                    </Button>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Scrollable Inner Content */}
                    <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden bg-muted/10">
                        <div className="mx-auto w-full max-w-[1400px] px-4 sm:px-6 lg:px-8 py-5 sm:py-6 space-y-5 sm:space-y-6 text-left">
                            {/* Hero Call Overview Card */}
                            <div className="rounded-2xl border border-border/80 bg-card shadow-2xs overflow-hidden">
                                {/* Route & Status Header */}
                                <div className="px-4 sm:px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 border-b border-border/70">
                                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                                        <span className={cn(
                                            "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium shrink-0",
                                            isTextChatRun
                                                ? "bg-sky-500/12 text-sky-600 dark:text-sky-400"
                                                : workflowRun?.call_type === "inbound"
                                                    ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                                                    : "bg-orange-500/12 text-orange-600 dark:text-orange-400"
                                        )}>
                                            {isTextChatRun ? (
                                                <MessageSquare className="h-3 w-3 fill-current" />
                                            ) : workflowRun?.call_type === "inbound" ? (
                                                <ArrowDownLeft className="h-3 w-3 stroke-[2.5]" />
                                            ) : (
                                                <ArrowUpRight className="h-3 w-3 stroke-[2.5]" />
                                            )}
                                            {isTextChatRun ? "Web Chat" : workflowRun?.call_type === "inbound" ? "Inbound" : "Outbound"}
                                        </span>
                                        <span className="text-sm sm:text-[15px] font-semibold tracking-tight text-foreground tabular-nums select-all">
                                            {isTextChatRun ? "Web User" : (callerNumber || "—")}
                                        </span>
                                        <ArrowRight className="h-3.5 w-3.5 text-muted-foreground/50 shrink-0" />
                                        <span className="text-sm sm:text-[15px] font-semibold tracking-tight text-foreground tabular-nums select-all">
                                            {isTextChatRun ? "Web Agent" : (calledNumber || "—")}
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-3 shrink-0">
                                        <span className="text-xs tabular-nums text-muted-foreground">
                                            {workflowRun?.created_at ? formatDateTime(workflowRun.created_at, organizationTimezone) : "—"}
                                        </span>
                                        {(() => {
                                            if (workflowRun && !workflowRun.is_completed && !isTextChatRun) {
                                                const activeBadge = isCallEnding
                                                    ? { dotClass: "bg-amber-500 animate-pulse", label: "Ending" }
                                                    : getActiveCallBadge({ mode: workflowRun.mode, gathered_context: workflowRun.gathered_context });
                                                return (
                                                    <span className="inline-flex items-center gap-1.5 rounded-full bg-orange-500/10 px-2.5 py-0.5 text-xs font-medium text-orange-600 dark:text-orange-400">
                                                        <span className={cn("h-1.5 w-1.5 rounded-full", activeBadge.dotClass)} />
                                                        {activeBadge.label}
                                                    </span>
                                                );
                                            }
                                            return null;
                                        })()}
                                    </div>
                                </div>

                                {/* 4-Up Telemetry Strip */}
                                <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-border/70">
                                    <div className="px-4 sm:px-5 py-3.5 space-y-1">
                                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                                            <Clock className="h-3.5 w-3.5 text-muted-foreground/80 shrink-0" />
                                            Call Duration
                                        </span>
                                        <p className="text-sm sm:text-[15px] font-semibold tabular-nums text-foreground">
                                            {formatDuration(workflowRun?.cost_info?.call_duration_seconds)}
                                        </p>
                                    </div>
                                    <div className="px-4 sm:px-5 py-3.5 space-y-1">
                                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                                            <IndianRupee className="h-3.5 w-3.5 text-muted-foreground/80 shrink-0" />
                                            Cost
                                        </span>
                                        <p className="text-sm sm:text-[15px] font-semibold tabular-nums text-foreground">
                                            {runCostPaise != null ? (runCostPaise > 0 ? formatInrFromPaise(runCostPaise) : "₹0.00") : "—"}
                                        </p>
                                    </div>
                                    <div className="px-4 sm:px-5 py-3.5 space-y-1">
                                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                                            {(isTextChatRun || workflowRun?.mode === "web" || workflowRun?.mode === "webrtc" || workflowRun?.mode === "smallwebrtc") ? (
                                                <Globe className="h-3.5 w-3.5 text-muted-foreground/80 shrink-0" />
                                            ) : (
                                                <Phone className="h-3.5 w-3.5 text-muted-foreground/80 shrink-0" />
                                            )}
                                            Channel
                                        </span>
                                        <p className="text-sm sm:text-[15px] font-medium text-foreground truncate">
                                            {isTextChatRun
                                                ? "Web Chat"
                                                : (workflowRun?.mode === "web" || workflowRun?.mode === "webrtc" || workflowRun?.mode === "smallwebrtc")
                                                    ? "Web Call"
                                                    : workflowRun?.call_type === "inbound"
                                                        ? "Inbound · Phone"
                                                        : "Outbound · Phone"}
                                        </p>
                                    </div>
                                    <div className="px-4 sm:px-5 py-3.5 space-y-1">
                                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                                            <Bot className="h-3.5 w-3.5 text-muted-foreground/80 shrink-0" />
                                            Agent
                                        </span>
                                        <p className="text-sm sm:text-[15px] font-medium text-foreground truncate" title={workflowName || "Voice Agent"}>
                                            {workflowName || "Voice Agent"}
                                        </p>
                                    </div>
                                </div>

                                {/* Outcome & Termination Strip */}
                                {!isTextChatRun && workflowRun?.is_completed && (callDisp || terminationReason) && (
                                    <div className="px-4 sm:px-5 py-2.5 border-t border-border/70 bg-muted/25 flex flex-wrap items-center justify-between gap-3 text-xs">
                                        <div className="flex flex-wrap items-center gap-3">
                                            {(() => {
                                                const badge = getDispositionBadge(callDisp || "completed");
                                                return (
                                                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                                                        <span className={cn("h-2 w-2 rounded-full shrink-0", badge.dotClass)} />
                                                        {badge.label}
                                                    </span>
                                                );
                                            })()}
                                            {typeof goalAchieved === "boolean" && (
                                                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                                                    {goalAchieved ? (
                                                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                                                    ) : (
                                                        <MinusCircle className="h-3.5 w-3.5 text-muted-foreground/60 shrink-0" />
                                                    )}
                                                    {goalAchieved ? "Goal Achieved" : "Goal Not Met"}
                                                </span>
                                            )}
                                        </div>
                                        {terminationReason && (() => {
                                            const termBadge = getDispositionBadge(terminationReason);
                                            return (
                                                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                                                    <Flag className="h-3.5 w-3.5 text-muted-foreground/70 shrink-0" />
                                                    <span>{termBadge.label}</span>
                                                </span>
                                            );
                                        })()}
                                    </div>
                                )}
                            </div>

                            {/* Adaptive Workspace: Spacious single-column up to xl, 2-column bento on 2xl widescreen */}
                            <div className="grid grid-cols-1 2xl:grid-cols-12 gap-5 sm:gap-6 items-start">
                                {/* Primary Column: Recording & Captured Details */}
                                <div className="2xl:col-span-7 space-y-5 sm:space-y-6 min-w-0">
                                    {/* Live / Dialing Call Banner */}
                                    {workflowRun && !workflowRun.is_completed && !isTextChatRun && (
                                        <LiveCallStatusBanner
                                            phaseLabel={
                                                isCallEnding
                                                    ? "Ending"
                                                    : liveEvents.length > 0
                                                        ? "On Call"
                                                        : getActiveCallBadge({ mode: workflowRun.mode, gathered_context: workflowRun.gathered_context }).label
                                            }
                                            createdAt={workflowRun.created_at}
                                            variant="card"
                                            listening={liveAudio.listening}
                                            isAudioConnected={liveAudio.isConnected}
                                            dvrStartSec={liveAudio.dvrStartSec}
                                            liveEdgeSec={liveAudio.liveEdgeSec}
                                            callCurrentTimeSec={liveAudio.callCurrentTimeSec}
                                            isAtLiveEdge={liveAudio.isAtLiveEdge}
                                            onStartListening={liveAudio.startListening}
                                            onStopListening={liveAudio.stopListening}
                                            onSeekToTime={liveAudio.seekToCallTime}
                                            onJumpToLive={liveAudio.jumpToLive}
                                        />
                                    )}

                                    {/* Split Audio Tracks */}
                                    {!isTextChatRun && hasSplitTracks && (
                                        <SplitTracksSection
                                            userRecordingUrl={userSplitRecordingUrl as string}
                                            botRecordingUrl={botSplitRecordingUrl as string}
                                            fullRecordingUrl={workflowRun?.recording_url}
                                            runId={Number(params.runId)}
                                            workflowId={Number(params.workflowId)}
                                            outcomeLabel={getDispositionBadge(callDisp).label}
                                            onTimeUpdate={setAudioCurrentTime}
                                            seekRequest={seekRequest}
                                            onLoadingChange={setIsAudioLoading}
                                            onSegmentsReady={(segments, duration) => {
                                                setAudioSegments(segments);
                                                setAudioDuration(duration);
                                            }}
                                        />
                                    )}

                                    {/* Captured Information Card */}
                                    {totalCapturedCount > 0 && (
                                        <div className="rounded-2xl border border-border/80 bg-card shadow-2xs overflow-hidden">
                                            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-border/70">
                                                <h2 className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
                                                    <ClipboardList className="h-4 w-4 text-muted-foreground shrink-0" />
                                                    <span>Captured Details</span>
                                                </h2>
                                                <span className="rounded-full bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                                                    {totalCapturedCount} {totalCapturedCount === 1 ? "field" : "fields"}
                                                </span>
                                            </div>
                                            {postCallEntries.length > 0 && (
                                                <div>
                                                    {inCallEntries.length > 0 && (
                                                        <div className="px-4 sm:px-5 py-2 bg-muted/25 border-b border-border/70 text-[11px] font-medium text-muted-foreground">
                                                            Post-Call Intelligence
                                                        </div>
                                                    )}
                                                    <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
                                                        {postCallEntries.map(([key, val]) => {
                                                            const rawStr = typeof val === "object" ? JSON.stringify(val) : String(val);
                                                            const isMono = /id|ref|phone|number/i.test(key);
                                                            const isWide = rawStr.length > 56 || /reason|summary/i.test(key);
                                                            const displayVal =
                                                                val === true ? "Yes"
                                                                    : val === false ? "No"
                                                                        : !isMono && /^[a-z0-9_]+$/.test(rawStr)
                                                                            ? formatDetailLabel(rawStr)
                                                                            : rawStr;
                                                            return (
                                                                <div
                                                                    key={`pci-${key}`}
                                                                    className={cn(
                                                                        "space-y-1 min-w-0",
                                                                        isWide && "sm:col-span-2"
                                                                    )}
                                                                >
                                                                    <div className="text-[11px] font-medium text-muted-foreground">
                                                                        {formatDetailLabel(key)}
                                                                    </div>
                                                                    <div className={cn("text-[13px] font-medium text-foreground break-words leading-relaxed", isMono && "font-mono tabular-nums select-all")}>
                                                                        {displayVal}
                                                                    </div>
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            )}
                                            {inCallEntries.length > 0 && (
                                                <div className={postCallEntries.length > 0 ? "border-t border-border/70" : ""}>
                                                    {postCallEntries.length > 0 && (
                                                        <div className="px-4 sm:px-5 py-2 bg-muted/25 border-b border-border/70 text-[11px] font-medium text-muted-foreground">
                                                            In-Call Variables
                                                        </div>
                                                    )}
                                                    <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
                                                        {inCallEntries.map(([key, val]) => {
                                                            const rawStr = typeof val === "object" ? JSON.stringify(val) : String(val);
                                                            const isMono = /id|ref|phone|number/i.test(key);
                                                            const isWide = rawStr.length > 56 || /reason|summary/i.test(key);
                                                            const displayVal =
                                                                val === true ? "Yes"
                                                                    : val === false ? "No"
                                                                        : !isMono && /^[a-z0-9_]+$/.test(rawStr)
                                                                            ? formatDetailLabel(rawStr)
                                                                            : rawStr;
                                                            return (
                                                                <div
                                                                    key={`incall-${key}`}
                                                                    className={cn(
                                                                        "space-y-1 min-w-0",
                                                                        isWide && "sm:col-span-2"
                                                                    )}
                                                                >
                                                                    <div className="text-[11px] font-medium text-muted-foreground">
                                                                        {formatDetailLabel(key)}
                                                                    </div>
                                                                    <div className={cn("text-[13px] font-medium text-foreground break-words leading-relaxed", isMono && "font-mono tabular-nums select-all")}>
                                                                        {displayVal}
                                                                    </div>
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>

                                {/* Secondary Column: Summary, QA, Context & Admin Diagnostics */}
                                <div className="2xl:col-span-5 space-y-5 sm:space-y-6 min-w-0">
                                    {/* Editorial Call Summary */}
                                    {(summaryText || outcomeReason) ? (
                                        <div className="rounded-2xl border border-border/80 bg-card shadow-2xs p-4 sm:p-5 space-y-2.5">
                                            <h2 className="inline-flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                                                <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                                <span>Summary</span>
                                            </h2>
                                            <div className="border-l-2 border-orange-500/60 pl-3.5 space-y-1.5">
                                                {summaryText && (
                                                    <p className="text-sm text-foreground/90 leading-relaxed">
                                                        {summaryText}
                                                    </p>
                                                )}
                                                {outcomeReason && outcomeReason !== summaryText && (
                                                    <p className={summaryText ? "text-xs text-muted-foreground leading-relaxed" : "text-sm text-foreground/90 leading-relaxed"}>
                                                        {summaryText ? `Outcome: ${outcomeReason}` : outcomeReason}
                                                    </p>
                                                )}
                                            </div>
                                        </div>
                                    ) : analyzingPostCall ? (
                                        <div className="rounded-2xl border border-orange-500/25 bg-orange-500/[0.04] px-4 py-3.5 flex items-center gap-2.5 text-xs text-muted-foreground">
                                            <Loader2 className="h-4 w-4 animate-spin text-orange-500 shrink-0" />
                                            <Sparkles className="h-3.5 w-3.5 text-orange-500 shrink-0" />
                                            <span>Analyzing AI call outcome &amp; post-call summary...</span>
                                        </div>
                                    ) : null}

                                    {/* Live-Synced Conversation Flow Nodes (hidden per user request; kept intact) */}
                                    {false && flowNodes.length > 0 && (
                                        <CallFlowSyncCard
                                            nodes={flowNodes}
                                            edges={flowEdges}
                                            activeNodeId={activeFlowNode?.id}
                                            activeNodeName={activeFlowNode?.name}
                                            visitedNodeIds={visitedNodeIds}
                                            visitedNodeNames={visitedNodeNames}
                                            nodeStartTimes={nodeStartTimes}
                                            calledToolNames={
                                                new Set(
                                                    (workflowRun?.logs?.realtime_feedback_events ?? [])
                                                        .filter((e) => e.type === "rtf-function-call-end" || e.type === "rtf-function-call-start")
                                                        .map((e) => (e.payload as any)?.function_name)
                                                        .filter((n): n is string => Boolean(n))
                                                )
                                            }
                                            onSeekToNode={(time) =>
                                                setSeekRequest((prev) => ({ time, seq: (prev?.seq ?? 0) + 1 }))
                                            }
                                        />
                                    )}

                                    {/* QA Scorecard (if present) */}
                                    {workflowRun?.annotations && Object.keys(workflowRun.annotations).length > 0 && (
                                        <QaScorecardSection annotations={workflowRun.annotations} />
                                    )}

                                    {/* Initial Context Card (filtered for customers, full for admins) */}
                                    {initialContextEntries.length > 0 && (
                                        <div className="rounded-2xl border border-border/80 bg-card shadow-2xs overflow-hidden">
                                            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-border/70">
                                                <h2 className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
                                                    <Info className="h-4 w-4 text-muted-foreground shrink-0" />
                                                    <span>{isAdmin ? "Initial Context" : "Lead & Call Context"}</span>
                                                </h2>
                                                <span className="rounded-full bg-muted/60 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                                                    {initialContextEntries.length} {initialContextEntries.length === 1 ? "field" : "fields"}
                                                </span>
                                            </div>
                                            <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
                                                {initialContextEntries.map(([key, val]) => {
                                                    const rawStr = typeof val === "object" ? JSON.stringify(val) : String(val);
                                                    const isMono = /id|ref|phone|number/i.test(key);
                                                    const isWide = rawStr.length > 56;
                                                    const displayVal =
                                                        val === true ? "Yes"
                                                            : val === false ? "No"
                                                                : !isMono && /^[a-z0-9_]+$/.test(rawStr)
                                                                    ? formatDetailLabel(rawStr)
                                                                    : rawStr;
                                                    return (
                                                        <div
                                                            key={key}
                                                            className={cn(
                                                                "space-y-1 min-w-0",
                                                                isWide && "sm:col-span-2"
                                                            )}
                                                        >
                                                            <div className="text-[11px] font-medium text-muted-foreground">
                                                                {formatDetailLabel(key)}
                                                            </div>
                                                            <div className={cn("text-[13px] font-medium text-foreground break-words leading-relaxed", isMono && "font-mono tabular-nums select-all")}>
                                                                {displayVal}
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}

                                    {/* Admin-only internal traversal & raw JSON */}
                                    {isAdmin && workflowRun?.gathered_context && Object.keys(workflowRun.gathered_context).length > 0 && (
                                        <NodeJourneySection gatheredContext={workflowRun.gathered_context} />
                                    )}

                                    {isAdmin && workflowRun && (
                                        <details className="rounded-2xl border border-border/80 bg-card shadow-2xs">
                                            <summary className="cursor-pointer select-none px-4 sm:px-5 py-3.5 text-xs font-semibold text-muted-foreground hover:text-foreground">
                                                Raw Run JSON (Admin Only)
                                            </summary>
                                            <div className="border-t border-border/70 p-4">
                                                <pre className="max-h-96 overflow-auto rounded-xl bg-muted/40 p-3.5 text-[11px] font-mono text-foreground/90">
                                                    {JSON.stringify(
                                                        {
                                                            id: runId,
                                                            workflow_id: workflowId,
                                                            call_type: workflowRun.call_type,
                                                            mode: workflowRun.mode,
                                                            is_completed: workflowRun.is_completed,
                                                            initial_context: workflowRun.initial_context,
                                                            gathered_context: workflowRun.gathered_context,
                                                            extracted_data: workflowRun.extracted_data,
                                                            annotations: workflowRun.annotations,
                                                            cost_info: workflowRun.cost_info,
                                                        },
                                                        null,
                                                        2
                                                    )}
                                                </pre>
                                            </div>
                                        </details>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Transcript Rail: full-width on mobile when selected, side rail on lg+ */}
                <div className={cn(
                    "h-full min-h-0 w-full lg:w-[360px] xl:w-[400px] 2xl:w-[430px] shrink-0 lg:border-l border-border bg-background flex-col",
                    mobilePane === 'transcript' ? "flex flex-1 lg:flex-none" : "hidden lg:flex"
                )}>
                    {isAdmin && (
                        <div className="px-3.5 pt-2.5 pb-1 shrink-0">
                            <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5">
                                <button
                                    type="button"
                                    onClick={() => setAdminTranscriptView('customer')}
                                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${adminTranscriptView === 'customer'
                                        ? 'bg-background text-foreground shadow-2xs'
                                        : 'text-muted-foreground hover:text-foreground'
                                        }`}
                                >
                                    Customer
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setAdminTranscriptView('default')}
                                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${adminTranscriptView === 'default'
                                        ? 'bg-background text-foreground shadow-2xs'
                                        : 'text-muted-foreground hover:text-foreground'
                                        }`}
                                >
                                    Default
                                </button>
                            </div>
                        </div>
                    )}
                    <div className="flex-1 min-h-0">
                        {isAdmin && adminTranscriptView === 'default' ? (
                            <ConversationRailFrame className="h-full">
                                <RealtimeFeedback mode="historical" logs={workflowRun?.logs ?? null} />
                            </ConversationRailFrame>
                        ) : (
                            <CustomerTranscriptPanel
                                flush
                                logs={activeLogsForTranscript}
                                agentName={workflowName ?? undefined}
                                currentTime={liveAudio.listening ? liveAudio.callCurrentTimeSec : audioCurrentTime}
                                isAudioLoading={hasSplitTracks && isAudioLoading}
                                audioSegments={audioSegments}
                                audioDuration={liveAudio.listening ? liveAudio.liveEdgeSec : audioDuration}
                                isLive={Boolean(workflowRun && !workflowRun.is_completed && !isTextChatRun)}
                                minSeekableTimeSec={liveAudio.listening ? liveAudio.dvrStartSec : undefined}
                                livePhase={
                                    workflowRun
                                        ? getActiveCallBadge({
                                            mode: workflowRun.mode,
                                            gathered_context: workflowRun.gathered_context,
                                        }).label
                                        : "Ringing"
                                }
                                onActiveNodeChange={setActiveFlowNode}
                                flowTools={flowNodes.flatMap((n) => n.tools ?? [])}
                                transitionToolNames={
                                    new Set(
                                        flowEdges
                                            .map((e) => e.label?.toLowerCase().replace(/[_-]+/g, " ").trim())
                                            .filter((l): l is string => Boolean(l))
                                    )
                                }
                                onDownloadTranscript={
                                    workflowRun?.transcript_url
                                        ? () => downloadFile(workflowRun.transcript_url)
                                        : undefined
                                }
                                onSeekToTime={(time) => {
                                    if (liveAudio.listening) {
                                        liveAudio.seekToCallTime(time);
                                        return;
                                    }
                                    setSeekRequest((prev) => ({ time, seq: (prev?.seq ?? 0) + 1 }));
                                }}
                            />
                        )}
                    </div>
                </div>
            </div>
        );
    }
    else {
        const INTERNAL_CONTEXT_KEY_RE = /^(uuid|call_uuid|request_uuid|plivo|provider|runtime_configuration|trigger_mode|telephony_|agent_identifier|workflow_uuid|call_sid|stream_sid|account_sid|workflow_run_id|workflow_id|organization_id|trace_url|token|auth|api_key|caller_number|called_number|is_outbound|campaign_id)/i;
        const initialContextEntries: Array<[string, unknown]> = [];
        if (workflowRun?.initial_context && typeof workflowRun.initial_context === "object") {
            for (const [k, v] of Object.entries(workflowRun.initial_context)) {
                if (v === null || v === undefined || v === "") continue;
                if (!isAdmin && INTERNAL_CONTEXT_KEY_RE.test(k)) continue;
                initialContextEntries.push([k, v]);
            }
        }

        returnValue = (
            <div className="flex h-full items-center justify-center p-6">
                <Card className="w-full max-w-md border-border">
                    <CardHeader className="space-y-2">
                        <div className="flex items-center gap-2">
                            <span className="h-2 w-2 rounded-full bg-orange-500 animate-pulse" />
                            <CardTitle className="text-base font-semibold">Call in Progress</CardTitle>
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                            This call is currently live or still wrapping up. The transcript, recording, and call summary will appear here once the call completes.
                        </p>
                    </CardHeader>
                    <CardFooter className="flex items-center gap-2">
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => window.location.reload()}
                            className="h-8 text-xs cursor-pointer"
                        >
                            Refresh
                        </Button>
                        <Button asChild size="sm" className="h-8 text-xs bg-orange-500 hover:bg-orange-600 text-white">
                            <Link href="/runs">
                                Back to Call History
                            </Link>
                        </Button>
                    </CardFooter>
                </Card>
            </div>
        );
    }

    const content = (
        <>
            {returnValue}
            {dialog}

            {/* Onboarding Tooltip for Customize Workflow */}
            {showRunDetailsView && !embedded && (
                <OnboardingTooltip
                    tooltipKey="customize_workflow"
                    title='Customize Your Workflow'
                    targetRef={customizeButtonRef}
                    message="Edit your workflow to adjust the voice agent's behavior, add new steps, or modify the conversation flow."
                    showNext={false}
                />
            )}
        </>
    );

    if (embedded) {
        return content;
    }

    return <WorkflowLayout>{content}</WorkflowLayout>;
}
