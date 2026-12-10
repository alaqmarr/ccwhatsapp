import crypto from "node:crypto";
import zlib from "node:zlib";
import { ensureDatabasesBootstrapped } from "@cc/database/bootstrap";
import { normalizeWhatsAppPhone, upsertSyncedContact } from "./contacts-sync";
import { getRawLibSqlClient } from "./handles";

export interface ParsedWhatsAppExportMessage {
  timestampIso: string;
  senderName: string;
  body: string;
  direction: "INBOUND" | "OUTBOUND";
}

export interface WhatsAppChatParseResult {
  messages: ParsedWhatsAppExportMessage[];
  senders: string[];
  skippedSystemLines: number;
}

const ANDROID_HEADER_RE =
  /^(\d{1,2}\/\d{1,2}\/\d{2,4}),\s+(\d{1,2}:\d{2}(?::\d{2})?(?:[\s\u202f\u00a0]*(?:am|pm))?)\s+-\s+([^:]+?):\s*(.*)$/i;

const IOS_HEADER_RE =
  /^\[(\d{1,4}[-/]\d{1,2}[-/]\d{1,4}),\s+(\d{1,2}:\d{2}(?::\d{2})?(?:[\s\u202f\u00a0]*(?:am|pm))?)\]\s+([^:]+?):\s*(.*)$/i;

const ANDROID_SYSTEM_RE =
  /^(\d{1,2}\/\d{1,2}\/\d{2,4}),\s+(\d{1,2}:\d{2}(?::\d{2})?(?:[\s\u202f\u00a0]*(?:am|pm))?)\s+-\s+([^:]+)$/i;

const SYSTEM_NOISE_RE =
  /messages and calls are end-to-end encrypted|created group|added you|changed the subject|changed this group|left$|security code changed|disappearing messages/i;

/**
 * Extracts the first UTF-8 `.txt` transcript from a WhatsApp "Export Chat.zip" buffer
 * using Node's built-in zlib without third-party ZIP dependencies.
 */
export function extractChatTextFromZipBuffer(zipBuf: Buffer): string | null {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) return null;

  // Locate End of Central Directory signature (0x06054b50) from the tail
  const minOffset = Math.max(0, zipBuf.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= minOffset; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return null;

  const centralDirOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  const centralDirSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const centralDirEnd = Math.min(zipBuf.length, centralDirOffset + centralDirSize);

  const candidates: Array<{
    name: string;
    method: number;
    compressedSize: number;
    localHeaderOffset: number;
  }> = [];

  let ptr = centralDirOffset;
  while (ptr + 46 <= centralDirEnd) {
    if (zipBuf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = zipBuf.readUInt16LE(ptr + 10);
    const compressedSize = zipBuf.readUInt32LE(ptr + 20);
    const nameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(ptr + 42);
    const fileName = zipBuf
      .subarray(ptr + 46, ptr + 46 + nameLen)
      .toString("utf8");

    if (/\.txt$/i.test(fileName) && !fileName.startsWith("__MACOSX/")) {
      candidates.push({ name: fileName, method, compressedSize, localHeaderOffset });
    }
    ptr += 46 + nameLen + extraLen + commentLen;
  }

  candidates.sort((a, b) => {
    const aChat = /(?:^|\/)_chat\.txt$/i.test(a.name) ? 0 : 1;
    const bChat = /(?:^|\/)_chat\.txt$/i.test(b.name) ? 0 : 1;
    return aChat - bChat;
  });

  for (const entry of candidates) {
    if (entry.localHeaderOffset + 30 > zipBuf.length) continue;
    if (zipBuf.readUInt32LE(entry.localHeaderOffset) !== 0x04034b50) continue;
    const lNameLen = zipBuf.readUInt16LE(entry.localHeaderOffset + 26);
    const lExtraLen = zipBuf.readUInt16LE(entry.localHeaderOffset + 28);
    const dataStart = entry.localHeaderOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > zipBuf.length) continue;

    const slice = zipBuf.subarray(dataStart, dataEnd);
    try {
      if (entry.method === 0) {
        return slice.toString("utf8");
      }
      if (entry.method === 8) {
        return zlib.inflateRawSync(slice).toString("utf8");
      }
    } catch {
      // Try next .txt entry if malformed
    }
  }

  return null;
}

