import crypto from "node:crypto";
import {
  downloadAndPersistMetaMediaToDisk,
  downloadExternalAdThumbnailToDisk,
  hasConfiguredVoiceSttKeyAsync,
  readLocalCachedMedia,
  transcribeVoiceNoteMedia,
} from "@cc/connections";
import {
  extractGoogleMapsLinksFromText,
  getRawLibSqlClient,
  resolveInternalStaffCallerByPhone,
  upsertCustomerSharedMedia,
  upsertSyncedContact,
} from "@cc/database";
import { enqueueJob } from "@cc/queue";
import { socketHub } from "@cc/sockets";
import { invalidateWhatsAppCacheTags } from "@cc/storage";
import { logConversationAssignment } from "@cc/workers/core/assignment-tracking";
import { processInboundAutomations } from "@cc/workers/core/inbound-ai-orchestrator";
import {
  claimInboundWaMessageId,
  releaseInboundWaMessageId,
} from "@cc/workers/core/webhook-idempotency";
import { triggerWorkerQueueDrain } from "@cc/workers/core/worker-daemon";
import { isOwnerWhatsAppPhone } from "@cc/workers/owner-desk";
import { parseInboundMessageContent } from "./parse-inbound";
import { extractQuotedMediaFromMessageRow } from "./quoted-media";
import { loadVoiceConversationContext } from "./voice-context";

const gInboundAutomationState = globalThis as unknown as {
  __ccInFlightAutomations?: Set<Promise<void>>;
};
const inFlightInboundAutomations = (gInboundAutomationState.__ccInFlightAutomations ??= new Set<Promise<void>>());

