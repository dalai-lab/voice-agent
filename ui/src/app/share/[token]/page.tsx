import type { Metadata } from "next";

import { getServerBackendUrl } from "@/lib/apiClient";
import { getDispositionBadge } from "@/lib/dispositionLabels";

import { SharedCallView, type PublicSharedCallData } from "./SharedCallView";

export const dynamic = "force-dynamic";

async function fetchSharedCall(token: string): Promise<{
    data: PublicSharedCallData | null;
    errorStatus: number | null;
    errorMessage: string | null;
}> {
    try {
        const backendUrl = getServerBackendUrl().replace(/\/$/, "");
        const res = await fetch(
            `${backendUrl}/api/v1/public/share/call/${encodeURIComponent(token)}`,
            { cache: "no-store" }
        );
        if (!res.ok) {
            let detail: string | null = null;
            try {
                const body = await res.json();
                detail = body?.detail ?? null;
            } catch {
                // ignore
            }
            return { data: null, errorStatus: res.status, errorMessage: detail };
        }
        const data = (await res.json()) as PublicSharedCallData;
        return { data, errorStatus: null, errorMessage: null };
    } catch {
        return {
            data: null,
            errorStatus: 500,
            errorMessage: "Unable to load shared call recording",
        };
    }
}

export async function generateMetadata({
    params,
}: {
    params: Promise<{ token: string }>;
}): Promise<Metadata> {
    const { token } = await params;
    const { data, errorStatus } = await fetchSharedCall(token);

    if (!data) {
        return {
            title: errorStatus === 410 ? "Expired Call Link · Talkar" : "Shared Call · Talkar",
            description:
                errorStatus === 410
                    ? "This shared call recording link has expired."
                    : "Listen to this shared AI voice call recording and transcript on Talkar.",
        };
    }

    const badge = getDispositionBadge(data.disposition || "completed");
    const contact = data.contact_name || data.phone_number || `Call #${data.run_id}`;
    const durationText =
        data.duration_seconds && data.duration_seconds > 0
            ? `${Math.floor(data.duration_seconds / 60)}m ${Math.floor(data.duration_seconds % 60)}s`
            : null;

    const title = `${contact} · ${badge.label} | Talkar`;
    const description = [
        durationText ? `Duration: ${durationText}` : null,
        data.workflow_name ? `Agent: ${data.workflow_name}` : null,
        data.outcome_summary || "Listen to the call recording, transcript, and call details.",
    ]
        .filter(Boolean)
        .join(" · ");

    return {
        title,
        description,
        openGraph: {
            title,
            description,
            type: "website",
            siteName: "Talkar",
        },
        twitter: {
            card: "summary",
            title,
            description,
        },
    };
}

export default async function PublicSharePage({
    params,
}: {
    params: Promise<{ token: string }>;
}) {
    const { token } = await params;
    const { data, errorStatus, errorMessage } = await fetchSharedCall(token);

    return (
        <SharedCallView
            token={token}
            initialData={data}
            errorStatus={errorStatus}
            errorMessage={errorMessage}
        />
    );
}
