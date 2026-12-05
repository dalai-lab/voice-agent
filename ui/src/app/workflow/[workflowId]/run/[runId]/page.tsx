'use client';

import {
    Check,
    Clock,
    Copy,
    Download,
    ExternalLink,
    FileText,
    Loader2,
    Pause,
    Play,
    Sparkles,
    Volume2,
} from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import posthog from 'posthog-js';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import WorkflowLayout from '@/app/workflow/WorkflowLayout';
import {
    getWorkflowApiV1WorkflowFetchWorkflowIdGet,
    getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet,
} from '@/client/sdk.gen';
import { MediaPreviewButton, MediaPreviewDialog } from '@/components/MediaPreviewDialog';
import { OnboardingTooltip } from '@/components/onboarding/OnboardingTooltip';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ConversationRailFrame, RealtimeFeedback, WorkflowRunLogs } from '@/components/workflow/conversation';
import { CustomerTranscriptPanel } from '@/components/workflow/conversation/CustomerTranscriptPanel';
import { extractSpeechSegments, type SpeechSegment } from '@/components/workflow/conversation/audioTranscriptSync';
import { PostHogEvent } from '@/constants/posthog-events';
import { WORKFLOW_RUN_MODES } from '@/constants/workflowRunModes';
import { useOrganizationTimezone } from '@/hooks/useOrganizationTimezone';
import { getDispositionBadge } from '@/lib/dispositionLabels';
import { useAuth } from '@/lib/auth';
import { copyTextToClipboard } from '@/lib/clipboard';
import { formatDateTime } from '@/lib/dateTime';
import { downloadFile, getSignedUrl } from '@/lib/files';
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
    if (seconds == null || Number.isNaN(seconds)) return 'N/A';
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    if (mins === 0) return `${secs}s`;
    return `${mins}m ${secs}s`;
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

function WaveformLane({
    peaks,
    track,
    position,
    isActive,
}: {
    peaks: number[] | null;
    track: 'user' | 'bot';
    position: 'top' | 'bottom';
    isActive: boolean;
}) {
    return (
        <div
            className={cn(
                'absolute left-3 right-3 flex gap-0.5',
                isActive ? 'opacity-85' : 'opacity-25',
                position === 'top' ? 'top-5 h-12 items-end' : 'bottom-5 h-12 items-start'
            )}
        >
            {peaks ? (
                peaks.map((peak, index) => (
                    <span
                        key={`${track}-${index}`}
                        className={cn(
                            'min-h-1 flex-1 rounded-full',
                            track === 'user' ? 'bg-blue-500' : 'bg-orange-500'
                        )}
                        style={{ height: `${Math.round(peak * 100)}%` }}
                    />
                ))
            ) : (
                <div className="my-auto h-px w-full bg-border" />
            )}
        </div>
    );
}

