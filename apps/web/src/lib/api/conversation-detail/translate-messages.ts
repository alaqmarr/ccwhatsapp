import type { Client } from "@libsql/client";
import { NextResponse } from "next/server";
import {
  detectMessageLanguageHint,
  translateInboundMessageToEnglish,
  translateStaffReplyToLanguage,
  type DetectedLanguageHint,
  type MessageAiTranslation,
} from "@cc/connections";
import type { ConversationActionContext } from "./shared";

function parseMetadata(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(String(raw));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed json
  }
  return {};
}

export interface ConversationLanguageSummary {
  languageCode: string;
  languageName: string;
  script: "NATIVE" | "ROMANIZED" | "ENGLISH";
}

function normalizeCaptionKey(text: string): string {
  return String(text || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function isValidServerEnglishTranslation(
  sourceText: string,
  englishText: unknown
): englishText is string {
  const cleanEn = String(englishText || "").trim();
  if (!cleanEn) return false;
  const enHint = detectMessageLanguageHint(cleanEn);
  if (enHint.script === "NATIVE") return false;
  const cleanSrc = String(sourceText || "").trim();
  if (cleanSrc && normalizeCaptionKey(cleanEn) === normalizeCaptionKey(cleanSrc)) {
    const srcHint = detectMessageLanguageHint(cleanSrc);
    if (srcHint.isNonEnglish) return false;
  }
  return true;
}

function getCaptionHintFromAttachmentsMeta(meta: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (Array.isArray(meta.attachments)) {
    for (const item of meta.attachments) {
      if (item && typeof item === "object") {
        const cap = String((item as Record<string, unknown>).caption || "").trim();
        if (cap) out.push(cap);
      }
    }
  }
  return out;
}

export async function detectConversationCustomerLanguage(
  conv: Client,
  conversationId: string
): Promise<ConversationLanguageSummary | null> {
  const res = await conv.execute({
    sql: `SELECT body, metadata_json, direction, sender_name
          FROM messages
          WHERE conversation_id = ?
            AND direction IN ('INBOUND', 'INTERNAL')
            AND sender_name != 'ACRIO'
          ORDER BY CASE WHEN direction = 'INBOUND' THEN 0 ELSE 1 END ASC, created_at DESC
          LIMIT 20`,
    args: [conversationId],
  });

  for (const row of res.rows) {
    const body = String(row.body || "").trim();
    const meta = parseMetadata(row.metadata_json);
    const saved = meta.aiTranslation as MessageAiTranslation | undefined;
    if (saved?.sourceLanguage && saved?.sourceLanguageCode && saved.sourceLanguageCode !== "en") {
      const hint = detectMessageLanguageHint(body);
      return {
        languageCode: saved.sourceLanguageCode,
        languageName: saved.sourceLanguage,
        script: hint.isNonEnglish ? hint.script : "NATIVE",
      };
    }

    const attTrans = meta.attachmentTranslations as
      | Record<string, MessageAiTranslation>
      | undefined;
    if (attTrans && typeof attTrans === "object") {
      for (const tr of Object.values(attTrans)) {
        if (tr?.sourceLanguage && tr?.sourceLanguageCode && tr.sourceLanguageCode !== "en") {
          const hint = detectMessageLanguageHint(body);
          return {
            languageCode: tr.sourceLanguageCode,
            languageName: tr.sourceLanguage,
            script: hint.isNonEnglish ? hint.script : "NATIVE",
          };
        }
      }
    }

    if (body) {
      const hint = detectMessageLanguageHint(body);
      if (hint.isNonEnglish) {
        return {
          languageCode: hint.languageCode,
          languageName: hint.languageName,
          script: hint.script,
        };
      }
    }

    for (const cap of getCaptionHintFromAttachmentsMeta(meta)) {
      const hint = detectMessageLanguageHint(cap);
      if (hint.isNonEnglish) {
        return {
          languageCode: hint.languageCode,
          languageName: hint.languageName,
          script: hint.script,
        };
      }
    }
  }

  return null;
}

export async function handleTranslateConversationMessages(
  ctx: ConversationActionContext
) {
  const { id, body, conv } = ctx;
  const force = Boolean(body.force);
  const requestedIds = Array.isArray(body.messageIds)
    ? body.messageIds.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 10)
    : [];
  const rawNoteCaptionsMap =
    body.noteAttachmentCaptions &&
    typeof body.noteAttachmentCaptions === "object" &&
    !Array.isArray(body.noteAttachmentCaptions)
      ? (body.noteAttachmentCaptions as Record<string, unknown>)
      : {};

  const rowsRes =
    requestedIds.length > 0
      ? await conv.execute({
          sql: `SELECT id, body, metadata_json, direction, sender_name
                FROM messages
                WHERE conversation_id = ?
                  AND id IN (${requestedIds.map(() => "?").join(",")})`,
          args: [id, ...requestedIds],
        })
      : await conv.execute({
          sql: `SELECT id, body, metadata_json, direction, sender_name
                FROM messages
                WHERE conversation_id = ?
                  AND direction IN ('INBOUND', 'INTERNAL')
                  AND sender_name != 'ACRIO'
                ORDER BY created_at DESC
                LIMIT 12`,
          args: [id],
        });

  const translations: Record<string, MessageAiTranslation> = {};
  const attachmentTranslationsByMsgId: Record<
    string,
    Record<string, MessageAiTranslation>
  > = {};
  const metaByMsgId = new Map<string, Record<string, unknown>>();
  const dirtyMsgIds = new Set<string>();

  const toTranslateBody: Array<{
    id: string;
    body: string;
    direction: string;
    hint: DetectedLanguageHint;
  }> = [];
  const toTranslateCaptions: Array<{
    msgId: string;
    capKey: string;
    caption: string;
    hint: DetectedLanguageHint;
  }> = [];
  const seenCaptionKeys = new Set<string>();

  for (const r of rowsRes.rows) {
    const msgId = String(r.id);
    const msgBody = String(r.body || "").trim();
    const direction = String(r.direction || "");
    const meta = parseMetadata(r.metadata_json);
    metaByMsgId.set(msgId, meta);
    const explicitlyRequested = requestedIds.includes(msgId);

    const existing = meta.aiTranslation as MessageAiTranslation | undefined;
    const hasValidExistingBody = Boolean(
      existing?.englishText &&
        isValidServerEnglishTranslation(msgBody, existing.englishText)
    );
    if (hasValidExistingBody && existing && !force) {
      translations[msgId] = existing;
    }

    const existingAttMap =
      meta.attachmentTranslations &&
      typeof meta.attachmentTranslations === "object" &&
      !Array.isArray(meta.attachmentTranslations)
        ? (meta.attachmentTranslations as Record<string, MessageAiTranslation>)
        : {};
    const msgAttResult: Record<string, MessageAiTranslation> = {};

    const extraCaptions = Array.isArray(rawNoteCaptionsMap[msgId])
      ? (rawNoteCaptionsMap[msgId] as unknown[]).map((c) => String(c || "").trim()).filter(Boolean)
      : [];
    const combinedCaptions = Array.from(
      new Set([...getCaptionHintFromAttachmentsMeta(meta), ...extraCaptions])
    );

    const untranslatedCaptions: Array<{ capKey: string; caption: string; hint: DetectedLanguageHint }> = [];
    for (const cap of combinedCaptions) {
      if (cap.length < 2) continue;
      const capKey = normalizeCaptionKey(cap);
      if (!capKey) continue;
      const cachedCap = existingAttMap[capKey];
      if (cachedCap?.englishText && !force) {
        msgAttResult[capKey] = cachedCap;
        continue;
      }
      const capHint = detectMessageLanguageHint(cap);
      if (capHint.isNonEnglish || explicitlyRequested || force) {
        untranslatedCaptions.push({ capKey, caption: cap, hint: capHint });
      }
    }

    if (Object.keys(msgAttResult).length > 0) {
      attachmentTranslationsByMsgId[msgId] = msgAttResult;
    }

    for (const item of untranslatedCaptions) {
      const dedupKey = `${msgId}|${item.capKey}`;
      if (seenCaptionKeys.has(dedupKey)) continue;
      seenCaptionKeys.add(dedupKey);
      toTranslateCaptions.push({
        msgId,
        capKey: item.capKey,
        caption: item.caption,
        hint: item.hint,
      });
    }

    if ((!hasValidExistingBody || force) && msgBody.length >= 2) {
      const hint = detectMessageLanguageHint(msgBody);
      const isInternalNote = direction === "INTERNAL";
      const isOutbound = direction === "OUTBOUND";
      const shouldTranslateBody =
        isInternalNote || isOutbound
          ? hint.isNonEnglish || (explicitlyRequested && (isOutbound || combinedCaptions.length === 0))
          : hint.isNonEnglish || explicitlyRequested || force;
      if (shouldTranslateBody) {
        toTranslateBody.push({ id: msgId, body: msgBody, direction, hint });
      }
    }
  }

  const bodyBatch = toTranslateBody.slice(0, 6);
  const captionBatch = toTranslateCaptions.slice(0, 10);

  const [bodyResults, captionResults] = await Promise.all([
    Promise.all(
      bodyBatch.map(async (item) => ({
        item,
        translated: await translateInboundMessageToEnglish({
          text: item.body,
          hint: item.hint,
        }),
      }))
    ),
    Promise.all(
      captionBatch.map(async (item) => ({
        item,
        translated: await translateInboundMessageToEnglish({
          text: item.caption,
          hint: item.hint,
        }),
      }))
    ),
  ]);

  const failedIds: string[] = [];
  for (const { item, translated } of bodyResults) {
    if (
      !translated ||
      !isValidServerEnglishTranslation(item.body, translated.englishText)
    ) {
      failedIds.push(item.id);
      continue;
    }
    const stampedTranslation: MessageAiTranslation = {
      ...translated,
      direction:
        item.direction === "OUTBOUND" ? "OUTBOUND_NATIVE" : "INBOUND_TO_EN",
    };
    translations[item.id] = stampedTranslation;
    const prevMeta = metaByMsgId.get(item.id) || {};
    metaByMsgId.set(item.id, {
      ...prevMeta,
      aiTranslation: stampedTranslation,
    });
    dirtyMsgIds.add(item.id);
  }

  for (const { item, translated } of captionResults) {
    if (!translated) {
      if (!failedIds.includes(item.msgId)) failedIds.push(item.msgId);
      continue;
    }
    if (!attachmentTranslationsByMsgId[item.msgId]) {
      attachmentTranslationsByMsgId[item.msgId] = {};
    }
    attachmentTranslationsByMsgId[item.msgId][item.capKey] = translated;
    const prevMeta = metaByMsgId.get(item.msgId) || {};
    const prevAttMap =
      prevMeta.attachmentTranslations &&
      typeof prevMeta.attachmentTranslations === "object"
        ? (prevMeta.attachmentTranslations as Record<string, MessageAiTranslation>)
        : {};
    metaByMsgId.set(item.msgId, {
      ...prevMeta,
      attachmentTranslations: {
        ...prevAttMap,
        [item.capKey]: translated,
      },
    });
    dirtyMsgIds.add(item.msgId);
  }

  for (const msgId of dirtyMsgIds) {
    const nextMeta = metaByMsgId.get(msgId);
    if (!nextMeta) continue;
    await conv
      .execute({
        sql: `UPDATE messages SET metadata_json = ? WHERE id = ? AND conversation_id = ?`,
        args: [JSON.stringify(nextMeta), msgId, id],
      })
      .catch((err) => {
        console.warn(
          "[translate-messages] failed to persist translation onto message metadata:",
          (err as Error)?.message || err
        );
      });
  }

  const customerLanguage = await detectConversationCustomerLanguage(conv, id);
  const totalTranslated =
    Object.keys(translations).length +
    Object.keys(attachmentTranslationsByMsgId).length;
  const error =
    force && requestedIds.length > 0 && totalTranslated === 0
      ? "Translation service is busy or unavailable right now. Please try again."
      : undefined;

  return NextResponse.json({
    ok: true,
    translations,
    attachmentTranslationsByMsgId,
    customerLanguage,
    failedIds,
    ...(error ? { error } : {}),
  });
}

export async function handleTranslateDraftReply(ctx: ConversationActionContext) {
  const { id, body, conv, cRow } = ctx;
  const rawText = String(body.text || "").trim();
  if (!rawText) {
    return NextResponse.json(
      { ok: false, error: "Reply text cannot be empty." },
      { status: 400 }
    );
  }

  let targetLanguage = String(body.targetLanguage || "").trim();
  let targetLanguageCode = String(body.targetLanguageCode || "").trim().toLowerCase();
  let script = String(body.script || "").trim().toUpperCase() as
    | "NATIVE"
    | "ROMANIZED"
    | "ENGLISH"
    | "";

  if (!targetLanguage || !targetLanguageCode) {
    const detected = await detectConversationCustomerLanguage(conv, id);
    if (detected) {
      targetLanguage = targetLanguage || detected.languageName;
      targetLanguageCode = targetLanguageCode || detected.languageCode;
      script = script || detected.script;
    }
  }

  if (!targetLanguage) targetLanguage = "Hindi";
  if (!targetLanguageCode) targetLanguageCode = "hi";

  if (targetLanguageCode === "en") {
    const enRes = await translateInboundMessageToEnglish({ text: rawText });
    return NextResponse.json({
      ok: true,
      translatedText: enRes?.englishText || rawText,
      targetLanguage: "English",
      targetLanguageCode: "en",
      source: enRes ? "CLAUDE_CACHED" : "FALLBACK",
    });
  }

  const res = await translateStaffReplyToLanguage({
    text: rawText,
    targetLanguage,
    targetLanguageCode,
    script: script === "ROMANIZED" ? "ROMANIZED" : "NATIVE",
    customerName: cRow.customer_name ? String(cRow.customer_name) : undefined,
  });

  return NextResponse.json({
    ok: true,
    translatedText: res.translatedText,
    targetLanguage: res.targetLanguage,
    targetLanguageCode: res.targetLanguageCode,
    source: res.source,
    durationMs: res.durationMs,
  });
}
