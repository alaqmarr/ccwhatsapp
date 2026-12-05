import { formatInTimeZone } from "date-fns-tz";
import {
  buildCompactEcosystemDirectory,
  buildEcosystemDeepProductContextAndAnswer,
  cleanDisplayProductName,
  loadLiveDatabaseOperationalContext,
  fetchLiveEcosystemDocuments,
  findMatchingAiTrainingGuidance,
  findMatchingEcosystemDocuments,
  resolveSharedAnthropicApiKey,
  searchEcosystemItems,
  type AiTokenUsage,
  type AiTraceStep,
  type MainWebsiteProduct,
} from "@cc/database";

type EcosystemDocumentRecord = Awaited<
  ReturnType<typeof findMatchingEcosystemDocuments>
>[number];
import {
  LOCKED_CLAUDE_MODEL,
  parseClaudeJson,
  extractHumanTextFromRawAiOutput,
  looksLikeLeakedAiJsonEnvelope,
  callClaudeHaikuMessagesDetailed,
  recordAndBroadcastAiLog,
  mapProductToLogItem,
  formatWhatsAppOutboundText,
} from "@cc/connections/initialise.acrio.ai";
import { getCachedEcosystemCatalog } from "@cc/connections/helpers.acrio.ai";
import type { AcrioStaffAction, StaffNoteAttachmentInput } from "./types";

function mapDocCandidateOptions(docs: EcosystemDocumentRecord[]) {
  return docs.slice(0, 6).map((d) => ({
    id: d.id,
    title: d.title,
    sourceLabel: d.sourceLabel,
    mediaUrl: d.mediaUrl,
    mediaType: d.mediaType,
    mediaId: d.mediaId,
    waMediaId: d.waMediaId,
    fileName: d.fileName,
    mimeType: d.mimeType,
    docNumber: d.docNumber,
  }));
}

