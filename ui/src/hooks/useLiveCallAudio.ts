"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { client } from "@/client/client.gen";
import { useAuth } from "@/lib/auth";

const WORKLET_CODE = `
class LiveDvrProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.chunks = [];
        this.totalSamples = 0;
        this.readIndex = 0; // global sample index
        this.chunkBaseIndex = 0; // global index of chunks[0][0]
        this.atLiveEdge = true;
        this.buffering = true;
        this.minBufferSamples = Math.floor(sampleRate * 0.2);
        this.maxDriftSamples = Math.floor(sampleRate * 0.8);
        this.targetLagSamples = Math.floor(sampleRate * 0.2);
        this.reportCounter = 0;

        this.port.onmessage = (e) => {
            const msg = e.data;
            if (!msg) return;
            if (msg.type === "chunk" && msg.samples) {
                this.chunks.push(msg.samples);
                this.totalSamples += msg.samples.length;
                if (this.atLiveEdge) {
                    const lag = this.totalSamples - this.readIndex;
                    if (lag > this.maxDriftSamples) {
                        this.readIndex = Math.max(0, this.totalSamples - this.targetLagSamples);
                    }
                }
            } else if (msg.type === "seek") {
                const target = Math.max(0, Math.min(this.totalSamples, msg.sampleIndex || 0));
                this.readIndex = target;
                this.atLiveEdge = this.totalSamples - target <= this.targetLagSamples * 1.5;
                this.buffering = false;
                this.port.postMessage({
                    type: "pos",
                    readSamples: this.readIndex,
                    totalSamples: this.totalSamples,
                    atLiveEdge: this.atLiveEdge,
                });
            } else if (msg.type === "jumpToLive") {
                this.atLiveEdge = true;
                this.readIndex = Math.max(0, this.totalSamples - this.targetLagSamples);
                this.buffering = (this.totalSamples - this.readIndex) < this.minBufferSamples;
            }
        };
    }

    _readSampleAt(globalIdx) {
        let offset = 0;
        for (let i = 0; i < this.chunks.length; i++) {
            const c = this.chunks[i];
            if (globalIdx < offset + c.length) {
                return c[globalIdx - offset];
            }
            offset += c.length;
        }
        return 0;
    }

    process(_inputs, outputs) {
        const output = outputs[0];
        if (!output || output.length === 0) return true;
        const channel = output[0];

        const avail = this.totalSamples - this.readIndex;
        if (this.buffering) {
            if (avail >= this.minBufferSamples) {
                this.buffering = false;
            } else {
                channel.fill(0);
                return true;
            }
        }

        if (avail <= 0) {
            channel.fill(0);
            if (this.atLiveEdge) {
                this.buffering = true;
            }
            return true;
        }

        let pos = this.readIndex;
        // Find starting chunk once per render quantum (128 samples)
        let chunkIdx = 0;
        let chunkStart = 0;
        while (chunkIdx < this.chunks.length && chunkStart + this.chunks[chunkIdx].length <= pos) {
            chunkStart += this.chunks[chunkIdx].length;
            chunkIdx++;
        }

        for (let i = 0; i < channel.length; i++) {
            if (pos >= this.totalSamples || chunkIdx >= this.chunks.length) {
                channel[i] = 0;
                continue;
            }
            const chunk = this.chunks[chunkIdx];
            const localIdx = pos - chunkStart;
            channel[i] = chunk[localIdx];
            pos++;
            if (localIdx + 1 >= chunk.length) {
                chunkStart += chunk.length;
                chunkIdx++;
            }
        }

        this.readIndex = pos;

        this.reportCounter++;
        if (this.reportCounter >= 38) { // ~100ms at 16kHz (128 * 38 / 16000)
            this.reportCounter = 0;
            this.port.postMessage({
                type: "pos",
                readSamples: this.readIndex,
                totalSamples: this.totalSamples,
                atLiveEdge: this.atLiveEdge,
            });
        }
        return true;
    }
}
registerProcessor("live-dvr-processor", LiveDvrProcessor);
`;

