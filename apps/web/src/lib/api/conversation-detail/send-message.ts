import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  detectMessageLanguageHint,
  formatWhatsAppOutboundText,
  isGenuineEnglishTranslationText,
  isWhatsAppServiceWindowOpen,
  sendWhatsAppCloudMessage,
  translateInboundMessageToEnglish,
} from "@cc/connections";
import {
  getRawLibSqlClient,
  hasExistingChatOrCustomerHistory,
  isFirstContactGreetingTemplate,
  upsertCustomerSharedMedia,
} from "@cc/database";
import { isDevRole } from "@cc/rbac";
import { socketHub } from "@cc/sockets";
import { explainMetaWhatsAppError } from "@cc/ui";
import {
  logConversationAssignment,
  recordAssignedFirstResponse,
  recordDualPricingLedgerEntry,
  scheduleSandboxDeliveryReceipt,
  settleOpenNoteActionsAfterOutbound,
  type BillingMessageCategory,
} from "@cc/workers";
import {
  buildOutboundMetadataJson,
  parseLocationPin,
  parseOutboundAttachment,
  resolveOutboundTemplateComponents,
} from "./outbound-payload";
import { autoTranscribeMessageInBackground } from "./media-intelligence";
import { preserveAssignedStaffUnreadBeforeAnswer } from "./staff-conv-state";
import { resolveQuotedReply, type ConversationActionContext } from "./shared";

