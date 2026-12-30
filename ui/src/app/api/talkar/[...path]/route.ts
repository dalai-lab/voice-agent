/**
 * Server-side proxy for all Talkar service API calls.
 * 
 * The browser cannot call http://host.docker.internal:8002 directly because:
 *  1. It is not reachable from the user's machine (internal Docker network).
 *  2. Mixed Content rules block HTTP requests from an HTTPS page.
 * 
 * This proxy catches all /api/talkar/* requests, strips the /api/talkar prefix,
 * and forwards them to the internal Talkar service. The response is returned as-is.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerUser } from "@/lib/auth/server";

const TALKAR_INTERNAL_URL =
  process.env.TALKAR_SERVICE_URL || "http://host.docker.internal:8002";

async function proxy(request: NextRequest, method: string, path: string) {
  const search = request.nextUrl.search;
  const targetUrl = `${TALKAR_INTERNAL_URL}/${path}${search}`;

  if (
    path === "internal" ||
    path.startsWith("internal/") ||
    path.includes("/internal/")
  ) {
    return NextResponse.json(
      { detail: "Internal service routes are not accessible via browser proxy." },
      { status: 403 }
    );
  }

  const isHealthCheck = path === "health" || path.startsWith("health/");

  const user = await getServerUser();
  const userEmail = (user as any)?.primaryEmail || (user as any)?.email;

  const clientAuth = request.headers.get("authorization");

  // Security: Unauthenticated browser requests must NOT be proxied to Talkar,
  // preventing global admin privilege escalation and unauthorized service access.
  // Only public health checks are allowed without an authenticated user or client token.
  if (!isHealthCheck && !userEmail && !clientAuth) {
    return NextResponse.json(
      { detail: "Authentication required to access Talkar services." },
      { status: 401 }
    );
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  
  if (userEmail) {
    headers["X-Talkar-Email"] = userEmail;
  }
  const userId = (user as any)?.id;
  if (userId) {
    headers["X-Talkar-User-Id"] = String(userId);
  }

  // Security: Only inject TALKAR_BILLING_API_TOKEN when authenticated user context is present.
  // Never inject the service token on unauthenticated requests.
  if (clientAuth) {
    headers["Authorization"] = clientAuth;
  } else if (userEmail) {
    const serviceToken = (process.env.TALKAR_BILLING_API_TOKEN || "").trim();
    if (!serviceToken) {
      return NextResponse.json(
        { detail: "Talkar service authentication is not configured." },
        { status: 500 }
      );
    }
    headers["Authorization"] = `Bearer ${serviceToken}`;
  }

  const fetchOptions: any = {
    method,
    headers,
  };

  if (method !== "GET" && method !== "HEAD") {
    fetchOptions.body = request.body;
    fetchOptions.duplex = "half";
  }

  try {
    const upstream = await fetch(targetUrl, fetchOptions);
    const contentType = upstream.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const data = await upstream.json();
      return NextResponse.json(data, { status: upstream.status });
    }
    const text = await upstream.text();
    if (upstream.status >= 400) {
      return NextResponse.json(
        { detail: text || `Upstream service error (${upstream.status})` },
        { status: upstream.status }
      );
    }
    return new NextResponse(text, {
      status: upstream.status,
      headers: { "Content-Type": contentType || "text/plain" },
    });
  } catch (err) {
    console.error(`[talkar-proxy] Failed to reach ${targetUrl}:`, err);
    return NextResponse.json(
      { error: "Talkar service unreachable" },
      { status: 502 }
    );
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;
  return proxy(request, "GET", path.join("/"));
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;
  return proxy(request, "POST", path.join("/"));
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;
  return proxy(request, "PATCH", path.join("/"));
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;
  return proxy(request, "PUT", path.join("/"));
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;
  return proxy(request, "DELETE", path.join("/"));
}
