import { resolveSharedAnthropicApiKey } from "@cc/database";
import {
  LOCKED_CLAUDE_MODEL,
  callClaudeHaikuMessagesDetailed,
  formatWhatsAppOutboundText,
  parseClaudeJson,
  sanitizePlainEnglish,
} from "@cc/connections/initialise.acrio.ai";

export interface AcrioChatTranscriptEntry {
  id?: string;
  direction: string;
  senderType?: string;
  senderName?: string;
  body: string;
  isNote?: boolean;
  voiceTranscript?: string;
  createdAt?: string;
}

export type AcrioChatAdvisorMode =
  | "PRE_SEND_REVIEW"
  | "UNSEEN_REMINDER_AND_FOLLOWUP"
  | "ACRIO_PRE_SEND_EVAL";

export type AcrioChatDecision =
  | "SEND_AS_PLANNED"
  | "PING_ASSIGNED_STAFF"
  | "SKIP_ALREADY_HANDLED"
  | "NO_ACTION";

export interface AcrioFollowUpProposal {
  needed: boolean;
  title: string;
  reason: string;
  offsetHours: number;
  draftMessage: string;
}

export interface AcrioChatActionResult {
  decision: AcrioChatDecision;
  staffPingSummary: string;
  skipReason: string;
  followUp: AcrioFollowUpProposal;
  model: string;
}

const EMPTY_FOLLOWUP: AcrioFollowUpProposal = {
  needed: false,
  title: "",
  reason: "",
  offsetHours: 24,
  draftMessage: "",
};

const DEFERRED_FOLLOWUP_RE =
  /\b(will check|get back|will revert|revert back|tomorrow|next week|2 days|two days|few days|discuss with|let you know|call later|confirm later|follow\s*up|check with (?:my|our) (?:team|boss|manager|sir|partner)|send quotation later|share quote later)\b/i;

const QUOTE_OR_SAMPLE_RE =
  /\b(quotation|quote sent|proforma|pi sent|estimate sent|bulk order|bulk pricing|sample|design|logo)\b/i;

const STAFF_QUERY_SIGNAL_RE =
  /\b(price|rate|cost|quote|quotation|discount|bulk|gst|delivery|dispatch|tracking|order id|size|dimension|custom|thick|mm|urgent|invoice|payment|sample|confirm|when will)\b/i;

function detectConversationLanguageSummary(
  entries: AcrioChatTranscriptEntry[]
): { code: string; label: string } {
  const nonNotes = entries.filter((m) => !m.isNote).slice(-10);
  const combined = nonNotes
    .map((m) => `${m.body || ""} ${m.voiceTranscript || ""}`)
    .join(" ")
    .trim();
  if (!combined) return { code: "en", label: "English" };

  if (/[\u0C00-\u0C7F]/.test(combined)) return { code: "te", label: "Telugu (native Telugu script)" };
  if (/[\u0900-\u097F]/.test(combined)) return { code: "hi", label: "Hindi/Marathi (Devanagari script)" };
  if (/[\u0B80-\u0BFF]/.test(combined)) return { code: "ta", label: "Tamil (native Tamil script)" };
  if (/[\u0C80-\u0CFF]/.test(combined)) return { code: "kn", label: "Kannada (native Kannada script)" };
  if (/[\u0D00-\u0D7F]/.test(combined)) return { code: "ml", label: "Malayalam (native Malayalam script)" };
  if (/[\u0A80-\u0AFF]/.test(combined)) return { code: "gu", label: "Gujarati (native Gujarati script)" };
  if (/[\u0980-\u09FF]/.test(combined)) return { code: "bn", label: "Bengali (native Bengali script)" };
  if (/[\u0600-\u06FF]/.test(combined)) return { code: "ar", label: "Arabic/Urdu (native script)" };

  if (/\b(?:eroju|iroju|repu|repa|pampista|pampistha|chesta|chestha|ledhu|ledu|aypothe|ayipothe|kavali|cheppandi|pampandi|meeru|nenu|miku|naku|ivvandi|chudandi|sare)\b/i.test(combined)) {
    return { code: "te-rom", label: "Romanized Telugu (Tenglish)" };
  }
  if (/\b(?:namaste|mujhe|chahiye|bataiye|bhejo|kitna|karenge|milega|aapka|nahi|karna|karega|dhanyawad|shukriya)\b/i.test(combined)) {
    return { code: "hi-rom", label: "Hindi (Hinglish in Latin letters)" };
  }
  if (/\b(?:venum|sollunga|anuppunga|vanakkam|evlo|neenga)\b/i.test(combined)) {
    return { code: "ta-rom", label: "Romanized Tamil (Tanglish)" };
  }
  if (/\b(?:beku|eshtu|heli|kalisi|neevu|namaskara)\b/i.test(combined)) {
    return { code: "kn-rom", label: "Romanized Kannada (Kanglish)" };
  }
  if (/\b(?:pahije|tumhi|pathva|kasa|aahe)\b/i.test(combined)) {
    return { code: "mr-rom", label: "Romanized Marathi" };
  }
  return { code: "en", label: "Same language used in recent messages (English or client's language)" };
}