export async function awaitPendingInboundAutomations(timeoutMs = 3500): Promise<void> {
  if (inFlightInboundAutomations.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  await Promise.race([
    Promise.allSettled(Array.from(inFlightInboundAutomations)),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(100, timeoutMs));
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
}

async function ensureInboundCustomerAndContact(params: {
  e164: string;
  contactName: string;
  whatsappProfileName: string;
  adPlatformTag?: string;
  nowIso: string;
}): Promise<string> {
  const { e164, contactName, whatsappProfileName, adPlatformTag, nowIso } = params;
  const crm = getRawLibSqlClient("crm_orders");

  const [existingCust] = await Promise.all([
    crm.execute({
      sql: `SELECT id FROM customers WHERE phone = ? LIMIT 1`,
      args: [e164],
    }),
    upsertSyncedContact({
      phone: e164,
      name: contactName,
      whatsappName: whatsappProfileName || undefined,
      source: "WHATSAPP_INBOUND",
      ...(adPlatformTag ? { tags: [adPlatformTag] } : {}),
      lastContactedAt: nowIso,
    }).catch(() => {}),
  ]);

  let custId = existingCust.rows[0] ? String(existingCust.rows[0].id) : "";
  if (!custId) {
    custId = `cust_${crypto.randomUUID().slice(0, 8)}`;
    await crm
      .execute({
        sql: `INSERT OR IGNORE INTO customers (id, phone, name, acrio_segment, last_interaction_at, created_at)
              VALUES (?, ?, ?, 'Inbound WhatsApp Lead', ?, ?)`,
        args: [custId, e164, contactName, nowIso, nowIso],
      })
      .catch(() => {});
  }

  return custId;
}

function formatInboundPreviewText(parsed: ReturnType<typeof parseInboundMessageContent>): string {
  if (parsed.mediaMeta) {
    const caption = String(parsed.mediaMeta.caption || "").trim();
    if (caption) return caption.slice(0, 140);
    if (parsed.messageType === "AUDIO") return "Sent a voice message";
    if (parsed.messageType === "IMAGE") {
      return parsed.mediaMeta.isSticker ? "Sent a sticker" : "Sent an image";
    }
    if (parsed.messageType === "VIDEO") return "Sent a video";
    if (parsed.messageType === "DOCUMENT") {
      return parsed.mediaMeta.filename
        ? `Sent a document: ${parsed.mediaMeta.filename}`.slice(0, 140)
        : "Sent a document";
    }
    return "Sent an attachment";
  }
  if (parsed.locationPin) {
    return parsed.locationPin.name
      ? `Shared location: ${parsed.locationPin.name}`.slice(0, 140)
      : "Shared a location";
  }
  if (parsed.rawType === "reaction" || parsed.reactionEmoji !== undefined) {
    return parsed.reactionEmoji
      ? `Reacted ${parsed.reactionEmoji} to your message`
      : "Removed a reaction";
  }
  return String(parsed.textBody || "").slice(0, 140);
}

function buildInboundMessageMeta(
  contextWaId: string,
  orig: Record<string, unknown> | undefined,
  parsed: ReturnType<typeof parseInboundMessageContent>
): Record<string, unknown> {
  const metaObj: Record<string, unknown> = {};
  if (contextWaId) {
    let origMeta: Record<string, unknown> = {};
    if (orig?.metadata_json) {
      try {
        origMeta = JSON.parse(String(orig.metadata_json));
      } catch {
        origMeta = {};
      }
    }
    metaObj.replyTo = orig
      ? (() => {
          const qMedia = extractQuotedMediaFromMessageRow({
            message_type: orig.message_type,
            metadata: origMeta,
          });
          return {
            messageId: String(orig.id),
            waMessageId: contextWaId,
            senderName: String(orig.sender_name || "Classic Concepts"),
            senderType: String(orig.sender_type || "STAFF"),
            direction: String(orig.direction || "OUTBOUND"),
            body: String(orig.body || "").slice(0, 380),
            mediaType: qMedia.mediaType,
            mediaUrl: qMedia.mediaUrl,
            fileName: qMedia.fileName,
            mimeType: qMedia.mimeType,
            productSlug: origMeta.productSlug ? String(origMeta.productSlug) : null,
            productName: origMeta.productName ? String(origMeta.productName) : null,
            variantName: origMeta.variantName ? String(origMeta.variantName) : null,
          };
        })()
      : {
          messageId: null,
          waMessageId: contextWaId,
          senderName: "Earlier WhatsApp message",
          senderType: "STAFF",
          direction: "OUTBOUND",
          body: "Customer replied to an earlier message on WhatsApp",
          productSlug: null,
          productName: null,
          variantName: null,
        };
  }

  if (parsed.mediaMeta) {
    const m = parsed.mediaMeta;
    metaObj.media = {
      media_id: m.mediaId,
      mime_type: m.mimeType,
      filename: m.filename,
      caption: m.caption,
      sha256: m.sha256,
      download_url: `/api/media/${m.mediaId}`,
      mediaId: m.mediaId,
      mimeType: m.mimeType,
      downloadUrl: `/api/media/${m.mediaId}`,
      isSticker: Boolean(m.isSticker),
    };
    metaObj.media_id = m.mediaId;
    metaObj.mediaId = m.mediaId;
    metaObj.mime_type = m.mimeType;
    metaObj.mimeType = m.mimeType;
    if (m.filename) metaObj.filename = m.filename;
    if (m.caption) metaObj.caption = m.caption;
    if (m.sha256) metaObj.sha256 = m.sha256;
    if (m.isSticker) metaObj.isSticker = true;
  } else if (parsed.locationPin) {
    metaObj.locationPin = parsed.locationPin;
  } else if (parsed.isUnsupportedMessage) {
    metaObj.unsupportedAttachment = true;
    metaObj.rawWaType = parsed.rawType || "unsupported";
    if (parsed.unsupportedReason) {
      metaObj.unsupportedReason = parsed.unsupportedReason;
    }
  } else if (parsed.reactionEmoji !== undefined) {
    metaObj.reaction = {
      emoji: parsed.reactionEmoji,
      messageId: parsed.reactionTargetWaId || null,
    };
  }
  if (parsed.adReferral) {
    metaObj.adReferral = parsed.adReferral;
  }

  return metaObj;
}

export async function handleInboundMessage(
  msg: any,
  contacts: any[],
  nowIso: string
): Promise<void> {
  const inboundWaMessageId = String(msg?.id || "").trim();
  if (inboundWaMessageId) {
    const isFirstDelivery = await claimInboundWaMessageId(inboundWaMessageId);
    if (!isFirstDelivery) return;
  }

  const fromDigits = String(msg?.from || "").replace(/\D/g, "");
  if (!fromDigits) return;
  const e164 = `+${fromDigits}`;
  const whatsappProfileName = String(contacts[0]?.profile?.name || "").trim();
  const contactName = whatsappProfileName || e164;

  let msgTimestampIso = nowIso;
  if (msg?.timestamp) {
    const epochSec = Number(msg.timestamp);
    if (!Number.isNaN(epochSec) && epochSec > 0) {
      msgTimestampIso = new Date(epochSec * 1000).toISOString();
    }
  }
  const msgWindowExp = new Date(
    new Date(msgTimestampIso).getTime() + 24 * 60 * 60 * 1000
  ).toISOString();

  const parsed = parseInboundMessageContent(msg);
  const contextWaId = String(msg?.context?.id || parsed.reactionTargetWaId || "").trim();
  const isPassiveEvent =
    parsed.rawType === "reaction" ||
    parsed.rawType === "system" ||
    parsed.rawType === "request_welcome";
  const skipUnreadAndPush =
    parsed.rawType === "system" ||
    parsed.rawType === "request_welcome";
  let isAudioDocumentPrecheck = false;
  if (parsed.messageType === "DOCUMENT" && parsed.mediaMeta) {
    const mLow = String(parsed.mediaMeta.mimeType || "").toLowerCase().split(";")[0].trim();
    const fLow = String(parsed.mediaMeta.filename || "").toLowerCase().trim();
    isAudioDocumentPrecheck =
      mLow.startsWith("audio/") ||
      /\.(ogg|opus|mp3|m4a|wav|aac|webm)$/i.test(fLow);
  }

  let custId = "";
  const conv = getRawLibSqlClient("conversations");
  let convId = "";
  const inboundMsgId = `msg_${crypto.randomUUID().slice(0, 8)}`;
  let isNew = false;
  let prevStatus = "";
  let prevStaffId: string | null = null;
  let resetToAcrio = false;
  let priorOutboundMarkedRead = 0;
  let resolvedAdReferral = parsed.adReferral || null;
  let committed = false;
  let metaObj: Record<string, unknown> = {};

  try {
    custId = await ensureInboundCustomerAndContact({
      e164,
      contactName,
      whatsappProfileName,
      adPlatformTag: parsed.adReferral?.platformLabel,
      nowIso,
    });

    const tx = await conv.transaction("write");

    try {
      const existingConv = await tx.execute({
        sql: `SELECT id, status, assigned_staff_id FROM conversations WHERE customer_phone = ? LIMIT 1`,
        args: [e164],
      });
      const origRes = contextWaId
        ? await tx.execute({
            sql: `SELECT id, sender_name, sender_type, direction, message_type, body, metadata_json
                  FROM messages WHERE wa_message_id = ? LIMIT 1`,
            args: [contextWaId],
          })
        : null;

      metaObj = buildInboundMessageMeta(
        contextWaId,
        origRes?.rows[0] as Record<string, unknown> | undefined,
        parsed
      );

    isNew = existingConv.rows.length === 0;
    prevStatus = existingConv.rows[0] ? String(existingConv.rows[0].status) : "";
    prevStaffId = existingConv.rows[0]?.assigned_staff_id
      ? String(existingConv.rows[0].assigned_staff_id)
      : null;
    convId = isNew
      ? `conv_${crypto.randomUUID().slice(0, 8)}`
      : String(existingConv.rows[0].id);

    // If Meta sent `referral` on a `request_welcome` event right before the user's opening text, carry it forward onto the opening text message.
    let effectiveAdReferral = parsed.adReferral || null;
    if (
      !effectiveAdReferral &&
      !isNew &&
      parsed.rawType !== "request_welcome" &&
      parsed.rawType !== "reaction" &&
      parsed.rawType !== "system"
    ) {
      const welcomeCutoffIso = new Date(
        new Date(msgTimestampIso).getTime() - 120 * 1000
      ).toISOString();
      const recentWelcomeRes = await tx
        .execute({
          sql: `SELECT body, metadata_json
                FROM messages
                WHERE conversation_id = ?
                  AND direction = 'INBOUND'
                  AND created_at >= ?
                ORDER BY created_at DESC
                LIMIT 3`,
          args: [convId, welcomeCutoffIso],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] }));
      const latestRow = recentWelcomeRes.rows[0];
      if (latestRow?.metadata_json && /^\[(?:Customer opened WhatsApp chat|Opened chat from )/i.test(String(latestRow.body || ""))) {
        try {
          const prevMeta = JSON.parse(String(latestRow.metadata_json)) as Record<string, unknown>;
          if (prevMeta?.adReferral && typeof prevMeta.adReferral === "object") {
            effectiveAdReferral = prevMeta.adReferral as typeof parsed.adReferral;
            metaObj.adReferral = effectiveAdReferral;
          }
        } catch {
          // Ignore malformed prior metadata
        }
      }
    }
    resolvedAdReferral = effectiveAdReferral;

    const friendlyPreview = formatInboundPreviewText(parsed);

    if (isNew) {
      await tx.execute({
        sql: `INSERT INTO conversations (
          id, customer_phone, customer_name, customer_id, status, priority,
          smart_category, assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
          escalation_level, waiting_since, unread_count, last_message_preview, last_message_at,
          last_message_direction, last_message_status, window_expires_at, created_at
        ) VALUES (?, ?, ?, ?, 'OPEN', 'NORMAL', 'General Enquiry', 'ACRIO', 'ACRIO', NULL, 'System (ACRIO)', 'P0', NULL, ?, ?, ?, 'INBOUND', 'DELIVERED', ?, ?)`,
        args: [
          convId,
          e164,
          contactName,
          custId,
          skipUnreadAndPush ? 0 : 1,
          friendlyPreview,
          msgTimestampIso,
          msgWindowExp,
          nowIso,
        ],
      });
    } else {
      resetToAcrio = !isPassiveEvent && prevStatus === "RESOLVED";
      const isHumanOwned = !resetToAcrio && !isPassiveEvent && prevStaffId !== "ACRIO";
      await tx.execute({
        sql: `UPDATE conversations
              SET status = CASE WHEN ? = 1 THEN 'OPEN' ELSE status END,
                  assigned_staff_id = CASE WHEN ? = 1 THEN 'ACRIO' ELSE assigned_staff_id END,
                  assigned_staff_name = CASE WHEN ? = 1 THEN 'ACRIO' ELSE assigned_staff_name END,
                  assigned_team_id = CASE WHEN ? = 1 THEN NULL ELSE assigned_team_id END,
                  assigned_team_name = CASE WHEN ? = 1 THEN 'System (ACRIO)' ELSE assigned_team_name END,
                  escalation_level = CASE WHEN ? = 1 THEN 'P0' ELSE escalation_level END,
                  waiting_since = CASE WHEN ? = 1 THEN COALESCE(waiting_since, ?) ELSE waiting_since END,
                  unread_count = CASE WHEN ? = 1 THEN unread_count ELSE unread_count + 1 END,
                  last_message_preview = ?,
                  last_message_at = ?,
                  last_message_direction = 'INBOUND',
                  last_message_status = 'DELIVERED',
                  window_expires_at = CASE WHEN ? = 1 THEN window_expires_at ELSE ? END
              WHERE id = ?`,
        args: [
          resetToAcrio ? 1 : 0,
          resetToAcrio ? 1 : 0,
          resetToAcrio ? 1 : 0,
          resetToAcrio ? 1 : 0,
          resetToAcrio ? 1 : 0,
          resetToAcrio ? 1 : 0,
          isHumanOwned && !skipUnreadAndPush ? 1 : 0,
          nowIso,
          skipUnreadAndPush ? 1 : 0,
          friendlyPreview,
          msgTimestampIso,
          skipUnreadAndPush ? 1 : 0,
          msgWindowExp,
          convId,
        ],
      });
      if (!skipUnreadAndPush) {
        await tx.execute({
          sql: `UPDATE staff_conversation_states
                SET unread_count = unread_count + 1,
                    updated_at = ?
                WHERE conversation_id = ?`,
          args: [nowIso, convId],
        });
      }
    }

    const markReadRes = await tx.execute({
      sql: `UPDATE messages
            SET delivery_status = 'READ'
            WHERE conversation_id = ?
              AND direction = 'OUTBOUND'
              AND delivery_status IN ('SENDING', 'SENT', 'DELIVERED')`,
      args: [convId],
    });
    priorOutboundMarkedRead = Number(markReadRes.rowsAffected ?? 0);

    await tx.execute({
      sql: `INSERT INTO messages (
        id, conversation_id, direction, sender_type, sender_name, message_type,
        billing_category, body, metadata_json, wa_message_id, delivery_status, created_at
      ) VALUES (?, ?, 'INBOUND', 'CUSTOMER', ?, ?, 'FREE_CHAT', ?, ?, ?, 'DELIVERED', ?)`,
      args: [
        inboundMsgId,
        convId,
        contactName,
        parsed.messageType,
        String(parsed.textBody),
        JSON.stringify(metaObj),
        inboundWaMessageId || null,
        msgTimestampIso,
      ],
    });

    await tx.commit();
    committed = true;
    } catch (err) {
      await tx.rollback().catch(() => {});
      const errCode = String((err as { code?: unknown })?.code || "");
      const errMsg = String((err as Error)?.message || err || "");
      if (
        inboundWaMessageId &&
        (errCode === "23505" ||
          /duplicate key value|UNIQUE constraint failed/i.test(errMsg))
      ) {
        return;
      }
      throw err;
    }
  } catch (err) {
    if (!committed && inboundWaMessageId) {
      releaseInboundWaMessageId(inboundWaMessageId);
    }
    throw err;
  }

  if (isNew) {
    void invalidateWhatsAppCacheTags(["contacts-meta"]).catch(() => {});
  }

  if ((isNew || resetToAcrio) && !isPassiveEvent) {
    const assignTime = new Date(Math.max(0, Date.now() - 2)).toISOString();
    await logConversationAssignment({
      conversationId: convId,
      customerPhone: e164,
      customerName: contactName,
      toStaffId: "ACRIO",
      toStaffName: "ACRIO",
      toTeamId: null,
      toTeamName: "System (ACRIO)",
      escalationLevel: "P0",
      assignmentSource: "INITIAL_SYSTEM",
      assignedByName: "System",
      reason: isNew
        ? "Customer started a new WhatsApp chat"
        : "Customer messaged after previous resolution",
      assignedAt: assignTime,
    });
  }

  if (priorOutboundMarkedRead > 0) {
    socketHub.emit("message:status", {
      conversationId: convId,
      status: "READ",
      markAllOutboundRead: true,
    });
  }

  // Always cache inbound WhatsApp media to durable local vault storage, and tag direct client shares by customer phone
  const staffMatch = await resolveInternalStaffCallerByPhone(e164).catch(() => null);
  const isInternalCaller = isOwnerWhatsAppPhone(e164) || Boolean(staffMatch);
  let voiceSttPromise: Promise<string | null> | null = null;
  if (parsed.mediaMeta?.mediaId) {
    const mediaMeta = parsed.mediaMeta;
    const mediaPipelinePromise = downloadAndPersistMetaMediaToDisk({
      mediaId: mediaMeta.mediaId,
      customerPhone: isInternalCaller ? undefined : e164,
      fileName: mediaMeta.filename,
      mimeType: mediaMeta.mimeType,
      sourceLabel: isInternalCaller
        ? `Owner/Staff (${staffMatch?.name || contactName})`
        : `Client (${contactName})`,
    })
      .then(async (dl): Promise<string | null> => {
        const mediaMimeLow = String(
          dl?.mimeType || mediaMeta.mimeType || ""
        )
          .toLowerCase()
          .split(";")[0]
          .trim();
        const mediaFileLow = String(
          dl?.fileName || mediaMeta.filename || ""
        )
          .toLowerCase()
          .trim();
        const isAudioDocument =
          parsed.messageType === "DOCUMENT" &&
          (mediaMimeLow.startsWith("audio/") ||
            /\.(ogg|opus|mp3|m4a|wav|aac|webm)$/i.test(mediaFileLow));
        if (
          (parsed.messageType !== "AUDIO" && !isAudioDocument) ||
          !dl?.ok ||
          !(await hasConfiguredVoiceSttKeyAsync())
        ) {
          return null;
        }
        const cached = await readLocalCachedMedia(mediaMeta.mediaId);
        if (!cached) return null;
        const conversationContext = await loadVoiceConversationContext(
          convId,
          inboundMsgId
        ).catch(() => undefined);
        const stt = await transcribeVoiceNoteMedia({
          audioBytes: cached.buffer,
          mimeType: cached.mimeType || mediaMeta.mimeType || "audio/ogg",
          fileName: cached.fileName || mediaMeta.filename || "voice.ogg",
          conversationContext,
        });
        if (!stt.ok) return null;
        const convClient = getRawLibSqlClient("conversations");
        const existingMsgRes = await convClient.execute({
          sql: `SELECT metadata_json FROM messages WHERE id = ? LIMIT 1`,
          args: [inboundMsgId],
        });
        let nextMeta: Record<string, unknown> = {};
        const rawJson = existingMsgRes.rows[0]?.metadata_json;
        if (rawJson) {
          try {
            nextMeta = JSON.parse(String(rawJson)) as Record<string, unknown>;
          } catch {
            nextMeta = {};
          }
        }
        nextMeta.voiceTranscript = stt.data;
        await convClient.execute({
          sql: `UPDATE messages SET metadata_json = ? WHERE id = ?`,
          args: [JSON.stringify(nextMeta), inboundMsgId],
        });
        socketHub.emit("conversation:updated", { conversationId: convId });
        socketHub.emit("message:status", {
          conversationId: convId,
          messageId: inboundMsgId,
          voiceTranscript: stt.data,
        });
        const transcriptText = String(
          stt.data.englishTranslation || stt.data.transcript || stt.data.englishSummary || ""
        ).trim();
        return transcriptText || null;
      })
      .catch(() => null);
    if (parsed.messageType === "AUDIO" || isAudioDocumentPrecheck) {
      voiceSttPromise = mediaPipelinePromise;
    } else {
      void mediaPipelinePromise;
    }
  }
  if (!isInternalCaller) {
    if (parsed.mediaMeta?.mediaId && (parsed.messageType === "IMAGE" || parsed.messageType === "VIDEO" || parsed.messageType === "DOCUMENT" || parsed.messageType === "AUDIO")) {
      await upsertCustomerSharedMedia({
        customerPhone: e164,
        conversationId: convId,
        messageId: inboundMsgId,
        waMediaId: parsed.mediaMeta.mediaId,
        localMediaId: parsed.mediaMeta.mediaId,
        itemKind: parsed.messageType,
        title: parsed.mediaMeta.filename || parsed.messageType,
        caption: parsed.mediaMeta.caption || "",
        mimeType: parsed.mediaMeta.mimeType,
        sourceType: "CLIENT_DIRECT",
        sourceLabel: `Sent by ${contactName}`,
        receivedViaPhone: e164,
        receivedViaName: contactName,
        createdAt: msgTimestampIso,
      }).catch(() => {});
    }
    if (parsed.locationPin) {
      await upsertCustomerSharedMedia({
        customerPhone: e164,
        conversationId: convId,
        messageId: inboundMsgId,
        itemKind: "LOCATION",
        title: parsed.locationPin.name,
        caption: parsed.locationPin.address,
        latitude: parsed.locationPin.latitude,
        longitude: parsed.locationPin.longitude,
        locationAddress: parsed.locationPin.address,
        mapsUrl: parsed.locationPin.mapsUrl,
        sourceType: "CLIENT_DIRECT",
        sourceLabel: `Location sent by ${contactName}`,
        receivedViaPhone: e164,
        receivedViaName: contactName,
        createdAt: msgTimestampIso,
      }).catch(() => {});
    } else {
      for (const link of extractGoogleMapsLinksFromText(parsed.textBody)) {
        await upsertCustomerSharedMedia({
          customerPhone: e164,
          conversationId: convId,
          messageId: inboundMsgId,
          itemKind: "LOCATION",
          title: "Shared Map Link",
          caption: parsed.textBody.slice(0, 240),
          latitude: link.latitude,
          longitude: link.longitude,
          mapsUrl: link.mapsUrl,
          sourceType: "CLIENT_DIRECT",
          sourceLabel: `Map link sent by ${contactName}`,
          receivedViaPhone: e164,
          receivedViaName: contactName,
          createdAt: msgTimestampIso,
        }).catch(() => {});
      }
    }
  }

  socketHub.emit("message:new", {
    conversationId: convId,
    messageId: inboundMsgId,
    direction: "INBOUND",
    customerName: contactName,
    customerPhone: e164,
    senderName: contactName,
    messageType: parsed.messageType,
    text: String(parsed.textBody || "").slice(0, 220),
    silent: skipUnreadAndPush || undefined,
    assignedStaffId:
      !resetToAcrio && prevStaffId && prevStaffId !== "ACRIO"
        ? prevStaffId
        : undefined,
  });

  const adThumbSource = resolvedAdReferral;
  if (adThumbSource) {
    const adThumbRemote =
      adThumbSource.thumbnailUrl || adThumbSource.imageUrl || "";
    if (/^https?:\/\//i.test(adThumbRemote)) {
      void downloadExternalAdThumbnailToDisk({
        sourceUrl: adThumbRemote,
        adSourceId: adThumbSource.sourceId,
      })
        .then(async (saved) => {
          if (!saved.ok || !saved.localUrl) return;
          const convClient = getRawLibSqlClient("conversations");
          const rowRes = await convClient.execute({
            sql: `SELECT metadata_json FROM messages WHERE id = ? LIMIT 1`,
            args: [inboundMsgId],
          });
          let nextMeta: Record<string, unknown> = {};
          const rawJson = rowRes.rows[0]?.metadata_json;
          if (rawJson) {
            try {
              nextMeta = JSON.parse(String(rawJson)) as Record<string, unknown>;
            } catch {
              nextMeta = {};
            }
          }
          const existingAd =
            nextMeta.adReferral && typeof nextMeta.adReferral === "object"
              ? (nextMeta.adReferral as Record<string, unknown>)
              : { ...adThumbSource };
          nextMeta.adReferral = {
            ...existingAd,
            localThumbnailUrl: saved.localUrl,
          };
          await convClient.execute({
            sql: `UPDATE messages SET metadata_json = ? WHERE id = ?`,
            args: [JSON.stringify(nextMeta), inboundMsgId],
          });
          socketHub.emit("conversation:updated", { conversationId: convId });
        })
        .catch(() => {});
    }
  }

  // Emoji reactions, WhatsApp system notices, and passive chat-open events should stay visible without triggering premature AI replies
  if (
    parsed.rawType === "reaction" ||
    parsed.rawType === "system" ||
    parsed.rawType === "request_welcome"
  ) {
    return;
  }

  let effectiveInboundText = String(parsed.textBody);
  let voiceTranscriptText = "";
  if (voiceSttPromise) {
    const waitMs = Math.max(
      500,
      Number(process.env.ACRIO_VOICE_STT_WAIT_MS ?? 8000) || 8000
    );
    let waitTimer: ReturnType<typeof setTimeout> | null = null;
    const waitedTranscript = await Promise.race([
      voiceSttPromise,
      new Promise<null>((resolve) => {
        waitTimer = setTimeout(() => resolve(null), waitMs);
        waitTimer.unref?.();
      }),
    ]);
    if (waitTimer) clearTimeout(waitTimer);
    if (waitedTranscript && waitedTranscript.trim()) {
      voiceTranscriptText = waitedTranscript.trim();
      effectiveInboundText = voiceTranscriptText;
    }
  }

  const automationPayload = {
    conversationId: convId,
    customerPhone: e164,
    inboundText: effectiveInboundText,
    isNewConversation: isNew || prevStatus === "RESOLVED",
    isButtonClick: parsed.isButtonClick,
    buttonPayload: parsed.buttonPayload || undefined,
    buttonText: parsed.buttonText || undefined,
    replyToWaMessageId: contextWaId || undefined,
    waMessageId: inboundWaMessageId || undefined,
    adReferral: resolvedAdReferral,
    attachment: parsed.mediaMeta
      ? {
          mediaType: parsed.messageType,
          filename: parsed.mediaMeta.filename,
          mimeType: parsed.mediaMeta.mimeType,
          caption: parsed.mediaMeta.caption,
          mediaId: parsed.mediaMeta.mediaId,
          sha256: parsed.mediaMeta.sha256,
          isSticker: Boolean(parsed.mediaMeta.isSticker),
          voiceTranscriptText: voiceTranscriptText || undefined,
        }
      : parsed.isUnsupportedMessage
      ? {
          mediaType: "UNSUPPORTED",
          mimeType: parsed.rawType ? `whatsapp/${parsed.rawType}` : "application/octet-stream",
        }
      : null,
  };

  const shouldDurableQueue =
    process.env.NODE_ENV === "production" &&
    process.env.WHATSAPP_FORCE_SANDBOX_FOR_TESTS !== "1";

  if (shouldDurableQueue) {
    try {
      await enqueueJob("acrio:inbound_turn", automationPayload);
      triggerWorkerQueueDrain();
      return;
    } catch (queueErr) {
      console.error("[whatsapp webhook] enqueueJob acrio:inbound_turn failed, running inline:", queueErr);
    }
  }

  const automationTask = processInboundAutomations(automationPayload)
    .catch((err) => {
      console.error("[whatsapp webhook] processInboundAutomations failed:", err);
    })
    .finally(() => {
      inFlightInboundAutomations.delete(automationTask);
    });
  inFlightInboundAutomations.add(automationTask);
}
