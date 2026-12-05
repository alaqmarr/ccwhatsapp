import {
  buildAiTranslationCacheKey,
  getSavedAiTranslation,
  resolveSharedAnthropicApiKey,
  saveAiTranslation,
} from "@cc/database";
import {
  LOCKED_CLAUDE_MODEL,
  callClaudeHaikuMessagesDetailed,
  extractHumanTextFromRawAiOutput,
  formatWhatsAppOutboundText,
  looksLikeLeakedAiJsonEnvelope,
  parseClaudeJson,
  sanitizePlainEnglish,
} from "@cc/connections/initialise.acrio.ai";

export interface DetectedLanguageHint {
  isNonEnglish: boolean;
  languageCode: string;
  languageName: string;
  script: "NATIVE" | "ROMANIZED" | "ENGLISH";
}

export interface MessageAiTranslation {
  sourceLanguage: string;
  sourceLanguageCode: string;
  englishText: string;
  translatedAt: string;
  direction?: "INBOUND_TO_EN" | "OUTBOUND_NATIVE";
}

export interface ReplyTranslationResult {
  targetLanguage: string;
  targetLanguageCode: string;
  translatedText: string;
  source: "CLAUDE_CACHED" | "MEMORY_CACHE" | "DB_CACHE" | "FALLBACK";
  durationMs: number;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX_ENTRIES = 500;

const inboundTranslationCache = new Map<
  string,
  { translation: MessageAiTranslation; expiresAt: number }
>();
const replyTranslationCache = new Map<
  string,
  { translatedText: string; expiresAt: number }
>();

export function clearChatTranslatorCacheForTests(): void {
  inboundTranslationCache.clear();
  replyTranslationCache.clear();
}

function getCached<T>(
  cache: Map<string, T & { expiresAt: number }>,
  key: string
): T | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    cache.delete(key);
    return null;
  }
  return hit;
}

function setCached<T>(
  cache: Map<string, T & { expiresAt: number }>,
  key: string,
  val: T
): void {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { ...val, expiresAt: Date.now() + CACHE_TTL_MS });
}

export const INBOUND_TRANSLATE_SYSTEM_PROMPT = `You are a fast, exact customer message translator for Classic Concepts Acrylic Private Limited (acrylic podiums, awards, stands, displays, and custom acrylic fabrication) and Classic Edge 53 (acrylic diamond edge polishing, flame polishing, and bending machines).

YOUR TASK:
Translate any non-English or mixed-language WhatsApp message sent by a customer into clear, simple, everyday English so the sales team understands the exact requirement immediately.

STRICT RULES (FOLLOW EVERY RULE):
1. ACCURACY & FACTS FIRST:
   - Translate faithfully without adding guesses, extra prices, promises, or greetings the customer did not write.
   - Keep EVERY number, measurement, thickness, dimension (for example 3mm, 26.5 x 24.5 x 9.8 cm, 10 pieces), rupee amount (₹), product code/SKU (like CCP054, CCP057, CE53), order number, phone number, city/state name, and https:// URL completely intact.
2. NATURAL EVERYDAY BUSINESS ENGLISH:
   - Write in simple layman English that any factory or sales teammate immediately understands.
   - Zero em-dashes, zero spaced en-dashes, zero double-hyphens ("--").
   - Zero stiff corporate or AI buzzwords (never use bespoke, elevate, delve, meticulous, seamless, utilize, leverage, robust, synergy).
   - If the customer wrote a mix of Hindi/Telugu/Tamil/Kannada and English technical terms (like "3mm Genuine Acrylic PMMA" or "Transparent 3 Tier Organizer"), keep the English technical phrase natural in context.
3. DETECT LANGUAGE ACCURATELY:
   - Identify the customer's main non-English language accurately (for example Hindi, Telugu, Tamil, Kannada, Malayalam, Marathi, Gujarati, Bengali, Punjabi, Odia, Urdu, Arabic).
   - Return standard ISO 639-1 language code ("hi", "te", "ta", "kn", "ml", "mr", "gu", "bn", "pa", "or", "ur", "ar", etc.).
4. FORMAT:
   - Use plain text or single-asterisk WhatsApp bold only where helpful. No markdown code fences around your final text value.
   - CRITICAL ANTI-TRANSLITERATION RULE: NEVER output Romanized transliteration or phonetic spelling of the original language (for example, NEVER write Hinglish like "Ji sir, 10 piece mein adjust ho jayegi"). Always translate the actual MEANING into natural, pure English (for example "Yes sir, it can be adjusted in 10 pieces").

Return ONLY valid JSON:
{"sourceLanguage":"Hindi","sourceLanguageCode":"hi","englishText":"Clean everyday English translation"}`;

