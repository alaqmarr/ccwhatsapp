export interface OrderTrackingRow {
  id: string;
  externalOrderId?: number | null;
  orderId: string;
  orderno: string;
  lookupKey: string;
  brand: "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53";
  brandLabel: string;
  customerName: string;
  custname: string;
  customerPhone: string;
  custmobile: string;
  providerCode: string;
  providerName: string;
  awbNumber: string;
  providerTrackingUrl: string;
  publicTrackingUrl: string;
  shipmentStatus: string;
  itemsSummary: string;
  itemname: string;
  qty: string;
  ordamt: string;
  paidamt: string;
  dueamt: string;
  salesperson: string;
  dispatchdate: string;
  orderstatus: string;
  msgstatus: string;
  courierName: string;
  awbNo: string;
  lookupsCount: number;
  lastLookedUpAt: string | null;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export const ORDER_TRACKING_STAGES = [
  { key: "pending", label: "Pending", hint: "Order received, message not sent yet" },
  { key: "new", label: "New", hint: "Initial message sent, order started" },
  { key: "under cutting", label: "Under Cutting", hint: "Workshop cutting in progress" },
  { key: "ready to ship", label: "Ready to Ship", hint: "Packed and awaiting dispatch" },
  { key: "shipped", label: "Shipped", hint: "Handed over to courier with AWB" },
  { key: "delivered", label: "Delivered", hint: "Delivered to customer" },
] as const;

export function normalizeTrackingStageKey(raw: string): string {
  const clean = String(raw || "").trim().toLowerCase().replace(/[_-]+/g, " ");
  if (clean === "pending" || clean.includes("await")) return "pending";
  if (clean === "new" || clean.includes("confirm")) return "new";
  if (clean.includes("cut") || clean.includes("production") || clean.includes("making")) {
    return "under cutting";
  }
  if (clean.includes("ready")) return "ready to ship";
  if (clean.includes("deliver")) return "delivered";
  if (clean.includes("ship") || clean.includes("dispatch") || clean.includes("transit")) {
    return "shipped";
  }
  return "pending";
}

export function trackingStageToShipmentStatus(stage: string): string {
  switch (normalizeTrackingStageKey(stage)) {
    case "delivered":
      return "DELIVERED";
    case "shipped":
      return "DISPATCHED";
    case "ready to ship":
      return "READY_FOR_DISPATCH";
    case "under cutting":
      return "IN_PRODUCTION";
    default:
      return "ORDER_CONFIRMED";
  }
}

export function trackingStageBadgeClass(stage: string): string {
  switch (normalizeTrackingStageKey(stage)) {
    case "delivered":
      return "bg-emerald-100 text-emerald-900 border-emerald-200";
    case "shipped":
      return "bg-sky-50 text-sky-800 border-sky-200";
    case "ready to ship":
      return "bg-indigo-50 text-indigo-800 border-indigo-200";
    case "under cutting":
      return "bg-amber-50 text-amber-900 border-amber-200";
    case "new":
      return "bg-[#e7fce3] text-[#008069] border-[#00a884]/30";
    default:
      return "bg-neutral-100 text-neutral-700 border-neutral-200";
  }
}

export function formatTrackingStageLabel(stage: string): string {
  const key = normalizeTrackingStageKey(stage);
  const found = ORDER_TRACKING_STAGES.find((st) => st.key === key);
  return found ? found.label : "Pending";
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

export const STATUS_OPTIONS = [
  "DISPATCHED",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "ORDER_CONFIRMED",
  "IN_PRODUCTION",
  "READY_TO_SHIP",
] as const;
