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

export async function detectConversationCustomerLanguage(
  conv: Client,
  conversationId: string
): Promise<ConversationLanguageSummary | null> {
  const res = await conv.execute({
    sql: `SELECT body, metadata_json
          FROM messages
          WHERE conversation_id = ?
            AND direction = 'INBOUND'
          ORDER BY created_at DESC
          LIMIT 12`,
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

  const rowsRes =
    requestedIds.length > 0
      ? await conv.execute({
          sql: `SELECT id, body, metadata_json, direction
                FROM messages
                WHERE conversation_id = ?
                  AND id IN (${requestedIds.map(() => "?").join(",")})`,
          args: [id, ...requestedIds],
        })
      : await conv.execute({
          sql: `SELECT id, body, metadata_json, direction
                FROM messages
                WHERE conversation_id = ?
                  AND direction = 'INBOUND'
                ORDER BY created_at DESC
                LIMIT 10`,
          args: [id],
        });

  const translations: Record<string, MessageAiTranslation> = {};
  const toTranslate: Array<{
    id: string;
    body: string;
    meta: Record<string, unknown>;
    hint: DetectedLanguageHint;
  }> = [];

  for (const r of rowsRes.rows) {
    const msgId = String(r.id);
    const msgBody = String(r.body || "").trim();
    const meta = parseMetadata(r.metadata_json);
    const existing = meta.aiTranslation as MessageAiTranslation | undefined;

    if (existing?.englishText && !force) {
      translations[msgId] = existing;
      continue;
    }

    if (!msgBody || msgBody.length < 2) continue;
    const hint = detectMessageLanguageHint(msgBody);
    const explicitlyRequested = requestedIds.includes(msgId);
    if (!hint.isNonEnglish && !explicitlyRequested && !force) continue;

    toTranslate.push({ id: msgId, body: msgBody, meta, hint });
  }

  const batch = toTranslate.slice(0, 6);
  const results = await Promise.all(
    batch.map(async (item) => {
      const translated = await translateInboundMessageToEnglish({
        text: item.body,
        hint: item.hint,
      });
      return { item, translated };
    })
  );

  const failedIds: string[] = [];
  for (const { item, translated } of results) {
    if (!translated) {
      failedIds.push(item.id);
      continue;
    }
    translations[item.id] = translated;
    const nextMeta = {
      ...item.meta,
      aiTranslation: translated,
    };
    await conv
      .execute({
        sql: `UPDATE messages SET metadata_json = ? WHERE id = ? AND conversation_id = ?`,
        args: [JSON.stringify(nextMeta), item.id, id],
      })
      .catch((err) => {
        console.warn(
          "[translate-messages] failed to persist translation onto message metadata:",
          (err as Error)?.message || err
        );
      });
  }

  const customerLanguage = await detectConversationCustomerLanguage(conv, id);
  const error =
    force && requestedIds.length > 0 && Object.keys(translations).length === 0
      ? "Translation service is busy or unavailable right now. Please try again."
      : undefined;

  return NextResponse.json({
    ok: true,
    translations,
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