export const OUTBOUND_TRANSLATE_SYSTEM_PROMPT = `You are a polite bilingual WhatsApp reply translator for Classic Concepts Acrylic Private Limited (acrylic products & custom fabrication) and Classic Edge 53 (acrylic fabrication machines).

YOUR TASK:
Translate an outbound customer support/sales reply written by our staff member into the customer's native language so the customer receives a warm, clear, respectful WhatsApp message in their own language.

STRICT RULES (FOLLOW EVERY RULE):
1. PRESERVE TECHNICAL TERMS, NUMBERS & LINKS VERBATIM:
   - NEVER alter or translate product model codes/SKUs (like CCP054, CCP057, CE53), measurements/dimensions (like 3mm, 26.5 x 24.5 x 9.8 cm), quantities, rupee amounts (₹), order numbers, AWB tracking numbers, email addresses, or https:// / https://ccapl.cc/... links! Every number and URL MUST appear untouched in the translated reply.
2. POLITE EVERYDAY BUSINESS LANGUAGE:
   - Use natural, respectful, easy-to-understand wording suitable for Indian B2B and institutional WhatsApp buyers (for example polite "आप / जी" register in Hindi, polite "మీరు" in Telugu, "நீங்கள்" in Tamil, "ನೀವು" in Kannada).
   - If targetLanguage requests Native Script (default for Devanagari/Telugu/Tamil/Kannada/Malayalam/Gujarati/Bengali/Punjabi/Urdu), write naturally in that native script while keeping brand names ("Classic Concepts", "Classic Edge 53", "Acrylic PMMA") and SKU codes readable.
   - If targetLanguage specifies Romanized (for example Hinglish), write clear conversational Romanized Hindi/English.
   - Preserve WhatsApp *single asterisk* bold formatting naturally.
   - Zero em-dashes, zero double-hyphens ("--").
   - Keep the same concise length and meaning as the staff reply. Do NOT invent new discounts, promises, prices, or timelines.

Return ONLY valid JSON:
{"translatedText":"Polite natural translated WhatsApp message ready to send"}`;

const ROMANIZED_HINDI_MARKERS = [
  "namaste",
  "mujhe",
  "chahiye",
  "chahie",
  "banwana",
  "banwana hai",
  "bataiye",
  "batao",
  "kitna",
  "kitne",
  "kitni",
  "kimat",
  "keemat",
  "kya aap",
  "kya",
  "bhej do",
  "bhejo",
  "bhejenge",
  "bhaiya",
  "karna hai",
  "karna",
  "karke",
  "karne",
  "karega",
  "karegi",
  "karenge",
  "karo",
  "kar denge",
  "kar diya",
  "kar do",
  "milega",
  "milegi",
  "milenge",
  "mil jayega",
  "samajh",
  "aap",
  "aapka",
  "aapko",
  "apko",
  "aapke",
  "hamara",
  "hamare",
  "humara",
  "delivery chahiye",
  "mein",
  "hai",
  "hain",
  "aur",
  "nahi",
  "nahin",
  "jayega",
  "jayegi",
  "jayenge",
  "ho jayega",
  "ho jayegi",
  "ho gaya",
  "ho gayi",
  "hoga",
  "hogi",
  "honge",
  "hota",
  "hoti",
  "hote",
  "lagta",
  "lagti",
  "lagega",
  "lagegi",
  "chalega",
  "chalegi",
  "pata chalega",
  "pata",
  "jab",
  "pura",
  "poora",
  "puri",
  "kyunki",
  "kyuki",
  "kyonki",
  "kyun",
  "kyon",
  "woh",
  "uske",
  "uska",
  "uski",
  "usme",
  "iske",
  "iska",
  "iski",
  "isme",
  "abhi",
  "baad",
  "pehle",
  "bahut",
  "bohot",
  "sirf",
  "bhi",
  "toh",
  "kuch",
  "raha",
  "rahi",
  "rahe",
  "rahega",
  "rahegi",
  "diya",
  "dega",
  "degi",
  "denge",
  "liye",
  "wala",
  "wali",
  "wale",
  "yeh",
  "lekin",
  "agar",
  "phir",
  "yaha",
  "waha",
  "kaha",
  "kaise",
  "sakta",
  "sakti",
  "sakte",
  "padega",
  "padegi",
  "jaise",
  "waise",
  "theek",
  "thik",
  "bilkul",
  "zaroor",
  "jarur",
  "dhanyawad",
  "shukriya",
  "batayenge",
];

