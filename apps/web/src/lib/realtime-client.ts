"use client";

import { redirectToLoginNow } from "@/components/AuthSessionGuard";

type RealtimeListener = (ev: MessageEvent) => void;
export type RealtimeConnectionStatus = "CONNECTED" | "RECONNECTING" | "OFFLINE";
type StatusListener = (status: RealtimeConnectionStatus) => void;

interface SingletonRealtimeHub {
  es: EventSource | null;
  listenersByEvent: Map<string, Set<RealtimeListener>>;
  boundEventDispatchers: Map<string, (ev: Event) => void>;
  statusListeners: Set<StatusListener>;
  connectionStatus: RealtimeConnectionStatus;
  totalSubscribers: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempt: number;
  hasOpenedOnce: boolean;
  wasDisconnected: boolean;
  lastAuthProbeAt: number;
  lastResyncAt: number;
  cleanupWindowSync: (() => void) | null;
}

function getHub(): SingletonRealtimeHub {
  const g = globalThis as unknown as { __ccRealtimeHub?: SingletonRealtimeHub };
  if (!g.__ccRealtimeHub) {
    g.__ccRealtimeHub = {
      es: null,
      listenersByEvent: new Map(),
      boundEventDispatchers: new Map(),
      statusListeners: new Set(),
      connectionStatus: "CONNECTED",
      totalSubscribers: 0,
      reconnectTimer: null,
      reconnectAttempt: 0,
      hasOpenedOnce: false,
      wasDisconnected: false,
      lastAuthProbeAt: 0,
      lastResyncAt: 0,
      cleanupWindowSync: null,
    };
  }
  return g.__ccRealtimeHub;
}

function notifyConnectionStatus(
  hub: SingletonRealtimeHub,
  nextStatus: RealtimeConnectionStatus
) {
  if (hub.connectionStatus === nextStatus) return;
  hub.connectionStatus = nextStatus;
  for (const listener of Array.from(hub.statusListeners)) {
    try {
      listener(nextStatus);
    } catch {
      // Isolate status listener errors
    }
  }
}

function dispatchSyntheticEvent(hub: SingletonRealtimeHub, eventName: string) {
  const set = hub.listenersByEvent.get(eventName);
  if (!set || set.size === 0) return;
  const ev = new MessageEvent(eventName, { data: "{}" });
  for (const listener of Array.from(set)) {
    try {
      listener(ev);
    } catch {
      // Isolate subscriber errors
    }
  }
}

function ensureDispatcherForEvent(hub: SingletonRealtimeHub, eventName: string) {
  if (eventName === "realtime:resync") return;
  if (!hub.es || hub.boundEventDispatchers.has(eventName)) return;
  const dispatch = (ev: Event) => {
    const set = hub.listenersByEvent.get(eventName);
    if (!set || set.size === 0) return;
    for (const listener of Array.from(set)) {
      try {
        listener(ev as MessageEvent);
      } catch {
        // Isolate subscriber errors from sibling listeners
      }
    }
  };
  hub.boundEventDispatchers.set(eventName, dispatch);
  hub.es.addEventListener(eventName, dispatch);
}

function teardownEventSource(hub: SingletonRealtimeHub) {
  if (hub.es) {
    for (const [evName, dispatch] of hub.boundEventDispatchers.entries()) {
      try {
        hub.es.removeEventListener(evName, dispatch);
      } catch {
        // Ignore cleanup errors
      }
    }
    try {
      hub.es.close();
    } catch {
      // Ignore close errors
    }
    hub.es = null;
  }
  hub.boundEventDispatchers.clear();
}

function scheduleReconnect(hub: SingletonRealtimeHub) {
  if (hub.reconnectTimer || hub.totalSubscribers === 0) return;
  const delayMs = hub.reconnectAttempt === 0 ? 2000 : 5000;
  hub.reconnectAttempt = Math.min(hub.reconnectAttempt + 1, 4);
  hub.reconnectTimer = setTimeout(() => {
    hub.reconnectTimer = null;
    if (hub.totalSubscribers > 0) {
      ensureSocketConnected(hub);
    }
  }, delayMs);
}

function ensureWindowSyncAttached(hub: SingletonRealtimeHub) {
  if (typeof window === "undefined" || hub.cleanupWindowSync) return;
  const handleOffline = () => {
    hub.wasDisconnected = true;
    notifyConnectionStatus(hub, "OFFLINE");
  };
  const handleWakeOrOnline = () => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      hub.wasDisconnected = true;
      notifyConnectionStatus(hub, "OFFLINE");
      return;
    }
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      return;
    }
    if (hub.totalSubscribers === 0 && hub.statusListeners.size === 0) return;
    const needsReconnect = !hub.es || hub.es.readyState === EventSource.CLOSED;
    if (needsReconnect) {
      notifyConnectionStatus(hub, "RECONNECTING");
      ensureSocketConnected(hub);
    } else if (hub.es?.readyState === EventSource.OPEN) {
      notifyConnectionStatus(hub, "CONNECTED");
    }
    const now = Date.now();
    if (now - hub.lastResyncAt >= 3000) {
      hub.lastResyncAt = now;
      dispatchSyntheticEvent(hub, "realtime:resync");
    }
  };
  window.addEventListener("offline", handleOffline);
  window.addEventListener("online", handleWakeOrOnline);
  document.addEventListener("visibilitychange", handleWakeOrOnline);
  hub.cleanupWindowSync = () => {
    window.removeEventListener("offline", handleOffline);
    window.removeEventListener("online", handleWakeOrOnline);
    document.removeEventListener("visibilitychange", handleWakeOrOnline);
    hub.cleanupWindowSync = null;
  };
}

