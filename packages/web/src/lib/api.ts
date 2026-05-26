// ---- CSRF helper ---------------------------------------------------------

export function csrfToken(): string {
  const m = /(?:^|;\s*)csrf_token=([^;]+)/.exec(document.cookie);
  return m?.[1] ? decodeURIComponent(m[1]) : "";
}

// ---- Access/TLS admin ---------------------------------------------------

export interface AccessReconfigureRequest {
  accessMode: "lan" | "public";
  /** Required when accessMode === "public". */
  publicTlsMode?: "public-alpn" | "dns-01";
  tlsEmail?: string;
  dnsProvider?: string;
  dnsEnvVars?: Record<string, string>;
  noRollback?: boolean;
}

/**
 * Open an SSE stream against /api/admin/access/reconfigure. Yields events as
 * the server emits them. Caller closes via the AbortController on the
 * optional `signal` arg.
 */
export async function* streamAccessReconfigure(
  req: AccessReconfigureRequest,
  signal?: AbortSignal,
): AsyncIterable<{ event: string; data: string }> {
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken() },
    body: JSON.stringify(req),
    credentials: "include",
  };
  if (signal) init.signal = signal;
  const res = await fetch("/api/admin/access/reconfigure", init);
  if (!res.body) throw new Error("no SSE body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep;
    while ((sep = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const lines = block.split("\n");
      const event = lines.find((l) => l.startsWith("event: "))?.slice(7) ?? "log";
      const data = lines
        .filter((l) => l.startsWith("data: "))
        .map((l) => l.slice(6))
        .join("\n");
      yield { event, data };
    }
  }
}

export async function accessTest(): Promise<{ ok: boolean; [k: string]: unknown }> {
  const res = await fetch("/api/admin/access/test", {
    method: "POST",
    headers: { "X-CSRF-Token": csrfToken() },
    credentials: "include",
  });
  return res.json();
}

export interface TlsHealthResponse {
  ok: boolean;
  domain: string;
  resolver: "public-alpn" | "dns-01" | "self-ca" | "default-fallback" | "lan" | "unknown";
  issuer: string;
  notBefore: string;
  notAfter: string;
  daysToExpiry: number | null;
  warnings: string[];
}

export interface HealthResponse {
  status: string;
  sha?: string;
  startedAt?: string;
  tls?: TlsHealthResponse;
}

export async function getHealth(): Promise<HealthResponse> {
  const res = await fetch("/api/health", { credentials: "include" });
  return res.json();
}

// ---- generic API helper -------------------------------------------------

/** Fetch wrapper that includes credentials, handles 401 globally, and injects CSRF token. */
export async function api(
  path: string,
  options?: RequestInit,
): Promise<Response> {
  // `cache: "no-store"` is critical for polling endpoints like
  // /api/admin/version. Without it, the browser's HTTP heuristic cache
  // can serve a stale response for minutes even though the server has
  // moved on — the update modal's "Restarting server" detection
  // silently stalls because `info.current.sha` never updates.
  const method = (options?.method ?? "GET").toUpperCase();
  const headers = new Headers(options?.headers);
  if (method !== "GET" && method !== "HEAD") {
    const t = csrfToken();
    if (t) headers.set("X-CSRF-Token", t);
  }
  const res = await fetch(path, {
    ...options,
    headers,
    credentials: "include",
    cache: "no-store",
  });
  if (res.status === 401) {
    // Force reload to show login page
    window.location.reload();
    throw new Error("Unauthorized");
  }
  return res;
}