const ROMANIZED_TELUGU_MARKERS = [
  "entha",
  "kavali",
  "cheppandi",
  "pampandi",
  "unnaya",
  "undha",
  "mee daggara",
  "namaskaram",
];

const ROMANIZED_TAMIL_MARKERS = [
  "evlo",
  "venum",
  "sollunga",
  "anuppunga",
  "irukka",
  "vanakkam",
];

const MARATHI_SCRIPT_MARKERS = [
  "आहे",
  "तुम्ही",
  "पाहिजे",
  "मला",
  "सांगा",
  "आम्ही",
  "कसे",
  "करायचे",
];

export function detectMessageLanguageHint(
  rawText: string | null | undefined
): DetectedLanguageHint {
  const text = String(rawText || "").trim();
  if (!text) {
    return {
      isNonEnglish: false,
      languageCode: "en",
      languageName: "English",
      script: "ENGLISH",
    };
  }

  if (/[\u0900-\u097F]/.test(text)) {
    const isMarathi = MARATHI_SCRIPT_MARKERS.some((w) => text.includes(w));
    return {
      isNonEnglish: true,
      languageCode: isMarathi ? "mr" : "hi",
      languageName: isMarathi ? "Marathi" : "Hindi",
      script: "NATIVE",
    };
  }
  if (/[\u0C00-\u0C7F]/.test(text)) {
    return { isNonEnglish: true, languageCode: "te", languageName: "Telugu", script: "NATIVE" };
  }
  if (/[\u0B80-\u0BFF]/.test(text)) {
    return { isNonEnglish: true, languageCode: "ta", languageName: "Tamil", script: "NATIVE" };
  }
  if (/[\u0C80-\u0CFF]/.test(text)) {
    return { isNonEnglish: true, languageCode: "kn", languageName: "Kannada", script: "NATIVE" };
  }
  if (/[\u0D00-\u0D7F]/.test(text)) {
    return { isNonEnglish: true, languageCode: "ml", languageName: "Malayalam", script: "NATIVE" };
  }
  if (/[\u0A80-\u0AFF]/.test(text)) {
    return { isNonEnglish: true, languageCode: "gu", languageName: "Gujarati", script: "NATIVE" };
  }
  if (/[\u0980-\u09FF]/.test(text)) {
    return { isNonEnglish: true, languageCode: "bn", languageName: "Bengali", script: "NATIVE" };
  }
  if (/[\u0A00-\u0A7F]/.test(text)) {
    return { isNonEnglish: true, languageCode: "pa", languageName: "Punjabi", script: "NATIVE" };
  }
  if (/[\u0B00-\u0B7F]/.test(text)) {
    return { isNonEnglish: true, languageCode: "or", languageName: "Odia", script: "NATIVE" };
  }
  if (/[\u0600-\u06FF]/.test(text)) {
    return { isNonEnglish: true, languageCode: "ur", languageName: "Urdu", script: "NATIVE" };
  }

  // Romanized Indian languages: require >= 2 markers so plain English never false-triggers
  const lower = text.toLowerCase();
  const countMatches = (markers: string[]) =>
    markers.filter((m) => new RegExp(`\\b${m.replace(/\s+/g, "\\s+")}\\b`, "i").test(lower))
      .length;

  if (countMatches(ROMANIZED_HINDI_MARKERS) >= 2) {
    return { isNonEnglish: true, languageCode: "hi", languageName: "Hindi", script: "ROMANIZED" };
  }
  if (countMatches(ROMANIZED_TELUGU_MARKERS) >= 2) {
    return { isNonEnglish: true, languageCode: "te", languageName: "Telugu", script: "ROMANIZED" };
  }
  if (countMatches(ROMANIZED_TAMIL_MARKERS) >= 2) {
    return { isNonEnglish: true, languageCode: "ta", languageName: "Tamil", script: "ROMANIZED" };
  }

  return {
    isNonEnglish: false,
    languageCode: "en",
    languageName: "English",
    script: "ENGLISH",
  };
}

