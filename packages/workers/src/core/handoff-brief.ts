import crypto from "node:crypto";
import { runAcrioConversationSummary } from "@cc/connections";
import { ensureDatabasesBootstrapped, getRawLibSqlClient } from "@cc/database";
import { socketHub } from "@cc/sockets";

/**
 * Automatically posts a compact handoff brief internal note whenever a multi-message chat
 * transfers from ACRIO to a staff member or between staff members.
 * Skips fresh 1 to 2 message chats or chats that already received a handoff brief within 10 minutes.
 */
export async function postAutoHandoffBriefIfNeeded(params: {
  conversationId: string;
  customerName: string;
  customerPhone: string;
  fromStaffName?: string | null;
  toStaffId?: string | null;
  toStaffName?: string | null;
  reason?: string;
}): Promise<boolean> {
  const { conversationId, toStaffId, toStaffName } = params;
  if (!conversationId || !toStaffId || toStaffId === "ACRIO") {
    return false;
  }

  try {
    await ensureDatabasesBootstrapped();
    const conv = getRawLibSqlClient("conversations");
    const tenMinsAgoIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();

    const [recentBriefRes, msgsRes] = await Promise.all([
      conv.execute({
        sql: `SELECT id FROM messages
              WHERE conversation_id = ?
                AND direction = 'INTERNAL'
                AND created_at >= ?
                AND metadata_json LIKE '%"autoHandoffBrief":true%'
              LIMIT 1`,
        args: [conversationId, tenMinsAgoIso],
      }),
      conv.execute({
        sql: `SELECT direction, sender_name, body, message_type, created_at
              FROM messages
              WHERE conversation_id = ?
                AND direction IN ('INBOUND', 'OUTBOUND')
              ORDER BY created_at DESC
              LIMIT 25`,
        args: [conversationId],
      }),
    ]);

    if (recentBriefRes.rows.length > 0) return false;
    if (msgsRes.rows.length < 3) return false;

    const ordered = [...msgsRes.rows].reverse().map((r) => ({
      direction: String(r.direction || "INBOUND"),
      senderName: r.sender_name ? String(r.sender_name) : undefined,
      body: String(r.body || ""),
      isNote: false,
      createdAt: r.created_at ? String(r.created_at) : undefined,
    }));

    const summaryRes = await runAcrioConversationSummary({
      customerName: params.customerName || params.customerPhone || "Customer",
      customerPhone: params.customerPhone || "",
      requestedByName: toStaffName || "Assigned Staff",
      chatMessages: ordered,
    });

    const fromLabel =
      params.fromStaffName && params.fromStaffName !== toStaffName
        ? ` (from ${params.fromStaffName})`
        : "";
    const noteBody = [
      `*Handoff Brief for ${toStaffName || "Team Member"}*${fromLabel}`,
      summaryRes.summaryText,
    ].join("\n\n");

    const nowIso = new Date().toISOString();
    const msgId = `msg_brief_${crypto.randomUUID().slice(0, 8)}`;

    await conv.execute({
      sql: `INSERT INTO messages (
              id, conversation_id, direction, sender_type, sender_name, message_type,
              billing_category, body, metadata_json, delivery_status, created_at
            ) VALUES (?, ?, 'INTERNAL', 'SYSTEM', 'ACRIO', 'INTERNAL_NOTE', 'INTERNAL', ?, ?, 'SAVED', ?)`,
      args: [
        msgId,
        conversationId,
        noteBody,
        JSON.stringify({
          autoHandoffBrief: true,
          fromStaffName: params.fromStaffName || "ACRIO",
          toStaffId,
          toStaffName: toStaffName || "Team Member",
          reason: params.reason || "",
        }),
        nowIso,
      ],
    });

    socketHub.emit("note:new", { conversationId, messageId: msgId });
    return true;
  } catch {
    return false;
  }
}
