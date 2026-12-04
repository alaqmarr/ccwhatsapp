"use client";

type RealtimeListener = (ev: MessageEvent) => void;

interface SingletonRealtimeHub {
  es: EventSource | null;
  listenersByEvent: Map<string, Set<RealtimeListener>>;
  boundEventDispatchers: Map<string, (ev: Event) => void>;
  totalSubscribers: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempt: number;
  cleanupWindowSync: (() => void) | null;
}

function getHub(): SingletonRealtimeHub {
  const g = globalThis as unknown as { __ccRealtimeHub?: SingletonRealtimeHub };
  if (!g.__ccRealtimeHub) {
    g.__ccRealtimeHub = {
      es: null,
      listenersByEvent: new Map(),
      boundEventDispatchers: new Map(),
      totalSubscribers: 0,
      reconnectTimer: null,
      reconnectAttempt: 0,
      cleanupWindowSync: null,
    };
  }
  return g.__ccRealtimeHub;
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
  const handleWakeOrOnline = () => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      return;
    }
    if (hub.totalSubscribers === 0) return;
    const needsReconnect = !hub.es || hub.es.readyState === EventSource.CLOSED;
    if (needsReconnect) {
      ensureSocketConnected(hub);
    }
    dispatchSyntheticEvent(hub, "realtime:resync");
  };
  window.addEventListener("online", handleWakeOrOnline);
  document.addEventListener("visibilitychange", handleWakeOrOnline);
  hub.cleanupWindowSync = () => {
    window.removeEventListener("online", handleWakeOrOnline);
    document.removeEventListener("visibilitychange", handleWakeOrOnline);
    hub.cleanupWindowSync = null;
  };
}

function ensureSocketConnected(hub: SingletonRealtimeHub) {
  if (typeof window === "undefined" || typeof EventSource === "undefined") return;
  ensureWindowSyncAttached(hub);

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
  };
  es.onerror = () => {
    if (hub.es === es && es.readyState === EventSource.CLOSED) {
      teardownEventSource(hub);
      scheduleReconnect(hub);
    }
  };
  for (const eventName of hub.listenersByEvent.keys()) {
    ensureDispatcherForEvent(hub, eventName);
  }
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
