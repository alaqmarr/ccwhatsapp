import { NextResponse } from "next/server";
import {
  detectMessageLanguageHint,
  polishStaffOutboundMessage,
  translateInboundMessageToEnglish,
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

  const inputHint = detectMessageLanguageHint(rawText);
  const customerName = cRow.customer_name ? String(cRow.customer_name) : undefined;
  const res = await polishStaffOutboundMessage({
    rawText,
    customerName,
  });

  const requestedLangName = String(body.targetLanguage || "").trim();
  const requestedLangCode = String(body.targetLanguageCode || "").trim().toLowerCase();
  const detectedConvLang =
    requestedLangName && requestedLangCode && requestedLangCode !== "en"
      ? {
          languageName: requestedLangName,
          languageCode: requestedLangCode,
          script: "NATIVE" as const,
        }
      : await detectConversationCustomerLanguage(conv, id).catch(() => null);

  const customerLanguage =
    detectedConvLang ||
    (inputHint.isNonEnglish
      ? {
          languageName: inputHint.languageName,
          languageCode: inputHint.languageCode,
          script: inputHint.script,
        }
      : null);

  let enhancedText = res.enhancedText;
  let nativeText: string | null = null;

  if (inputHint.isNonEnglish) {
    // Staff typed directly (or pre-translated) in Hindi / another non-English language.
    // Keep the polished non-English text as nativeText and produce a real English translation for enhancedText.
    nativeText = (res.enhancedText || rawText).trim();
    const trToEn = await translateInboundMessageToEnglish({
      text: nativeText,
      hint: inputHint,
    }).catch(() => null);
    const enCandidate = String(trToEn?.englishText || "").trim();
    const enCandidateHint = detectMessageLanguageHint(enCandidate);
    const sameAsNative =
      enCandidate.toLowerCase().replace(/\s+/g, " ") ===
      nativeText.toLowerCase().replace(/\s+/g, " ");
    enhancedText =
      enCandidate && enCandidateHint.script !== "NATIVE" && !sameAsNative
        ? enCandidate
        : "";
  } else if (customerLanguage && customerLanguage.languageCode !== "en") {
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
    enhancedText,
    changed: res.changed,
    customerLanguage,
    nativeText,
    source: res.source,
    durationMs: res.durationMs,
  });
}
