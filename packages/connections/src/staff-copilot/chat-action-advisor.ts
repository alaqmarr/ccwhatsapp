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
  /\b(quotation|quote sent|proforma|pi sent|estimate sent|bulk order|bulk pricing|sample)\b/i;

const STAFF_QUERY_SIGNAL_RE =
  /\b(price|rate|cost|quote|quotation|discount|Bulk|gst|delivery|dispatch|tracking|order id|size|dimension|custom|thick|mm|urgent|invoice|payment|sample|confirm|when will)\b/i;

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

  const systemPrompt = `You are ACRIO's smart coordinator for Classic Concepts (acrylic display stands & trophies).
Read the full WhatsApp chat (including staff notes and voice transcripts) before ACRIO acts.

RULES:
- Use simple everyday layman English so any staff member or customer understands right away.
- Zero em-dashes, zero spaced en-dashes, zero double-hyphens, zero AI buzzwords (no bespoke, elevate, delve, meticulous, seamless, utilize, robust).
- Return ONLY a valid JSON object matching this exact schema:
{
  "decision": "SEND_AS_PLANNED" | "PING_ASSIGNED_STAFF" | "SKIP_ALREADY_HANDLED" | "NO_ACTION",
  "staffPingSummary": "1 short plain-English line describing what the customer asked or is waiting for (empty if not pinging)",
  "skipReason": "1 short plain-English reason if decision is SKIP_ALREADY_HANDLED (otherwise empty)",
  "followUp": {
    "needed": boolean,
    "title": "Short task title under 60 chars",
    "reason": "1 short line why follow-up is needed",
    "offsetHours": number (between 4 and 72; use 24 for tomorrow, 48 for 2 days, 72 for next week),
    "draftMessage": "Short warm plain-English WhatsApp follow-up message under 260 chars (empty if needed is false)"
  }
}

Mode guidance:
- PRE_SEND_REVIEW: You are checking a scheduled follow-up message BEFORE it sends.
  - If customer sent a new unanswered query after task creation -> decision = "PING_ASSIGNED_STAFF" so staff answers first (do not send stale message).
  - If staff already answered or issue is clearly closed -> decision = "SKIP_ALREADY_HANDLED".
  - Otherwise -> decision = "SEND_AS_PLANNED". Keep followUp.needed = false.
- UNSEEN_REMINDER_AND_FOLLOWUP: A customer message went unseen 1h+ inside working hours.
  - Set decision = "PING_ASSIGNED_STAFF" and write a clear staffPingSummary of what the client is waiting for.
  - Only set followUp.needed = true if hasPendingTask is false AND the chat shows a future follow-up is also needed (e.g. client asked to revert later or quote awaits confirmation).
- ACRIO_PRE_SEND_EVAL: ACRIO is about to send a reply in chat.
  - Set followUp.needed = true ONLY if hasPendingTask is false AND a quotation/catalogue follow-up or "will check/revert later" follow-up would prevent staff from forgetting this client.
  - Set decision = "PING_ASSIGNED_STAFF" ONLY if a human staff member is assigned or clearly needed for an open question.`;

  const userPrompt = `Mode: ${params.mode}
Customer: ${params.customerName || "Customer"} (${params.customerPhone})
Conversation Status: ${params.conversationStatus}
Assigned Staff: ${params.assignedStaffName || "Unassigned / ACRIO"}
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
      maxTokens: 450,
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
      ? Math.max(4, Math.min(72, Math.round(offsetRaw)))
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