function formatIstForPrompt(rawIso?: string | null): string {
  if (!rawIso) return "Unknown / expired";
  const ms = Date.parse(rawIso);
  if (!Number.isFinite(ms)) return "Unknown / expired";
  try {
    return (
      new Date(ms).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      }) + " IST"
    );
  } catch {
    return rawIso;
  }
}

function parseTimestampMs(raw?: string): number | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function isCreatedAfter(entryTime?: string, baselineTime?: string): boolean {
  if (!baselineTime || !entryTime) return false;
  const eMs = parseTimestampMs(entryTime);
  const bMs = parseTimestampMs(baselineTime);
  if (eMs !== null && bMs !== null) {
    return eMs > bMs;
  }
  return entryTime > baselineTime;
}

function cleanSnippet(raw: string, maxLen = 220): string {
  const cleaned = sanitizePlainEnglish(
    String(raw || "")
      .replace(/\s+/g, " ")
      .trim()
  );
  if (!cleaned) return "";
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3).trim()}...` : cleaned;
}

function getCustomerFirstName(customerName: string): string {
  const token = String(customerName || "").trim().split(/[\s(]/)[0] || "";
  if (!token || /^[\d+\s().]+$/.test(token)) return "";
  return token;
}

function formatTranscriptForPrompt(
  entries: AcrioChatTranscriptEntry[],
  customerName: string
): string {
  return entries
    .slice(-20)
    .map((m) => {
      const who = m.isNote
        ? `[Internal Note by ${m.senderName || "Team"}]`
        : m.direction === "INBOUND"
        ? `[Customer ${customerName || "Client"}]`
        : `[${m.senderName || (m.senderType === "ACRIO" ? "ACRIO" : "Staff")}]`;
      const baseBody = String(m.body || "").replace(/\s+/g, " ").trim().slice(0, 360);
      const voicePart = m.voiceTranscript
        ? ` (Voice note text: ${String(m.voiceTranscript).replace(/\s+/g, " ").trim().slice(0, 260)})`
        : "";
      const timePart = m.createdAt ? ` @ ${m.createdAt}` : "";
      return `${who}${timePart}: ${baseBody}${voicePart}`;
    })
    .join("\n");
}

function buildDeterministicFollowUpProposal(params: {
  customerName: string;
  chatMessages: AcrioChatTranscriptEntry[];
  acrioDraftReply?: string;
  hasPendingTask: boolean;
}): AcrioFollowUpProposal {
  if (params.hasPendingTask) return { ...EMPTY_FOLLOWUP };

  const recentNonNote = params.chatMessages.filter((m) => !m.isNote).slice(-8);
  const combinedText = [
    ...recentNonNote.map((m) => `${m.body || ""} ${m.voiceTranscript || ""}`),
    params.acrioDraftReply || "",
  ]
    .join(" ")
    .trim();

  const hasOutboundFromTeam = recentNonNote.some((m) => m.direction === "OUTBOUND");
  const hasDeferredSignal = DEFERRED_FOLLOWUP_RE.test(combinedText);
  const hasQuoteFollowUpSignal =
    QUOTE_OR_SAMPLE_RE.test(combinedText) && hasOutboundFromTeam;

  if (!hasDeferredSignal && !hasQuoteFollowUpSignal) {
    return { ...EMPTY_FOLLOWUP };
  }

  let offsetHours = 24;
  if (/\bnext week\b/i.test(combinedText)) {
    offsetHours = 72;
  } else if (/\b(?:2 days|two days|few days)\b/i.test(combinedText)) {
    offsetHours = 48;
  }

  const firstName = getCustomerFirstName(params.customerName);
  const greeting = firstName ? `Hi ${firstName},` : "Hi,";
  const latestInbound = [...recentNonNote]
    .reverse()
    .find((m) => m.direction === "INBOUND");
  const topicRaw = cleanSnippet(
    latestInbound?.voiceTranscript || latestInbound?.body || "",
    90
  );

  const isQuoteContext = /\b(quote|quotation|estimate|price|bulk)\b/i.test(combinedText);
  const title = isQuoteContext
    ? "Follow up on quotation / pricing enquiry"
    : "Follow up on customer enquiry";
  const reason = isQuoteContext
    ? "Customer discussed pricing or quotation and has not confirmed the order yet."
    : "Customer mentioned they would review and get back, or awaits a follow-up.";

  const draftMessage = formatWhatsAppOutboundText(
    `${greeting} just checking in regarding your enquiry${
      topicRaw ? ` (${topicRaw})` : ""
    }. Please let us know if you need any more details or would like to go ahead.`
  );

  return {
    needed: true,
    title,
    reason,
    offsetHours,
    draftMessage,
  };
}

function summarizeLatestUnseenInbound(
  chatMessages: AcrioChatTranscriptEntry[],
  fallbackText = "Customer sent a message waiting for a reply."
): string {
  const nonNotes = chatMessages.filter((m) => !m.isNote);
  const trailingInbound: AcrioChatTranscriptEntry[] = [];
  for (let i = nonNotes.length - 1; i >= 0; i -= 1) {
    const item = nonNotes[i];
    if (!item || item.direction !== "INBOUND") break;
    trailingInbound.unshift(item);
  }
  const sourceMsgs = trailingInbound.length > 0 ? trailingInbound : nonNotes.filter((m) => m.direction === "INBOUND").slice(-2);
  const joined = sourceMsgs
    .map((m) => (m.voiceTranscript ? `${m.voiceTranscript}` : m.body || ""))
    .map((t) => cleanSnippet(t, 120))
    .filter(Boolean)
    .join(" | ");
  return cleanSnippet(joined || fallbackText, 220) || fallbackText;
}

function runDeterministicAdvisor(params: {
  mode: AcrioChatAdvisorMode;
  customerName: string;
  conversationStatus: string;
  assignedStaffName?: string;
  hasPendingTask: boolean;
  chatMessages: AcrioChatTranscriptEntry[];
  taskCreatedAt?: string;
  acrioDraftReply?: string;
}): AcrioChatActionResult {
  if (params.conversationStatus === "RESOLVED") {
    return {
      decision: "SKIP_ALREADY_HANDLED",
      staffPingSummary: "",
      skipReason: "This chat is already marked as Done.",
      followUp: { ...EMPTY_FOLLOWUP },
      model: "deterministic-advisor",
    };
  }

  if (params.mode === "PRE_SEND_REVIEW") {
    const newerMsgs = params.chatMessages.filter(
      (m) => !m.isNote && isCreatedAfter(m.createdAt, params.taskCreatedAt)
    );
    if (newerMsgs.length === 0) {
      return {
        decision: "SEND_AS_PLANNED",
        staffPingSummary: "",
        skipReason: "",
        followUp: { ...EMPTY_FOLLOWUP },
        model: "deterministic-advisor",
      };
    }

    const lastNewer = newerMsgs[newerMsgs.length - 1];
    if (lastNewer && lastNewer.direction === "INBOUND") {
      const summary = cleanSnippet(
        lastNewer.voiceTranscript || lastNewer.body || "Customer sent a new message.",
        220
      );
      return {
        decision: "PING_ASSIGNED_STAFF",
        staffPingSummary: summary || "Customer sent a new message after the follow-up was scheduled.",
        skipReason: "Client sent a new message that needs a direct reply first.",
        followUp: { ...EMPTY_FOLLOWUP },
        model: "deterministic-advisor",
      };
    }

    const staffReplied = newerMsgs.some(
      (m) => m.direction === "OUTBOUND" && m.senderType === "STAFF"
    );
    if (staffReplied) {
      return {
        decision: "SKIP_ALREADY_HANDLED",
        staffPingSummary: "",
        skipReason: "Staff already replied to this client after the follow-up was scheduled.",
        followUp: { ...EMPTY_FOLLOWUP },
        model: "deterministic-advisor",
      };
    }

    return {
      decision: "SEND_AS_PLANNED",
      staffPingSummary: "",
      skipReason: "",
      followUp: { ...EMPTY_FOLLOWUP },
      model: "deterministic-advisor",
    };
  }

  if (params.mode === "UNSEEN_REMINDER_AND_FOLLOWUP") {
    const pingSummary = summarizeLatestUnseenInbound(params.chatMessages);
    const followUp = buildDeterministicFollowUpProposal({
      customerName: params.customerName,
      chatMessages: params.chatMessages,
      hasPendingTask: params.hasPendingTask,
    });
    return {
      decision: "PING_ASSIGNED_STAFF",
      staffPingSummary: pingSummary,
      skipReason: "",
      followUp,
      model: "deterministic-advisor",
    };
  }

  // ACRIO_PRE_SEND_EVAL
  const followUp = buildDeterministicFollowUpProposal({
    customerName: params.customerName,
    chatMessages: params.chatMessages,
    acrioDraftReply: params.acrioDraftReply,
    hasPendingTask: params.hasPendingTask,
  });

  const nonNotes = params.chatMessages.filter((m) => !m.isNote);
  const latestInbound = [...nonNotes].reverse().find((m) => m.direction === "INBOUND");
  const latestInboundText = `${latestInbound?.body || ""} ${latestInbound?.voiceTranscript || ""}`.trim();
  const hasHumanAssigned = Boolean(
    params.assignedStaffName && params.assignedStaffName !== "ACRIO"
  );
  const latestNote = [...params.chatMessages].reverse().find((m) => m.isNote);
  const hasOpenStaffPingNeed =
    hasHumanAssigned &&
    STAFF_QUERY_SIGNAL_RE.test(latestInboundText) &&
    Boolean(latestNote && /pending|check|confirm|quote|follow\s*up/i.test(latestNote.body || ""));

  if (hasOpenStaffPingNeed && latestInbound) {
    return {
      decision: "PING_ASSIGNED_STAFF",
      staffPingSummary: cleanSnippet(latestInboundText, 200),
      skipReason: "",
      followUp,
      model: "deterministic-advisor",
    };
  }

  return {
    decision: "NO_ACTION",
    staffPingSummary: "",
    skipReason: "",
    followUp,
    model: "deterministic-advisor",
  };
}

/**
 * Reads the full recent chat (customer messages, voice transcripts, staff replies, and internal notes)
 * before ACRIO sends a scheduled message, unseen reminder, or autonomous reply so ACRIO can:
 * - ping the assigned staff member if there is an unanswered query,
 * - skip outdated/already-handled scheduled messages, or
 * - automatically schedule a working-hours follow-up message when one is pending or needed.
 */
export async function analyzeChatBeforeAcrioAction(params: {
  mode: AcrioChatAdvisorMode;
  customerName: string;
  customerPhone: string;
  conversationStatus: string;
  assignedStaffName?: string;
  hasPendingTask: boolean;
  chatMessages: AcrioChatTranscriptEntry[];
  plannedMessageText?: string;
  taskCreatedAt?: string;
  acrioDraftReply?: string;
  windowExpiresAt?: string | null;
  nowIso?: string;
  skipAi?: boolean;
}): Promise<AcrioChatActionResult> {
  const deterministic = runDeterministicAdvisor(params);

  // Fast zero-cost short-circuits
  if (params.conversationStatus === "RESOLVED") {
    return deterministic;
  }
  if (params.mode === "PRE_SEND_REVIEW") {
    const hasNewerNonNotes = params.chatMessages.some(
      (m) => !m.isNote && isCreatedAfter(m.createdAt, params.taskCreatedAt)
    );
    if (!hasNewerNonNotes) {
      return deterministic;
    }
  }
  if (params.mode === "ACRIO_PRE_SEND_EVAL") {
    const recentMsgs = params.chatMessages.slice(-8);
    const recentCombined = [
      ...recentMsgs.map((m) => `${m.body || ""} ${m.voiceTranscript || ""}`),
      params.acrioDraftReply || "",
    ].join(" ");
    const hasDeferred = DEFERRED_FOLLOWUP_RE.test(recentCombined);
    const hasQuoteAfterOutbound =
      QUOTE_OR_SAMPLE_RE.test(recentCombined) &&
      recentMsgs.some((m) => m.direction === "OUTBOUND");
    const hasSignal =
      hasDeferred ||
      hasQuoteAfterOutbound ||
      (Boolean(params.assignedStaffName && params.assignedStaffName !== "ACRIO") &&
        STAFF_QUERY_SIGNAL_RE.test(recentCombined));
    if (!hasSignal) {
      return deterministic;
    }
  }

  if (params.skipAi) {
    return deterministic;
  }

  const { apiKey } = await resolveSharedAnthropicApiKey("admin").catch(() => ({
    apiKey: null,
  }));
  if (!apiKey) {
    return deterministic;
  }

  const transcript = formatTranscriptForPrompt(params.chatMessages, params.customerName);
  if (!transcript) {
    return deterministic;
  }

  const detectedLang = detectConversationLanguageSummary(params.chatMessages);
  const nowIstText = formatIstForPrompt(params.nowIso || new Date().toISOString());
  const windowIstText = formatIstForPrompt(params.windowExpiresAt);

  const systemPrompt = `You are ACRIO's smart coordinator for Classic Concepts (acrylic display stands & trophies).
