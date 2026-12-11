import Redis from "ioredis";

export type RealtimeEventType =
  | "connected"
  | "message:new"
  | "note:new"
  | "staff:mention"
  | "staff:availability_changed"
  | "chat:presence"
  | "callback:new"
  | "task:updated"
  | "message:status"
  | "conversation:updated"
  | "conversation:assigned"
  | "conversation:escalated"
  | "chat:escalated"
  | "conversation:resolved"
  | "staff:approval_changed"
  | "broadcast:progress"
  | "template:updated"
  | "backup:completed"
  | "queue:updated"
  | "call_queue:updated"
  | "enquiry:updated"
  | "justdial:updated"
  | "order:updated"
  | "quotation:updated"
  | "settings:updated"
  | "ai:training_updated"
  | "ai:log";

export interface RealtimeEvent<T = Record<string, unknown>> {
  id: string;
  type: RealtimeEventType;
  timestamp: string;
  payload: T;
}

type Listener = (event: RealtimeEvent) => void;

const SOCKET_PUBSUB_CHANNEL = "ccwa:realtime:events";

interface PubSubEnvelope {
  origin: string;
  event: RealtimeEvent;
}

class RealtimeSocketHub {
  private listeners = new Set<Listener>();
  private recentEvents: RealtimeEvent[] = [];
  private readonly maxRecent = 100;
  private readonly instanceId = `${process.pid}_${Math.random().toString(36).slice(2, 10)}`;
  private bridgeInitStarted = false;
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private pubReady = false;
  private subReady = false;
  private pendingPubQueue: string[] = [];

  private deliverLocal(event: RealtimeEvent): void {
    this.recentEvents.push(event);
    if (this.recentEvents.length > this.maxRecent) {
      this.recentEvents.shift();
    }

    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Never allow a single SSE client error to interrupt others
      }
    }
  }

  private ensureRedisBridge(): void {
    if (this.bridgeInitStarted) return;
    if (
      process.env.REDIS_DISABLED === "1" ||
      process.env.REDIS_DISABLED === "true"
    ) {
      return;
    }
    const redisUrl = String(process.env.REDIS_URL || "").trim();
    if (!redisUrl) return;

    this.bridgeInitStarted = true;
    try {
      const clientOpts = {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        connectTimeout: 450,
        commandTimeout: 800,
        retryStrategy(times: number) {
          return Math.min(1000 * Math.pow(2, Math.min(times - 1, 5)), 30_000);
        },
      };

      const pub = new Redis(redisUrl, clientOpts);
      const sub = new Redis(redisUrl, clientOpts);

      pub.on("error", () => {
        this.pubReady = false;
      });
      pub.on("close", () => {
        this.pubReady = false;
      });
      pub.on("ready", () => {
        this.pubReady = true;
        if (this.pendingPubQueue.length > 0 && this.pubClient) {
          const batch = this.pendingPubQueue.splice(0, this.pendingPubQueue.length);
          for (const raw of batch) {
            void this.pubClient.publish(SOCKET_PUBSUB_CHANNEL, raw).catch(() => {});
          }
        }
      });

      sub.on("error", () => {
        this.subReady = false;
      });
      sub.on("close", () => {
        this.subReady = false;
      });
      sub.on("ready", () => {
        this.subReady = true;
        void sub.subscribe(SOCKET_PUBSUB_CHANNEL).catch(() => {
          this.subReady = false;
        });
      });
      sub.on("message", (channel, raw) => {
        if (channel !== SOCKET_PUBSUB_CHANNEL || !raw) return;
        try {
          const parsed = JSON.parse(raw) as Partial<PubSubEnvelope>;
          if (!parsed || !parsed.event || parsed.origin === this.instanceId) {
            return;
          }
          this.deliverLocal(parsed.event);
        } catch {
          // Ignore malformed pubsub payload
        }
      });

      this.pubClient = pub;
      this.subClient = sub;
      void pub.connect().catch(() => {
        this.pubReady = false;
      });
      void sub.connect().catch(() => {
        this.subReady = false;
      });
    } catch {
      this.pubReady = false;
      this.subReady = false;
    }
  }

  subscribe(listener: Listener): () => void {
    this.ensureRedisBridge();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit<T = Record<string, unknown>>(type: RealtimeEventType, payload: T): RealtimeEvent<T> {
    const event: RealtimeEvent<T> = {
      id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      type,
      timestamp: new Date().toISOString(),
      payload,
    };

    this.deliverLocal(event as RealtimeEvent);
    this.ensureRedisBridge();

    const envelope: PubSubEnvelope = {
      origin: this.instanceId,
      event: event as RealtimeEvent,
    };
    const serialized = JSON.stringify(envelope);

    if (this.pubReady && this.pubClient) {
      void this.pubClient.publish(SOCKET_PUBSUB_CHANNEL, serialized).catch(() => {});
    } else if (this.bridgeInitStarted && this.pendingPubQueue.length < 100) {
      this.pendingPubQueue.push(serialized);
    }

    return event;
  }

  getConnectedCount(): number {
    return this.listeners.size;
  }

  getRecentEvents(limit = 25): RealtimeEvent[] {
    return this.recentEvents.slice(-limit).reverse();
  }

  isRedisBridgeConnected(): boolean {
    return this.pubReady && this.subReady;
  }
}

const globalForSockets = globalThis as unknown as {
  __ccWhatsappSocketHub?: RealtimeSocketHub;
};

export const socketHub: RealtimeSocketHub =
  globalForSockets.__ccWhatsappSocketHub ??
  (globalForSockets.__ccWhatsappSocketHub = new RealtimeSocketHub());
