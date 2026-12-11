import { cookies, headers } from "next/headers";
import { SESSION_COOKIE_NAME } from "@cc/auth";
import { isPostgresDatabaseActive } from "@cc/database";

function resolveLoopbackPort(hostHeader: string | null): string {
  const envPort = String(process.env.PORT || "").trim();
  if (/^\d{2,5}$/.test(envPort)) {
    const n = Number(envPort);
    if (n > 0 && n <= 65535) return envPort;
  }
  if (hostHeader) {
    const trimmed = hostHeader.trim();
    const match = trimmed.match(/^(?:127\.0\.0\.1|localhost|\[::1\]):(\d{2,5})$/i);
    if (match?.[1]) {
      const n = Number(match[1]);
      if (n > 0 && n <= 65535) return match[1];
    }
  }
  return "3007";
}

/**
 * Fetches an authenticated internal Go route handler over loopback (`127.0.0.1`) during SSR
 * when PostgreSQL + Go routes are active, falling back cleanly to the TypeScript loader on
 * SQLite mode or if the HTTP server is unavailable.
 */
export async function fetchGoApiOnServer<T>(
  pathWithQuery: string,
  fallback: () => Promise<T>,
  opts?: { timeoutMs?: number }
): Promise<T> {
  if (process.env.CC_DISABLE_GO_SSR === "1" || !isPostgresDatabaseActive()) {
    return fallback();
  }

  let cookieHeader = "";
  let authHeader = "";
  let hostHeader: string | null = null;
  try {
    const [hdrs, cookieStore] = await Promise.all([headers(), cookies()]);
    hostHeader = hdrs.get("host");
    authHeader = hdrs.get("authorization") || hdrs.get("Authorization") || "";
    const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    const rawCookie = hdrs.get("cookie") || "";
    cookieHeader = rawCookie || (token ? `${SESSION_COOKIE_NAME}=${token}` : "");
  } catch {
    return fallback();
  }

  if (!cookieHeader && !authHeader) {
    return fallback();
  }

  const port = resolveLoopbackPort(hostHeader);
  const reqHeaders: Record<string, string> = {
    accept: "application/json",
    "x-cc-ssr-internal": "1",
  };
  if (cookieHeader) reqHeaders.cookie = cookieHeader;
  if (authHeader) reqHeaders.authorization = authHeader;

  try {
    const res = await fetch(`http://127.0.0.1:${port}${pathWithQuery}`, {
      method: "GET",
      headers: reqHeaders,
      cache: "no-store",
      signal: AbortSignal.timeout(opts?.timeoutMs ?? 12_000),
    });
    if (!res.ok) {
      return fallback();
    }
    const json = (await res.json()) as Record<string, unknown> | null;
    if (!json || typeof json !== "object" || json.ok === false) {
      return fallback();
    }
    return json as T;
  } catch {
    return fallback();
  }
}
