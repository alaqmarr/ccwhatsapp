import type { ApprovedTemplateOption } from "./inbox-server-data";

export interface TemplateOrderContext {
  orderno?: string;
  itemname?: string;
  qty?: string;
  ordamt?: string;
  paidamt?: string;
  dueamt?: string;
  dispatchdate?: string;
  salesperson?: string;
  salespersonPhone?: string;
  courierName?: string;
  awbNo?: string;
  trackingUrl?: string;
  orderstatus?: string;
}

export interface TemplateCustomerContext {
  name: string;
  phone: string;
  companyName: string | null;
  city: string | null;
  latestOrderNumber: string | null;
  order?: TemplateOrderContext;
}

export const ORDER_TEMPLATE_STAGE_META: Record<
  string,
  { stageKey: string; badgeLabel: string; summary: string }
> = {
  order_confirmed: {
    stageKey: "new",
    badgeLabel: "Order Update: Pending / New (Confirmed)",
    summary: "Sent when an order is created or confirmed",
  },
  cc_production_started: {
    stageKey: "under cutting",
    badgeLabel: "Order Update: Under Cutting (Production Started)",
    summary: "Sent when production starts on an order",
  },
  cc_ready_for_dispatch: {
    stageKey: "ready to ship",
    badgeLabel: "Order Update: Ready to Ship",
    summary: "Sent when quality checks complete and balance details apply",
  },
  cc_order_dispatched: {
    stageKey: "shipped",
    badgeLabel: "Order Update: Shipped (Dispatched)",
    summary: "Sent when order is handed over with courier & AWB",
  },
  cc_delivery_review: {
    stageKey: "delivered",
    badgeLabel: "Order Update: Delivered (Review)",
    summary: "Sent after delivery with customer feedback link",
  },
};

export function getMappedTemplateNameForOrderStage(orderstatus: string): string {
  const s = String(orderstatus || "").trim().toLowerCase().replace(/[_-]+/g, " ");
  if (s.includes("deliver")) return "cc_delivery_review";
  if (s.includes("ship") || s.includes("dispatch") || s.includes("transit")) {
    return "cc_order_dispatched";
  }
  if (s.includes("ready")) return "cc_ready_for_dispatch";
  if (s.includes("cut") || s.includes("prod")) return "cc_production_started";
  return "order_confirmed";
}

export function getMappedOrderStageLabelForTemplate(templateName: string): string | null {
  const clean = String(templateName || "").trim().toLowerCase();
  return ORDER_TEMPLATE_STAGE_META[clean]?.badgeLabel || null;
}

export interface SmartFilledTemplateResult {
  headerValues: Record<number, string>;
  bodyValues: Record<number, string>;
  orderedHeaderValues: string[];
  orderedBodyValues: string[];
  sources: Record<string, string>;
  renderedHeader: string;
  renderedBody: string;
  renderedFooter: string;
  renderedText: string;
  missingVars: string[];
}

const GENERIC_PLACEHOLDER_NAMES = new Set([
  "unknown",
  "customer",
  "client",
  "guest",
  "new lead",
  "lead",
  "whatsapp user",
  "user",
  "there",
  "hey there",
  "na",
  "n/a",
  "none",
  "-",
]);

const INTERNAL_STAFF_TEMPLATE_NAMES = new Set([
  "cc_quote_request_alert",
  "cc_staff_assignment_notice",
  "cc_staff_client_assignment",
  "cc_callback_request_alert",
  "cc_staff_login_otp",
]);

function looksLikePhone(s: string): boolean {
  return /^\+?\d[\d\s()-]{5,}$/.test(s.trim());
}

/** Strips line breaks, tabs, and long runs of spaces rejected by Meta template checks. */
export function cleanTemplateVarValue(raw: string | null | undefined, maxLen = 600): string {
  return String(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {4,}/g, " ")
    .trim()
    .slice(0, maxLen);
}

/** True when the saved customer name looks like a real person or contact name rather than a phone number or placeholder. */
export function isCustomerNameAvailable(rawName: string | null | undefined): boolean {
  const cleaned = String(rawName || "")
    .replace(/\s*\((?:Team|WhatsApp|Lead)\)\s*$/i, "")
    .trim();
  if (!cleaned || looksLikePhone(cleaned)) return false;
  if (GENERIC_PLACEHOLDER_NAMES.has(cleaned.toLowerCase())) return false;
  return /[a-zA-Z\u0900-\u097F]/.test(cleaned);
}

