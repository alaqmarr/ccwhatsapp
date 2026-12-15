"use client";

import { useEffect, useRef } from "react";

export type UrlSyncMode = "push" | "replace";

export function getClientSearchParams(): URLSearchParams {
  if (typeof window === "undefined") {
    return new URLSearchParams();
  }
  return new URLSearchParams(window.location.search);
}

export function readUrlParam(key: string): string | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get(key);
  if (raw === null) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function buildUpdatedUrl(
  currentPathname: string,
  currentSearch: string,
  currentHash: string,
  patch: Record<string, string | null | undefined>
): string {
  const cleanSearch = currentSearch.startsWith("?")
    ? currentSearch.slice(1)
    : currentSearch;
  const params = new URLSearchParams(cleanSearch);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined || String(v).trim() === "") {
      params.delete(k);
    } else {
      params.set(k, String(v));
    }
  }
  const qs = params.toString();
  return `${currentPathname}${qs ? `?${qs}` : ""}${currentHash || ""}`;
}

export function syncUrlParams(
  patch: Record<string, string | null | undefined>,
  mode: UrlSyncMode = "replace"
): boolean {
  if (typeof window === "undefined") return false;
  const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const nextFull = buildUpdatedUrl(
    window.location.pathname,
    window.location.search,
    window.location.hash,
    patch
  );
  if (nextFull === currentFull) return false;

  try {
    if (mode === "push") {
      window.history.pushState(window.history.state, "", nextFull);
    } else {
      window.history.replaceState(window.history.state, "", nextFull);
    }
    return true;
  } catch {
    return false;
  }
}

export function usePopstateSync(
  onPopState: (params: URLSearchParams) => void
): void {
  const cbRef = useRef(onPopState);
  cbRef.current = onPopState;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = () => {
      cbRef.current(new URLSearchParams(window.location.search));
    };
    window.addEventListener("popstate", handler);
    return () => window.removeEventListener("popstate", handler);
  }, []);
}

export function useUrlParamState(
  key: string,
  value: string | null,
  onRestore: (next: string | null) => void,
  opts?: {
    mode?: UrlSyncMode;
    closeMode?: UrlSyncMode;
    skipInitialSync?: boolean;
  }
): void {
  const mode = opts?.mode ?? "push";
  const closeMode = opts?.closeMode ?? "replace";
  const skipInitialSync = opts?.skipInitialSync ?? false;

  const onRestoreRef = useRef(onRestore);
  onRestoreRef.current = onRestore;

  const mountedRef = useRef(false);
  const fromPopstateRef = useRef(false);
  const lastValueRef = useRef<string | null>(value);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const initialFromUrl = readUrlParam(key);
    mountedRef.current = true;
    let resetTimer: number | null = null;
    if (initialFromUrl !== null && initialFromUrl !== value) {
      fromPopstateRef.current = true;
      lastValueRef.current = initialFromUrl;
      onRestoreRef.current(initialFromUrl);
      resetTimer = window.setTimeout(() => {
        fromPopstateRef.current = false;
      }, 0);
    } else if (!skipInitialSync && value) {
      syncUrlParams({ [key]: value }, "replace");
    }
    return () => {
      if (resetTimer !== null) window.clearTimeout(resetTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const popstateResetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (popstateResetTimerRef.current !== null) {
        window.clearTimeout(popstateResetTimerRef.current);
      }
    };
  }, []);

  usePopstateSync((params) => {
    const raw = params.get(key);
    const next = raw && raw.trim() ? raw.trim() : null;
    if (next !== lastValueRef.current) {
      fromPopstateRef.current = true;
      lastValueRef.current = next;
      if (popstateResetTimerRef.current !== null) {
        window.clearTimeout(popstateResetTimerRef.current);
      }
      popstateResetTimerRef.current = window.setTimeout(() => {
        fromPopstateRef.current = false;
        popstateResetTimerRef.current = null;
      }, 0);
    }
    onRestoreRef.current(next);
  });

  useEffect(() => {
    if (!mountedRef.current) return;
    if (fromPopstateRef.current) {
      fromPopstateRef.current = false;
      lastValueRef.current = value;
      return;
    }
    if (value === lastValueRef.current) return;
    lastValueRef.current = value;
    if (value && value.trim()) {
      syncUrlParams({ [key]: value.trim() }, mode);
    } else {
      syncUrlParams({ [key]: null }, closeMode);
    }
  }, [key, value, mode, closeMode]);
}
