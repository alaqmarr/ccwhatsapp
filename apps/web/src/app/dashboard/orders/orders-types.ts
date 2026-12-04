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
      return "bg-slate-100 text-slate-700 border border-slate-200";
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
  return "bg-slate-100 text-slate-600 border border-slate-200";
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