/**
 * Validates that a candidate English translation is genuine natural English
 * and not empty, untranslated native script, Romanized transliteration (e.g. Hinglish),
 * or an exact echo of a non-English source message.
 */
export function isGenuineEnglishTranslationText(
  sourceText: string | null | undefined,
  englishText: unknown
): englishText is string {
  const cleanEn = String(englishText || "").trim();
  if (!cleanEn) return false;
  const enHint = detectMessageLanguageHint(cleanEn);
  if (enHint.isNonEnglish) return false;
  const cleanSrc = String(sourceText || "").trim();
  if (
    cleanSrc &&
    cleanEn.toLowerCase().replace(/\s+/g, " ") ===
      cleanSrc.toLowerCase().replace(/\s+/g, " ")
  ) {
    const srcHint = detectMessageLanguageHint(cleanSrc);
    if (srcHint.isNonEnglish) return false;
  }
  return true;
}

export async function translateInboundMessageToEnglish(params: {
  text: string;
  hint?: DetectedLanguageHint;
}): Promise<MessageAiTranslation | null> {
  const clean = String(params.text || "").trim();
  if (!clean) return null;

  const hint = params.hint || detectMessageLanguageHint(clean);
  const cacheKey = clean.toLowerCase().replace(/\s+/g, " ");
  const memHit = getCached(inboundTranslationCache, cacheKey);
  if (memHit && isGenuineEnglishTranslationText(clean, memHit.translation.englishText)) {
    return memHit.translation;
  }

  const dbKey = buildAiTranslationCacheKey({
    direction: "INBOUND_TO_EN",
    targetLanguageCode: "en",
    script: "ENGLISH",
    text: clean,
  });
  const dbHit = await getSavedAiTranslation(dbKey).catch(() => null);
  if (dbHit?.translatedText && isGenuineEnglishTranslationText(clean, dbHit.translatedText)) {
    const restored: MessageAiTranslation = {
      sourceLanguage: dbHit.sourceLanguage || hint.languageName || "Non-English",
      sourceLanguageCode: dbHit.sourceLanguageCode || hint.languageCode || "und",
      englishText: dbHit.translatedText,
      translatedAt: dbHit.createdAt || new Date().toISOString(),
      direction: "INBOUND_TO_EN",
    };
    setCached(inboundTranslationCache, cacheKey, { translation: restored });
    return restored;
  }

  const adminKey = await resolveSharedAnthropicApiKey("admin").catch(() => ({ apiKey: "" }));
  const clientKey = !adminKey.apiKey
    ? await resolveSharedAnthropicApiKey("client").catch(() => ({ apiKey: "" }))
    : { apiKey: "" };
  const apiKey = adminKey.apiKey || clientKey.apiKey;
  if (!apiKey) return null;

  const parseTranslationAttempt = (
    rawResponseText: string
  ): {
    sourceLanguage: string;
    sourceLanguageCode: string;
    englishText: string;
  } | null => {
    const parsed = parseClaudeJson<{
      sourceLanguage?: string;
      sourceLanguageCode?: string;
      englishText?: string;
    }>(rawResponseText);

    const rawEnglish = String(
      parsed?.englishText ||
        extractHumanTextFromRawAiOutput(rawResponseText, [
          "englishText",
          "translation",
          "answer",
        ]) ||
        ""
    ).trim();
    if (!rawEnglish || looksLikeLeakedAiJsonEnvelope(rawEnglish)) {
      return null;
    }
    const candidate = formatWhatsAppOutboundText(sanitizePlainEnglish(rawEnglish));
    if (!candidate) return null;
    return {
      sourceLanguage: String(
        parsed?.sourceLanguage || hint.languageName || "Non-English"
      ).trim(),
      sourceLanguageCode: String(
        parsed?.sourceLanguageCode || hint.languageCode || "und"
      )
        .trim()
        .toLowerCase(),
      englishText: candidate,
    };
  };

  const aiRes = await callClaudeHaikuMessagesDetailed({
    apiKey,
    system: INBOUND_TRANSLATE_SYSTEM_PROMPT,
    cacheSystem: true,
    disableThinking: true,
    maxTokens: 1200,
    timeoutMs: 12000,
    messages: [
      {
        role: "user",
        content: `Detected language hint: ${hint.languageName} (${hint.languageCode})\nCustomer message:\n${clean}`,
      },
    ],
  });

  if (!aiRes.ok || !aiRes.text) return null;

  let chosen = parseTranslationAttempt(aiRes.text);
  if (!chosen) return null;

  // Retry once with an explicit anti-transliteration correction if the model echoed Romanized Hinglish
  if (!isGenuineEnglishTranslationText(clean, chosen.englishText)) {
    const retryRes = await callClaudeHaikuMessagesDetailed({
      apiKey,
      system: INBOUND_TRANSLATE_SYSTEM_PROMPT,
      cacheSystem: true,
      disableThinking: true,
      maxTokens: 1200,
      timeoutMs: 12000,
      messages: [
        {
          role: "user",
          content: `Detected language hint: ${hint.languageName} (${hint.languageCode})\nCustomer message:\n${clean}`,
        },
        {
          role: "assistant",
          content: JSON.stringify(chosen),
        },
        {
          role: "user",
          content:
            "Your previous answer was Romanized transliteration (phonetic spelling), NOT pure English translation. Translate the actual meaning into natural everyday English words only, with zero Hindi/regional words.",
        },
      ],
    });
    if (retryRes.ok && retryRes.text) {
      const retryParsed = parseTranslationAttempt(retryRes.text);
      if (retryParsed) chosen = retryParsed;
    }
  }

  if (!isGenuineEnglishTranslationText(clean, chosen.englishText)) {
    return null;
  }

  const translation: MessageAiTranslation = {
    sourceLanguage: chosen.sourceLanguage,
    sourceLanguageCode: chosen.sourceLanguageCode,
    englishText: chosen.englishText,
    translatedAt: new Date().toISOString(),
    direction: "INBOUND_TO_EN",
  };

  setCached(inboundTranslationCache, cacheKey, { translation });
  await saveAiTranslation({
    cacheKey: dbKey,
    direction: "INBOUND_TO_EN",
    sourceLanguage: translation.sourceLanguage,
    sourceLanguageCode: translation.sourceLanguageCode,
    targetLanguage: "English",
    targetLanguageCode: "en",
    script: "ENGLISH",
    sourceText: clean,
    translatedText: translation.englishText,
  }).catch(() => {});
  return translation;
}