function SplitTracksSection({
    userRecordingUrl,
    botRecordingUrl,
    onTimeUpdate,
    seekRequest,
    onLoadingChange,
    onSegmentsReady,
}: {
    userRecordingUrl: string;
    botRecordingUrl: string;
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
    useEffect(() => {
        onLoadingChange?.(isLoading);
    }, [isLoading, onLoadingChange]);
    const [isPlaying, setIsPlaying] = useState(false);
    const [progress, setProgress] = useState(0);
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
            onTimeUpdate?.(currentTime);
            frameId = window.requestAnimationFrame(updateProgress);
        };

        frameId = window.requestAnimationFrame(updateProgress);
        return () => window.cancelAnimationFrame(frameId);
    }, [isPlaying, playbackMode, onTimeUpdate]);

    useEffect(() => {
        if (!seekRequest || !canPlay) return;
        const activeAudios = getPlaybackAudios(playbackMode);
        if (activeAudios.length === 0) return;
        const { duration } = getAudioTimelineState(activeAudios);
        const targetTime = Math.max(0, duration > 0 ? Math.min(duration, seekRequest.time) : seekRequest.time);
        [userAudioRef.current, botAudioRef.current].forEach((audio) => {
            if (!audio) return;
            const maxTime = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : targetTime;
            audio.currentTime = Math.min(targetTime, maxTime);
        });
        setProgress(duration > 0 ? Math.min(1, targetTime / duration) : 0);
        onTimeUpdate?.(targetTime);
        if (!isPlaying) {
            Promise.all(activeAudios.map((audio) => audio.play()))
                .then(() => setIsPlaying(true))
                .catch(() => setIsPlaying(false));
        }
    }, [seekRequest]);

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
        playbackAudios.forEach((audio) => syncAudioCurrentTime(audio, startTime));

        try {
            await Promise.all(playbackAudios.map((audio) => audio.play()));
            setIsPlaying(true);
        } catch (error) {
            pauseTracks();
            console.error('Error playing split tracks:', error);
        }
    };

    const handleSeek = (clientX: number) => {
        if (!timelineRef.current || !canPlay) return;

        const rect = timelineRef.current.getBoundingClientRect();
        // Clamp the clientX to the bounds of the container
        const x = Math.max(0, Math.min(clientX - rect.left, rect.width));
        const percentage = x / rect.width;

        const playbackAudios = getPlaybackAudios(playbackMode);
        const { duration } = getAudioTimelineState(playbackAudios);

        if (duration > 0) {
            const newTime = percentage * duration;
            if (userAudioRef.current) userAudioRef.current.currentTime = newTime;
            if (botAudioRef.current) botAudioRef.current.currentTime = newTime;
            setProgress(percentage);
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
                preload="metadata"
                className="hidden"
                onEnded={handleTrackEnded}
            />
            <audio
                ref={botAudioRef}
                src={signedUrls.bot ?? undefined}
                preload="metadata"
                className="hidden"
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
                            User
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
                            Bot
                        </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => downloadFile(userRecordingUrl)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-border bg-background hover:bg-muted text-xs font-medium text-foreground rounded-lg transition-colors cursor-pointer"
                        >
                            <Download className="w-3 h-3 text-muted-foreground" /> User
                        </button>
                        <button
                            type="button"
                            onClick={() => downloadFile(botRecordingUrl)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-border bg-background hover:bg-muted text-xs font-medium text-foreground rounded-lg transition-colors cursor-pointer"
                        >
                            <Download className="w-3 h-3 text-muted-foreground" /> Bot
                        </button>
                    </div>
                </div>
            </div>

            <div className="flex items-center gap-4">
                <button
                    type="button"
                    onClick={togglePlayback}
                    disabled={!canPlay}
                    className={cn(
                        'h-10 w-10 flex items-center justify-center rounded-full transition-colors cursor-pointer shrink-0',
                        canPlay
                            ? 'bg-orange-500 text-white hover:bg-orange-600 shadow-xs'
                            : 'bg-muted text-muted-foreground cursor-not-allowed'
                    )}
                >
                    {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
                </button>
                <div
                    ref={timelineRef}
                    className={cn(
                        "relative h-24 min-w-0 flex-1 overflow-hidden rounded-lg border border-border bg-muted/20 transition-colors",
                        canPlay ? "cursor-pointer hover:border-foreground/20" : "opacity-50 cursor-not-allowed"
                    )}
                    onMouseDown={canPlay ? handleMouseDown : undefined}
                >
                    <div className="absolute left-3 right-3 top-1/2 h-px bg-border/60" />
                    <WaveformLane peaks={peaks.user} track="user" position="top" isActive={userTrackActive} />
                    <WaveformLane peaks={peaks.bot} track="bot" position="bottom" isActive={botTrackActive} />
                    {canPlay && (
                        <div className="pointer-events-none absolute inset-x-3 inset-y-2">
                            <div
                                className="absolute top-0 bottom-0 w-0.5 bg-orange-500"
                                style={{ left: `${progressPercent}%` }}
                            >
                                <span className="absolute -top-1 -left-[3px] h-2 w-2 rounded-full bg-orange-500" />
                            </div>
                        </div>
                    )}
                    {isLoading && (
                        <div className="absolute inset-0 flex items-center justify-center bg-background/80 text-xs text-muted-foreground font-medium gap-1.5">
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-orange-500" /> Loading waveforms
                        </div>
                    )}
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
        if (cleanKey === 'extractedvariables' || cleanKey === 'extracteddata') return false;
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

export default function WorkflowRunPage() {
    const params = useParams();
    const router = useRouter();
    const [isLoading, setIsLoading] = useState(true);
    const auth = useAuth();
    const organizationTimezone = useOrganizationTimezone();
    const [workflowRun, setWorkflowRun] = useState<WorkflowRunResponse | null>(null);
    const [workflowName, setWorkflowName] = useState<string | null>(null);
    const [postCallSchema, setPostCallSchema] = useState<Array<{ name: string; type?: string; description?: string }> | null>(null);
    const customizeButtonRef = useRef<HTMLButtonElement>(null);

    const { isTalkarCustomer, isAdminBypass } = useTalkarCustomer();
    const isAdmin = isAdminBypass || (typeof window !== 'undefined' && document.cookie.includes('talkar_admin_bypass=true')) || (!isTalkarCustomer && !(typeof window !== 'undefined' && document.cookie.includes('talkar_customer=true')));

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

            setIsLoading(true);
            setWorkflowName(null);
            const workflowId = Number(params.workflowId);
            const runId = Number(params.runId);

            try {
                const [runResponse, workflowResponse] = await Promise.all([
                    getWorkflowRunApiV1WorkflowWorkflowIdRunsRunIdGet({
                        path: {
                            workflow_id: workflowId,
                            run_id: runId,
                        },
                    }),
                    getWorkflowApiV1WorkflowFetchWorkflowIdGet({
                        path: {
                            workflow_id: workflowId,
                        },
                    }),
                ]);

                setWorkflowName(workflowResponse.data?.name ?? null);
                if (workflowResponse.data?.post_call_schema && Array.isArray(workflowResponse.data.post_call_schema)) {
                    setPostCallSchema(workflowResponse.data.post_call_schema as any[]);
                }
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
                setWorkflowRun(runData);
                posthog.capture(PostHogEvent.WORKFLOW_RUN_DETAILS_VIEWED, {
                    workflow_id: workflowId,
                    workflow_name: workflowResponse.data?.name ?? null,
                    run_id: runId,
                    is_completed: runData.is_completed,
                    has_recording: !!runData.recording_url,
                    has_split_recordings: !!runData.user_recording_url && !!runData.bot_recording_url,
                    has_transcript: !!runData.transcript_url,
                });
            } finally {
                setIsLoading(false);
            }
        };
        fetchWorkflowRun();
    }, [params.workflowId, params.runId, auth]);

    let returnValue = null;
    const isTextChatRun = workflowRun?.mode === WORKFLOW_RUN_MODES.TEXTCHAT;
    const showRunDetailsView = Boolean(workflowRun?.is_completed || isTextChatRun);
    const userSplitRecordingUrl = workflowRun?.user_recording_url ?? null;
    const botSplitRecordingUrl = workflowRun?.bot_recording_url ?? null;
    const hasSplitTracks = Boolean(userSplitRecordingUrl && botSplitRecordingUrl);
    const [audioCurrentTime, setAudioCurrentTime] = useState(0);
    const [seekRequest, setSeekRequest] = useState<{ time: number; seq: number } | null>(null);
    const [isAudioLoading, setIsAudioLoading] = useState(false);
    const [audioSegments, setAudioSegments] = useState<SpeechSegment[]>([]);
    const [audioDuration, setAudioDuration] = useState(0);
    const workflowId = String(params.workflowId);
    const runId = String(params.runId);

    if (isLoading) {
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
                <div className="flex-1 min-w-0 p-6 lg:p-8 space-y-6">
                    <div className="h-12 w-72 rounded-lg bg-muted/60 animate-pulse" />
                    <div className="h-28 rounded-lg border border-border bg-card animate-pulse" />
                    <div className="h-32 rounded-lg border border-border bg-card animate-pulse" />
                    <div className="h-56 rounded-lg border border-border bg-card animate-pulse" />
                </div>
                <div className="hidden lg:block w-[420px] shrink-0 border-l border-border p-5 space-y-4">
                    <div className="h-8 w-40 rounded-lg bg-muted/60 animate-pulse" />
                    <div className="h-full max-h-[500px] rounded-lg border border-border bg-card animate-pulse" />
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

        // 3. Executive Summary (prioritize PCI summary, then in-call summary)
        const summarySource = (hasPostCallIntelligence ? postCallData : null) || inCallVariables || workflowRun?.extracted_data;
        const summaryKey = summarySource
            ? Object.keys(summarySource).find((k) => {
                const lower = k.toLowerCase();
                return lower.includes('summary') || lower.includes('overview') || lower.includes('notes');
            })
            : undefined;
        const summaryText =
            summaryKey && typeof summarySource?.[summaryKey] === 'string'
                ? String(summarySource[summaryKey])
                : null;

        const callDisp =
            (workflowRun?.gathered_context?.mapped_call_disposition as string | undefined) ||
            (workflowRun?.gathered_context?.call_disposition as string | undefined);
        const metrics = getTranscriptMetrics(workflowRun?.logs ?? null, workflowRun?.gathered_context ?? null);

        const formatDetailLabel = (raw: string) =>
            raw
                .replace(/[_-]+/g, " ")
                .replace(/([a-z])([A-Z])/g, "$1 $2")
                .replace(/\b\w/g, (c) => c.toUpperCase());

        const detailEntries: Array<[string, unknown]> = [];
        const seenKeys = new Set<string>();
        const addEntries = (obj: Record<string, unknown> | null | undefined) => {
            if (!obj) return;
            for (const [k, v] of Object.entries(obj)) {
                if (v === null || v === undefined || v === "") continue;
                const clean = k.toLowerCase().replace(/[\s_-]/g, "");
                if (summaryText && (clean === "callsummary" || clean === "summary" || clean === "conversationsummary")) continue;
                if (seenKeys.has(clean)) continue;
                seenKeys.add(clean);
                detailEntries.push([k, v]);
            }
        };
        if (hasPostCallIntelligence) addEntries(postCallData);
        if (hasExtractionVariables) addEntries(inCallVariables);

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
            <div className={`flex ${RUN_SHELL_HEIGHT_CLASS} min-h-0 w-full overflow-hidden bg-background`}>
                <div className="min-w-0 flex-1 flex flex-col h-full min-h-0 overflow-hidden">
                    {/* Fixed Top Navigation & Actions Bar */}
                    <div className="shrink-0 border-b border-border bg-background">
                        <div className="mx-auto w-full max-w-4xl px-6 py-4 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between text-left">
                            <div className="space-y-1.5 min-w-0">
                                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                    <button
                                        type="button"
                                        onClick={() => (typeof window !== "undefined" && window.history.length > 1 ? router.back() : router.push("/runs"))}
                                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted transition-colors cursor-pointer"
                                    >
                                        ← Back
                                    </button>
                                    <Link href="/runs" className="hover:text-foreground transition-colors">
                                        Call History
                                    </Link>
                                    <span>/</span>
                                    <span className="tabular-nums text-foreground font-medium">#{runId}</span>
                                    <span className="text-border">·</span>
                                    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                                        <span className={`h-1.5 w-1.5 rounded-full ${isTextChatRun ? 'bg-sky-500' : 'bg-emerald-500'}`} />
                                        {isTextChatRun ? 'Text Chat' : 'Completed'}
                                    </span>
                                </div>
                                <h1 className="text-lg font-semibold tracking-tight text-foreground truncate">
                                    {workflowName || "Voice Agent"}
                                </h1>
                            </div>

                            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
                                {!isTextChatRun && (
                                    <>
                                        <MediaPreviewButton
                                            recordingUrl={workflowRun?.recording_url}
                                            transcriptUrl={workflowRun?.transcript_url}
                                            runId={Number(params.runId)}
                                            onOpenPreview={openPreview}
                                        />
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            onClick={() => downloadFile(workflowRun?.transcript_url ?? null)}
                                            disabled={!workflowRun?.transcript_url || !auth.isAuthenticated}
                                            className="h-8 text-xs font-medium gap-1.5"
                                        >
                                            <FileText className="w-3.5 h-3.5 text-muted-foreground" />
                                            Transcript
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            onClick={() => downloadFile(workflowRun?.recording_url ?? null)}
                                            disabled={!workflowRun?.recording_url || !auth.isAuthenticated}
                                            className="h-8 text-xs font-medium gap-1.5"
                                        >
                                            <Volume2 className="w-3.5 h-3.5 text-muted-foreground" />
                                            Audio
                                        </Button>
                                    </>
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
                    <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden">
                        <div className="mx-auto w-full max-w-4xl px-6 py-6 space-y-6 text-left">
                            {/* Unified Call Metadata & Metrics Strip */}
                            <div className="rounded-lg border border-border bg-card overflow-hidden divide-y divide-border">
                                {/* Route & Status Row */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-border">
                                    <div className="px-4 py-3.5 space-y-1">
                                        <div className="flex items-center justify-between">
                                            <span className="text-[11px] font-medium text-muted-foreground">From</span>
                                            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                                                {isTextChatRun ? "Web Chat" : workflowRun?.call_type === "inbound" ? "Inbound" : "Outbound"}
                                            </span>
                                        </div>
                                        <p className="text-sm font-medium font-mono text-foreground tabular-nums select-all">
                                            {isTextChatRun ? "Web User" : (callerNumber || "—")}
                                        </p>
                                    </div>
                                    <div className="px-4 py-3.5 space-y-1">
                                        <div className="flex items-center justify-between">
                                            <span className="text-[11px] font-medium text-muted-foreground">To</span>
                                            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-foreground">
                                                <span className={cn("h-1.5 w-1.5 rounded-full", getDispositionBadge(callDisp).dotClass)} />
                                                {callDisp ? formatDetailLabel(callDisp) : "Completed"}
                                            </span>
                                        </div>
                                        <p className="text-sm font-medium font-mono text-foreground tabular-nums select-all">
                                            {isTextChatRun ? "Web Agent" : (calledNumber || "—")}
                                        </p>
                                    </div>
                                </div>

                                {/* Metrics & Timestamp Row */}
                                <div className={`grid grid-cols-2 ${isAdmin ? 'sm:grid-cols-6' : 'sm:grid-cols-5'} divide-y sm:divide-y-0 sm:divide-x divide-border bg-muted/20`}>
                                    <div className="px-4 py-3 space-y-0.5 col-span-2 sm:col-span-1">
                                        <span className="text-[11px] text-muted-foreground">Date &amp; Time</span>
                                        <p className="text-xs font-medium tabular-nums text-foreground truncate pt-0.5">
                                            {workflowRun?.created_at ? formatDateTime(workflowRun.created_at, organizationTimezone) : "—"}
                                        </p>
                                    </div>
                                    <div className="px-4 py-3 space-y-0.5">
                                        <span className="text-[11px] text-muted-foreground">Duration</span>
                                        <p className="text-base font-semibold tabular-nums text-foreground">{formatDuration(workflowRun?.cost_info?.call_duration_seconds)}</p>
                                    </div>
                                    <div className="px-4 py-3 space-y-0.5">
                                        <span className="text-[11px] text-muted-foreground">Caller messages</span>
                                        <p className="text-base font-semibold tabular-nums text-foreground">{metrics.userTurns}</p>
                                    </div>
                                    <div className="px-4 py-3 space-y-0.5">
                                        <span className="text-[11px] text-muted-foreground">Agent responses</span>
                                        <p className="text-base font-semibold tabular-nums text-foreground">{metrics.botTurns}</p>
                                    </div>
                                    <div className="px-4 py-3 space-y-0.5">
                                        <span className="text-[11px] text-muted-foreground">Actions</span>
                                        <p className="text-base font-semibold tabular-nums text-foreground">{metrics.toolCalls}</p>
                                    </div>
                                    {isAdmin && (
                                        <div className="px-4 py-3 space-y-0.5 col-span-2 sm:col-span-1">
                                            <span className="text-[11px] text-muted-foreground">Nodes</span>
                                            <p className="text-base font-semibold tabular-nums text-foreground">{metrics.visitedNodes}</p>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Editorial Call Summary */}
                            {summaryText && (
                                <div className="space-y-2">
                                    <h2 className="text-xs font-semibold text-muted-foreground">Summary</h2>
                                    <p className="border-l-2 border-border pl-4 text-sm text-foreground/90 leading-relaxed">
                                        {summaryText}
                                    </p>
                                </div>
                            )}

                            {/* Split Audio Tracks */}
                            {!isTextChatRun && hasSplitTracks && (
                                <SplitTracksSection
                                    userRecordingUrl={userSplitRecordingUrl as string}
                                    botRecordingUrl={botSplitRecordingUrl as string}
                                    onTimeUpdate={setAudioCurrentTime}
                                    seekRequest={seekRequest}
                                    onLoadingChange={setIsAudioLoading}
                                    onSegmentsReady={(segments, duration) => {
                                        setAudioSegments(segments);
                                        setAudioDuration(duration);
                                    }}
                                />
                            )}

                            {/* Captured Information Property Grid */}
                            {detailEntries.length > 0 && (
                                <div className="rounded-lg border border-border bg-card overflow-hidden">
                                    <div className="flex items-center justify-between px-4 py-3 border-b border-border">
                                        <h2 className="text-sm font-medium text-foreground">Captured Details</h2>
                                        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                                            {detailEntries.length} {detailEntries.length === 1 ? "field" : "fields"}
                                        </span>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-px bg-border">
                                        {detailEntries.map(([key, val]) => {
                                            const displayVal = typeof val === "object" ? JSON.stringify(val) : String(val);
                                            const isMono = /id|ref|phone|number/i.test(key);
                                            return (
                                                <div key={key} className="bg-card px-4 py-3 space-y-1">
                                                    <div className="text-[11px] font-medium text-muted-foreground">
                                                        {formatDetailLabel(key)}
                                                    </div>
                                                    <div className={cn("text-xs font-medium text-foreground break-words", isMono && "font-mono tabular-nums")}>
                                                        {displayVal}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            {/* QA Scorecard (if present) */}
                            {workflowRun?.annotations && Object.keys(workflowRun.annotations).length > 0 && (
                                <QaScorecardSection annotations={workflowRun.annotations} />
                            )}

                            {/* Initial Context Property Grid (filtered for customers, full for admins) */}
                            {initialContextEntries.length > 0 && (
                                <div className="rounded-lg border border-border bg-card overflow-hidden">
                                    <div className="flex items-center justify-between px-4 py-3 border-b border-border">
                                        <h2 className="text-sm font-medium text-foreground">
                                            {isAdmin ? "Initial Context" : "Lead & Call Context"}
                                        </h2>
                                        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                                            {initialContextEntries.length} {initialContextEntries.length === 1 ? "field" : "fields"}
                                        </span>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-px bg-border">
                                        {initialContextEntries.map(([key, val]) => {
                                            const displayVal = typeof val === "object" ? JSON.stringify(val) : String(val);
                                            const isMono = /id|ref|phone|number/i.test(key);
                                            return (
                                                <div key={key} className="bg-card px-4 py-3 space-y-1">
                                                    <div className="text-[11px] font-medium text-muted-foreground">
                                                        {formatDetailLabel(key)}
                                                    </div>
                                                    <div className={cn("text-xs font-medium text-foreground break-words", isMono && "font-mono tabular-nums")}>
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
                                <details className="rounded-lg border border-border bg-card">
                                    <summary className="cursor-pointer select-none px-4 py-3 text-xs font-semibold text-muted-foreground hover:text-foreground">
                                        Raw Run JSON (Admin Only)
                                    </summary>
                                    <div className="border-t border-border p-4">
                                        <pre className="max-h-96 overflow-auto rounded-md bg-muted/40 p-3 text-[11px] font-mono text-foreground/90">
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

                <div className="h-full min-h-0 w-[300px] lg:w-[340px] xl:w-[400px] shrink-0 border-l border-border bg-background p-4 xl:p-5">
                    {isAdmin ? (
                        <ConversationRailFrame className="h-full">
                            <RealtimeFeedback mode="historical" logs={workflowRun?.logs ?? null} />
                        </ConversationRailFrame>
                    ) : (
                        <CustomerTranscriptPanel
                            logs={workflowRun?.logs ?? null}
                            agentName={workflowName ?? undefined}
                            currentTime={audioCurrentTime}
                            isAudioLoading={hasSplitTracks && isAudioLoading}
                            audioSegments={audioSegments}
                            audioDuration={audioDuration}
                            onSeekToTime={(time) =>
                                setSeekRequest((prev) => ({ time, seq: (prev?.seq ?? 0) + 1 }))
                            }
                        />
                    )}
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
                <Card className="w-full max-w-xl border-border">
                    <CardHeader className="space-y-2">
                        <CardTitle className="text-2xl">Run Details Unavailable</CardTitle>
                        <p className="text-sm text-muted-foreground">
                            This run does not have a details view yet. Go back to the workflow to continue testing or make changes.
                        </p>
                    </CardHeader>
                    <CardFooter>
                        <Button asChild className="gap-2">
                            <Link href={`/workflow/${params.workflowId}`}>
                                Customize Agent
                            </Link>
                        </Button>
                    </CardFooter>
                </Card>
            </div>
        );
    }

    return (
        <WorkflowLayout>
            {returnValue}
            {dialog}

            {/* Onboarding Tooltip for Customize Workflow */}
            {showRunDetailsView && (
                <OnboardingTooltip
                    tooltipKey="customize_workflow"
                    title='Customize Your Workflow'
                    targetRef={customizeButtonRef}
                    message="Edit your workflow to adjust the voice agent's behavior, add new steps, or modify the conversation flow."
                    showNext={false}
                />
            )}
        </WorkflowLayout>
    );
}
