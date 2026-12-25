import { getSignedUrlApiV1S3SignedUrlGet } from "@/client/sdk.gen";

const SIGNED_URL_TTL_MS = 45 * 60 * 1000; // 45 minutes (signed URLs are valid 1h)
const memorySignedUrlCache = new Map<string, { url: string; expiresAt: number }>();
const inFlightSignedUrls = new Map<string, Promise<string | null>>();

function getCachedSignedUrl(cacheKey: string): string | null {
    const now = Date.now();
    const mem = memorySignedUrlCache.get(cacheKey);
    if (mem && mem.expiresAt > now) {
        return mem.url;
    }
    if (typeof window !== "undefined") {
        try {
            const raw = sessionStorage.getItem(`talkar_signed:${cacheKey}`);
            if (raw) {
                const parsed = JSON.parse(raw) as { url?: string; expiresAt?: number };
                if (parsed?.url && parsed?.expiresAt && parsed.expiresAt > now) {
                    memorySignedUrlCache.set(cacheKey, {
                        url: parsed.url,
                        expiresAt: parsed.expiresAt,
                    });
                    return parsed.url;
                }
                sessionStorage.removeItem(`talkar_signed:${cacheKey}`);
            }
        } catch {
            // ignore storage errors
        }
    }
    return null;
}

function setCachedSignedUrl(cacheKey: string, url: string) {
    const entry = { url, expiresAt: Date.now() + SIGNED_URL_TTL_MS };
    memorySignedUrlCache.set(cacheKey, entry);
    if (typeof window !== "undefined") {
        try {
            sessionStorage.setItem(`talkar_signed:${cacheKey}`, JSON.stringify(entry));
        } catch {
            // ignore quota errors
        }
    }
}

/**
 * Get a signed URL and download a file
 */
export async function downloadFile(url: string | null) {
    if (!url) return;

    try {
        const signed = await getSignedUrl(url, false);
        if (signed) {
            window.open(signed, '_blank');
        }
    } catch (error) {
        console.error('Error downloading file:', error);
    }
}

/**
 * Return a signed URL for a given S3 key without triggering a download.
 * Uses memory + sessionStorage caching and in-flight deduplication so repeat
 * opens, split-view toggles, and hover prefetches resolve instantaneously.
 */
export async function getSignedUrl(url: string | null, inline: boolean = false): Promise<string | null> {
    if (!url) return null;
    if (/^https?:\/\//i.test(url)) return url;

    const cacheKey = `${inline ? '1' : '0'}:${url}`;
    const cached = getCachedSignedUrl(cacheKey);
    if (cached) return cached;

    const existing = inFlightSignedUrls.get(cacheKey);
    if (existing) return existing;

    const req = (async () => {
        try {
            const response = await getSignedUrlApiV1S3SignedUrlGet({
                query: {
                    key: url,
                    inline: inline,
                },
            });

            if (response.data?.url) {
                const signed = response.data.url as string;
                setCachedSignedUrl(cacheKey, signed);
                return signed;
            }
        } catch (error) {
            console.error('Error getting signed URL:', error);
        } finally {
            inFlightSignedUrls.delete(cacheKey);
        }
        return null;
    })();

    inFlightSignedUrls.set(cacheKey, req);
    return req;
}

/**
 * Warm the signed URL cache in the background (e.g. on row hover).
 */
export function prefetchRecordingUrls(run: {
    recording_url?: string | null;
    user_recording_url?: string | null;
    bot_recording_url?: string | null;
}) {
    if (run.user_recording_url && run.bot_recording_url) {
        void getSignedUrl(run.user_recording_url, true);
        void getSignedUrl(run.bot_recording_url, true);
    } else if (run.recording_url) {
        void getSignedUrl(run.recording_url, true);
        void getSignedUrl(run.recording_url, false);
    }
}
