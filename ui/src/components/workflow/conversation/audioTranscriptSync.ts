export interface SpeechSegment {
    role: "user" | "assistant";
    start: number;
    end: number;
}

/**
 * Extract contiguous speech segments from a decoded AudioBuffer using 50ms RMS frames
 * and an adaptive noise-floor threshold.
 */
export function extractSpeechSegments(
    audioBuffer: AudioBuffer,
    role: "user" | "assistant"
): SpeechSegment[] {
    const channel = audioBuffer.getChannelData(0);
    const sampleRate = audioBuffer.sampleRate;
    const frameDuration = 0.05; // 50ms
    const samplesPerFrame = Math.max(1, Math.floor(sampleRate * frameDuration));
    const numFrames = Math.floor(channel.length / samplesPerFrame);
    if (numFrames === 0) return [];

    const rmsValues = new Float32Array(numFrames);
    let maxRms = 0;

    for (let f = 0; f < numFrames; f++) {
        const start = f * samplesPerFrame;
        const end = Math.min(start + samplesPerFrame, channel.length);
        let sum = 0;
        for (let i = start; i < end; i++) {
            const s = channel[i];
            sum += s * s;
        }
        const rms = Math.sqrt(sum / Math.max(1, end - start));
        rmsValues[f] = rms;
        if (rms > maxRms) maxRms = rms;
    }

    if (maxRms < 0.005) return [];

    const threshold = Math.max(0.008, maxRms * 0.12);
    const maxGapFrames = Math.round(0.75 / frameDuration); // merge pauses < 0.75s
    const minSpeechFrames = Math.round(0.15 / frameDuration); // ignore blips < 0.15s

    const rawSegments: Array<{ startFrame: number; endFrame: number }> = [];
    let currentStart: number | null = null;
    let lastActiveFrame = -1;

    for (let f = 0; f < numFrames; f++) {
        if (rmsValues[f] >= threshold) {
            if (currentStart === null) {
                currentStart = f;
            }
            lastActiveFrame = f;
        } else if (currentStart !== null && f - lastActiveFrame > maxGapFrames) {
            if (lastActiveFrame - currentStart + 1 >= minSpeechFrames) {
                rawSegments.push({ startFrame: currentStart, endFrame: lastActiveFrame + 1 });
            }
            currentStart = null;
        }
    }

    if (currentStart !== null && lastActiveFrame - currentStart + 1 >= minSpeechFrames) {
        rawSegments.push({ startFrame: currentStart, endFrame: lastActiveFrame + 1 });
    }

    return rawSegments.map((seg) => ({
        role,
        start: seg.startFrame * frameDuration,
        end: seg.endFrame * frameDuration,
    }));
}

/**
 * Merge consecutive same-role audio segments when no opposite-role speech occurs in between,
 * producing turn-level audio regions that correspond to transcript turns.
 */
function mergeTurnSegments(segments: SpeechSegment[]): SpeechSegment[] {
    if (segments.length === 0) return [];
    const sorted = [...segments].sort((a, b) => a.start - b.start);
    const merged: SpeechSegment[] = [{ ...sorted[0] }];

    for (let i = 1; i < sorted.length; i++) {
        const prev = merged[merged.length - 1];
        const curr = sorted[i];
        if (curr.role === prev.role && curr.start - prev.end < 4.0) {
            prev.end = Math.max(prev.end, curr.end);
        } else {
            merged.push({ ...curr });
        }
    }
    return merged;
}

export interface AlignableMessage {
    id: string;
    role: "user" | "assistant";
    text: string;
    timestamp?: string;
}

/**
 * Align transcript messages monotonically to speaker-separated audio speech segments.
 * Returns a Map from message.id to { start, end } in audio seconds.
 */