export function extractCustomerFullName(rawName: string | null | undefined): string {
  if (!isCustomerNameAvailable(rawName)) return "";
  return cleanTemplateVarValue(
    String(rawName || "").replace(/\s*\((?:Team|WhatsApp|Lead)\)\s*$/i, ""),
    80
  );
}

export function extractCustomerFirstName(rawName: string | null | undefined): string {
  const full = extractCustomerFullName(rawName);
  if (!full) return "";
  const first = full.split(/[\s,(]+/)[0] || "";
  return cleanTemplateVarValue(first, 60);
}

export function varIndices(text: string | null | undefined): number[] {
  if (!text) return [];
  const found = Array.from(text.matchAll(/\{\{(\d+)\}\}/g)).map((m) => Number(m[1]));
  return Array.from(new Set(found)).sort((a, b) => a - b);
}

export function fillTemplateText(
  text: string,
  values: Record<number, string>
): string {
  return text.replace(/\{\{(\d+)\}\}/g, (_m, n) => {
    const v = cleanTemplateVarValue(values[Number(n)] || "");
    return v || `{{${n}}}`;
  });
}

function contextSnippetBeforeVar(text: string | null | undefined, index: number): string {
  if (!text) return "";
  const token = `{{${index}}}`;
  const pos = text.indexOf(token);
  if (pos < 0) return "";
  const start = Math.max(0, pos - 48);
  return text.slice(start, pos).toLowerCase();
}

const CANONICAL_ORDER_TEMPLATE_SPECS: Record<
  string,
  Record<number, { label: string; sourceField: string; sampleValue: string }>
> = {
  order_confirmed: {
    1: { label: "Customer First Name", sourceField: "customer.firstName", sampleValue: "Vikram" },
    2: { label: "Order No.", sourceField: "order.latestNumber", sampleValue: "CC-2026-1089" },
    3: { label: "Product", sourceField: "order.itemname", sampleValue: "Podium" },
    4: { label: "Quantity", sourceField: "order.qty", sampleValue: "1 nos" },
    5: { label: "Order Value (₹)", sourceField: "order.ordamt", sampleValue: "5,000" },
    6: { label: "Advance Received (₹)", sourceField: "order.paidamt", sampleValue: "1,000" },
    7: { label: "Balance (₹)", sourceField: "order.dueamt", sampleValue: "4,000" },
    8: { label: "Expected Dispatch", sourceField: "order.dispatchdate", sampleValue: "13 Dec 2026" },
    9: { label: "Relationship Manager", sourceField: "order.salesperson", sampleValue: "Shilpa" },
    10: { label: "Manager Phone", sourceField: "order.salespersonPhone", sampleValue: "+91 8977765662" },
  },
  cc_production_started: {
    1: { label: "Customer First Name", sourceField: "customer.firstName", sampleValue: "Vikram" },
    2: { label: "Order No.", sourceField: "order.latestNumber", sampleValue: "CC-2026-1089" },
  },
  cc_ready_for_dispatch: {
    1: { label: "Customer First Name", sourceField: "customer.firstName", sampleValue: "Vikram" },
    2: { label: "Product", sourceField: "order.itemname", sampleValue: "Podium" },
    3: { label: "Quantity", sourceField: "order.qty", sampleValue: "1" },
    4: { label: "Balance Amount (₹)", sourceField: "order.dueamt", sampleValue: "4,000" },
  },
  cc_order_dispatched: {
    1: { label: "Customer First Name", sourceField: "customer.firstName", sampleValue: "Vikram" },
    2: { label: "Courier / Transport", sourceField: "order.courierName", sampleValue: "Delhivery" },
    3: { label: "Tracking / LR No.", sourceField: "order.awbNo", sampleValue: "AWB5498498498" },
    4: { label: "Dispatch Date", sourceField: "order.dispatchdate", sampleValue: "12 Dec 2026" },
    5: { label: "Tracking Link", sourceField: "order.trackingUrl", sampleValue: "https://track.ccapl.cc/CC-2026-1089" },
  },
  cc_delivery_review: {
    1: { label: "Customer First Name", sourceField: "customer.firstName", sampleValue: "Vikram" },
  },
};

function formatOrderAmountPlain(raw: string | undefined): string {
  const cleaned = String(raw || "").replace(/[₹$,\s]/g, "").trim();
  const num = Number(cleaned);
  if (Number.isFinite(num) && num >= 0 && cleaned !== "") {
    return Math.round(num).toLocaleString("en-IN");
  }
  return cleanTemplateVarValue(raw, 40).replace(/^₹\s*/, "") || "0";
}

function formatOrderDateLabel(raw: string | undefined, fallbackText: string): string {
  const clean = cleanTemplateVarValue(raw, 60);
  if (!clean) return fallbackText;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    const dt = new Date(`${clean}T12:00:00+05:30`);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      });
    }
  }
  return clean;
}

