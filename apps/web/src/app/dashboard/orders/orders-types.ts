import type { ApprovedTemplateOption } from "@/lib/inbox-server-data";

export type OrderLifecycleStage =
  | "pending"
  | "new"
  | "under cutting"
  | "ready to ship"
  | "shipped"
  | "delivered";

export const ORDER_PROCESS_STEPS: ReadonlyArray<{
  key: OrderLifecycleStage;
  label: string;
  hint: string;
}> = [
  { key: "pending", label: "Pending", hint: "Order received, message not sent yet" },
  { key: "new", label: "New", hint: "Initial message sent, order started" },
  { key: "under cutting", label: "Under Cutting", hint: "Workshop cutting in progress" },
  { key: "ready to ship", label: "Ready to Ship", hint: "Packed and awaiting dispatch" },
  { key: "shipped", label: "Shipped", hint: "Handed over to courier with AWB" },
  { key: "delivered", label: "Delivered", hint: "Delivered to customer" },
];

export interface OrderItemRow {
  id: string;
  externalOrderId: number | null;
  orderNumber: string;
  orderno: string;
  customerId: string;
  customerPhone: string;
  custname: string;
  custmobile: string;
  itemsSummary: string;
  itemname: string;
  quantity: number;
  qty: string;
  totalAmountInr: number;
  ordamt: string;
  paidamt: string;
  dueamt: string;
  salesperson: string;
  dispatchdate: string;
  orderstatus: string;
  msgstatus: string;
  courierName: string;
  awbNo: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  source: string;
  orderedAt: string;
  updatedAt: string;
  conversationId: string | null;
}

export interface QuotationItemRow {
  id: string;
  externalQuotationId: string;
  quotationNo: string;
  quotationLink: string;
  custname: string;
  custmobile: string;
  customerPhone: string;
  customerId: string | null;
  conversationId: string | null;
  amount: string;
  salesperson: string;
  notes: string;
  msgstatus: string;
  lastSentAt: string | null;
  lastSentBy: string | null;
  source: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrdersDashboardPayload {
  ok: true;
  orders: OrderItemRow[];
  quotations: QuotationItemRow[];
  stageCounts: Record<string, number>;
  approvedTemplates: ApprovedTemplateOption[];
  salespersonPhones?: Record<string, string>;
  rates: { marketingRateInr: number; otherRateInr: number };
  apiIntegration: {
    baseUrl: string;
    apiKey: string;
    keySource: string;
    updatedAt: string;
    canViewFullKey: boolean;
    canRotateApiKey: boolean;
  };
}

export function normalizeStageKey(raw: string): string {
  const s = String(raw || "").trim().toLowerCase().replace(/[_-]+/g, " ");
  if (!s || s === "pending") return "pending";
  if (s === "new" || s === "order confirmed") return "new";
  if (s.includes("cut") || s.includes("production")) return "under cutting";
  if (s.includes("ready")) return "ready to ship";
  if (s.includes("ship") || s.includes("dispatch")) return "shipped";
  if (s.includes("deliver")) return "delivered";
  return s;
}

export function orderStatusBadgeClass(raw: string): string {
  const s = normalizeStageKey(raw);
  switch (s) {
    case "delivered":
      return "bg-emerald-100 text-emerald-900 border border-emerald-200";
    case "shipped":
      return "bg-sky-100 text-sky-900 border border-sky-200";
    case "ready to ship":
      return "bg-teal-50 text-teal-900 border border-teal-200";
    case "under cutting":
      return "bg-amber-100 text-amber-900 border border-amber-200";
    case "new":
      return "bg-[#e7fce3] text-[#008069] border border-[#00a884]/35";
    default:
      return "bg-neutral-100 text-neutral-700 border border-neutral-200";
  }
}

export function msgStatusBadgeClass(raw: string): string {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "sent" || s === "delivered" || s === "read") {
    return "bg-emerald-50 text-emerald-800 border border-emerald-200";
  }
  if (s === "failed" || s === "error") {
    return "bg-red-50 text-red-700 border border-red-200";
  }
  return "bg-neutral-100 text-neutral-600 border border-neutral-200";
}

export function formatOrderStageLabel(raw: string): string {
  const key = normalizeStageKey(raw);
  const found = ORDER_PROCESS_STEPS.find((st) => st.key === key);
  if (found) return found.label;
  return key
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ") || "Pending";
}

export function formatMsgStatusLabel(raw: string): string {
  const s = String(raw || "").trim().toLowerCase();
  switch (s) {
    case "sent":
      return "Sent";
    case "delivered":
      return "Delivered";
    case "read":
      return "Read";
    case "failed":
    case "error":
      return "Failed";
    case "pending":
    case "":
      return "Pending";
    default: {
      const normalized = s
        .replace(/[_-]+/g, " ")
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
      return normalized || "Pending";
    }
  }
}

export function formatOrderSourceLabel(source: string): string {
  const s = String(source || "").trim().toUpperCase();
  if (s === "MANUAL") return "Added Manually";
  return "Billing Sync";
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const daysInMonth = new Date(year, month, 0).getDate();
  return day <= daysInMonth;
}

export function toDateInputValue(raw: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";

  const ymd = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (!isValidCalendarDate(year, month, day)) return "";
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  const isoT = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})T/);
  if (isoT) {
    const year = Number(isoT[1]);
    const month = Number(isoT[2]);
    const day = Number(isoT[3]);
    if (!isValidCalendarDate(year, month, day)) return "";
    return `${isoT[1]}-${isoT[2]}-${isoT[3]}`;
  }

  const dmy = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (!isValidCalendarDate(year, month, day)) return "";
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  if (/^\d+$/.test(trimmed)) return "";

  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    const d = new Date(parsed);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    if (isValidCalendarDate(y, m, day)) {
      return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  return "";
}

function parseCleanAmount(raw: string): number | null {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/₹/g, "")
    .replace(/[,\s]/g, "");
  if (!cleaned) return 0;
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function computeDueAmount(
  ordRaw: string,
  paidRaw: string,
  fallback = ""
): string {
  const ordNum = parseCleanAmount(ordRaw);
  const paidNum = parseCleanAmount(paidRaw);
  if (ordNum === null || paidNum === null) return fallback;
  const rounded = Math.round(Math.max(0, ordNum - paidNum) * 100) / 100;
  return String(rounded);
}

export type AstryxBadgeVariant =
  | "neutral"
  | "info"
  | "success"
  | "warning"
  | "error"
  | "teal"
  | "green";

export function orderStageBadgeVariant(raw: string): AstryxBadgeVariant {
  const s = normalizeStageKey(raw);
  switch (s) {
    case "delivered":
      return "success";
    case "shipped":
      return "info";
    case "ready to ship":
      return "teal";
    case "under cutting":
      return "warning";
    case "new":
      return "green";
    default:
      return "neutral";
  }
}

export function msgStatusBadgeVariant(raw: string): AstryxBadgeVariant {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "sent" || s === "delivered" || s === "read") return "success";
  if (s === "failed" || s === "error") return "error";
  return "neutral";
}
