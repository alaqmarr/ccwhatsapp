"use client";

import { useEffect } from "react";

const AUTH_EXEMPT_API_PREFIXES = [
  "/api/auth/",
  "/api/version",
  "/api/setup",
  "/api/tracking/",
  "/api/webhooks/",
  "/api/utm-analytics/collect",
];

const PUBLIC_OR_AUTH_PATHS = [
  "/login",
  "/app-login",
  "/register",
  "/setup",
  "/onboarding",
  "/track",
  "/tracking",
  "/rate",
];

let isRedirectingToLogin = false;

export function redirectToLoginNow(): boolean {
  if (typeof window === "undefined") return false;
  const pathname = window.location.pathname || "/";
  for (const prefix of PUBLIC_OR_AUTH_PATHS) {
    if (pathname === prefix || pathname.startsWith(prefix + "/")) {
      return false;
    }
  }
  if (isRedirectingToLogin) return true;
  isRedirectingToLogin = true;
  const currentTarget = pathname + (window.location.search || "");
  const loginUrl =
    currentTarget && currentTarget.startsWith("/") && !currentTarget.startsWith("//")
      ? `/login?next=${encodeURIComponent(currentTarget)}`
      : "/login";
  window.location.replace(loginUrl);
  return true;
}

function resolveRequestPathname(input: RequestInfo | URL): string | null {
  try {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof URL
        ? input.href
        : input.url;
    if (!raw) return null;
    const parsed = new URL(raw, window.location.origin);
    if (parsed.origin !== window.location.origin) return null;
    return parsed.pathname;
  } catch {
    return null;
  }
}

function shouldWatchApiPath(pathname: string | null): boolean {
  if (!pathname || !pathname.startsWith("/api/")) return false;
  for (const exempt of AUTH_EXEMPT_API_PREFIXES) {
    if (pathname === exempt || pathname.startsWith(exempt)) {
      return false;
    }
  }
  return true;
}

const FETCH_PATCHED_KEY = "__ccAuthFetchPatched";
const RAW_FETCH_KEY = "__ccRawFetch";

/**
 * Intercepts 401 responses from protected dashboard API routes so an expired
 * session navigates immediately to `/login` instead of rendering UI error states.
 */
export function AuthSessionGuard() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const win = window as unknown as Record<string, unknown>;
    if (win[FETCH_PATCHED_KEY]) return;

    const rawFetch = window.fetch.bind(window);
    win[RAW_FETCH_KEY] = rawFetch;
    win[FETCH_PATCHED_KEY] = true;

    window.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> => {
      const apiPath = resolveRequestPathname(input);
      const res = await rawFetch(input, init);
      if (res.status === 401 && shouldWatchApiPath(apiPath)) {
        const willNavigate = redirectToLoginNow();
        if (!willNavigate) {
          return res;
        }
        // Hold callers briefly while hard browser navigation replaces the page,
        // but settle cleanly on abort or fallback timeout so callers never leak/hang.
        return await new Promise<Response>((resolve, reject) => {
          if (init?.signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
          }
          const timer = window.setTimeout(() => resolve(res), 8000);
          init?.signal?.addEventListener(
            "abort",
            () => {
              window.clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true }
          );
        });
      }
      return res;
    }) as typeof window.fetch;

    return () => {
      if (win[RAW_FETCH_KEY]) {
        window.fetch = win[RAW_FETCH_KEY] as typeof window.fetch;
        win[FETCH_PATCHED_KEY] = false;
      }
    };
  }, []);

  return null;
}
