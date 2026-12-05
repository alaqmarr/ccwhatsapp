import type { AuthenticatedUser } from "@cc/auth";
import type { getRawLibSqlClient } from "@cc/database";

export type DbClient = ReturnType<typeof getRawLibSqlClient>;

export interface ConversationActionContext {
  id: string;
  user: AuthenticatedUser;
  body: Record<string, unknown>;
  conv: DbClient;
  crm: DbClient;
  cRow: Record<string, unknown>;
  customerPhone: string;
  nowMs: number;
  nowIso: string;
}

export type QuotedMediaKind = "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT";

export interface ExtractedQuotedMedia {
  mediaType: QuotedMediaKind | null;
  mediaUrl: string | null;
  fileName: string | null;
  mimeType: string | null;
}

export function extractQuotedMediaFromMessageRow(row: {
  message_type?: unknown;
  metadata_json?: unknown;
  metadata?: Record<string, unknown> | null;
}): ExtractedQuotedMedia {
  let meta: Record<string, unknown> =
    row.metadata && typeof row.metadata === "object" ? row.metadata : {};
  if (!row.metadata && row.metadata_json) {
    try {
      const parsed = JSON.parse(String(row.metadata_json));
      if (parsed && typeof parsed === "object") {
        meta = parsed as Record<string, unknown>;
      }
    } catch {
      meta = {};
    }
  }

  const nested =
    meta.media && typeof meta.media === "object"
      ? (meta.media as Record<string, unknown>)
      : null;

  const rawMediaId = String(
    meta.mediaId ||
      meta.media_id ||
      nested?.mediaId ||
      nested?.media_id ||
      ""
  ).trim();

  const mediaUrl =
    String(
      meta.mediaUrl ||
        meta.imageUrl ||
        nested?.downloadUrl ||
        nested?.download_url ||
        (rawMediaId ? `/api/media/${encodeURIComponent(rawMediaId)}` : "")
    ).trim() || null;

  const fileName =
    String(
      meta.fileName ||
        meta.filename ||
        nested?.filename ||
        (typeof meta.productName === "string" && meta.productName
          ? `${meta.productName}${meta.variantName ? ` - ${meta.variantName}` : ""}`
          : "") ||
        ""
    ).trim() || null;

  const mimeType =
    String(
      meta.mimeType ||
        meta.mime_type ||
        nested?.mimeType ||
        nested?.mime_type ||
        ""
    ).trim() || null;

  const rawKind = String(meta.mediaType || row.message_type || "")
    .trim()
    .toUpperCase();
  const mimeLower = (mimeType || "").toLowerCase();
  const probe = `${fileName || ""} ${mediaUrl || ""}`.toLowerCase();

  let mediaType: QuotedMediaKind | null = null;
  if (rawKind === "IMAGE" || rawKind === "STICKER") {
    mediaType = "IMAGE";
  } else if (rawKind === "VIDEO") {
    mediaType = "VIDEO";
  } else if (rawKind === "AUDIO" || rawKind === "VOICE") {
    mediaType = "AUDIO";
  } else if (rawKind === "DOCUMENT") {
    mediaType = "DOCUMENT";
  } else if (
    mimeLower.startsWith("image/") ||
    /\.(jpe?g|png|webp|gif|bmp|svg)(\?|$)/i.test(probe)
  ) {
    mediaType = "IMAGE";
  } else if (
    mimeLower.startsWith("video/") ||
    /\.(mp4|mov|webm|m4v|avi|mkv)(\?|$)/i.test(probe)
  ) {
    mediaType = "VIDEO";
  } else if (
    mimeLower.startsWith("audio/") ||
    /\.(mp3|ogg|opus|wav|m4a|aac)(\?|$)/i.test(probe)
  ) {
    mediaType = "AUDIO";
  } else if (mediaUrl) {
    mediaType = "DOCUMENT";
  }

  return { mediaType, mediaUrl, fileName, mimeType };
}

export async function resolveQuotedReply(
  conv: DbClient,
  conversationId: string,
  body: Record<string, unknown>
) {
  const rawReplyObj =
    body.replyTo && typeof body.replyTo === "object"
      ? (body.replyTo as Record<string, unknown>)
      : null;
  const requestedMsgId = String(
    body.replyToMessageId || rawReplyObj?.messageId || ""
  ).trim();

  if (requestedMsgId && !requestedMsgId.startsWith("optimistic_")) {
    const origRes = await conv.execute({
      sql: `SELECT id, wa_message_id, sender_name, sender_type, direction, message_type, body, metadata_json
            FROM messages
            WHERE id = ? AND conversation_id = ?
            LIMIT 1`,
      args: [requestedMsgId, conversationId],
    });
    const orig = origRes.rows[0] as Record<string, unknown> | undefined;
    if (orig) {
      const qMedia = extractQuotedMediaFromMessageRow(orig);
      return {
        messageId: String(orig.id),
        waMessageId: orig.wa_message_id ? String(orig.wa_message_id) : null,
        senderName: String(orig.sender_name || ""),
        senderType: String(orig.sender_type || ""),
        direction: String(orig.direction || ""),
        body: String(orig.body || "").slice(0, 280),
        mediaType: qMedia.mediaType,
        mediaUrl: qMedia.mediaUrl,
        fileName: qMedia.fileName,
        mimeType: qMedia.mimeType,
      };
    }
  }

  if (
    rawReplyObj &&
    (String(rawReplyObj.body || "").trim() || rawReplyObj.mediaUrl || rawReplyObj.mediaType)
  ) {
    const rawKind = String(rawReplyObj.mediaType || "").toUpperCase();
    const mediaType: QuotedMediaKind | null =
      rawKind === "IMAGE" || rawKind === "VIDEO" || rawKind === "AUDIO" || rawKind === "DOCUMENT"
        ? (rawKind as QuotedMediaKind)
        : null;
    return {
      messageId: requestedMsgId || null,
      waMessageId: rawReplyObj.waMessageId ? String(rawReplyObj.waMessageId) : null,
      senderName: String(rawReplyObj.senderName || "Message"),
      senderType: rawReplyObj.senderType ? String(rawReplyObj.senderType) : "",
      direction: rawReplyObj.direction ? String(rawReplyObj.direction) : "",
      body: String(rawReplyObj.body || "").slice(0, 280),
      mediaType,
      mediaUrl: rawReplyObj.mediaUrl ? String(rawReplyObj.mediaUrl) : null,
      fileName: rawReplyObj.fileName ? String(rawReplyObj.fileName) : null,
      mimeType: rawReplyObj.mimeType ? String(rawReplyObj.mimeType) : null,
    };
  }

  return null;
}