export async function translateStaffReplyToLanguage(params: {
  text: string;
  targetLanguage: string;
  targetLanguageCode: string;
  script?: "NATIVE" | "ROMANIZED" | "ENGLISH";
  customerName?: string;
}): Promise<ReplyTranslationResult> {
  const started = Date.now();
  const clean = String(params.text || "").trim();
  const targetLang = String(params.targetLanguage || "Hindi").trim();
  const targetCode = String(params.targetLanguageCode || "hi").trim().toLowerCase();

  if (!clean) {
    return {
      targetLanguage: targetLang,
      targetLanguageCode: targetCode,
      translatedText: "",
      source: "FALLBACK",
      durationMs: 0,
    };
  }

  const cacheKey = `${targetCode}|${params.script || "NATIVE"}|${clean.toLowerCase().replace(/\s+/g, " ")}`;
  const memHit = getCached(replyTranslationCache, cacheKey);
  if (memHit) {
    return {
      targetLanguage: targetLang,
      targetLanguageCode: targetCode,
      translatedText: memHit.translatedText,
      source: "MEMORY_CACHE",
      durationMs: Date.now() - started,
    };
  }

  const dbKey = buildAiTranslationCacheKey({
    direction: "OUTBOUND_NATIVE",
    targetLanguageCode: targetCode,
    script: params.script || "NATIVE",
    text: clean,
  });
  const dbHit = await getSavedAiTranslation(dbKey).catch(() => null);
  if (dbHit?.translatedText) {
    setCached(replyTranslationCache, cacheKey, { translatedText: dbHit.translatedText });
    return {
      targetLanguage: targetLang,
      targetLanguageCode: targetCode,
      translatedText: dbHit.translatedText,
      source: "DB_CACHE",
      durationMs: Date.now() - started,
    };
  }

  const adminKey = await resolveSharedAnthropicApiKey("admin").catch(() => ({ apiKey: "" }));
  const clientKey = !adminKey.apiKey
    ? await resolveSharedAnthropicApiKey("client").catch(() => ({ apiKey: "" }))
    : { apiKey: "" };
  const apiKey = adminKey.apiKey || clientKey.apiKey;

  if (!apiKey) {
    return {
      targetLanguage: targetLang,
      targetLanguageCode: targetCode,
      translatedText: clean,
      source: "FALLBACK",
      durationMs: Date.now() - started,
    };
  }

  const scriptInstruction =
    params.script === "ROMANIZED"
      ? `Write in polite conversational Romanized ${targetLang} (for example easy-to-read Hinglish if Hindi) matching how the customer typed.`
      : `Write naturally in ${targetLang} native script (for example Devanagari for Hindi, Telugu script for Telugu, Tamil script for Tamil).`;

  const aiRes = await callClaudeHaikuMessagesDetailed({
    apiKey,
    system: OUTBOUND_TRANSLATE_SYSTEM_PROMPT,
    cacheSystem: true,
    disableThinking: true,
    maxTokens: 1200,
    timeoutMs: 12000,
    messages: [
      {
        role: "user",
        content: `Target language: ${targetLang} (${targetCode})\nStyle: ${scriptInstruction}${
          params.customerName ? `\nCustomer Name: ${params.customerName}` : ""
        }\nStaff reply to translate:\n${clean}`,
      },
    ],
  });

  if (aiRes.ok && aiRes.text) {
    const parsed = parseClaudeJson<{ translatedText?: string }>(aiRes.text);
    const rawOut = String(
      parsed?.translatedText ||
        extractHumanTextFromRawAiOutput(aiRes.text, ["translatedText", "translation", "reply"]) ||
        ""
    ).trim();

    if (rawOut && !looksLikeLeakedAiJsonEnvelope(rawOut)) {
      const formatted = formatWhatsAppOutboundText(rawOut);
      if (formatted) {
        setCached(replyTranslationCache, cacheKey, { translatedText: formatted });
        await saveAiTranslation({
          cacheKey: dbKey,
          direction: "OUTBOUND_NATIVE",
          sourceLanguage: "English",
          sourceLanguageCode: "en",
          targetLanguage: targetLang,
          targetLanguageCode: targetCode,
          script: params.script || "NATIVE",
          sourceText: clean,
          translatedText: formatted,
        }).catch(() => {});
        return {
          targetLanguage: targetLang,
          targetLanguageCode: targetCode,
          translatedText: formatted,
          source: "CLAUDE_CACHED",
          durationMs: Date.now() - started,
        };
      }
    }
  }

  return {
    targetLanguage: targetLang,
    targetLanguageCode: targetCode,
    translatedText: clean,
    source: "FALLBACK",
    durationMs: Date.now() - started,
  };
}