Read the full WhatsApp chat (including staff notes and voice transcripts) before ACRIO acts.

RULES:
- Use simple everyday layman wording so any staff member or customer understands right away.
- Zero em-dashes, zero spaced en-dashes, zero double-hyphens, zero AI buzzwords (no bespoke, elevate, delve, meticulous, seamless, utilize, robust).
- Staff internal fields ("title", "reason", "staffPingSummary", "skipReason") MUST be in clear everyday English.
- CRITICAL CUSTOMER LANGUAGE RULE: "followUp.draftMessage" MUST be written in the EXACT SAME language and script used by the staff and customer in the recent chat (for example: Romanized Telugu/Tenglish if staff/customer are chatting in Tenglish, Hinglish if in Hinglish, Telugu script if in Telugu script, English only when they chat in English). Never translate a Tenglish/Hinglish/regional conversation into formal English for "draftMessage".
- CRITICAL WINDOW & TIMING RULE: Check "WhatsApp 24h Freeform Window Expires At (IST)". Pick "offsetHours" between 2 and 20 so a scheduled follow-up sends BEFORE the 24-hour window closes (or at least 2 hours before expiry). Never put time-sensitive words like "tomorrow" or "today" inside "followUp.draftMessage" because the message sends later.
- CRITICAL ACKNOWLEDGEMENT RULE: For "UNSEEN_REMINDER_AND_FOLLOWUP", if the customer's trailing message after a staff reply is just a brief closing acknowledgement ("Ok", "Thanks", "Sare", emoji) and they are NOT waiting for an immediate answer, return "decision": "NO_ACTION". Only use "PING_ASSIGNED_STAFF" if the customer actually asked something unanswered or awaits action.
- Return ONLY a valid JSON object matching this exact schema:
{
  "decision": "SEND_AS_PLANNED" | "PING_ASSIGNED_STAFF" | "SKIP_ALREADY_HANDLED" | "NO_ACTION",
  "staffPingSummary": "1 short plain-English line describing what the customer asked or is waiting for (empty if not pinging)",
  "skipReason": "1 short plain-English reason if decision is SKIP_ALREADY_HANDLED (otherwise empty)",
  "followUp": {
    "needed": boolean,
    "title": "Short English task title under 60 chars",
    "reason": "1 short English line why follow-up is needed",
    "offsetHours": number (between 2 and 72; pick <= 20 when 24h window is open so it sends before window closes),
    "draftMessage": "Short warm follow-up message under 260 chars in the conversation's active language/script (empty if needed is false)"
  }
}