function int16ToResampledFloat32(
    pcmBytes: ArrayBuffer,
    srcRate: number,
    dstRate: number
): Float32Array {
    const int16 = new Int16Array(pcmBytes);
    if (srcRate === dstRate || int16.length === 0) {
        const out = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) {
            out[i] = int16[i] / 32768;
        }
        return out;
    }
    const ratio = srcRate / dstRate;
    const outLen = Math.max(1, Math.floor(int16.length / ratio));
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
        const srcPos = i * ratio;
        const idx0 = Math.floor(srcPos);
        const idx1 = Math.min(int16.length - 1, idx0 + 1);
        const frac = srcPos - idx0;
        const s0 = int16[idx0] / 32768;
        const s1 = int16[idx1] / 32768;
        out[i] = s0 + (s1 - s0) * frac;
    }
    return out;
}

function buildLiveAudioWsUrl(
    workflowId: number | string,
    runId: number | string,
    token: string | null
): string {
    const rawBase = (client.getConfig().baseUrl || "").replace(/\/$/, "");
    let wsBase: string;
    if (rawBase.startsWith("https://")) {
        wsBase = `wss://${rawBase.slice(8)}`;
    } else if (rawBase.startsWith("http://")) {
        wsBase = `ws://${rawBase.slice(7)}`;
    } else if (typeof window !== "undefined") {
        const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
        wsBase = `${proto}//${window.location.host}${rawBase}`;
    } else {
        wsBase = rawBase;
    }
    const qs = token ? `?token=${encodeURIComponent(token)}` : "";
    return `${wsBase}/api/v1/workflow/${workflowId}/runs/${runId}/live-audio${qs}`;
}

interface UseLiveCallAudioOptions {
    workflowId?: number | string | null;
    runId?: number | string | null;
    enabled: boolean;
    onCallEnded?: () => void;
}

