import { NextResponse } from "next/server";
import {
  ensureDatabasesBootstrapped,
  insertExternalOrder,
  markQuotationMessageSent,
  normalizeOrderStatusStage,
  rotateExternalOrdersApiKey,
  updateExternalOrderById,
} from "@cc/database";
import { hasPermission, isDevRole, isSuperAdminCapable } from "@cc/rbac";
import { socketHub } from "@cc/sockets";
import { loadOrdersDashboardPayload } from "@/lib/loaders/orders";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "crm:view_customer_360", user.status)) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  const url = new URL(req.url);
  const payload = await loadOrdersDashboardPayload({
    userRole: user.role,
    statusFilter: url.searchParams.get("status") || "ALL",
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
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action || "").trim();

  if (action === "create_order") {
    const res = await insertExternalOrder(body, "MANUAL");
    if (!res.ok || !res.order) {
      return NextResponse.json(
        { ok: false, error: res.error || "Could not create order." },
        { status: res.status }
      );
    }
    socketHub.emit("order:updated", { order: res.order });
    return NextResponse.json({ ok: true, order: res.order });
  }

  if (action === "update_order") {
    const idTarget = String(body.orderId || body.id || body.orderno || "").trim();
    if (!idTarget) {
      return NextResponse.json(
        { ok: false, error: "Order ID is required." },
        { status: 400 }
      );
    }
    const res = await updateExternalOrderById(idTarget, body);
    if (!res.ok || !res.order) {
      return NextResponse.json(
        { ok: false, error: res.error || "Could not update order." },
        { status: res.status }
      );
    }
    socketHub.emit("order:updated", { order: res.order });
    return NextResponse.json({ ok: true, order: res.order });
  }

  if (action === "mark_order_message_sent") {
    const idTarget = String(body.orderId || body.id || body.orderno || "").trim();
    const currentStatus = normalizeOrderStatusStage(body.currentOrderStatus || "pending");
    const nextOrderStatus =
      body.nextOrderStatus
        ? String(body.nextOrderStatus)
        : currentStatus === "pending"
        ? "new"
        : String(body.currentOrderStatus || "new");

    const res = await updateExternalOrderById(idTarget, {
      orderstatus: nextOrderStatus,
      msgstatus: "sent",
    });
    if (!res.ok || !res.order) {
      return NextResponse.json(
        { ok: false, error: res.error || "Could not update order status." },
        { status: res.status }
      );
    }
    socketHub.emit("order:updated", { order: res.order });
    return NextResponse.json({ ok: true, order: res.order });
  }

  if (action === "mark_quotation_message_sent") {
    const quotationId = String(body.quotationId || "").trim();
    if (!quotationId) {
      return NextResponse.json(
        { ok: false, error: "quotationId is required." },
        { status: 400 }
      );
    }
    const updated = await markQuotationMessageSent({
      quotationId,
      actorName: user.name,
      conversationId: body.conversationId ? String(body.conversationId) : null,
    });
    if (!updated) {
      return NextResponse.json(
        { ok: false, error: "Quotation not found." },
        { status: 404 }
      );
    }
    socketHub.emit("quotation:updated", { quotation: updated });
    return NextResponse.json({ ok: true, quotation: updated });
  }

  if (action === "rotate_api_key") {
    if (!isSuperAdminCapable(user.role) && !isDevRole(user.role)) {
      return NextResponse.json(
        { ok: false, error: "Only Superadmin or Dev can rotate the API key." },
        { status: 403 }
      );
    }
    const rotated = await rotateExternalOrdersApiKey(user.name);
    return NextResponse.json({ ok: true, ...rotated });
  }

  return NextResponse.json(
    { ok: false, error: "Unsupported orders action." },
    { status: 400 }
  );
}