function buildDeterministicShareFallback(params: {
  question: string;
  customerName: string;
  noteAttachment?: StaffNoteAttachmentInput | null;
  matchedEcoDocs: EcosystemDocumentRecord[];
  matches: MainWebsiteProduct[];
  deterministicDeepAnswer: string | null;
  asksSpecificallyForDocument: boolean;
}): { actions: AcrioStaffAction[]; answer: string } | null {
  const {
    question,
    customerName,
    noteAttachment,
    matchedEcoDocs,
    matches,
    deterministicDeepAnswer,
    asksSpecificallyForDocument,
  } = params;

  if (noteAttachment) {
    const fileLabel = noteAttachment.fileName || "Attachment";
    const upperType = String(noteAttachment.mediaType || "").toUpperCase();
    const mediaType = (["IMAGE", "VIDEO", "DOCUMENT", "AUDIO"].includes(upperType)
      ? upperType
      : "DOCUMENT") as "DOCUMENT" | "IMAGE" | "VIDEO" | "AUDIO";
    return {
      actions: [
        {
          type: "send_customer_reply",
          shareKind: "DOCUMENT",
          autoExecute: false,
          mediaUrl: noteAttachment.url,
          mediaType,
          mediaId: noteAttachment.mediaId,
          waMediaId: noteAttachment.waMediaId,
          fileName: fileLabel,
          mimeType: noteAttachment.mimeType,
          messageText: `Please find attached *${fileLabel}* for your reference. Let us know if you need anything else.`,
          confirmed: false,
        },
      ],
      answer: `Ready to share *${fileLabel}* directly with *${customerName}* on WhatsApp. Please confirm below to send it now.`,
    };
  }

  if (asksSpecificallyForDocument && matchedEcoDocs.length > 0) {
    const primary = matchedEcoDocs[0];
    const hasMultiple = matchedEcoDocs.length > 1;
    const candidateBlock = hasMultiple
      ? { candidateOptions: mapDocCandidateOptions(matchedEcoDocs) }
      : {};
    const listLines = matchedEcoDocs
      .slice(0, 6)
      .map((d, idx) => `${idx + 1}. *${d.title}* (${d.sourceLabel} • \`${d.fileName}\`)`)
      .join("\n");
    return {
      actions: [
        {
          type: "send_customer_reply",
          shareKind: "DOCUMENT",
          autoExecute: !hasMultiple,
          companyDocId: primary.id,
          companyDocTitle: primary.title,
          sourceLabel: primary.sourceLabel,
          docNumber: primary.docNumber || undefined,
          mediaUrl: primary.mediaUrl,
          mediaType: primary.mediaType,
          mediaId: primary.mediaId || undefined,
          waMediaId: primary.waMediaId || undefined,
          fileName: primary.fileName,
          mimeType: primary.mimeType,
          messageText: `Please find attached our *${primary.title}*${primary.docNumber ? ` (${primary.docNumber})` : ""} for your reference. Please let us know if you need anything else.`,
          confirmed: !hasMultiple,
          ...candidateBlock,
        },
      ],
      answer: hasMultiple
        ? `Found *${matchedEcoDocs.length} matching documents* across our websites and records:\n${listLines}\n\nConfirm below which one to send to *${customerName}* (or reply *@ACRIO 1*, *@ACRIO 2*, etc.).`
        : `Sending *${primary.title}* to *${customerName}* on WhatsApp.`,
    };
  }

  if (!asksSpecificallyForDocument && (deterministicDeepAnswer || matches.length > 0)) {
    const topItem = matches[0];
    const autoText =
      deterministicDeepAnswer ||
      (topItem
        ? `*${cleanDisplayProductName(topItem.name)}*${topItem.sku ? ` (${topItem.sku})` : ""}\n${
            topItem.basePrice ? `Price: ₹${topItem.basePrice.toLocaleString("en-IN")}` : "Custom Quote Item"
          }\n${topItem.specsSummary ? `Specs: ${topItem.specsSummary}\n` : ""}Link: ${topItem.shortUrl || topItem.url}`
        : "");
    if (autoText) {
      const canAttachMainImg =
        Boolean(topItem?.mainImage && /^https?:\/\//i.test(String(topItem.mainImage))) &&
        autoText.length <= 900;
      return {
        actions: [
          {
            type: "send_customer_reply",
            shareKind: "PRODUCT_DATA",
            autoExecute: true,
            confirmed: true,
            messageText: autoText,
            ...(canAttachMainImg && topItem?.mainImage
              ? {
                  mediaUrl: String(topItem.mainImage),
                  mediaType: "IMAGE",
                  fileName: `${topItem.slug || "product"}.jpg`,
                  mimeType: "image/jpeg",
                }
              : {}),
          },
        ],
        answer: `Shared verified product details for *${cleanDisplayProductName(topItem?.name || "requested item")}* directly with *${customerName}* on WhatsApp.`,
      };
    }
  }

  if (/\b(gst|gstin|tax\s*cert|iso|msme|udyam|pan|cheque|bank|certificate|incorporation|labour|iec)\b/i.test(question)) {
    const docTitle = /\bgst/i.test(question)
      ? "GST Certificate"
      : /\biso/i.test(question)
      ? "ISO Certificate"
      : /\bmsme|\budyam/i.test(question)
      ? "MSME Certificate"
      : /\bcheque|\bbank/i.test(question)
      ? "Cancelled Cheque / Bank Details"
      : "Company Certificate";
    const docSlug = docTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    return {
      actions: [
        {
          type: "request_company_document_upload",
          requestedDocSlug: docSlug,
          requestedDocTitle: docTitle,
          messageText: `Please find attached our *${docTitle}* for your reference. Let us know if you need anything else.`,
        },
      ],
      answer: `No verified *${docTitle}* file matched in Company Documents or website certificates yet. Upload it below once to save it and confirm sharing it with *${customerName}*.`,
    };
  }

  return null;
}

const TASK_INTENT_REGEX =
  /\b(follow[\s-]?up|followup|remind\s+(?:me|us|team|staff|@\w+)|create\s+(?:a\s+)?task|add\s+(?:a\s+)?task|set\s+(?:a\s+)?(?:task|reminder)|schedule\s+(?:a\s+)?(?:follow[\s-]?up|task|reminder|call)|check\s+(?:back\s+)?with\s+(?:the\s+)?(?:customer|client))\b/i;

function buildDeterministicTaskAction(
  question: string,
  customerName: string,
  opts?: {
    matchedEcoDocs?: EcosystemDocumentRecord[];
    noteAttachment?: StaffNoteAttachmentInput | null;
  }
): { action: AcrioStaffAction; answer: string } | null {
  if (!TASK_INTENT_REGEX.test(question)) return null;
  const cleanQ = question.replace(/@acrio\b/gi, "").replace(/\s+/g, " ").trim();
  if (!cleanQ) return null;

  const isCall = /\b(call|phone|ring)\b/i.test(cleanQ);
  const isQuote = /\b(quote|quotation|estimate|price)\b/i.test(cleanQ);
  const taskType: AcrioStaffAction["taskType"] = isCall
    ? "CALL"
    : isQuote
    ? "QUOTE"
    : "FOLLOW_UP";
  const priority: AcrioStaffAction["taskPriority"] = /\b(urgent|asap|immediately)\b/i.test(cleanQ)
    ? "URGENT"
    : /\b(high|important|priority)\b/i.test(cleanQ)
    ? "HIGH"
    : "NORMAL";

  const timeSnippet =
    /\b((?:by|at|on|before)\s+(?:today|tomorrow|tmrw|\d{1,2}(?::\d{2})?\s*(?:am|pm)?|(?:mon|tue|wed|thu|fri|sat|sun)\w*|in\s+\d+\s*(?:min|mins|minute|minutes|hr|hrs|hour|hours|day|days))[^.\n]{0,30})/i.exec(
      cleanQ
    )?.[1] || cleanQ;

  const hasFutureSchedule =
    /(?:\bby\b|\bat\b|\btoday\b|\btomorrow\b|\btmrw\b|\bin\s+\d+)/i.test(cleanQ) &&
    /\b(customer|client|follow[\s-]?up|followup|message|send|share|catalogue|catalog|pdf|brochure|certificate)\b/i.test(
      cleanQ
    );

  const attachedFile = opts?.noteAttachment || null;
  const matchedDoc =
    !attachedFile && opts?.matchedEcoDocs && opts.matchedEcoDocs.length === 1
      ? opts.matchedEcoDocs[0]
      : null;

  const attFields: Partial<AcrioStaffAction> = attachedFile
    ? {
        mediaUrl: attachedFile.url,
        mediaType: (["DOCUMENT", "IMAGE", "VIDEO", "AUDIO"].includes(
          String(attachedFile.mediaType || "").toUpperCase()
        )
          ? String(attachedFile.mediaType).toUpperCase()
          : "DOCUMENT") as AcrioStaffAction["mediaType"],
        mediaId: attachedFile.mediaId,
        waMediaId: attachedFile.waMediaId,
        fileName: attachedFile.fileName || "Attachment",
        mimeType: attachedFile.mimeType || "application/pdf",
      }
    : matchedDoc
    ? {
        companyDocId: matchedDoc.id,
        companyDocTitle: matchedDoc.title,
        mediaUrl: matchedDoc.mediaUrl,
        mediaType: matchedDoc.mediaType,
        mediaId: matchedDoc.mediaId || undefined,
        waMediaId: matchedDoc.waMediaId || undefined,
        fileName: matchedDoc.fileName,
        mimeType: matchedDoc.mimeType,
      }
    : {};

  const docLabel = matchedDoc?.title || attachedFile?.fileName || "";
  const verbPrefix = docLabel
    ? `Share ${docLabel} with ${customerName}`
    : taskType === "CALL"
    ? `Call ${customerName}`
    : taskType === "QUOTE"
    ? `Follow up on quote with ${customerName}`
    : `Follow up with ${customerName}`;

  const scheduledMessageText = hasFutureSchedule
    ? docLabel
      ? `Hello ${customerName},\n\nPlease find attached *${docLabel}* for your reference. Let us know if you need anything else.`
      : `Hello ${customerName},\n\nJust checking in regarding your enquiry with Classic Concepts.\n\nPlease let us know if there is any update or if we can help with anything else.`
    : undefined;

  return {
    action: {
      type: "create_task",
      taskTitle: verbPrefix,
      taskDescription: cleanQ.slice(0, 600),
      taskDueText: timeSnippet,
      taskType: docLabel ? "SEND_DETAILS" : taskType,
      taskPriority: priority,
      ...attFields,
      ...(hasFutureSchedule && scheduledMessageText
        ? {
            autoSendToClient: true,
            scheduledMessageText,
          }
        : {}),
    },
    answer: hasFutureSchedule
      ? docLabel
        ? `Scheduled *${docLabel}* to auto-send to *${customerName}* (${timeSnippet}).`
        : `Scheduled a follow-up message for *${customerName}* (${timeSnippet}).`
      : `Created task: *${verbPrefix}*. I will remind the team when it is due.`,
  };
}

/**
 * ACRIO answers a teammate who asked a question or requested an action with "@ACRIO" inside an internal chat note.
 * Can execute internal CRM actions or queue customer-facing shares/replies for confirmation in internal notes.
 */
export async function runAcrioStaffQuestion(params: {
  question: string;
  staffName: string;
  customerName: string;
  customerPhone?: string;
  chatMessages: { direction: string; senderName?: string; body: string; isNote?: boolean }[];
  availableStaff?: { id: string; name: string; role: string; department?: string }[];
  currentOwnerId?: string | null;
  currentOwnerName?: string | null;
  currentCollaboratorNames?: string[];
  conversationStatus?: string;
  currentPriority?: string;
  currentCategory?: string;
  noteAttachment?: StaffNoteAttachmentInput | null;
}): Promise<{
  ok: boolean;
  answer: string;
  suggestedReply?: string | null;
  actions?: AcrioStaffAction[];
  error?: string;
}> {
  const started = Date.now();
  const steps: AiTraceStep[] = [];
  const addStep = (label: string, detail?: string, status: AiTraceStep["status"] = "OK") =>
    steps.push({ stepNumber: steps.length + 1, label, detail, durationMs: Date.now() - started, status });

  const question = params.question.trim();
  const fetchedCatalog = await getCachedEcosystemCatalog();
  const allItems = fetchedCatalog.allItems;

  const lastCustomerText = params.chatMessages
    .filter((m) => m.direction === "INBOUND")
    .slice(-3)
    .map((m) => m.body)
    .join(" ");
  const [matches, trainingGuidance, allEcoDocs, matchedEcoDocs] = await Promise.all([
    Promise.resolve(searchEcosystemItems(allItems, `${question} ${lastCustomerText}`, 6)),
    findMatchingAiTrainingGuidance({
      queryText: `${question} ${lastCustomerText}`,
      scope: "STAFF_COPILOT",
    }).catch(() => ({ promptBlock: "", examples: [], rules: [] })),
    fetchLiveEcosystemDocuments().catch(() => []),
    findMatchingEcosystemDocuments(question).catch(() => []),
  ]);
  const deep = buildEcosystemDeepProductContextAndAnswer({
    rawQuery: question,
    matchedItems: matches,
    formatItemLink: (it) => it.shortUrl || it.url,
  });
  addStep("Looked up catalog and ecosystem docs", `matched=${matches.length}, ecoDocs=${allEcoDocs.length}`);

  const liveContext = await loadLiveDatabaseOperationalContext({
    customerPhone: params.customerPhone,
    customerName: params.customerName,
    rawQuery: question,
    forStaffCopilot: true,
  }).catch(() => "");

  const companyDocsContextLines = allEcoDocs.map(
    (d) =>
      `- id="${d.id}" slug="${d.slug}" title="${d.title}" source="${d.sourceLabel}"${d.docNumber ? ` number="${d.docNumber}"` : ""} mediaType="${d.mediaType}" fileName="${d.fileName}" url="${d.mediaUrl}"${d.waMediaId ? ` waMediaId="${d.waMediaId}"` : ""}${d.mediaId ? ` mediaId="${d.mediaId}"` : ""} mimeType="${d.mimeType}" keywords="${d.keywords}"`
  );
  const noteAttachmentLine = params.noteAttachment
    ? `[FILE ATTACHED BY ${params.staffName} IN THIS NOTE]: mediaType="${params.noteAttachment.mediaType || "DOCUMENT"}" fileName="${params.noteAttachment.fileName || "attachment"}" url="${params.noteAttachment.url}"${params.noteAttachment.mediaId ? ` mediaId="${params.noteAttachment.mediaId}"` : ""}${params.noteAttachment.waMediaId ? ` waMediaId="${params.noteAttachment.waMediaId}"` : ""} mimeType="${params.noteAttachment.mimeType || "application/pdf"}"`
    : "";

  const transcript = params.chatMessages
    .slice(-16)
    .map((m) => {
      const who = m.isNote
        ? `[Private team note by ${m.senderName || "team"}]`
        : m.direction === "INBOUND"
        ? `[Customer ${params.customerName}]`
        : `[${m.senderName || "Reply"} to customer]`;
      return `${who} ${String(m.body).replace(/\s+/g, " ").slice(0, 350)}`;
    })
    .join("\n");

  const staffRosterLine = (params.availableStaff || [])
    .map((s) => `${s.name} (${s.role}${s.department ? ` - ${s.department}` : ""})`)
    .join(", ");

  const { apiKey } = await resolveSharedAnthropicApiKey("admin");
  const currentIstText = formatInTimeZone(
    new Date(),
    "Asia/Kolkata",
    "EEEE, dd MMM yyyy, h:mm a 'IST' (yyyy-MM-dd'T'HH:mm:ssXXX)"
  );
  let answer = "";
  let suggestedReply: string | null = null;
  let actions: AcrioStaffAction[] = [];
  let usage: AiTokenUsage | null = null;
  let error: string | undefined;

  if (apiKey) {
    const aiCall = await callClaudeHaikuMessagesDetailed({
      apiKey,
      maxTokens: 1600,
      effort: "low",
      disableThinking: true,
      timeoutMs: 24000,
      cacheSystem: true,
      system: `You are ACRIO, the assistant and action copilot for the Classic Concepts and Classic Edge 53 team. A teammate is asking you a question OR asking you to perform an action inside a PRIVATE internal note on a customer chat.

CAPABILITIES (STAFF COPILOT ACTIONS):
You can both answer questions AND perform actions by returning structured "actions" in JSON:
- IMPORTANT STATE CHECK FIRST: Always check CURRENT CHAT OWNER, CO-HANDLERS / COLLABORATORS, STATUS, PRIORITY, and CATEGORY below BEFORE emitting "assign_staff", "add_collaborator", "resolve_chat", "reopen_chat", "set_priority", or "set_category":
  - If the chat is ALREADY assigned to the requested staff member (and status is not RESOLVED), or ALREADY handled by System (ACRIO), or ALREADY in the requested state (already Resolved, already Open, already that Priority/Category, or the requested person is ALREADY the owner or co-handler), do NOT emit a redundant action! Instead, clearly tell the teammate in "answer" that it is already in that state and no change was needed.
- "assign_staff": transfer chat ownership to a teammate (or "ACRIO" to hand back to AI). Set "staffQuery". If teammate asks to auto-assign without naming someone (e.g. "assign", "assign to preferred staff"), set "staffQuery": "AUTO_PREFERRED".
- "add_collaborator": give dual access to a teammate without removing current owner. Set "staffQuery".
- "set_priority": set priority to "URGENT", "HIGH", or "NORMAL".
- "set_category": set smart category ("Podiums & Stage", "Awards & Trophies", "Hotel & Banquet", "Acrylic Machines (CE53)", "Custom Fabrication", "Order & Delivery", "General Enquiry").
- "resolve_chat": mark this chat Resolved with a short plain-English "summary".
- "reopen_chat": reopen a resolved chat.
- "update_customer": update "city", "companyName", "notes", or "preferredStaffQuery" on customer profile.
- "create_callback": log a pending callback with "callbackSlot" and "callbackTopic".
- "create_task": Use this WHENEVER a teammate asks to follow up later, schedule ANY WhatsApp send (text, PDF, catalogue, certificate, image, or product details), schedule a CRM workflow action, or set a reminder (e.g. "follow up at 4pm", "send podium catalogue at 7:05 PM", "share this PDF in 30 mins", "resolve chat tomorrow at 6pm", "assign to Rahul at 11am").
  - Set "taskTitle" (short action naming customer and item, e.g. "Share Acrylic Podium - Catalogue with AL AQMAR").
  - Set "taskDescription" (useful context from the note).
  - Set "taskDueAt" (exact ISO timestamp in +05:30 IST calculated from CURRENT IST DATE & TIME, e.g. "2026-12-04T19:05:00+05:30") AND "taskDueText" (plain readable time like "Today, 7:05 PM IST").
  - Set "taskType" ("FOLLOW_UP" | "CALL" | "QUOTE" | "SEND_DETAILS" | "GENERAL") and "taskPriority" ("URGENT" | "HIGH" | "NORMAL").
  - ANY scheduled task can auto-execute at its scheduled time:
    1) **Scheduled Follow-up Text / Product Details**: Set "autoSendToClient": true and write "scheduledMessageText" (2 to 4 short lines separated by blank lines: "Hello <Name>,", one direct line on the exact topic, one simple question or verified details).
    2) **Scheduled PDF, Catalogue, Certificate, or Attached File**: YOU CAN attach files to scheduled tasks! Set "autoSendToClient": true, copy "companyDocId", "companyDocTitle", "mediaUrl", "mediaType", "mediaId", "waMediaId", "fileName", and "mimeType" directly from [VERIFIED COMPANY DOCUMENTS LIBRARY] or [FILE ATTACHED BY TEAMMATE IN THIS NOTE], AND write a short plain-English "scheduledMessageText" caption. NEVER say you cannot attach a PDF or file to a scheduled task!
    3) **Scheduled CRM Workflow Action** (when teammate asks to assign/resolve/hand back/set priority later): Set "scheduledActionType" ("ASSIGN_STAFF" | "RESOLVE_CHAT" | "RETURN_TO_ACRIO" | "SET_PRIORITY"), plus "scheduledActionStaffQuery" (for ASSIGN_STAFF), "summary" (for RESOLVE_CHAT), or "priority" (for SET_PRIORITY).
    4) **Multiple scheduled items in one note** (for example "send follow-up at 7pm and send podium catalogue PDF at 7:05pm"): emit MULTIPLE "create_task" actions in the "actions" array, each with its own exact "taskDueAt", "autoSendToClient": true, and matching text/attachment!
    5) Only leave "autoSendToClient": false when the teammate purely asks for a personal reminder (like "remind me to call customer at 4pm").
  - Do NOT emit an immediate "send_customer_reply" for actions that are scheduled for the future.
  - Optionally set "taskAssigneeQuery" ONLY if the teammate asked to assign the task to a specific colleague; leave it empty otherwise so it assigns to the chat owner or requesting teammate.
  - Pair with "update_customer" if the note shares new organization/school/company/city details, and leave "suggestedReply": "" EMPTY unless the teammate asked you to draft a manual customer reply.

FOLLOW-UP & CLIENT MESSAGE FORMATTING RULES (CRITICAL):
- Every client follow-up message ("scheduledMessageText" or "send_customer_reply" "messageText") MUST be straight to the point, friendly, and 2 to 4 short lines formatted with blank-line paragraph breaks (\n\n).
- Focus ONLY on what was asked. NEVER confuse the client by asking extra unasked questions (do NOT ask for school/company details, GST, or quotations unless requested) and NEVER add unsolicited category links (such as https://www.classicconcepts.in/podiums) on a follow-up check-in.
- "send_customer_reply": Use this WHENEVER the teammate asks you to share or send anything directly with the customer/client!
  There are TWO modes based on what the teammate asked to share:
  MODE A (Sharing a DOCUMENT, Certificate, Licence, or Catalogue PDF from [VERIFIED COMPANY DOCUMENTS LIBRARY] or [FILE ATTACHED BY TEAMMATE IN THIS NOTE]):
    - Leave "suggestedReply": "" EMPTY.
    - Set "companyDocId", "companyDocTitle", "sourceLabel", "mediaUrl", "mediaType", "mediaId", "waMediaId", "fileName", "mimeType", and "messageText" (short caption for client).
    - If ONE clear document matches what the teammate asked (for example "share podiums catalogue" -> Acylic Podium - Catalogue), set "shareKind": "DOCUMENT", "autoExecute": true, "confirmed": true, and write a brief 1-line "answer" such as "Sending *Acylic Podium - Catalogue* to <customer> on WhatsApp." Do NOT list unrelated catalogues or ask for confirmation.
    - ONLY set "autoExecute": false, "confirmed": false and list matching options when the request is genuinely ambiguous across multiple matching documents (for example teammate wrote "share catalogue" without saying which one).
  MODE B (Sharing PRODUCT DATA, name, description, specs, price, or link, e.g. "please share CCP107 podium data with the client", "share details of acrylic diamond polisher with client"):
    - Set "shareKind": "PRODUCT_DATA", "autoExecute": true, "confirmed": true, leave "suggestedReply": "" EMPTY!
    - Compose "messageText" with complete, accurate verified product details from [Verified product details]: exact product name, SKU/model, verified ₹ price (or Price on request), key sizes/specifications/variants, and the verified https://ccapl.cc/... shortlink.
    - Only attach "mediaUrl" / "mediaType": "IMAGE" when there is a valid product mainImage URL AND "messageText" fits cleanly as a caption under 900 chars. Otherwise omit mediaUrl so the complete product data sends reliably as text!
    - The system will send this verified product data message to the customer AUTOMATICALLY right away and confirm inside internal notes!
- "request_company_document_upload": Use this ONLY if the requested company document does NOT exist anywhere in [VERIFIED COMPANY DOCUMENTS LIBRARY] (which already includes live certificates from classicconcepts.in, classicedge53.com, and Hub uploads) and is NOT attached in this note!
  CRITICAL RULE: When returning "send_customer_reply" OR "request_company_document_upload", ALWAYS leave "suggestedReply": "" EMPTY! NEVER show a "Suggested reply" text box when the teammate asked you to share a document or product data!

WRITING RULES:
1. Plain everyday layman English. Zero em-dashes, zero double-hyphens, zero buzzwords (no bespoke, elevate, delve, meticulous, seamless, utilize, etc.).
2. Use ONLY verified catalogue, company documents, and chat information below. Never invent prices, GSTIN numbers, files, sizes, specs, stock, or dates.
3. Single asterisks for *bold*. Use ₹ and https://ccapl.cc/... shortlinks from verified data.
4. Keep "answer" concise (2 to 6 short lines).

${buildCompactEcosystemDirectory(allItems)}

Return ONLY valid JSON:
{
  "answer": "Clear private reply addressed to the requesting teammate",
  "suggestedReply": "",
  "actions": [
    { "type": "assign_staff | add_collaborator | set_priority | set_category | resolve_chat | reopen_chat | update_customer | create_callback | create_task | send_customer_reply | request_company_document_upload", ...fields }
  ]
}`,
      messages: [
        {
          role: "user",
          content: `Requesting Teammate: ${params.staffName}
CURRENT IST DATE & TIME: ${currentIstText}
ACTIVE TEAM ROSTER: ${staffRosterLine || "Sales & Support Team"}
CURRENT CHAT OWNER: ${params.currentOwnerName || "System (ACRIO)"}${params.currentOwnerId ? ` (id=${params.currentOwnerId})` : ""} | STATUS: ${params.conversationStatus || "OPEN"} | PRIORITY: ${params.currentPriority || "NORMAL"} | CATEGORY: ${params.currentCategory || "General Enquiry"}
CO-HANDLERS / COLLABORATORS: ${params.currentCollaboratorNames && params.currentCollaboratorNames.length > 0 ? params.currentCollaboratorNames.join(", ") : "None"}
Customer: ${params.customerName}${params.customerPhone ? ` (${params.customerPhone})` : ""}
${trainingGuidance.promptBlock ? `\n${trainingGuidance.promptBlock}\n` : ""}
[VERIFIED COMPANY DOCUMENTS LIBRARY]:
${companyDocsContextLines.length > 0 ? companyDocsContextLines.join("\n") : "(No company documents uploaded yet)"}
${noteAttachmentLine ? `\n${noteAttachmentLine}\n` : ""}
Recent chat (oldest first):
${transcript || "(no messages yet)"}

${deep.promptCatalogContext ? `Verified product details that may be relevant:\n${deep.promptCatalogContext}\n` : ""}${liveContext ? `Company and database context:\n${liveContext}\n` : ""}
Teammate note / command:
${question}`,
        },
      ],
    });
    usage = aiCall.usage;
    if (aiCall.ok && aiCall.text) {
      const parsed = parseClaudeJson<{
        answer?: string;
        suggestedReply?: string;
        actions?: AcrioStaffAction[];
      }>(aiCall.text);
      if (parsed && typeof parsed.answer === "string" && parsed.answer.trim()) {
        answer = formatWhatsAppOutboundText(parsed.answer).trim();
        if (Array.isArray(parsed.actions)) {
          actions = parsed.actions.filter((a) => a && typeof a.type === "string");
        }
        const hasClientAction = actions.some(
          (a) =>
            a.type === "send_customer_reply" ||
            a.type === "request_company_document_upload"
        );
        if (!hasClientAction && parsed.suggestedReply && parsed.suggestedReply.trim()) {
          suggestedReply = formatWhatsAppOutboundText(parsed.suggestedReply).trim();
        }
      } else {
        const unwrapped = extractHumanTextFromRawAiOutput(aiCall.text, [
          "answer",
          "reply",
          "message",
        ]);
        const formatted = formatWhatsAppOutboundText(unwrapped).trim();
        answer =
          formatted && !looksLikeLeakedAiJsonEnvelope(formatted) ? formatted : "";
      }
      addStep("Claude processed staff note/command", `HTTP ${aiCall.statusCode} in ${aiCall.durationMs}ms, actions=${actions.length}`);
    } else {
      error = aiCall.error || "Claude call failed";
      addStep("Claude call failed", error, "ERROR");
    }
  } else {
    error = "No Anthropic admin API key is configured.";
    addStep("No admin API key", error, "WARN");
  }

  const asksToShareWithClient =
    /\b(share|send|forward|give|attach)\b/i.test(question) &&
    /\b(client|customer|them|buyer|gst|certificate|brochure|catalogue|catalog|msme|udyam|iso|incorporation|labour|iec|cheque|bank|file|doc|pdf|data|details|info|price|spec|quote|link|product|machine|podium|chair|table|trophy|memento)\b/i.test(
      question
    );
  const asksSpecificallyForDocument =
    /\b(gst|gstin|tax\s*cert|iso|msme|udyam|incorporation|coi|labour|labor|iec|importer|exporter|cheque|bank|certificate|certificates|brochure|catalogue|catalog|pdf|document|documents)\b/i.test(
      question
    );

  const hasFutureTaskAction = actions.some((a) => a.type === "create_task");
  const asksFutureSchedule =
    /\b(at\s+\d|by\s+\d|\bin\s+\d+\s*(?:min|hr|hour|day)|later|tomorrow|tmrw|schedule)\b/i.test(
      question
    );

  if (hasFutureTaskAction && asksSpecificallyForDocument && matchedEcoDocs.length === 1) {
    const exactDoc = matchedEcoDocs[0];
    for (const act of actions) {
      if (
        act.type === "create_task" &&
        !act.mediaUrl &&
        /\b(share|send|catalogue|catalog|pdf|brochure|certificate|doc|file|attach)\b/i.test(
          `${act.taskTitle || ""} ${act.taskDescription || ""}`
        )
      ) {
        act.autoSendToClient = true;
        act.companyDocId = act.companyDocId || exactDoc.id;
        act.companyDocTitle = act.companyDocTitle || exactDoc.title;
        act.mediaUrl = exactDoc.mediaUrl;
        act.mediaType = exactDoc.mediaType;
        act.mediaId = exactDoc.mediaId || undefined;
        act.waMediaId = exactDoc.waMediaId || undefined;
        act.fileName = exactDoc.fileName;
        act.mimeType = exactDoc.mimeType;
        if (!act.scheduledMessageText) {
          act.scheduledMessageText = `Hello ${params.customerName},\n\nPlease find attached *${exactDoc.title}* for your reference. Let us know if you need anything else.`;
        }
      }
    }
  }

  if (
    !hasFutureTaskAction &&
    !asksFutureSchedule &&
    asksSpecificallyForDocument &&
    asksToShareWithClient &&
    matchedEcoDocs.length === 1
  ) {
    const exactDoc = matchedEcoDocs[0];
    if (actions.length > 0) {
      for (const act of actions) {
        if (act.type === "send_customer_reply") {
          act.shareKind = "DOCUMENT";
          act.autoExecute = true;
          act.confirmed = true;
          act.companyDocId = act.companyDocId || exactDoc.id;
          act.companyDocTitle = act.companyDocTitle || exactDoc.title;
          act.sourceLabel = act.sourceLabel || exactDoc.sourceLabel;
          act.docNumber = act.docNumber || exactDoc.docNumber;
          act.mediaUrl = act.mediaUrl || exactDoc.mediaUrl;
          act.mediaType = act.mediaType || exactDoc.mediaType;
          act.mediaId = act.mediaId || exactDoc.mediaId;
          act.waMediaId = act.waMediaId || exactDoc.waMediaId;
          act.fileName = act.fileName || exactDoc.fileName;
          act.mimeType = act.mimeType || exactDoc.mimeType;
          act.messageText =
            act.messageText ||
            `Please find attached our *${exactDoc.title}*${exactDoc.docNumber ? ` (${exactDoc.docNumber})` : ""} for your reference. Please let us know if you need anything else.`;
          delete act.candidateOptions;
        }
      }
      if (
        !answer ||
        /\b(confirm below|reply\s+["']?confirm|different one|which one)\b/i.test(
          answer
        )
      ) {
        answer = `Sending *${exactDoc.title}* to *${params.customerName}* on WhatsApp.`;
      }
      suggestedReply = null;
    }
  } else if (
    !hasFutureTaskAction &&
    !asksFutureSchedule &&
    asksSpecificallyForDocument &&
    actions.length > 0 &&
    matchedEcoDocs.length > 1
  ) {
    for (const act of actions) {
      if (act.type === "send_customer_reply" && !act.autoExecute && (!act.candidateOptions || act.candidateOptions.length === 0)) {
        act.shareKind = "DOCUMENT";
        act.candidateOptions = mapDocCandidateOptions(matchedEcoDocs);
      }
    }
  }

  if (
    !hasFutureTaskAction &&
    !asksFutureSchedule &&
    asksToShareWithClient &&
    !asksSpecificallyForDocument &&
    !params.noteAttachment &&
    actions.length === 0 &&
    suggestedReply
  ) {
    actions = [
      {
        type: "send_customer_reply",
        shareKind: "PRODUCT_DATA",
        autoExecute: true,
        confirmed: true,
        messageText: suggestedReply,
      },
    ];
    suggestedReply = null;
  }

  const claimsStagedConfirmation =
    matchedEcoDocs.length > 0 &&
    /\b(staged|waiting for your confirmation|reply\s+["']?confirm["']?|confirm\s+(?:below\s+)?to\s+send)\b/i.test(
      answer
    );

  if (
    !hasFutureTaskAction &&
    !asksFutureSchedule &&
    (asksToShareWithClient || claimsStagedConfirmation) &&
    actions.length === 0
  ) {
    const fb = buildDeterministicShareFallback({
      question,
      customerName: params.customerName,
      noteAttachment: params.noteAttachment,
      matchedEcoDocs,
      matches,
      deterministicDeepAnswer: deep.deterministicDeepAnswer,
      asksSpecificallyForDocument: asksSpecificallyForDocument || claimsStagedConfirmation,
    });
    if (fb) {
      actions = fb.actions;
      answer = fb.answer;
      suggestedReply = null;
      error = undefined;
    }
  }

  if (!actions.some((a) => a.type === "create_task")) {
    const taskFb = buildDeterministicTaskAction(question, params.customerName, {
      matchedEcoDocs,
      noteAttachment: params.noteAttachment,
    });
    if (taskFb) {
      actions = [...actions, taskFb.action];
      if (!answer) {
        answer = taskFb.answer;
        error = undefined;
      }
    }
  }

  if (!answer) {
    answer = deep.deterministicDeepAnswer
      ? `I could not reach my AI engine just now, but here are the verified details from our catalogue:\n\n${deep.deterministicDeepAnswer}`
      : "I could not reach my AI engine just now, so I cannot answer this one. Please try again in a minute.";
  }

  recordAndBroadcastAiLog({
    website: "WHATSAPP_HUB",
    websiteLabel: "Classic Concepts WhatsApp Hub",
    feature: "ACRIO Staff Copilot (@ACRIO Actions & Q&A)",
    actor: params.staffName,
    question,
    model: apiKey && !error ? LOCKED_CLAUDE_MODEL : "local-fallback",
    effort: apiKey && !error ? "medium" : undefined,
    outcomeSource: apiKey && !error ? "LIVE_AI" : "LOCAL_FALLBACK",
    responseCacheStatus: "BYPASS",
    catalogCacheStatus: "BYPASS",
    cacheDetails: `${fetchedCatalog.cacheMeta?.cacheSummary || ""}${actions.length > 0 ? ` • actions=[${actions.map((a) => a.type).join(",")}]` : ""}`,
    productLookupTriggered: true,
    productLookupQuery: question,
    productLookupTotalScanned: allItems.length,
    productsLookedUp: matches.map(mapProductToLogItem),
    steps,
    response: answer,
    durationMs: Date.now() - started,
    tokenUsage: usage,
    error: error || null,
  });

  return { ok: !error, answer, suggestedReply, actions, error };
}
