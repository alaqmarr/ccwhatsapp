import { NextResponse } from "next/server";
import { verifyMetaWebhookSignature } from "@cc/connections";
import { ensureDatabasesBootstrapped } from "@cc/database";
import {
  processWhatsAppWebhookPayload,
  triggerWorkerQueueDrain,
} from "@cc/workers";
import { getCachedWebhookSecrets } from "./config-cache";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  const { webhookVerifyToken } = await getCachedWebhookSecrets();
  if (mode === "subscribe" && token && token === webhookVerifyToken) {
    return new Response(challenge || "OK", { status: 200 });
  }

  return NextResponse.json({ ok: false, error: "Invalid verify token" }, { status: 403 });
}

export async function POST(req: Request) {
  await ensureDatabasesBootstrapped();
  const rawBody = await req.text();
  const { metaAppSecret } = await getCachedWebhookSecrets();

  const sig = req.headers.get("x-hub-signature-256");
  if (metaAppSecret && !verifyMetaWebhookSignature(rawBody, sig, metaAppSecret)) {
    return NextResponse.json({ ok: false, error: "Invalid signature" }, { status: 401 });
  }

  let payload: any = {};
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  const nowIso = new Date().toISOString();
  const enqueuedAsync = await processWhatsAppWebhookPayload(payload, nowIso, {
    asyncStatusReceipts: process.env.WEBHOOK_ASYNC_RECEIPTS === "1",
  });
  if (enqueuedAsync) {
    triggerWorkerQueueDrain();
  }

  return NextResponse.json({ ok: true });
}