function ensureSocketConnected(hub: SingletonRealtimeHub) {
  if (typeof window === "undefined" || typeof EventSource === "undefined") return;
  ensureWindowSyncAttached(hub);

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    notifyConnectionStatus(hub, "OFFLINE");
    return;
  }

  if (hub.es) {
    if (hub.es.readyState === EventSource.CLOSED) {
      teardownEventSource(hub);
    } else {
      return;
    }
  }

  if (hub.reconnectTimer) {
    clearTimeout(hub.reconnectTimer);
    hub.reconnectTimer = null;
  }

  const es = new EventSource("/api/realtime/stream");
  hub.es = es;
  es.onopen = () => {
    hub.reconnectAttempt = 0;
    const shouldResync = Boolean(hub.hasOpenedOnce && hub.wasDisconnected);
    hub.hasOpenedOnce = true;
    hub.wasDisconnected = false;
    notifyConnectionStatus(hub, "CONNECTED");
    if (shouldResync) {
      dispatchSyntheticEvent(hub, "realtime:resync");
    }
  };
  es.onerror = () => {
    hub.wasDisconnected = true;
    const isOffline =
      typeof navigator !== "undefined" && navigator.onLine === false;
    notifyConnectionStatus(hub, isOffline ? "OFFLINE" : "RECONNECTING");
    if (!isOffline) {
      const now = Date.now();
      if (now - hub.lastAuthProbeAt > 10_000) {
        hub.lastAuthProbeAt = now;
        void fetch("/api/shell-badges", { cache: "no-store" })
          .then((res) => {
            if (res.status === 401) {
              redirectToLoginNow();
            }
          })
          .catch(() => {});
      }
    }
    if (hub.es === es && es.readyState === EventSource.CLOSED) {
      teardownEventSource(hub);
      scheduleReconnect(hub);
    }
  };
  for (const eventName of hub.listenersByEvent.keys()) {
    ensureDispatcherForEvent(hub, eventName);
  }
}

export function getRealtimeConnectionStatus(): RealtimeConnectionStatus {
  return getHub().connectionStatus;
}

export function forceRealtimeReconnect(): void {
  const hub = getHub();
  if (hub.reconnectTimer) {
    clearTimeout(hub.reconnectTimer);
    hub.reconnectTimer = null;
  }
  teardownEventSource(hub);
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    notifyConnectionStatus(hub, "OFFLINE");
    return;
  }
  notifyConnectionStatus(hub, "RECONNECTING");
  ensureSocketConnected(hub);
  dispatchSyntheticEvent(hub, "realtime:resync");
}

export function subscribeRealtimeConnectionStatus(
  listener: StatusListener
): () => void {
  const hub = getHub();
  hub.statusListeners.add(listener);
  ensureWindowSyncAttached(hub);
  return () => {
    hub.statusListeners.delete(listener);
    if (hub.totalSubscribers === 0 && hub.statusListeners.size === 0) {
      if (hub.reconnectTimer) {
        clearTimeout(hub.reconnectTimer);
        hub.reconnectTimer = null;
      }
      hub.reconnectAttempt = 0;
      teardownEventSource(hub);
      hub.cleanupWindowSync?.();
    }
  };
}

/**
 * Subscribes to named SSE events over a single shared EventSource per browser tab,
 * preventing browser HTTP/1.1 6-connection pool exhaustion across dashboard widgets.
 */
export function subscribeRealtimeEvent(
  eventName: string,
  listener: RealtimeListener
): () => void {
  const hub = getHub();
  let set = hub.listenersByEvent.get(eventName);
  if (!set) {
    set = new Set();
    hub.listenersByEvent.set(eventName, set);
  }
  if (!set.has(listener)) {
    set.add(listener);
    hub.totalSubscribers += 1;
  }

  ensureSocketConnected(hub);
  ensureDispatcherForEvent(hub, eventName);

  return () => {
    const currentSet = hub.listenersByEvent.get(eventName);
    if (currentSet && currentSet.delete(listener)) {
      hub.totalSubscribers = Math.max(0, hub.totalSubscribers - 1);
      if (currentSet.size === 0) {
        hub.listenersByEvent.delete(eventName);
        const dispatch = hub.boundEventDispatchers.get(eventName);
        if (dispatch && hub.es) {
          hub.es.removeEventListener(eventName, dispatch);
        }
        hub.boundEventDispatchers.delete(eventName);
      }
    }
    if (hub.totalSubscribers === 0) {
      if (hub.reconnectTimer) {
        clearTimeout(hub.reconnectTimer);
        hub.reconnectTimer = null;
      }
      hub.reconnectAttempt = 0;
      teardownEventSource(hub);
      hub.cleanupWindowSync?.();
    }
  };
}

/**
 * Helper to unwrap `{ id, type, timestamp, payload }` emitted by @cc/sockets
 * back to its inner payload object cleanly.
 */
export function parseRealtimeEventPayload(ev: MessageEvent): Record<string, unknown> {
  try {
    const raw = JSON.parse(String(ev.data || "{}"));
    if (raw && typeof raw === "object" && raw.payload && typeof raw.payload === "object") {
      return raw.payload as Record<string, unknown>;
    }
    return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