Mode guidance:
- PRE_SEND_REVIEW: You are checking a scheduled follow-up message BEFORE it sends.
  - If customer sent a new unanswered query after task creation -> decision = "PING_ASSIGNED_STAFF" so staff answers first (do not send stale message).
  - If staff already answered or issue is clearly closed -> decision = "SKIP_ALREADY_HANDLED".
  - Otherwise -> decision = "SEND_AS_PLANNED". Keep followUp.needed = false.
- UNSEEN_REMINDER_AND_FOLLOWUP: Check whether a customer message went unanswered 1h+ inside working hours.
  - If client only sent a closing ack ("Ok", "Thanks", "Sare") after staff replied -> decision = "NO_ACTION".
  - Otherwise -> decision = "PING_ASSIGNED_STAFF" and write a clear staffPingSummary.
  - Only set followUp.needed = true if hasPendingTask is false AND the chat promises a future step/design/quote/revert. Write draftMessage in the chat's active language and schedule within the 24h window when open.
- ACRIO_PRE_SEND_EVAL: ACRIO is about to send a reply in chat.
  - Set followUp.needed = true ONLY if hasPendingTask is false AND a quotation/catalogue/sample follow-up would prevent forgetting this client, matching the chat's active language and 24h window.
  - Set decision = "PING_ASSIGNED_STAFF" ONLY if a human staff member is assigned or clearly needed for an open question.`;

  const userPrompt = `Mode: ${params.mode}
