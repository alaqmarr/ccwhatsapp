import { NextResponse } from "next/server";
import {
  detectMessageLanguageHint,
  isGenuineEnglishTranslationText,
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
    // Convert Romanized drafts to native script when needed, and produce a genuine English translation (not Hinglish transliteration).
    if (
      inputHint.script === "ROMANIZED" &&
      customerLanguage &&
      customerLanguage.languageCode !== "en" &&
      customerLanguage.script === "NATIVE"
    ) {
      const trNative = await translateStaffReplyToLanguage({
        text: rawText,
        targetLanguage: customerLanguage.languageName,
        targetLanguageCode: customerLanguage.languageCode,
        script: "NATIVE",
        customerName,
      }).catch(() => null);
      nativeText =
        trNative?.translatedText && trNative.translatedText.trim()
          ? trNative.translatedText.trim()
          : (res.enhancedText || rawText).trim();
    } else {
      nativeText = (res.enhancedText || rawText).trim();
    }

    const trToEn = await translateInboundMessageToEnglish({
      text: rawText,
      hint: inputHint,
    }).catch(() => null);
    const enCandidate = String(trToEn?.englishText || "").trim();
    enhancedText = isGenuineEnglishTranslationText(nativeText, enCandidate)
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