/** Resolves variable metadata cleanly and corrects stale synced schemas (e.g. order update templates and cc_contact_form_reply). */
export function resolveTemplateVariableSpec(
  tpl: Pick<ApprovedTemplateOption, "name" | "headerText" | "bodyText" | "variablesSchema">,
  part: "HEADER" | "BODY",
  index: number
) {
  if (part === "HEADER") {
    return index === 1 && tpl.variablesSchema[0]?.sourceField === "customer.firstName"
      ? tpl.variablesSchema[0]
      : undefined;
  }

  const lowerName = tpl.name.trim().toLowerCase();
  const canonicalOrderSpec = CANONICAL_ORDER_TEMPLATE_SPECS[lowerName]?.[index];
  if (canonicalOrderSpec) {
    return {
      index,
      label: canonicalOrderSpec.label,
      sourceField: canonicalOrderSpec.sourceField,
      sampleValue: canonicalOrderSpec.sampleValue,
    };
  }

  const rawSpec = tpl.variablesSchema.find((v) => v.index === index);
  const snippetBefore = contextSnippetBeforeVar(tpl.bodyText, index);
  const hasOrderWord = /\border\b/i.test(
    `${tpl.name} ${tpl.headerText || ""} ${tpl.bodyText}`
  );
  const looksLikeReplySlot =
    (lowerName === "cc_contact_form_reply" && index === 2) ||
    /\b(?:reply|sent you|response|custom message)\b/i.test(snippetBefore);
  const isStaleOrderSchema =
    rawSpec?.sourceField === "order.latestNumber" ||
    /^order\s*number$/i.test(String(rawSpec?.label || "").trim());

  if (looksLikeReplySlot || (isStaleOrderSchema && !hasOrderWord)) {
    return {
      index,
      label: "Custom Message",
      sourceField: "custom",
      sampleValue: "Type your reply message for the client",
    };
  }

  return rawSpec;
}

export function normalizeTemplateVariablesSchema(
  tpl: Pick<ApprovedTemplateOption, "name" | "headerText" | "bodyText" | "variablesSchema">
) {
  const bodyIndices = varIndices(tpl.bodyText);
  if (bodyIndices.length === 0) return tpl.variablesSchema;
  return bodyIndices.map(
    (idx) =>
      resolveTemplateVariableSpec(tpl, "BODY", idx) || {
        index: idx,
        label: idx === 1 ? "Customer First Name" : `Detail ${idx}`,
        sourceField: "custom",
        sampleValue: "",
      }
  );
}

