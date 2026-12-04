import { NextResponse } from "next/server";
import {
  polishStaffOutboundMessage,
  translateStaffReplyToLanguage,
} from "@cc/connections";
import { detectConversationCustomerLanguage } from "./translate-messages";
import type { ConversationActionContext } from "./shared";

export async function handlePolishOutboundMessage(ctx: ConversationActionContext) {
  const { id, body, conv, cRow } = ctx;
  const rawText = String(body.text || "").trim();
  if (!rawText) {
    return NextResponse.json(
      { ok: false, error: "Message text cannot be empty." },
      { status: 400 }
    );
  }

  const customerName = cRow.customer_name ? String(cRow.customer_name) : undefined;
  const res = await polishStaffOutboundMessage({
    rawText,
    customerName,
  });

  const requestedLangName = String(body.targetLanguage || "").trim();
  const requestedLangCode = String(body.targetLanguageCode || "").trim().toLowerCase();
  const customerLanguage =
    requestedLangName && requestedLangCode && requestedLangCode !== "en"
      ? {
          languageName: requestedLangName,
          languageCode: requestedLangCode,
          script: "NATIVE" as const,
        }
      : await detectConversationCustomerLanguage(conv, id).catch(() => null);

  let nativeText: string | null = null;
  if (customerLanguage && customerLanguage.languageCode !== "en") {
    const tr = await translateStaffReplyToLanguage({
      text: res.enhancedText,
      targetLanguage: customerLanguage.languageName,
      targetLanguageCode: customerLanguage.languageCode,
      script: customerLanguage.script,
      customerName,
    }).catch(() => null);
    if (tr?.translatedText && tr.translatedText.trim()) {
      nativeText = tr.translatedText.trim();
    }
  }

  return NextResponse.json({
    ok: true,
    originalText: res.originalText,
    enhancedText: res.enhancedText,
    changed: res.changed,
    customerLanguage,
    nativeText,
    source: res.source,
    durationMs: res.durationMs,
  });
}