export async function handleSendMessage(ctx: ConversationActionContext) {
  const { id, user, body, conv, cRow, customerPhone, nowMs, nowIso } = ctx;

  const rawText = String(body.text || "").trim();
  const attachment = parseOutboundAttachment(body);
  const locationPin = parseLocationPin(body);

  if (!rawText && !attachment && !locationPin) {
    return NextResponse.json(
      { ok: false, error: "Message or attachment cannot be empty." },
      { status: 400 }
    );
  }

  const text =
    rawText ||
    (locationPin
      ? `*${locationPin.name}*\n${locationPin.address}\n\n*Google Maps:* ${locationPin.mapsUrl}`
      : attachment?.mediaType === "DOCUMENT" && attachment.fileName
      ? `[Document] ${attachment.fileName}`
      : attachment?.mediaType === "VIDEO"
      ? `[Video] ${attachment.fileName || "Video"}`
      : attachment?.mediaType === "AUDIO"
      ? `[Audio] ${attachment.fileName || "Audio"}`
      : attachment?.productName
      ? `*${attachment.productName}*${attachment.variantName ? ` (${attachment.variantName})` : ""}`
      : `[${attachment?.mediaType || "Attachment"}]`);

  const templateName = body.templateName ? String(body.templateName).trim() : undefined;
  const isTemplate = body.messageType === "TEMPLATE" || Boolean(templateName);
  if (!isTemplate && !isWhatsAppServiceWindowOpen(cRow.window_expires_at, nowMs)) {
    return NextResponse.json(
      {
        ok: false,
        windowClosed: true,
        error:
          "24-hour customer service window is closed. Choose an approved WhatsApp template instead.",
      },
      { status: 400 }
    );
  }
  let tplRecord: Record<string, unknown> | null = null;
  if (isTemplate && templateName) {
    const mkt = getRawLibSqlClient("marketing");
    const tplCheck = await mkt.execute({
      sql: `SELECT name, approval_status, language, header_type, header_text, body_text, header_media_url, header_location_json, buttons_json, variables_schema_json FROM templates WHERE name = ? LIMIT 1`,
      args: [templateName],
    });
    if (tplCheck.rows[0]) {
      tplRecord = tplCheck.rows[0] as Record<string, unknown>;
      if (String(tplRecord.approval_status) !== "APPROVED") {
        return NextResponse.json(
          {
            ok: false,
            error: `Only official Meta-APPROVED templates can be sent on WhatsApp ("${templateName}" is ${String(
              tplRecord.approval_status
            )}).`,
          },
          { status: 400 }
        );
      }
    }
    if (
      isFirstContactGreetingTemplate({
        name: templateName,
        headerText: tplRecord?.header_text ? String(tplRecord.header_text) : null,
        bodyText: tplRecord?.body_text ? String(tplRecord.body_text) : null,
      })
    ) {
      const isExisting = await hasExistingChatOrCustomerHistory({
        conversationId: id,
        customerPhone,
      });
      if (isExisting) {
        return NextResponse.json(
          {
            ok: false,
            error:
              "Intro and Greeting templates can only be sent to first-time contacts. Choose an ongoing follow-up or update template for an existing customer or chat.",
          },
          { status: 400 }
        );
      }
    }
  }

  const templateBillingCategory: BillingMessageCategory =
    body.billingCategory === "MARKETING"
      ? "MARKETING"
      : body.billingCategory === "AUTHENTICATION"
      ? "AUTHENTICATION"
      : "UTILITY";

  const replyMeta = await resolveQuotedReply(conv, id, body);
  const rawCta =
    body.ctaButton && typeof body.ctaButton === "object"
      ? (body.ctaButton as Record<string, unknown>)
      : null;
  const ctaButtonMeta =
    rawCta && String(rawCta.url || "").trim()
      ? {
          label: String(rawCta.label || "Track Order").trim().slice(0, 20),
          url: String(rawCta.url || "").trim(),
          orderId: rawCta.orderId ? String(rawCta.orderId) : undefined,
          providerName: rawCta.providerName ? String(rawCta.providerName) : undefined,
          awbNumber: rawCta.awbNumber ? String(rawCta.awbNumber) : undefined,
        }
      : null;

  const { templateComponents, languageCode, headerMediaError } =
    resolveOutboundTemplateComponents(body, tplRecord);
  if (isTemplate && headerMediaError) {
    return NextResponse.json(
      { ok: false, error: headerMediaError },
      { status: 400 }
    );
  }

  // Send location pin sequentially before follow-up text so messages arrive in order
  const pinSend =
    locationPin && !templateName
      ? await sendWhatsAppCloudMessage({
          toPhone: customerPhone,
          bodyText: `${locationPin.name}\n${locationPin.address}\n${locationPin.mapsUrl}`,
          location: {
            latitude: locationPin.latitude,
            longitude: locationPin.longitude,
            name: locationPin.name,
            address: locationPin.address,
          },
          simulateAsyncDelivery: true,
          forceSandbox: Boolean(body.forceSandbox),
        })
      : null;

  const sendRes = await sendWhatsAppCloudMessage({
    toPhone: customerPhone,
    bodyText: text,
    templateName,
    templateComponents,
    languageCode,
    skipAutoChatRecord: Boolean(templateName),
    replyToWaMessageId: replyMeta?.waMessageId || undefined,
    media: attachment
      ? {
          type: attachment.mediaType,
          url: attachment.url,
          waMediaId: attachment.waMediaId,
          caption: rawText || undefined,
          fileName: attachment.fileName,
          mimeType: attachment.mimeType,
        }
      : undefined,
    ctaButton: ctaButtonMeta
      ? {
          label: ctaButtonMeta.label,
          url: ctaButtonMeta.url,
          footerText: "Classic Concepts & Classic Edge 53",
        }
      : undefined,
    simulateAsyncDelivery: true,
    forceSandbox: Boolean(body.forceSandbox),
  });

  const friendlySendError = !sendRes.ok
    ? explainMetaWhatsAppError(sendRes.metaErrorCode, sendRes.error)
    : null;
  const baseMetadataJson = buildOutboundMetadataJson({
    replyMeta,
    ctaButtonMeta,
    locationPin,
    attachment,
    rawText,
    deliveryError: !sendRes.ok
      ? {
          code: sendRes.metaErrorCode ?? null,
          message: friendlySendError?.summary || sendRes.error || "Message failed to send.",
          details: friendlySendError?.suggestion || sendRes.error || null,
        }
      : null,
  });

  let metadataJson = baseMetadataJson;
  const rawAiTranslation = body.aiTranslation as
    | {
        sourceLanguage?: unknown;
        sourceLanguageCode?: unknown;
        englishText?: unknown;
        direction?: unknown;
      }
    | null
    | undefined;
  const textLangHint = !isTemplate ? detectMessageLanguageHint(text) : null;
  const isValidEnglishCandidate = (candidate: string): boolean =>
    isGenuineEnglishTranslationText(text, candidate);

  let resolvedAiTranslation: {
    sourceLanguage: string;
    sourceLanguageCode: string;
    englishText: string;
    direction: "INBOUND_TO_EN" | "OUTBOUND_NATIVE";
  } | null = null;

  const suppliedEnglish =
    rawAiTranslation && typeof rawAiTranslation.englishText === "string"
      ? rawAiTranslation.englishText.trim()
      : "";

  if (suppliedEnglish && isValidEnglishCandidate(suppliedEnglish)) {
    resolvedAiTranslation = {
      sourceLanguage: String(
        rawAiTranslation?.sourceLanguage ||
          textLangHint?.languageName ||
          "Customer Language"
      ).trim(),
      sourceLanguageCode: String(
        rawAiTranslation?.sourceLanguageCode ||
          textLangHint?.languageCode ||
          "und"
      )
        .trim()
        .toLowerCase(),
      englishText: suppliedEnglish.slice(0, 1200),
      direction:
        rawAiTranslation?.direction === "INBOUND_TO_EN"
          ? "INBOUND_TO_EN"
          : "OUTBOUND_NATIVE",
    };
  } else if (!isTemplate && textLangHint?.isNonEnglish) {
    const fallbackTr = await translateInboundMessageToEnglish({
      text,
      hint: textLangHint,
    }).catch(() => null);
    const translatedEn = String(fallbackTr?.englishText || "").trim();
    if (translatedEn && isValidEnglishCandidate(translatedEn)) {
      resolvedAiTranslation = {
        sourceLanguage:
          fallbackTr?.sourceLanguage || textLangHint.languageName,
        sourceLanguageCode:
          fallbackTr?.sourceLanguageCode || textLangHint.languageCode,
        englishText: translatedEn.slice(0, 1200),
        direction: "OUTBOUND_NATIVE",
      };
    }
  }

  if (resolvedAiTranslation) {
    try {
      const parsedMeta = JSON.parse(baseMetadataJson || "{}") as Record<
        string,
        unknown
      >;
      parsedMeta.aiTranslation = {
        sourceLanguage: resolvedAiTranslation.sourceLanguage,
        sourceLanguageCode: resolvedAiTranslation.sourceLanguageCode,
        englishText: resolvedAiTranslation.englishText,
        translatedAt: nowIso,
        direction: resolvedAiTranslation.direction,
      };
      metadataJson = JSON.stringify(parsedMeta);
    } catch {
      // keep baseMetadataJson
    }
  }

  let pinMsgId: string | null = null;
  if (pinSend && locationPin) {
    pinMsgId = `msg_loc_${crypto.randomUUID().slice(0, 8)}`;
    await conv.execute({
      sql: `INSERT INTO messages (
        id, conversation_id, direction, sender_type, sender_staff_id, sender_name, message_type,
        billing_category, body, metadata_json, wa_message_id, delivery_status, created_at
      ) VALUES (?, ?, 'OUTBOUND', 'STAFF', ?, ?, 'LOCATION', 'FREE_CHAT', ?, ?, ?, ?, ?)`,
      args: [
        pinMsgId,
        id,
        user.id,
        user.name,
        `Location: ${locationPin.name} (${locationPin.mapsUrl})`,
        JSON.stringify({ locationPin }),
        pinSend.waMessageId,
        pinSend.deliveryStatus,
        nowIso,
      ],
    });
    if (pinSend.ok && pinSend.mode === "SANDBOX_SIMULATOR") {
      scheduleSandboxDeliveryReceipt({
        conversationId: id,
        messageId: pinMsgId,
        waMessageId: pinSend.waMessageId,
      });
    }
    socketHub.emit("message:new", {
      conversationId: id,
      messageId: pinMsgId,
      waMessageId: pinSend.waMessageId,
      deliveryStatus: pinSend.deliveryStatus,
      senderName: user.name,
      text: `Location: ${locationPin.name}`,
    });
  }

  let responseSeconds: number | null =
    cRow.last_response_seconds !== null && cRow.last_response_seconds !== undefined
      ? Number(cRow.last_response_seconds)
      : null;
  if (cRow.waiting_since) {
    const waitStart = new Date(String(cRow.waiting_since)).getTime();
    if (!Number.isNaN(waitStart)) {
      responseSeconds = Math.max(1, Math.round((nowMs - waitStart) / 1000));
    }
  }

  const wasAcrioOrUnassigned =
    !cRow.assigned_staff_id || String(cRow.assigned_staff_id) === "ACRIO";
  const shouldAutoAssignSender =
    wasAcrioOrUnassigned ||
    (isDevRole(user.role) && String(cRow.assigned_staff_id || "") !== user.id);
  const storedBody = isTemplate ? text : formatWhatsAppOutboundText(text);
  const previewBody = (() => {
    if (!isTemplate && attachment && !rawText) {
      if (attachment.mediaType === "AUDIO") return "Sent a voice message";
      if (attachment.mediaType === "IMAGE") return "Sent an image";
      if (attachment.mediaType === "VIDEO") return "Sent a video";
      if (attachment.mediaType === "DOCUMENT") {
        return attachment.fileName
          ? `Sent a document: ${attachment.fileName}`.slice(0, 140)
          : "Sent a document";
      }
      return "Sent an attachment";
    }
    if (locationPin && !rawText) {
      return `Shared location: ${locationPin.name}`.slice(0, 140);
    }
    return storedBody.replace(/\s*\n+\s*/g, " ").slice(0, 140);
  })();

  let msgId = `msg_${crypto.randomUUID().slice(0, 8)}`;
  let upgradedWebhookRow = false;
  if (sendRes.waMessageId) {
    const existingPlaceholder = await conv
      .execute({
        sql: `SELECT id, metadata_json FROM messages WHERE wa_message_id = ? LIMIT 1`,
        args: [sendRes.waMessageId],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));
    const placeholder = existingPlaceholder.rows[0];
    if (placeholder?.id) {
      msgId = String(placeholder.id);
      let prevMeta: Record<string, unknown> = {};
      if (placeholder.metadata_json) {
        try {
          prevMeta = JSON.parse(String(placeholder.metadata_json));
        } catch {
          prevMeta = {};
        }
      }
      let nextMetaObj: Record<string, unknown> = {};
      if (metadataJson) {
        try {
          nextMetaObj = JSON.parse(metadataJson);
        } catch {
          nextMetaObj = {};
        }
      }
      const mergedMeta = {
        ...prevMeta,
        ...nextMetaObj,
        syncedFromMetaStatus: false,
        externalOutbound: false,
      };
      metadataJson = JSON.stringify(mergedMeta);
      upgradedWebhookRow = true;
    }
  }

  await preserveAssignedStaffUnreadBeforeAnswer(
    conv,
    id,
    user.id,
    cRow.assigned_staff_id ? String(cRow.assigned_staff_id) : null,
    Number(cRow.unread_count ?? 0),
    nowIso
  );
  await conv.batch(
    [
      upgradedWebhookRow
        ? {
            sql: `UPDATE messages
                  SET sender_type = 'STAFF',
                      sender_staff_id = ?,
                      sender_name = ?,
                      message_type = ?,
                      billing_category = ?,
                      body = ?,
                      template_name = ?,
                      metadata_json = ?
                  WHERE id = ?`,
            args: [
              user.id,
              user.name,
              isTemplate ? "TEMPLATE" : attachment ? attachment.mediaType : "TEXT",
              isTemplate ? templateBillingCategory : "FREE_CHAT",
              storedBody,
              templateName || null,
              metadataJson,
              msgId,
            ],
          }
        : {
            sql: `INSERT INTO messages (
              id, conversation_id, direction, sender_type, sender_staff_id, sender_name, message_type,
              billing_category, body, template_name, metadata_json, wa_message_id, delivery_status, created_at
            ) VALUES (?, ?, 'OUTBOUND', 'STAFF', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            args: [
              msgId,
              id,
              user.id,
              user.name,
              isTemplate ? "TEMPLATE" : attachment ? attachment.mediaType : "TEXT",
              isTemplate ? templateBillingCategory : "FREE_CHAT",
              storedBody,
              templateName || null,
              metadataJson,
              sendRes.waMessageId,
              sendRes.deliveryStatus,
              nowIso,
            ],
          },
      {
        sql: `UPDATE conversations
              SET status = 'ASSIGNED',
                  assigned_staff_id = CASE WHEN ? = 1 THEN ? ELSE assigned_staff_id END,
                  assigned_staff_name = CASE WHEN ? = 1 THEN ? ELSE assigned_staff_name END,
                  assigned_team_id = CASE WHEN ? = 1 THEN COALESCE(assigned_team_id, 'team_sales') ELSE assigned_team_id END,
                  assigned_team_name = CASE
                    WHEN ? = 1 AND (assigned_team_id IS NULL OR assigned_team_name = 'System (ACRIO)') THEN 'Sales Team'
                    ELSE assigned_team_name
                  END,
                  waiting_since = NULL,
                  unread_count = 0,
                  last_response_seconds = ?,
                  escalation_level = 'P0',
                  last_message_preview = ?,
                  last_message_at = ?,
                  last_message_direction = 'OUTBOUND',
                  last_message_status = ?
              WHERE id = ?`,
        args: [
          shouldAutoAssignSender ? 1 : 0,
          user.id,
          shouldAutoAssignSender ? 1 : 0,
          user.name,
          shouldAutoAssignSender ? 1 : 0,
          shouldAutoAssignSender ? 1 : 0,
          responseSeconds,
          previewBody,
          nowIso,
          sendRes.deliveryStatus,
          id,
        ],
      },
    ],
    "write"
  );

  if (isTemplate && templateName && sendRes.ok) {
    const mkt = getRawLibSqlClient("marketing");
    await mkt
      .execute({
        sql: `UPDATE templates SET sent_count = COALESCE(sent_count, 0) + 1 WHERE name = ?`,
        args: [templateName],
      })
      .catch(() => {});
  }

  const [, firstRespTrack] = await Promise.all([
    shouldAutoAssignSender
      ? logConversationAssignment({
          conversationId: id,
          customerPhone,
          customerName: String(cRow.customer_name || ""),
          fromStaffId: cRow.assigned_staff_id ? String(cRow.assigned_staff_id) : "ACRIO",
          fromStaffName: cRow.assigned_staff_name
            ? String(cRow.assigned_staff_name)
            : "ACRIO",
          fromTeamName: cRow.assigned_team_name
            ? String(cRow.assigned_team_name)
            : "System (ACRIO)",
          toStaffId: user.id,
          toStaffName: user.name,
          toTeamId: cRow.assigned_team_id ? String(cRow.assigned_team_id) : "team_sales",
          toTeamName:
            cRow.assigned_team_name && String(cRow.assigned_team_name) !== "System (ACRIO)"
              ? String(cRow.assigned_team_name)
              : "Sales Team",
          escalationLevel: "P0",
          assignmentSource: "STAFF_TAKEOVER",
          assignedByName: user.name,
          reason: `${user.name} replied in chat and took ownership`,
          assignedAt: nowIso,
        }).catch(() => {})
      : Promise.resolve(),
    recordAssignedFirstResponse({
      conversationId: id,
      responderId: user.id,
      responderName: user.name,
      responderTeamId: cRow.assigned_team_id
        ? String(cRow.assigned_team_id)
        : "team_sales",
      responderTeamName:
        cRow.assigned_team_name && String(cRow.assigned_team_name) !== "System (ACRIO)"
          ? String(cRow.assigned_team_name)
          : "Sales Team",
      messageId: msgId,
      respondedAt: nowIso,
      overrideWaitSeconds: responseSeconds,
    }),
    sendRes.ok
      ? recordDualPricingLedgerEntry({
          messageId: msgId,
          conversationId: id,
          customerPhone,
          category: isTemplate ? templateBillingCategory : "SERVICE",
          staffName: user.name,
          deliveryMode: sendRes.mode,
        })
      : Promise.resolve(),
  ]);

  if (sendRes.ok && !isTemplate && attachment?.mediaType === "AUDIO") {
    let parsedMetaForStt: Record<string, unknown> = {};
    try {
      parsedMetaForStt = JSON.parse(metadataJson || "{}") as Record<
        string,
        unknown
      >;
    } catch {
      parsedMetaForStt = {};
    }
    void autoTranscribeMessageInBackground({
      conversationId: id,
      messageId: msgId,
      meta: parsedMetaForStt,
      customerPhone,
    });
  }

  if (responseSeconds === null && firstRespTrack?.firstResponseSeconds) {
    await conv.execute({
      sql: `UPDATE conversations SET last_response_seconds = ? WHERE id = ?`,
      args: [firstRespTrack.firstResponseSeconds, id],
    });
  }

  if (sendRes.ok && sendRes.mode === "SANDBOX_SIMULATOR") {
    scheduleSandboxDeliveryReceipt({
      conversationId: id,
      messageId: msgId,
      waMessageId: sendRes.waMessageId,
    });
  }

  if (sendRes.ok) {
    await settleOpenNoteActionsAfterOutbound({
      conversationId: id,
      actorStaffName: user.name,
      sentMessageId: msgId,
      sentText: storedBody,
      isTemplate,
    }).catch(() => {});
  }

  socketHub.emit("message:new", {
    conversationId: id,
    messageId: msgId,
    waMessageId: sendRes.waMessageId,
    deliveryStatus: sendRes.deliveryStatus,
    senderName: user.name,
    text,
  });

  if (String(cRow.smart_category || "") !== "Internal Team") {
    if (attachment && !isTemplate) {
      void upsertCustomerSharedMedia({
        customerPhone,
        conversationId: id,
        messageId: msgId,
        waMediaId: attachment.waMediaId || null,
        localMediaId: attachment.mediaId || attachment.waMediaId || null,
        itemKind: attachment.mediaType,
        title: attachment.fileName || attachment.productName || attachment.mediaType,
        caption: rawText,
        mimeType: attachment.mimeType || "",
        fileSizeBytes: attachment.sizeBytes ?? null,
        sourceType: "STAFF_SHARED",
        sourceLabel: `Shared by ${user.name}`,
        receivedViaName: user.name,
        assignedStaffId: user.id,
        assignedStaffName: user.name,
        createdAt: nowIso,
      }).catch(() => {});
    }
    if (locationPin) {
      void upsertCustomerSharedMedia({
        customerPhone,
        conversationId: id,
        messageId: pinMsgId || msgId,
        itemKind: "LOCATION",
        title: locationPin.name,
        caption: rawText,
        latitude: locationPin.latitude,
        longitude: locationPin.longitude,
        locationAddress: locationPin.address,
        mapsUrl: locationPin.mapsUrl,
        sourceType: "STAFF_SHARED",
        sourceLabel: `Location shared by ${user.name}`,
        receivedViaName: user.name,
        assignedStaffId: user.id,
        assignedStaffName: user.name,
        createdAt: nowIso,
      }).catch(() => {});
    }
  }
  return NextResponse.json({
    ok: sendRes.ok,
    messageId: msgId,
    pinMessageId: pinMsgId,
    waMessageId: sendRes.waMessageId,
    deliveryStatus: sendRes.deliveryStatus,
    mode: sendRes.mode,
    billed: sendRes.ok && isTemplate,
    replyTo: replyMeta,
    metaErrorCode: sendRes.metaErrorCode ?? null,
    error: friendlySendError ? friendlySendError.summary : sendRes.error,
  });
}

export async function handleRetryFailedMessage(ctx: ConversationActionContext) {
  const { id, user, body, conv, cRow, customerPhone, nowMs } = ctx;
  const messageId = String(body.messageId || "").trim();
  const asDocument = Boolean(body.asDocument);
  if (!messageId) {
    return NextResponse.json(
      { ok: false, error: "messageId is required." },
      { status: 400 }
    );
  }

  const msgRes = await conv.execute({
    sql: `SELECT id, message_type, body, template_name, metadata_json, direction
          FROM messages WHERE id = ? AND conversation_id = ? LIMIT 1`,
    args: [messageId, id],
  });
  const row = msgRes.rows[0] as Record<string, unknown> | undefined;
  if (!row || String(row.direction) !== "OUTBOUND") {
    return NextResponse.json(
      { ok: false, error: "Outbound message not found." },
      { status: 404 }
    );
  }

  let meta: Record<string, unknown> = {};
  try {
    meta = JSON.parse(String(row.metadata_json || "{}"));
  } catch {
    meta = {};
  }

  const tplName = row.template_name ? String(row.template_name) : undefined;
  const isTemplate = String(row.message_type) === "TEMPLATE" || Boolean(tplName);
  if (!isTemplate && !isWhatsAppServiceWindowOpen(cRow.window_expires_at, nowMs)) {
    return NextResponse.json(
      {
        ok: false,
        windowClosed: true,
        error:
          "24-hour WhatsApp chat window is closed. Send an approved template instead.",
      },
      { status: 400 }
    );
  }

  const rawMedia =
    meta.media && typeof meta.media === "object"
      ? (meta.media as Record<string, unknown>)
      : null;
  const mediaUrl = String(
    meta.mediaUrl || meta.imageUrl || rawMedia?.downloadUrl || ""
  ).trim();
  const origMediaType = String(
    meta.mediaType ||
      (String(row.message_type) !== "TEXT" && String(row.message_type) !== "TEMPLATE"
        ? row.message_type
        : "") ||
      ""
  )
    .toUpperCase()
    .trim();

  const mediaTypes = ["IMAGE", "VIDEO", "AUDIO", "DOCUMENT"] as const;
  const resolvedMediaType = asDocument
    ? "DOCUMENT"
    : mediaTypes.find((t) => t === origMediaType) || "DOCUMENT";

  const mediaPayload =
    mediaUrl && (origMediaType || rawMedia)
      ? {
          type: resolvedMediaType as "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT",
          url: mediaUrl,
          waMediaId: rawMedia?.mediaId ? String(rawMedia.mediaId) : undefined,
          caption: rawMedia?.caption ? String(rawMedia.caption) : undefined,
          fileName: String(
            meta.fileName || meta.filename || rawMedia?.filename || "attachment"
          ),
          mimeType:
            meta.mimeType || rawMedia?.mimeType
              ? String(meta.mimeType || rawMedia?.mimeType)
              : undefined,
        }
      : undefined;

  const replyMeta =
    meta.replyTo && typeof meta.replyTo === "object"
      ? (meta.replyTo as Record<string, unknown>)
      : null;
  const ctaMeta =
    meta.ctaButton && typeof meta.ctaButton === "object"
      ? (meta.ctaButton as Record<string, unknown>)
      : null;

  const msgBody = String(row.body || "").trim();
  const sendRes = await sendWhatsAppCloudMessage({
    toPhone: customerPhone,
    bodyText: msgBody,
    templateName: tplName,
    skipAutoChatRecord: Boolean(tplName),
    replyToWaMessageId: replyMeta?.waMessageId
      ? String(replyMeta.waMessageId)
      : undefined,
    media: mediaPayload,
    ctaButton:
      ctaMeta && ctaMeta.url
        ? {
            label: String(ctaMeta.label || "Track Order"),
            url: String(ctaMeta.url),
            footerText: "Classic Concepts & Classic Edge 53",
          }
        : undefined,
    simulateAsyncDelivery: true,
  });

  const friendlyErr = !sendRes.ok
    ? explainMetaWhatsAppError(sendRes.metaErrorCode, sendRes.error)
    : null;

  const nextMeta = { ...meta };
  if (sendRes.ok) {
    delete nextMeta.errorCode;
    delete nextMeta.errorMessage;
    delete nextMeta.errorDetails;
    if (asDocument && mediaPayload) {
      nextMeta.mediaType = "DOCUMENT";
    }
  } else {
    nextMeta.errorCode = sendRes.metaErrorCode ?? null;
    nextMeta.errorMessage =
      friendlyErr?.summary || sendRes.error || "Message failed to send.";
    nextMeta.errorDetails = friendlyErr?.suggestion || sendRes.error || null;
  }

  const nextMsgType =
    asDocument && mediaPayload ? "DOCUMENT" : String(row.message_type);

  await conv.batch(
    [
      {
        sql: `UPDATE messages
              SET message_type = ?, delivery_status = ?, wa_message_id = ?, metadata_json = ?
              WHERE id = ?`,
        args: [
          nextMsgType,
          sendRes.deliveryStatus,
          sendRes.waMessageId || null,
          JSON.stringify(nextMeta),
          messageId,
        ],
      },
      {
        sql: `UPDATE conversations SET last_message_status = ? WHERE id = ?`,
        args: [sendRes.deliveryStatus, id],
      },
    ],
    "write"
  );

  if (sendRes.ok) {
    await settleOpenNoteActionsAfterOutbound({
      conversationId: id,
      actorStaffName: user.name,
      sentMessageId: messageId,
      sentText: msgBody,
      isTemplate,
    }).catch(() => {});

    if (sendRes.mode === "SANDBOX_SIMULATOR") {
      scheduleSandboxDeliveryReceipt({
        conversationId: id,
        messageId,
        waMessageId: sendRes.waMessageId,
      });
    }
  }

  socketHub.emit("message:status", {
    conversationId: id,
    messageId,
    waMessageId: sendRes.waMessageId,
    status: sendRes.deliveryStatus,
    ...(!sendRes.ok
      ? {
          errorCode: nextMeta.errorCode,
          errorMessage: nextMeta.errorMessage,
          errorDetails: nextMeta.errorDetails,
        }
      : {}),
  });
  socketHub.emit("conversation:updated", { conversationId: id });

  return NextResponse.json({
    ok: sendRes.ok,
    messageId,
    messageType: nextMsgType,
    waMessageId: sendRes.waMessageId,
    deliveryStatus: sendRes.deliveryStatus,
    errorCode: !sendRes.ok ? nextMeta.errorCode : null,
    error: !sendRes.ok ? String(nextMeta.errorMessage || "Retry failed.") : undefined,
  });
}
