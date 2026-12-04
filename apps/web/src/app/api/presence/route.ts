import { NextResponse } from "next/server";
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

const globalPresence = globalThis as unknown as {
  __ccChatPresenceStore?: Map<string, Map<string, ChatPresenceViewer>>;
};

function getStore(): Map<string, Map<string, ChatPresenceViewer>> {
  if (!globalPresence.__ccChatPresenceStore) {
    globalPresence.__ccChatPresenceStore = new Map();
  }
  return globalPresence.__ccChatPresenceStore;
}

function getActiveViewers(conversationId: string, nowMs = Date.now()): ChatPresenceViewer[] {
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
  const viewers = getActiveViewers(conversationId);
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
    map.set(user.id, {
      userId: user.id,
      userName: user.name,
      state: state === "TYPING" ? "TYPING" : "VIEWING",
      updatedAt: Date.now(),
    });
  }

  const viewers = getActiveViewers(conversationId);
  socketHub.emit("chat:presence", {
    conversationId,
    viewers,
  });

  return NextResponse.json({ ok: true, viewers });
}
