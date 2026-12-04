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
      return "bg-slate-100 text-slate-700 border-slate-200";
  }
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