Customer: ${params.customerName || "Customer"} (${params.customerPhone})
Conversation Status: ${params.conversationStatus}
Assigned Staff: ${params.assignedStaffName || "Unassigned / ACRIO"}
Current Time (IST): ${nowIstText}
WhatsApp 24h Freeform Window Expires At (IST): ${windowIstText}
Active Chat Language: ${detectedLang.label}
Already Has Pending Follow-Up Task: ${params.hasPendingTask ? "YES (must set followUp.needed = false)" : "NO"}
${params.taskCreatedAt ? `Scheduled Task Created At: ${params.taskCreatedAt}\n` : ""}${
    params.plannedMessageText
      ? `Planned Follow-Up Message:\n${params.plannedMessageText}\n\n`
      : ""
  }${
    params.acrioDraftReply
      ? `ACRIO Reply About To Send:\n${params.acrioDraftReply}\n\n`
      : ""
  }Recent Chat & Notes (oldest first):
${transcript}`;

  try {
    const aiRes = await callClaudeHaikuMessagesDetailed({
      apiKey,
      maxTokens: 900,
      effort: "low",
      disableThinking: true,
      cacheSystem: true,
      timeoutMs: 12000,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    });

    if (!aiRes.ok || !aiRes.text) {
      return deterministic;
    }

    const parsed = parseClaudeJson<Record<string, unknown>>(aiRes.text);
    if (!parsed || typeof parsed !== "object") {
      return deterministic;
    }

    const rawDecision = String(parsed.decision || "").toUpperCase();
    const validDecision: AcrioChatDecision =
      rawDecision === "SEND_AS_PLANNED" ||
      rawDecision === "PING_ASSIGNED_STAFF" ||
      rawDecision === "SKIP_ALREADY_HANDLED" ||
      rawDecision === "NO_ACTION"
        ? rawDecision
        : deterministic.decision;

    const rawFollow =
      parsed.followUp && typeof parsed.followUp === "object"
        ? (parsed.followUp as Record<string, unknown>)
        : {};
    const allowFollowUp =
      !params.hasPendingTask && Boolean(rawFollow.needed) && params.mode !== "PRE_SEND_REVIEW";
    const draftMsg = allowFollowUp
      ? formatWhatsAppOutboundText(String(rawFollow.draftMessage || "")).trim()
      : "";
    const followNeeded = allowFollowUp && draftMsg.length >= 8;
    const offsetRaw = Number(rawFollow.offsetHours ?? 24);
    const offsetHours = Number.isFinite(offsetRaw)
      ? Math.max(2, Math.min(72, Math.round(offsetRaw)))
      : 24;

    const staffPingSummary =
      cleanSnippet(String(parsed.staffPingSummary || ""), 240) ||
      deterministic.staffPingSummary;
    const skipReason =
      cleanSnippet(String(parsed.skipReason || ""), 220) || deterministic.skipReason;

    return {
      decision: validDecision,
      staffPingSummary,
      skipReason,
      followUp: followNeeded
        ? {
            needed: true,
            title:
              cleanSnippet(String(rawFollow.title || ""), 80) ||
              "Follow up with customer",
            reason:
              cleanSnippet(String(rawFollow.reason || ""), 180) ||
              "Pending customer follow-up detected from chat.",
            offsetHours,
            draftMessage: draftMsg.slice(0, 320),
          }
        : { ...EMPTY_FOLLOWUP },
      model: LOCKED_CLAUDE_MODEL,
    };
  } catch {
    return deterministic;
  }
}
