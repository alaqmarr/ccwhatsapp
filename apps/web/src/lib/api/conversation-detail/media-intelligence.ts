import { NextResponse } from "next/server";
import {
  downloadAndPersistMetaMediaToDisk,
  extractRfqSpecsFromMedia,
  hasConfiguredVoiceSttKeyAsync,
  readLocalCachedMedia,
  refineVoiceTranscriptWithAcrio,
  transcribeVoiceNoteMedia,
  type SupportedVisionMimeType,
  type VoiceContextMediaImage,
  type VoiceConversationContext,
  type VoiceNoteTranscriptResult,
} from "@cc/connections";
import { getRawLibSqlClient } from "@cc/database";
import { socketHub } from "@cc/sockets";
import type { ConversationActionContext } from "./shared";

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

async function resolveMessageMediaBytes(
  meta: Record<string, unknown>,
  customerPhone: string
): Promise<{
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  caption: string;
} | null> {
  const nested =
    meta.media && typeof meta.media === "object"
      ? (meta.media as Record<string, unknown>)
      : {};
  const rawUrl = String(nested.downloadUrl || nested.download_url || nested.url || "");
  const urlMatch = /\/api\/media\/([^/?#]+)/i.exec(rawUrl);
  const mediaId = String(
    nested.mediaId ||
      nested.media_id ||
      meta.mediaId ||
      meta.media_id ||
      (urlMatch ? decodeURIComponent(urlMatch[1]) : "")
  ).trim();
  const fileName = String(
    nested.filename || nested.fileName || meta.filename || mediaId || "attachment"
  );
  const mimeType = String(
    nested.mimeType || nested.mime_type || meta.mimeType || meta.mime_type || ""
  );
  const caption = String(nested.caption || meta.caption || "");

  if (!mediaId) return null;

  let cached = await readLocalCachedMedia(mediaId);
  if (!cached) {
    await downloadAndPersistMetaMediaToDisk({
      mediaId,
      customerPhone: customerPhone || undefined,
      fileName,
      mimeType,
    }).catch(() => null);
    cached = await readLocalCachedMedia(mediaId);
  }
  if (!cached) return null;

  return {
    bytes: cached.buffer,
    fileName: cached.fileName || fileName,
    mimeType: mimeType || cached.mimeType || "application/octet-stream",
    caption,
  };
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

export async function handleTranscribeVoiceNote(ctx: ConversationActionContext) {
  const { id, body, conv, customerPhone } = ctx;
  const messageId = String(body.messageId || "").trim();
  if (!messageId) {
    return NextResponse.json(
      { ok: false, error: "messageId is required." },
      { status: 400 }
    );
  }

  const msgRes = await conv.execute({
    sql: `SELECT id, body, metadata_json FROM messages WHERE id = ? AND conversation_id = ? LIMIT 1`,
    args: [messageId, id],
  });
  const row = msgRes.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    return NextResponse.json(
      { ok: false, error: "Message not found." },
      { status: 404 }
    );
  }

  const meta = parseJsonMeta(row.metadata_json);
  const forceRetranscribe = Boolean(body.forceRetranscribe);
  const existingVt = meta.voiceTranscript as Partial<VoiceNoteTranscriptResult> | undefined;
  const [resolved, conversationContext] = await Promise.all([
    resolveMessageMediaBytes(meta, customerPhone),
    loadVoiceConversationContext(id, messageId).catch(() => undefined),
  ]);

  let nextTranscript: VoiceNoteTranscriptResult | null = null;
  if (resolved) {
    const res = await transcribeVoiceNoteMedia({
      audioBytes: resolved.bytes,
      mimeType: resolved.mimeType || "audio/ogg",
      fileName: resolved.fileName,
      bypassCache: forceRetranscribe,
      conversationContext,
    });
    if (!res.ok) {
      return NextResponse.json(
        {
          ok: false,
          needsProviderKey: res.needsProviderKey,
          error: res.error,
        },
        { status: res.needsProviderKey ? 400 : 502 }
      );
    }
    nextTranscript = res.data;
  } else if (existingVt?.transcript && existingVt.transcript.trim()) {
    const refined = await refineVoiceTranscriptWithAcrio({
      rawTranscript: existingVt.transcript,
      sttModelUsed: existingVt.model,
      conversationContext,
    });
    nextTranscript = {
      transcript: existingVt.transcript,
      englishSummary: refined.englishSummary,
      requirementSummary: refined.requirementSummary,
      englishTranslation: refined.englishTranslation,
      isMultiSpeakerCall: refined.isMultiSpeakerCall,
      ...(refined.participants.length > 0 ? { participants: refined.participants } : {}),
      ...(refined.dialogueTurns.length > 0 ? { dialogueTurns: refined.dialogueTurns } : {}),
      ...(refined.staffActionItems.length > 0
        ? { staffActionItems: refined.staffActionItems }
        : {}),
      ...(refined.keySpecs.length > 0 ? { keySpecs: refined.keySpecs } : {}),
      ...(refined.pairedContextNote
        ? { pairedContextNote: refined.pairedContextNote }
        : {}),
      smartCorrections: refined.smartCorrections,
      ...(refined.needsTranslation ? { needsTranslation: true } : {}),
      detectedLanguage: refined.detectedLanguage,
      transcribedAt: new Date().toISOString(),
      model: refined.summaryModel,
    };
  } else {
    return NextResponse.json(
      { ok: false, error: "Voice note audio file is not available locally." },
      { status: 404 }
    );
  }

  meta.voiceTranscript = nextTranscript;
  await conv.execute({
    sql: `UPDATE messages SET metadata_json = ? WHERE id = ?`,
    args: [JSON.stringify(meta), messageId],
  });

  socketHub.emit("conversation:updated", { conversationId: id });
  return NextResponse.json({ ok: true, voiceTranscript: nextTranscript });
}

/**
 * Background auto-transcription for freshly sent outbound staff audio notes.
 */
export async function autoTranscribeMessageInBackground(params: {
  conversationId: string;
  messageId: string;
  meta: Record<string, unknown>;
  customerPhone: string;
}): Promise<void> {
  try {
    if (!(await hasConfiguredVoiceSttKeyAsync())) return;
    const [resolved, conversationContext] = await Promise.all([
      resolveMessageMediaBytes(params.meta, params.customerPhone),
      loadVoiceConversationContext(params.conversationId, params.messageId).catch(
        () => undefined
      ),
    ]);
    if (!resolved) return;
    const res = await transcribeVoiceNoteMedia({
      audioBytes: resolved.bytes,
      mimeType: resolved.mimeType || "audio/ogg",
      fileName: resolved.fileName,
      conversationContext,
    });
    if (!res.ok) return;

    const conv = getRawLibSqlClient("conversations");
    const rowRes = await conv.execute({
      sql: `SELECT metadata_json FROM messages WHERE id = ? LIMIT 1`,
      args: [params.messageId],
    });
    const latestMeta = parseJsonMeta(rowRes.rows[0]?.metadata_json);
    latestMeta.voiceTranscript = res.data;
    await conv.execute({
      sql: `UPDATE messages SET metadata_json = ? WHERE id = ?`,
      args: [JSON.stringify(latestMeta), params.messageId],
    });
    socketHub.emit("conversation:updated", {
      conversationId: params.conversationId,
    });
    socketHub.emit("message:status", {
      conversationId: params.conversationId,
      messageId: params.messageId,
      voiceTranscript: res.data,
    });
  } catch {
    // Non-blocking background enhancement
  }
}

export async function handleExtractMediaSpecs(ctx: ConversationActionContext) {
  const { id, body, conv, customerPhone } = ctx;
  const messageId = String(body.messageId || "").trim();
  if (!messageId) {
    return NextResponse.json(
      { ok: false, error: "messageId is required." },
      { status: 400 }
    );
  }

  const msgRes = await conv.execute({
    sql: `SELECT id, body, metadata_json FROM messages WHERE id = ? AND conversation_id = ? LIMIT 1`,
    args: [messageId, id],
  });
  const row = msgRes.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    return NextResponse.json(
      { ok: false, error: "Message not found." },
      { status: 404 }
    );
  }

  const meta = parseJsonMeta(row.metadata_json);
  const resolved = await resolveMessageMediaBytes(meta, customerPhone);
  if (!resolved) {
    return NextResponse.json(
      { ok: false, error: "Attachment file is not available locally." },
      { status: 404 }
    );
  }

  const res = await extractRfqSpecsFromMedia({
    bytes: resolved.bytes,
    mimeType: resolved.mimeType,
    fileName: resolved.fileName,
    caption: resolved.caption || String(row.body || ""),
  });
  if (!res.ok) {
    return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
  }

  meta.extractedSpecs = res.specs;
  await conv.execute({
    sql: `UPDATE messages SET metadata_json = ? WHERE id = ?`,
    args: [JSON.stringify(meta), messageId],
  });

  socketHub.emit("conversation:updated", { conversationId: id });
  return NextResponse.json({ ok: true, extractedSpecs: res.specs });
}
