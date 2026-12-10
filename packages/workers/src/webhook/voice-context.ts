import {
  readLocalCachedMedia,
  type SupportedVisionMimeType,
  type VoiceContextMediaImage,
  type VoiceConversationContext,
  type VoiceNoteTranscriptResult,
} from "@cc/connections";
import { getRawLibSqlClient } from "@cc/database";

function parseJsonMeta(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const SUPPORTED_VOICE_CONTEXT_IMAGE_MIMES = new Set<string>([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

/**
 * Gathers nearby conversation context (previous voice notes, shared images/PDFs,
 * and recent text messages) so ACRIO pairs voice notes with visual/chat context.
 */
export async function loadVoiceConversationContext(
  conversationId: string,
  currentMessageId: string
): Promise<VoiceConversationContext> {
  const conv = getRawLibSqlClient("conversations");
  const auth = getRawLibSqlClient("core_auth");
  const [rowsRes, staffRes] = await Promise.all([
    conv.execute({
      sql: `SELECT id, direction, sender_name, message_type, body, metadata_json, created_at
            FROM messages
            WHERE conversation_id = ?
            ORDER BY created_at DESC
            LIMIT 14`,
      args: [conversationId],
    }),
    auth
      .execute(`SELECT name FROM users WHERE status = 'ACTIVE'`)
      .catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
  ]);

  const knownStaffNames = new Set(
    staffRes.rows
      .map((u) => String(u.name || "").trim().toLowerCase())
      .filter(Boolean)
  );

  const rows = [...rowsRes.rows].reverse() as Array<Record<string, unknown>>;
  let audioSenderName: string | undefined;
  let audioSenderRole: "OWNER_OR_STAFF" | "CUSTOMER" | undefined;
  const previousVoiceNotes: NonNullable<VoiceConversationContext["previousVoiceNotes"]> = [];
  const nearbyMediaSummaries: string[] = [];
  const nearbyImages: VoiceContextMediaImage[] = [];
  const recentMessagesText: string[] = [];

  for (const r of rows) {
    const mid = String(r.id || "");
    const rawSenderName = String(r.sender_name || "").trim();
    const direction = String(r.direction || "").toUpperCase();
    const meta = parseJsonMeta(r.metadata_json);

    if (mid === currentMessageId) {
      audioSenderName = rawSenderName || undefined;
      const lowerSender = rawSenderName.toLowerCase();
      const isInternalStaffFlag =
        direction === "OUTBOUND" ||
        direction === "INTERNAL" ||
        Boolean(meta.isInternalStaff || meta.internalStaffSender) ||
        knownStaffNames.has(lowerSender) ||
        /hussain|husain|aqmar|classic concepts/i.test(lowerSender);
      audioSenderRole = isInternalStaffFlag ? "OWNER_OR_STAFF" : "CUSTOMER";
      continue;
    }
    if (!mid) continue;
    const senderName = rawSenderName || (direction === "OUTBOUND" ? "Staff" : "Customer");
    if (senderName === "ACRIO") continue;

    const msgType = String(r.message_type || "TEXT").toUpperCase();
    const bodyText = String(r.body || "").trim();
    const createdAt = String(r.created_at || "");

    if (msgType === "AUDIO") {
      const vt = meta.voiceTranscript as Partial<VoiceNoteTranscriptResult> | undefined;
      const vtSummary = String(
        vt?.requirementSummary || vt?.englishSummary || vt?.englishTranslation || vt?.transcript || ""
      ).trim();
      if (vtSummary) {
        previousVoiceNotes.push({
          senderName,
          sentAt: createdAt.slice(0, 19).replace("T", " "),
          summaryOrTranslation: vtSummary.slice(0, 320),
        });
      }
      continue;
    }

    if (msgType === "IMAGE" || msgType === "DOCUMENT" || msgType === "VIDEO") {
      const nested =
        meta.media && typeof meta.media === "object"
          ? (meta.media as Record<string, unknown>)
          : {};
      const mediaId = String(
        nested.mediaId || nested.media_id || meta.mediaId || meta.media_id || ""
      ).trim();
      const fileName = String(
        nested.filename || nested.fileName || meta.filename || mediaId || msgType.toLowerCase()
      );
      const caption = String(nested.caption || meta.caption || "").trim();
      const specs = meta.extractedSpecs as Record<string, unknown> | undefined;
      const specBits = specs
        ? [specs.productType, specs.material, specs.thickness, specs.dimensions, specs.quantity]
            .map((v) => String(v || "").trim())
            .filter(Boolean)
            .join(", ")
        : "";
      const summaryLine = `${msgType} (${fileName})${caption ? `: "${caption.slice(0, 160)}"` : ""}${specBits ? ` [Specs: ${specBits}]` : ""}`;
      nearbyMediaSummaries.push(summaryLine);

      if (msgType === "IMAGE" && mediaId && nearbyImages.length < 2) {
        const cached = await readLocalCachedMedia(mediaId).catch(() => null);
        const rawMime = String(cached?.mimeType || nested.mimeType || nested.mime_type || "")
          .toLowerCase()
          .split(";")[0]
          .trim();
        const normalizedMime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
        if (
          cached &&
          cached.buffer.byteLength > 0 &&
          cached.buffer.byteLength <= 1_500_000 &&
          SUPPORTED_VOICE_CONTEXT_IMAGE_MIMES.has(normalizedMime)
        ) {
          nearbyImages.push({
            fileName,
            caption: caption || undefined,
            mimeType: normalizedMime as SupportedVisionMimeType,
            base64Data: Buffer.from(cached.buffer).toString("base64"),
          });
        }
      }
      continue;
    }

    if (
      bodyText &&
      !/^\[(?:Image|Photo|Voice\s*Note|Audio|Video|Document|Sticker|Location)\]$/i.test(bodyText)
    ) {
      recentMessagesText.push(`${senderName}: ${bodyText.slice(0, 220)}`);
    }
  }

  return {
    ...(audioSenderName ? { audioSenderName } : {}),
    ...(audioSenderRole ? { audioSenderRole } : {}),
    previousVoiceNotes: previousVoiceNotes.slice(-3),
    nearbyMediaSummaries: nearbyMediaSummaries.slice(-4),
    nearbyImages: nearbyImages.slice(0, 2),
    recentMessagesText: recentMessagesText.slice(-6),
  };
}