function parseExportDateTimeToUtcIso(dateStr: string, timeStr: string): string {
  const parts = dateStr.trim().split(/[-/]/).map((s) => Number(s));
  let year = new Date().getFullYear();
  let month = 1;
  let day = 1;

  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    if (parts[0] > 1000) {
      year = parts[0];
      month = parts[1];
      day = parts[2];
    } else {
      const a = parts[0];
      const b = parts[1];
      let y = parts[2];
      if (y < 100) y += 2000;
      year = y;
      // Default to DD/MM/YYYY (Indian/international WhatsApp exports); switch to MM/DD only when b > 12
      if (b > 12 && a <= 12) {
        month = a;
        day = b;
      } else {
        day = a;
        month = b;
      }
    }
  }

  const cleanTime = timeStr.replace(/[\u202f\u00a0]/g, " ").trim();
  const timeMatch = cleanTime.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i);
  let hour = 10;
  let minute = 0;
  let second = 0;
  if (timeMatch) {
    hour = Number(timeMatch[1]);
    minute = Number(timeMatch[2]);
    second = Number(timeMatch[3] || 0);
    const meridiem = (timeMatch[4] || "").toLowerCase();
    if (meridiem === "pm" && hour < 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
  }

  // Interpret exported local clock in Asia/Kolkata (+05:30) cleanly
  const pad = (n: number) => String(Math.max(0, n)).padStart(2, "0");
  const isoCandidate = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}+05:30`;
  const ms = Date.parse(isoCandidate);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString();
}

export function parseWhatsAppExportedChatText(
  rawText: string,
  options?: {
    businessSenderNames?: string[];
  }
): WhatsAppChatParseResult {
  const cleanedRaw = String(rawText || "")
    .replace(/^\uFEFF/, "")
    .replace(/\u200e|\u200f/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");

  const defaultBizNames = [
    "classic concepts",
    "classic concepts acrylic",
    "classic concepts acrylic private limited",
    "classic concepts acrylic pvt ltd",
    "classic edge 53",
    "acrio",
    "you",
    ...(options?.businessSenderNames || [])
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  ];

  const isOutboundSender = (sender: string): boolean => {
    const low = sender.trim().toLowerCase();
    return defaultBizNames.some(
      (b) => low === b || low.includes(b) || (b.length >= 4 && b.includes(low))
    );
  };

  const lines = cleanedRaw.split("\n");
  const messages: ParsedWhatsAppExportMessage[] = [];
  const senderSet = new Set<string>();
  let skippedSystemLines = 0;

  let current: ParsedWhatsAppExportMessage | null = null;

  const flushCurrent = () => {
    if (!current) return;
    let body = current.body.trim();
    if (/^<media omitted>$/i.test(body)) {
      body = "[Media shared in earlier WhatsApp chat]";
    } else if (SYSTEM_NOISE_RE.test(body) && body.length < 180) {
      skippedSystemLines++;
      current = null;
      return;
    }
    if (body) {
      messages.push({ ...current, body });
      senderSet.add(current.senderName);
    }
    current = null;
  };

  for (const line of lines) {
    const m = ANDROID_HEADER_RE.exec(line) || IOS_HEADER_RE.exec(line);
    if (m) {
      flushCurrent();
      const sender = m[3].trim();
      current = {
        timestampIso: parseExportDateTimeToUtcIso(m[1], m[2]),
        senderName: sender,
        body: m[4] || "",
        direction: isOutboundSender(sender) ? "OUTBOUND" : "INBOUND",
      };
      continue;
    }

    if (ANDROID_SYSTEM_RE.test(line)) {
      skippedSystemLines++;
      continue;
    }

    if (current) {
      current.body = `${current.body}\n${line}`;
    }
  }
  flushCurrent();

  return {
    messages,
    senders: Array.from(senderSet),
    skippedSystemLines,
  };
}

export async function importWhatsAppChatTranscript(params: {
  customerPhone: string;
  customerName?: string;
  businessSenderNames?: string[];
  rawText: string;
  importedByName?: string;
}): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  conversationId?: string;
  customerPhone?: string;
  customerName?: string;
  importedCount?: number;
  skippedDuplicates?: number;
  totalParsed?: number;
  latestMessageAt?: string | null;
}> {
  await ensureDatabasesBootstrapped();
  const normalizedPhone = normalizeWhatsAppPhone(params.customerPhone);
  if (!normalizedPhone || normalizedPhone.replace(/\D/g, "").length < 10) {
    return {
      ok: false,
      status: 400,
      error: "Please enter a valid customer WhatsApp phone number (e.g. +91 98765 43210).",
    };
  }

  const parsed = parseWhatsAppExportedChatText(params.rawText, {
    businessSenderNames: params.businessSenderNames,
  });

  if (parsed.messages.length === 0) {
    return {
      ok: false,
      status: 400,
      error:
        "No valid WhatsApp chat messages were found in this file. Export your chat from WhatsApp using 'Export Chat -> Without Media' and upload the .txt or .zip file.",
    };
  }

  const inferredInboundSender =
    parsed.messages.find((m) => m.direction === "INBOUND")?.senderName || "";
  const resolvedName =
    String(params.customerName || "").trim() ||
    inferredInboundSender ||
    normalizedPhone;

  const conv = getRawLibSqlClient("conversations");
  const crm = getRawLibSqlClient("crm_orders");
  const nowIso = new Date().toISOString();

  const latestMsg = parsed.messages[parsed.messages.length - 1];
  const latestMsgAt = latestMsg.timestampIso;
  const latestPreview = latestMsg.body.replace(/\s*\n+\s*/g, " ").slice(0, 140);

  let custId = "";
  const existingCust = await crm.execute({
    sql: `SELECT id FROM customers WHERE phone = ? LIMIT 1`,
    args: [normalizedPhone],
  });
  if (existingCust.rows[0]?.id) {
    custId = String(existingCust.rows[0].id);
  } else {
    custId = `cust_${crypto.randomUUID().slice(0, 8)}`;
    await crm.execute({
      sql: `INSERT INTO customers (id, phone, name, acrio_segment, last_interaction_at, created_at)
            VALUES (?, ?, ?, 'Imported WhatsApp History', ?, ?)`,
      args: [custId, normalizedPhone, resolvedName, latestMsgAt, nowIso],
    });
  }

  await upsertSyncedContact({
    phone: normalizedPhone,
    name: resolvedName,
    source: "WHATSAPP_IMPORT",
    lastContactedAt: latestMsgAt,
  }).catch(() => {});

  const existingConvRes = await conv.execute({
    sql: `SELECT id, last_message_at FROM conversations WHERE customer_phone = ? LIMIT 1`,
    args: [normalizedPhone],
  });

  let convId = "";
  let existingLastAt = "";
  if (existingConvRes.rows[0]?.id) {
    convId = String(existingConvRes.rows[0].id);
    existingLastAt = String(existingConvRes.rows[0].last_message_at || "");
  } else {
    convId = `conv_${crypto.randomUUID().slice(0, 8)}`;
    await conv.execute({
      sql: `INSERT INTO conversations (
        id, customer_phone, customer_name, customer_id, status, priority,
        smart_category, assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
        escalation_level, waiting_since, unread_count, last_message_preview, last_message_at,
        last_message_direction, last_message_status, window_expires_at, created_at
      ) VALUES (?, ?, ?, ?, 'OPEN', 'NORMAL', 'Imported History', 'ACRIO', 'ACRIO', NULL, 'System (ACRIO)', 'P0', NULL, 0, ?, ?, ?, 'DELIVERED', NULL, ?)`,
      args: [
        convId,
        normalizedPhone,
        resolvedName,
        custId,
        latestPreview,
        latestMsgAt,
        latestMsg.direction,
        nowIso,
      ],
    });
  }

  const dedupKeys = parsed.messages.map((m) => {
    const hash = crypto
      .createHash("sha1")
      .update(`${normalizedPhone}|${m.timestampIso}|${m.senderName}|${m.body}`)
      .digest("hex")
      .slice(0, 20);
    return `import_${hash}`;
  });

  const existingKeys = new Set<string>();
  for (let i = 0; i < dedupKeys.length; i += 350) {
    const chunk = dedupKeys.slice(i, i + 350);
    const placeholders = chunk.map(() => "?").join(",");
    const dupRes = await conv.execute({
      sql: `SELECT wa_message_id FROM messages WHERE wa_message_id IN (${placeholders})`,
      args: chunk,
    });
    for (const r of dupRes.rows) {
      if (r.wa_message_id) existingKeys.add(String(r.wa_message_id));
    }
  }

  let importedCount = 0;
  let skippedDuplicates = 0;
  const insertBatch: Array<{ sql: string; args: (string | number | null)[] }> = [];

  for (let i = 0; i < parsed.messages.length; i++) {
    const m = parsed.messages[i];
    const key = dedupKeys[i];
    if (existingKeys.has(key)) {
      skippedDuplicates++;
      continue;
    }
    existingKeys.add(key);
    importedCount++;
    insertBatch.push({
      sql: `INSERT INTO messages (
        id, conversation_id, direction, sender_type, sender_name, message_type,
        billing_category, body, metadata_json, wa_message_id, delivery_status, created_at
      ) VALUES (?, ?, ?, ?, ?, 'TEXT', 'FREE_CHAT', ?, ?, ?, ?, ?)`,
      args: [
        `msg_imp_${crypto.randomUUID().slice(0, 10)}`,
        convId,
        m.direction,
        m.direction === "OUTBOUND" ? "STAFF" : "CUSTOMER",
        m.direction === "OUTBOUND"
          ? `${m.senderName} (Imported)`
          : m.senderName || resolvedName,
        m.body,
        JSON.stringify({
          importedFromWhatsAppExport: true,
          importedBy: params.importedByName || "Staff",
          importedAt: nowIso,
        }),
        key,
        m.direction === "OUTBOUND" ? "READ" : "DELIVERED",
        m.timestampIso,
      ],
    });
  }

  for (let i = 0; i < insertBatch.length; i += 200) {
    await conv.batch(insertBatch.slice(i, i + 200), "write");
  }

  if (existingLastAt && Date.parse(latestMsgAt) > Date.parse(existingLastAt)) {
    await conv.execute({
      sql: `UPDATE conversations
            SET last_message_preview = ?,
                last_message_at = ?,
                last_message_direction = ?,
                last_message_status = ?
            WHERE id = ?`,
      args: [
        latestPreview,
        latestMsgAt,
        latestMsg.direction,
        latestMsg.direction === "OUTBOUND" ? "READ" : "DELIVERED",
        convId,
      ],
    });
  }

  return {
    ok: true,
    status: 200,
    conversationId: convId,
    customerPhone: normalizedPhone,
    customerName: resolvedName,
    importedCount,
    skippedDuplicates,
    totalParsed: parsed.messages.length,
    latestMessageAt: latestMsgAt,
  };
}
