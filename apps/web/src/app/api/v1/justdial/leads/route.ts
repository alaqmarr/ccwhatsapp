import { NextResponse } from "next/server";
import {
  ensureDatabasesBootstrapped,
  parseJustdialLeadPayload,
  upsertJustdialLead,
} from "@cc/database";
import { socketHub } from "@cc/sockets";
import { enforcePublicRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

function plainText(body: string, status = 200, headers?: Record<string, string>) {
  return new NextResponse(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      ...(headers || {}),
    },
  });
}

function searchParamsToRecord(sp: URLSearchParams): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  sp.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function isAllowedParentId(parentid: string): boolean {
  const raw = String(process.env.JUSTDIAL_ALLOWED_PARENT_IDS || "").trim();
  if (!raw) return true;
  const allow = new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (allow.size === 0) return true;
  return Boolean(parentid && allow.has(parentid));
}

async function ingestJustdialLead(
  raw: Record<string, unknown>,
  requestMethod: string
): Promise<NextResponse> {
  const parsed = parseJustdialLeadPayload(raw);
  if (!parsed.ok) {
    return plainText("INVALID", 400);
  }

  if (!isAllowedParentId(parsed.payload.parentid)) {
    return plainText("UNAUTHORIZED", 403);
  }

  await ensureDatabasesBootstrapped();
  const saved = await upsertJustdialLead(parsed.payload, requestMethod);

  socketHub.emit("justdial:updated", {
    action: saved.action,
    id: saved.lead.id,
    leadid: saved.lead.leadid,
    status: saved.lead.status,
  });

  // Justdial requires plain-text single word: RECEIVED or SUCCESS
  return plainText("RECEIVED", 200);
}

export async function GET(req: Request) {
  const limited = enforcePublicRateLimit(req, {
    bucket: "v1_justdial_leads",
    maxRequests: 300,
    windowMs: 60_000,
  });
  if (limited) {
    return plainText("RATE_LIMITED", 429);
  }

  const url = new URL(req.url);
  const raw = searchParamsToRecord(url.searchParams);
  return ingestJustdialLead(raw, "GET");
}

export async function POST(req: Request) {
  const limited = enforcePublicRateLimit(req, {
    bucket: "v1_justdial_leads",
    maxRequests: 300,
    windowMs: 60_000,
  });
  if (limited) {
    return plainText("RATE_LIMITED", 429);
  }

  const contentType = (req.headers.get("content-type") || "").toLowerCase();
  let raw: Record<string, unknown> = {};

  if (contentType.includes("application/json")) {
    const jsonBody = await req.json().catch(() => null);
    if (jsonBody && typeof jsonBody === "object" && !Array.isArray(jsonBody)) {
      raw = jsonBody as Record<string, unknown>;
    }
  } else if (contentType.includes("multipart/form-data")) {
    const fd = await req.formData().catch(() => null);
    if (fd) {
      fd.forEach((value, key) => {
        if (typeof value === "string") raw[key] = value;
      });
    }
  } else {
    const textBody = await req.text().catch(() => "");
    const trimmed = textBody.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsedJson = JSON.parse(trimmed);
        if (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)) {
          raw = parsedJson as Record<string, unknown>;
        }
      } catch {
        raw = searchParamsToRecord(new URLSearchParams(trimmed));
      }
    } else if (trimmed) {
      raw = searchParamsToRecord(new URLSearchParams(trimmed));
    }
  }

  // Fallback to URL query parameters if POST body had none (common in some Justdial setups)
  if (Object.keys(raw).length === 0) {
    const url = new URL(req.url);
    raw = searchParamsToRecord(url.searchParams);
  }

  const methodLabel = contentType.includes("application/json")
    ? "POST (JSON)"
    : "POST";
  return ingestJustdialLead(raw, methodLabel);
}

export function PUT() {
  return plainText("METHOD_NOT_ALLOWED", 405, { Allow: "GET, POST" });
}

export function PATCH() {
  return plainText("METHOD_NOT_ALLOWED", 405, { Allow: "GET, POST" });
}

export function DELETE() {
  return plainText("METHOD_NOT_ALLOWED", 405, { Allow: "GET, POST" });
}