export function alignMessagesToAudioSegments(
    messages: AlignableMessage[],
    rawSegments: SpeechSegment[],
    audioDuration: number
): Map<string, { start: number; end: number }> {
    const result = new Map<string, { start: number; end: number }>();
    if (messages.length === 0 || rawSegments.length === 0) return result;

    const segments = mergeTurnSegments(rawSegments);
    const M = messages.length;
    const S = segments.length;

    // Normalize message timestamps to [0, 1] for soft temporal guidance
    const tsValues = messages.map((m) => (m.timestamp ? new Date(m.timestamp).getTime() : NaN));
    const validTs = tsValues.filter((t) => !Number.isNaN(t));
    const minTs = validTs.length > 0 ? Math.min(...validTs) : 0;
    const maxTs = validTs.length > 0 ? Math.max(...validTs) : 1;
    const tsSpan = Math.max(1, maxTs - minTs);
    const totalDur = Math.max(1, audioDuration || segments[S - 1].end);

    const msgNormPos = messages.map((_, i) => {
        const t = tsValues[i];
        if (!Number.isNaN(t) && validTs.length > 1) {
            return (t - minTs) / tsSpan;
        }
        return M > 1 ? i / (M - 1) : 0;
    });

    // DP alignment: match subset of messages to segments preserving order
    // dp[i][j] = best score aligning messages[0..i-1] with segments[0..j-1]
    const dp: number[][] = Array.from({ length: M + 1 }, () => Array(S + 1).fill(0));
    const choice: number[][] = Array.from({ length: M + 1 }, () => Array(S + 1).fill(0)); // 1=match, 2=skipMsg, 3=skipSeg

    for (let i = 1; i <= M; i++) {
        dp[i][0] = dp[i - 1][0] - 0.5;
        choice[i][0] = 2;
    }
    for (let j = 1; j <= S; j++) {
        dp[0][j] = dp[0][j - 1] - 0.2;
        choice[0][j] = 3;
    }

    for (let i = 1; i <= M; i++) {
        const msg = messages[i - 1];
        for (let j = 1; j <= S; j++) {
            const seg = segments[j - 1];
            const segNormPos = seg.start / totalDur;
            const posPenalty = Math.abs(msgNormPos[i - 1] - segNormPos) * 2.0;
            const roleScore = msg.role === seg.role ? 3.0 : -4.0;
            const matchScore = dp[i - 1][j - 1] + roleScore - posPenalty;
            const skipMsgScore = dp[i - 1][j] - 0.5;
            const skipSegScore = dp[i][j - 1] - 0.2;

            if (matchScore >= skipMsgScore && matchScore >= skipSegScore) {
                dp[i][j] = matchScore;
                choice[i][j] = 1;
            } else if (skipMsgScore >= skipSegScore) {
                dp[i][j] = skipMsgScore;
                choice[i][j] = 2;
            } else {
                dp[i][j] = skipSegScore;
                choice[i][j] = 3;
            }
        }
    }

    // Backtrack
    const matchedSegByMsg = new Array<number>(M).fill(-1);
    let i = M;
    let j = S;
    while (i > 0 && j > 0) {
        const c = choice[i][j];
        if (c === 1) {
            if (messages[i - 1].role === segments[j - 1].role) {
                matchedSegByMsg[i - 1] = j - 1;
            }
            i--;
            j--;
        } else if (c === 2) {
            i--;
        } else {
            j--;
        }
    }

    // Fill matched ranges and interpolate any unmatched messages monotonically
    for (let k = 0; k < M; k++) {
        const segIdx = matchedSegByMsg[k];
        if (segIdx !== -1) {
            result.set(messages[k].id, {
                start: segments[segIdx].start,
                end: segments[segIdx].end,
            });
        }
    }

    // Interpolate unmatched messages between nearest matched neighbors
    let lastEnd = 0;
    for (let k = 0; k < M; k++) {
        const existing = result.get(messages[k].id);
        if (existing) {
            lastEnd = existing.end;
            continue;
        }
        let nextStart = totalDur;
        for (let n = k + 1; n < M; n++) {
            const nextMatch = result.get(messages[n].id);
            if (nextMatch) {
                nextStart = nextMatch.start;
                break;
            }
        }
        const estStart = Math.min(nextStart, lastEnd + 0.1);
        const estEnd = Math.max(estStart, nextStart);
        result.set(messages[k].id, { start: estStart, end: estEnd });
        lastEnd = estStart;
    }

    return result;
}