export function guessTemplateVariableValue(
  tpl: ApprovedTemplateOption,
  part: "HEADER" | "BODY",
  index: number,
  ctx: TemplateCustomerContext
): { value: string; source: string } {
  const first = extractCustomerFirstName(ctx.name);
  const full = extractCustomerFullName(ctx.name);
  const fallbackName = "Hey there";

  const spec = resolveTemplateVariableSpec(tpl, part, index);

  const src = spec?.sourceField || "";
  const labelLower = String(spec?.label || "").toLowerCase();
  const snippetBefore = contextSnippetBeforeVar(
    part === "HEADER" ? tpl.headerText : tpl.bodyText,
    index
  );

  if (src === "customer.firstName") {
    return first
      ? { value: first, source: "customer's first name" }
      : { value: fallbackName, source: "greeting fallback (name unavailable)" };
  }
  if (src === "customer.fullName") {
    return full
      ? { value: full, source: "customer's name" }
      : { value: fallbackName, source: "greeting fallback (name unavailable)" };
  }
  if (src === "customer.companyName") {
    return ctx.companyName?.trim()
      ? { value: cleanTemplateVarValue(ctx.companyName), source: "customer's company" }
      : { value: "", source: "" };
  }
  if (src === "customer.city") {
    return ctx.city?.trim()
      ? { value: cleanTemplateVarValue(ctx.city), source: "customer's city" }
      : { value: "", source: "" };
  }
  if (src === "order.latestNumber") {
    const orderVal = ctx.order?.orderno?.trim() || ctx.latestOrderNumber?.trim() || "";
    return orderVal
      ? { value: cleanTemplateVarValue(orderVal), source: "order number" }
      : { value: "", source: "" };
  }
  if (src === "order.itemname") {
    return ctx.order?.itemname?.trim()
      ? { value: cleanTemplateVarValue(ctx.order.itemname, 180), source: "order product" }
      : { value: "", source: "" };
  }
  if (src === "order.qty") {
    return ctx.order?.qty?.trim()
      ? { value: cleanTemplateVarValue(ctx.order.qty, 40), source: "order quantity" }
      : { value: "", source: "" };
  }
  if (src === "order.ordamt" && ctx.order) {
    return {
      value: formatOrderAmountPlain(ctx.order.ordamt),
      source: "order value",
    };
  }
  if (src === "order.paidamt" && ctx.order) {
    return {
      value: formatOrderAmountPlain(ctx.order.paidamt),
      source: "advance paid",
    };
  }
  if (src === "order.dueamt" && ctx.order) {
    return {
      value: formatOrderAmountPlain(ctx.order.dueamt),
      source: "balance due",
    };
  }
  if (src === "order.dispatchdate" && ctx.order) {
    const fallbackToday = new Date().toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      timeZone: "Asia/Kolkata",
    });
    const fallback =
      tpl.name.trim().toLowerCase() === "cc_order_dispatched"
        ? fallbackToday
        : "To be confirmed";
    return {
      value: formatOrderDateLabel(ctx.order.dispatchdate, fallback),
      source: ctx.order.dispatchdate?.trim() ? "dispatch date" : "default schedule",
    };
  }
  if (src === "order.salesperson" && ctx.order) {
    return {
      value:
        cleanTemplateVarValue(ctx.order.salesperson, 80) ||
        "Classic Concepts Team",
      source: ctx.order.salesperson?.trim() ? "relationship manager" : "default team",
    };
  }
  if (src === "order.salespersonPhone" && ctx.order) {
    return {
      value:
        cleanTemplateVarValue(ctx.order.salespersonPhone, 30) || "+91 73372 20568",
      source: ctx.order.salespersonPhone?.trim() ? "manager phone" : "official WhatsApp",
    };
  }
  if (src === "order.courierName" && ctx.order) {
    return {
      value:
        cleanTemplateVarValue(ctx.order.courierName, 80) || "Workshop Dispatch",
      source: ctx.order.courierName?.trim() ? "courier / transport" : "default dispatch",
    };
  }
  if (src === "order.awbNo" && ctx.order) {
    const awbVal =
      cleanTemplateVarValue(ctx.order.awbNo, 80) ||
      cleanTemplateVarValue(ctx.order.orderno || ctx.latestOrderNumber, 80);
    return awbVal
      ? { value: awbVal, source: ctx.order.awbNo?.trim() ? "tracking number" : "order reference" }
      : { value: "", source: "" };
  }
  if (src === "order.trackingUrl" && ctx.order) {
    const orderRef = cleanTemplateVarValue(
      ctx.order.orderno || ctx.latestOrderNumber,
      80
    );
    const urlVal =
      cleanTemplateVarValue(ctx.order.trackingUrl, 300) ||
      (orderRef ? `https://track.ccapl.cc/${encodeURIComponent(orderRef)}` : "");
    return urlVal
      ? {
          value: urlVal,
          source: ctx.order.trackingUrl?.trim() ? "courier tracking link" : "Classic Concepts tracking link",
        }
      : { value: "", source: "" };
  }

  // Infer from label or surrounding wording for synced Meta templates without sourceField metadata
  const isStaffField = /\bstaff\b|\bagent\b|\bteam\s*member\b/.test(labelLower);
  const isAuthOtp = tpl.category === "AUTHENTICATION" || /\b(?:otp|code|pin)\b/.test(labelLower);
  const looksLikeGreetingOrName =
    !isStaffField &&
    !isAuthOtp &&
    (/\b(name|customer|client|recipient|person)\b/.test(labelLower) ||
      /(?:^|[\s\n])(?:hello|hi|hey|dear|namaste|greetings|welcome)[,\s]*$/.test(snippetBefore) ||
      (index === 1 && !spec));

  if (looksLikeGreetingOrName) {
    return first
      ? { value: first, source: "customer's first name" }
      : { value: fallbackName, source: "greeting fallback (name unavailable)" };
  }
  if (/\b(?:company|organization|business|firm|hotel|college|institute)\b/.test(labelLower) ||
      /\b(?:from|at|company|organization)\s*[:\-]?\s*$/.test(snippetBefore)) {
    return ctx.companyName?.trim()
      ? { value: cleanTemplateVarValue(ctx.companyName), source: "customer's company" }
      : { value: "", source: "" };
  }
  if (/\b(?:city|town|location|address)\b/.test(labelLower) ||
      /\b(?:in|city|location)\s*[:\-]?\s*$/.test(snippetBefore)) {
    return ctx.city?.trim()
      ? { value: cleanTemplateVarValue(ctx.city), source: "customer's city" }
      : { value: "", source: "" };
  }
  if (/\border\b/.test(labelLower) || /\border(?:\s*(?:id|no|number|#))?\s*[:\-]?\s*$/.test(snippetBefore)) {
    return ctx.latestOrderNumber?.trim()
      ? { value: cleanTemplateVarValue(ctx.latestOrderNumber), source: "latest order" }
      : { value: "", source: "" };
  }
  if (/\b(?:phone|mobile|whatsapp|contact)\b/.test(labelLower) && ctx.phone?.trim()) {
    return { value: cleanTemplateVarValue(ctx.phone), source: "customer's phone" };
  }

  return { value: "", source: "" };
}

/** Smartly pre-fills all variables for a template and renders its live WhatsApp text preview. */
export function smartFillTemplateForCustomer(
  tpl: ApprovedTemplateOption,
  ctx: TemplateCustomerContext,
  overrides?: { headerValues?: Record<number, string>; bodyValues?: Record<number, string> }
): SmartFilledTemplateResult {
  const headerIdx = varIndices(tpl.headerText);
  const bodyIdx = varIndices(tpl.bodyText);
  const headerValues: Record<number, string> = {};
  const bodyValues: Record<number, string> = {};
  const sources: Record<string, string> = {};
  const missingVars: string[] = [];

  for (const idx of headerIdx) {
    const g = guessTemplateVariableValue(tpl, "HEADER", idx, ctx);
    const val =
      overrides?.headerValues && overrides.headerValues[idx] !== undefined
        ? overrides.headerValues[idx]
        : g.value;
    headerValues[idx] = val;
    if (g.value && val === g.value && g.source) sources[`h${idx}`] = g.source;
    if (!cleanTemplateVarValue(val)) missingVars.push(`Header {{${idx}}}`);
  }

  for (const idx of bodyIdx) {
    const g = guessTemplateVariableValue(tpl, "BODY", idx, ctx);
    const val =
      overrides?.bodyValues && overrides.bodyValues[idx] !== undefined
        ? overrides.bodyValues[idx]
        : g.value;
    bodyValues[idx] = val;
    if (g.value && val === g.value && g.source) sources[`b${idx}`] = g.source;
    if (!cleanTemplateVarValue(val)) missingVars.push(`Body {{${idx}}}`);
  }

  const orderedHeaderValues = headerIdx.map((i) => cleanTemplateVarValue(headerValues[i]));
  const orderedBodyValues = bodyIdx.map((i) => cleanTemplateVarValue(bodyValues[i]));

  const renderedHeader = tpl.headerText ? fillTemplateText(tpl.headerText, headerValues) : "";
  const renderedBody = fillTemplateText(tpl.bodyText, bodyValues);
  const renderedFooter = tpl.footerText || "";
  const renderedText = [renderedHeader, renderedBody, renderedFooter]
    .filter(Boolean)
    .join("\n\n");

  return {
    headerValues,
    bodyValues,
    orderedHeaderValues,
    orderedBodyValues,
    sources,
    renderedHeader,
    renderedBody,
    renderedFooter,
    renderedText,
    missingVars,
  };
}

/** Canonical ordered names shown first when starting a client chat or picking a template. */
export const CLIENT_INITIATION_TEMPLATE_ORDER = [
  "intro_template",
  "cc_contact_form_reply",
] as const;

export function getClientInitiationRank(name: string | null | undefined): number {
  const norm = String(name || "").trim().toLowerCase();
  const idx = CLIENT_INITIATION_TEMPLATE_ORDER.indexOf(
    norm as (typeof CLIENT_INITIATION_TEMPLATE_ORDER)[number]
  );
  return idx >= 0 ? idx : 99;
}

/** True for internal staff-notification or OTP templates that should not initiate a client conversation. */
export function isInternalStaffAlertTemplate(tpl: ApprovedTemplateOption): boolean {
  if (getClientInitiationRank(tpl.name) < 99) return false;
  const lowerName = tpl.name.trim().toLowerCase();
  if (INTERNAL_STAFF_TEMPLATE_NAMES.has(lowerName)) return true;
  if (tpl.category === "AUTHENTICATION") return true;
  if (tpl.variablesSchema.some((v) => /\bstaff\b|\bagent\b/i.test(v.label))) return true;
  const hay = `${tpl.headerText || ""} ${tpl.bodyText}`.toLowerCase();
  return (
    hay.includes("new client has been assigned to you") ||
    hay.includes("client has requested a *callback*") ||
    hay.includes("client has requested a callback") ||
    hay.includes("quote request* just came in") ||
    hay.includes("verification code")
  );
}

function scoreClientInitiationTemplate(tpl: ApprovedTemplateOption): number {
  const name = tpl.name.trim().toLowerCase();
  if (name === "intro_template") return 1000;
  if (name === "cc_contact_form_reply") return 900;

  const hay = `${name} ${tpl.headerText || ""} ${tpl.bodyText}`.toLowerCase();
  const varCount = varIndices(tpl.bodyText).length + varIndices(tpl.headerText).length;
  let score = 0;

  if (name === "cc_website_enquiry_received") score += 100;
  if (name === "hello_world") score += 90;
  if (/\b(?:enquiry|welcome|intro|greet|connect|initiate|follow_up|followup|reach_out|classic)\b/.test(name)) {
    score += 65;
  }
  if (/\b(?:thank you for reaching out|welcome|reaching out|enquiry|connect with you|assist you|help you)\b/.test(hay)) {
    score += 40;
  }
  if (varCount <= 1) score += 25;
  else if (varCount === 2) score += 10;
  else score -= varCount * 10;

  if (/\b(?:order_status|order_tracking|dispatch|tracking)\b/.test(name)) {
    score -= 35;
  }
  return score;
}

/** True for Intro / Greeting templates meant only for first-time contacts without prior chat/orders. */
export function isFirstContactGreetingTemplate(tpl: {
  name?: string | null;
  headerText?: string | null;
  bodyText?: string | null;
}): boolean {
  const norm = String(tpl.name || "")
    .trim()
    .toLowerCase();
  if (!norm) return false;
  if (norm === "intro_template" || norm === "hello_world") return true;

  const spaced = norm.replace(/[_-]+/g, " ");
  if (
    /\b(?:order|tracking|dispatch|quote|quotation|invoice|payment|status|update|reminder|otp|alert)\b/i.test(
      spaced
    )
  ) {
    return false;
  }

  return /\b(?:intro|introduction|greeting|greetings|welcome|first contact|new lead)\b/i.test(
    spaced
  );
}

/**
 * Selects our ready client-facing WhatsApp templates (up to `limit`, default 2)
 * for starting a new conversation in an empty chat window.
 * Prioritizes `intro_template` first, then `cc_contact_form_reply`.
 */
export function selectClientInitiationTemplates(
  templates: ApprovedTemplateOption[],
  limit = 2,
  opts?: { excludeGreetingTemplates?: boolean }
): ApprovedTemplateOption[] {
  const customerFacing = templates.filter(
    (tpl) =>
      !isInternalStaffAlertTemplate(tpl) &&
      (!opts?.excludeGreetingTemplates || !isFirstContactGreetingTemplate(tpl))
  );
  const pool =
    customerFacing.length > 0
      ? customerFacing
      : templates.filter(
          (t) =>
            t.category !== "AUTHENTICATION" &&
            (!opts?.excludeGreetingTemplates || !isFirstContactGreetingTemplate(t))
        );
  return [...pool]
    .sort((a, b) => scoreClientInitiationTemplate(b) - scoreClientInitiationTemplate(a))
    .slice(0, limit);
}

/** Orders full template pickers with `intro_template` first and `cc_contact_form_reply` second. */
export function sortTemplatesForPicker(
  templates: ApprovedTemplateOption[]
): ApprovedTemplateOption[] {
  const catRank = (c: string) =>
    c === "UTILITY" ? 0 : c === "MARKETING" ? 1 : 2;
  return [...templates].sort((a, b) => {
    const prioDiff = getClientInitiationRank(a.name) - getClientInitiationRank(b.name);
    if (prioDiff !== 0) return prioDiff;
    const intA = isInternalStaffAlertTemplate(a) ? 1 : 0;
    const intB = isInternalStaffAlertTemplate(b) ? 1 : 0;
    if (intA !== intB) return intA - intB;
    const rankDiff = catRank(a.category) - catRank(b.category);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name);
  });
}