export function useLiveCallAudio({
    workflowId,
    runId,
    enabled,
    onCallEnded,
}: UseLiveCallAudioOptions) {
    const { getAccessToken } = useAuth();
    const [listening, setListening] = useState(false);
    const [isConnected, setIsConnected] = useState(false);
    const [dvrStartSec, setDvrStartSec] = useState(0);
    const [dvrPlaybackSec, setDvrPlaybackSec] = useState(0);
    const [dvrDurationSec, setDvrDurationSec] = useState(0);
    const [isAtLiveEdge, setIsAtLiveEdge] = useState(true);

    const ctxRef = useRef<AudioContext | null>(null);
    const workletRef = useRef<AudioWorkletNode | null>(null);
    const wsRef = useRef<WebSocket | null>(null);
    const srcSampleRateRef = useRef<number>(16000);
    const dstSampleRateRef = useRef<number>(16000);
    const hasAudioFormatRef = useRef<boolean>(false);
    const onCallEndedRef = useRef(onCallEnded);
    onCallEndedRef.current = onCallEnded;

    const cleanup = useCallback(() => {
        if (wsRef.current) {
            try {
                wsRef.current.close();
            } catch {
                // ignore
            }
            wsRef.current = null;
        }
        if (workletRef.current) {
            try {
                workletRef.current.disconnect();
            } catch {
                // ignore
            }
            workletRef.current = null;
        }
        if (ctxRef.current) {
            try {
                void ctxRef.current.close();
            } catch {
                // ignore
            }
            ctxRef.current = null;
        }
        setIsConnected(false);
        setDvrPlaybackSec(0);
        setDvrDurationSec(0);
        setIsAtLiveEdge(true);
        hasAudioFormatRef.current = false;
    }, []);

    const stopListening = useCallback(() => {
        setListening(false);
        cleanup();
    }, [cleanup]);

    // Auto-stop when call ends or run switches
    useEffect(() => {
        if (!enabled) {
            setListening(false);
            cleanup();
        }
    }, [enabled, runId, cleanup]);

    useEffect(() => {
        return () => cleanup();
    }, [cleanup]);

    const startListening = useCallback(async () => {
        if (!enabled || !workflowId || !runId) return;
        cleanup();
        setListening(true);

        try {
            let ctx: AudioContext;
            try {
                ctx = new AudioContext({ sampleRate: 16000 });
            } catch {
                ctx = new AudioContext();
            }
            if (ctx.state === "suspended") {
                await ctx.resume();
            }
            ctxRef.current = ctx;
            dstSampleRateRef.current = ctx.sampleRate;

            const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
            const blobUrl = URL.createObjectURL(blob);
            try {
                await ctx.audioWorklet.addModule(blobUrl);
            } finally {
                URL.revokeObjectURL(blobUrl);
            }

            const node = new AudioWorkletNode(ctx, "live-dvr-processor");
            node.connect(ctx.destination);
            node.port.onmessage = (e) => {
                const msg = e.data;
                if (msg?.type === "pos") {
                    const rate = dstSampleRateRef.current || 16000;
                    setDvrPlaybackSec(msg.readSamples / rate);
                    setDvrDurationSec(msg.totalSamples / rate);
                    setIsAtLiveEdge(Boolean(msg.atLiveEdge));
                }
            };
            workletRef.current = node;

            const token = await getAccessToken();
            if (!ctxRef.current) return;

            const wsUrl = buildLiveAudioWsUrl(workflowId, runId, token);
            const ws = new WebSocket(wsUrl);
            ws.binaryType = "arraybuffer";
            wsRef.current = ws;

            ws.onopen = () => {
                setIsConnected(true);
            };

            ws.onmessage = (event) => {
                if (typeof event.data === "string") {
                    try {
                        const meta = JSON.parse(event.data);
                        if (meta.type === "audio_format") {
                            srcSampleRateRef.current = Number(meta.sample_rate) || 16000;
                            if (!hasAudioFormatRef.current) {
                                hasAudioFormatRef.current = true;
                                setDvrStartSec((Number(meta.start_offset_ms) || 0) / 1000);
                            }
                        } else if (meta.type === "call_ended") {
                            setListening(false);
                            cleanup();
                            onCallEndedRef.current?.();
                        }
                    } catch {
                        // ignore malformed control frame
                    }
                    return;
                }

                if (event.data instanceof ArrayBuffer && workletRef.current) {
                    const float32 = int16ToResampledFloat32(
                        event.data,
                        srcSampleRateRef.current,
                        dstSampleRateRef.current
                    );
                    workletRef.current.port.postMessage(
                        { type: "chunk", samples: float32 },
                        [float32.buffer]
                    );
                }
            };

            ws.onclose = () => {
                setIsConnected(false);
            };

            ws.onerror = () => {
                setIsConnected(false);
            };
        } catch {
            setListening(false);
            cleanup();
        }
    }, [enabled, workflowId, runId, getAccessToken, cleanup]);

    const seekToCallTime = useCallback(
        (targetCallSec: number) => {
            if (!workletRef.current) return;
            const dvrSec = Math.max(0, targetCallSec - dvrStartSec);
            const sampleIndex = Math.floor(dvrSec * (dstSampleRateRef.current || 16000));
            workletRef.current.port.postMessage({ type: "seek", sampleIndex });
            setDvrPlaybackSec(dvrSec);
        },
        [dvrStartSec]
    );

    const jumpToLive = useCallback(() => {
        if (!workletRef.current) return;
        workletRef.current.port.postMessage({ type: "jumpToLive" });
        setIsAtLiveEdge(true);
    }, []);

    return {
        listening,
        isConnected,
        dvrStartSec,
        liveEdgeSec: dvrStartSec + dvrDurationSec,
        callCurrentTimeSec: dvrStartSec + dvrPlaybackSec,
        isAtLiveEdge,
        startListening,
        stopListening,
        seekToCallTime,
        jumpToLive,
    };
}
