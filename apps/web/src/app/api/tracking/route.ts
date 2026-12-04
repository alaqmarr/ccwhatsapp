import { NextResponse } from "next/server";
import {
  deleteOrderTracking,
  ensureDatabasesBootstrapped,
  upsertOrderTracking,
  type ShipmentStatus,
} from "@cc/database";
import { hasPermission } from "@cc/rbac";
import { socketHub } from "@cc/sockets";
import { loadTrackingPayload } from "@/lib/loaders/operations";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "crm:view_customer_360", user.status)) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  const url = new URL(req.url);
  const payload = await loadTrackingPayload({
    brand: url.searchParams.get("brand") || "ALL",
    customerPhone: url.searchParams.get("customerPhone") || "",
    query: url.searchParams.get("q") || "",
    limit: 300,
  });

  return NextResponse.json(payload);
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "crm:manage_orders_notes", user.status)) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  await ensureDatabasesBootstrapped();
  const body = await req.json().catch(() => ({}));

  const res = await upsertOrderTracking({
    orderId: String(body.orderno || body.orderId || ""),
    externalOrderId:
      body.externalOrderId !== undefined && body.externalOrderId !== null
        ? Number(body.externalOrderId)
        : undefined,
    brand: body.brand ? String(body.brand) : undefined,
    customerName:
      body.custname !== undefined
        ? String(body.custname)
        : body.customerName !== undefined
        ? String(body.customerName)
        : undefined,
    customerPhone:
      body.custmobile !== undefined
        ? String(body.custmobile)
        : body.customerPhone !== undefined
        ? String(body.customerPhone)
        : undefined,
    conversationId: body.conversationId ? String(body.conversationId) : undefined,
    itemsSummary:
      body.itemname !== undefined
        ? String(body.itemname)
        : body.itemsSummary !== undefined
        ? String(body.itemsSummary)
        : undefined,
    qty: body.qty !== undefined ? String(body.qty) : undefined,
    ordamt: body.ordamt !== undefined ? String(body.ordamt) : undefined,
    paidamt: body.paidamt !== undefined ? String(body.paidamt) : undefined,
    dueamt: body.dueamt !== undefined ? String(body.dueamt) : undefined,
    salesperson: body.salesperson !== undefined ? String(body.salesperson) : undefined,
    dispatchdate: body.dispatchdate !== undefined ? String(body.dispatchdate) : undefined,
    orderstatus: body.orderstatus !== undefined ? String(body.orderstatus) : undefined,
    msgstatus: body.msgstatus !== undefined ? String(body.msgstatus) : undefined,
    courierName: body.courierName !== undefined ? String(body.courierName) : undefined,
    providerCode: body.providerCode ? String(body.providerCode) : undefined,
    providerName: body.providerName ? String(body.providerName) : undefined,
    awbNumber:
      body.awbNo !== undefined
        ? String(body.awbNo)
        : body.awbNumber !== undefined
        ? String(body.awbNumber)
        : undefined,
    providerTrackingUrl:
      body.providerTrackingUrl !== undefined ? String(body.providerTrackingUrl) : undefined,
    shipmentStatus: body.shipmentStatus
      ? (String(body.shipmentStatus) as ShipmentStatus)
      : undefined,
    estimatedDelivery:
      body.estimatedDelivery !== undefined
        ? String(body.estimatedDelivery)
        : body.dispatchdate !== undefined
        ? String(body.dispatchdate)
        : undefined,
    notes: body.notes !== undefined ? String(body.notes) : undefined,
    createdByName: user.name,
  });

  if (!res.ok) {
    return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
  }

  socketHub.emit("order:updated", {
    orderId: res.tracking?.orderId || String(body.orderno || body.orderId || ""),
  });

  return NextResponse.json({ ok: true, tracking: res.tracking });
}

export async function DELETE(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "crm:manage_orders_notes", user.status)) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  await ensureDatabasesBootstrapped();
  const url = new URL(req.url);
  const id = (url.searchParams.get("id") || "").trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: "Missing tracking ID." }, { status: 400 });
  }

  const deleted = await deleteOrderTracking(id);
  socketHub.emit("order:updated", { orderId: id, deleted: true });
  return NextResponse.json({ ok: true, deleted });
}
