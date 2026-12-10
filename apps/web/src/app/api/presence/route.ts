import { NextResponse } from "next/server";
import Redis from "ioredis";
import { socketHub } from "@cc/sockets";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export interface ChatPresenceViewer {
  userId: string;
  userName: string;
  state: "VIEWING" | "TYPING";
  updatedAt: number;
}

const PRESENCE_TTL_MS = 25_000;
const PRESENCE_REDIS_TTL_SECONDS = 35;

interface PresenceRedisState {
  initStarted: boolean;
  ready: boolean;
  client: Redis | null;
}

const globalPresence = globalThis as unknown as {
  __ccChatPresenceStore?: Map<string, Map<string, ChatPresenceViewer>>;
  __ccChatPresenceRedis?: PresenceRedisState;
};

function getStore(): Map<string, Map<string, ChatPresenceViewer>> {
  if (!globalPresence.__ccChatPresenceStore) {
    globalPresence.__ccChatPresenceStore = new Map();
  }
  return globalPresence.__ccChatPresenceStore;
}

function getPresenceRedisClient(): Redis | null {
  if (
    process.env.REDIS_DISABLED === "1" ||
    process.env.REDIS_DISABLED === "true"
  ) {
    return null;
  }
  const redisUrl = String(process.env.REDIS_URL || "").trim();
  if (!redisUrl) return null;

  if (!globalPresence.__ccChatPresenceRedis) {
    globalPresence.__ccChatPresenceRedis = {
      initStarted: false,
      ready: false,
      client: null,
    };
  }
  const state = globalPresence.__ccChatPresenceRedis;
  if (!state.initStarted) {
    state.initStarted = true;
    try {
      const client = new Redis(redisUrl, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        connectTimeout: 450,
        commandTimeout: 800,
        retryStrategy(times: number) {
          return Math.min(1000 * Math.pow(2, Math.min(times - 1, 5)), 30_000);
        },
      });
      client.on("error", () => {
        state.ready = false;
      });
      client.on("close", () => {
        state.ready = false;
      });
      client.on("ready", () => {
        state.ready = true;
      });
      state.client = client;
      void client.connect().catch(() => {
        state.ready = false;
      });
    } catch {
      state.ready = false;
    }
  }
  return state.ready ? state.client : null;
}

function buildPresenceKey(conversationId: string): string {
  return `ccwa:presence:${conversationId}`;
}

function getActiveViewersLocal(
  conversationId: string,
  nowMs = Date.now()
): ChatPresenceViewer[] {
  const store = getStore();
  const map = store.get(conversationId);
  if (!map) return [];
  const active: ChatPresenceViewer[] = [];
  for (const [uid, entry] of map.entries()) {
    if (nowMs - entry.updatedAt > PRESENCE_TTL_MS) {
      map.delete(uid);
      continue;
    }
    active.push(entry);
  }
  if (map.size === 0) {
    store.delete(conversationId);
  }
  return active;
}

function syncLocalPresenceSnapshot(
  conversationId: string,
  viewers: ChatPresenceViewer[]
): void {
  const store = getStore();
  if (viewers.length === 0) {
    store.delete(conversationId);
    return;
  }
  const map = new Map<string, ChatPresenceViewer>();
  for (const viewer of viewers) {
    map.set(viewer.userId, viewer);
  }
  store.set(conversationId, map);
}

async function getActiveViewers(
  conversationId: string,
  nowMs = Date.now()
): Promise<ChatPresenceViewer[]> {
  const redis = getPresenceRedisClient();
  if (redis) {
    try {
      const key = buildPresenceKey(conversationId);
      const rawMap = await redis.hgetall(key);
      const active: ChatPresenceViewer[] = [];
      const expiredFields: string[] = [];

      for (const [uid, rawJson] of Object.entries(rawMap)) {
        try {
          const parsed = JSON.parse(rawJson) as Partial<ChatPresenceViewer>;
          if (
            !parsed.userId ||
            !parsed.userName ||
            typeof parsed.updatedAt !== "number" ||
            nowMs - parsed.updatedAt > PRESENCE_TTL_MS
          ) {
            expiredFields.push(uid);
            continue;
          }
          active.push({
            userId: String(parsed.userId),
            userName: String(parsed.userName),
            state: parsed.state === "TYPING" ? "TYPING" : "VIEWING",
            updatedAt: parsed.updatedAt,
          });
        } catch {
          expiredFields.push(uid);
        }
      }

      if (expiredFields.length > 0) {
        void redis.hdel(key, ...expiredFields).catch(() => {});
      }

      syncLocalPresenceSnapshot(conversationId, active);
      return active;
    } catch {
      // Fall back to local presence map
    }
  }

  return getActiveViewersLocal(conversationId, nowMs);
}

export async function GET(req: Request) {
  const user = await getCurrentUser().catch(() => null);
  if (!user || user.status !== "ACTIVE" || user.role === "CLIENT") {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  const conversationId = String(searchParams.get("conversationId") || "").trim();
  if (!conversationId) {
    return NextResponse.json({ ok: true, viewers: [] });
  }
  const viewers = await getActiveViewers(conversationId);
  return NextResponse.json({ ok: true, viewers });
}

export async function POST(req: Request) {
  const user = await getCurrentUser().catch(() => null);
  if (!user || user.status !== "ACTIVE" || user.role === "CLIENT") {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const conversationId = String(body.conversationId || "").trim();
  const state = String(body.state || "VIEWING").toUpperCase();
  if (!conversationId) {
    return NextResponse.json({ ok: false, error: "conversationId required" }, { status: 400 });
  }

  const nowMs = Date.now();
  const entry: ChatPresenceViewer = {
    userId: user.id,
    userName: user.name,
    state: state === "TYPING" ? "TYPING" : "VIEWING",
    updatedAt: nowMs,
  };

  const store = getStore();
  let map = store.get(conversationId);
  if (state === "LEFT") {
    if (map) {
      map.delete(user.id);
    }
  } else {
    if (!map) {
      map = new Map();
      store.set(conversationId, map);
    }
    map.set(user.id, entry);
  }

  const redis = getPresenceRedisClient();
  if (redis) {
    try {
      const key = buildPresenceKey(conversationId);
      if (state === "LEFT") {
        await redis.hdel(key, user.id);
      } else {
        await redis
          .multi()
          .hset(key, user.id, JSON.stringify(entry))
          .expire(key, PRESENCE_REDIS_TTL_SECONDS)
          .exec();
      }
    } catch {
      // Non-blocking Redis presence write; local mirror already updated
    }
  }

  const viewers = await getActiveViewers(conversationId, nowMs);
  socketHub.emit("chat:presence", {
    conversationId,
    viewers,
  });

  return NextResponse.json({ ok: true, viewers });
}
