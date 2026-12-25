const memoryCache = new Map<string, unknown>();

export function getSwrCache<T>(key: string): T | null {
    if (memoryCache.has(key)) {
        return memoryCache.get(key) as T;
    }
    if (typeof window === "undefined") return null;
    try {
        const raw = window.sessionStorage.getItem(`swr:${key}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as T;
        memoryCache.set(key, parsed);
        return parsed;
    } catch {
        return null;
    }
}

export function setSwrCache<T>(key: string, value: T): void {
    memoryCache.set(key, value);
    if (typeof window === "undefined") return;
    try {
        window.sessionStorage.setItem(`swr:${key}`, JSON.stringify(value));
    } catch {
        // ignore quota errors
    }
}

export function removeSwrCache(key: string): void {
    memoryCache.delete(key);
    if (typeof window === "undefined") return;
    try {
        window.sessionStorage.removeItem(`swr:${key}`);
    } catch {
        // ignore
    }
}

export interface AudioPlaybackHandoff {
    runId: number;
    currentTime: number;
    isPlaying: boolean;
    ts: number;
}

let pendingAudioHandoff: AudioPlaybackHandoff | null = null;

export function setAudioHandoff(state: AudioPlaybackHandoff | null): void {
    pendingAudioHandoff = state;
}

export function consumeAudioHandoff(runId: number): AudioPlaybackHandoff | null {
    const current = pendingAudioHandoff;
    pendingAudioHandoff = null;
    if (!current || current.runId !== runId) return null;
    if (Date.now() - current.ts > 15000) return null;
    return current;
}
