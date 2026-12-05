import { NextResponse } from "next/server";
import {
  ensureDatabasesBootstrapped,
  getOrderRecordByIdOrNo,
  insertExternalOrder,
  markQuotationMessageSent,
  normalizeOrderStatusStage,
  rotateExternalOrdersApiKey,
  updateExternalOrderById,
} from "@cc/database";
import { hasPermission, isDevRole, isSuperAdminCapable } from "@cc/rbac";
import { socketHub } from "@cc/sockets";
import { dispatchMappedOrderUpdateTemplate } from "@cc/workers";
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
    let finalOrder = res.order;
    let whatsappUpdate: Record<string, unknown> | null = null;
    if (body.sendMappedTemplate === true) {
      const waRes = await dispatchMappedOrderUpdateTemplate({
        order: res.order,
        triggerSource: "MANUAL_ORDER_UPDATE",
        actorName: user.name,
        forceResend: Boolean(body.forceResend),
      }).catch((err) => {
        console.error("[Orders] dispatchMappedOrderUpdateTemplate error:", err);
        return null;
      });
      if (waRes) {
        whatsappUpdate = waRes;
        if (waRes.sent) {
          const refreshed = await getOrderRecordByIdOrNo(res.order.id).catch(
            () => null
          );
          if (refreshed) finalOrder = refreshed;
        }
      }
    }
    socketHub.emit("order:updated", { order: finalOrder });
    return NextResponse.json({
      ok: true,
      order: finalOrder,
      ...(whatsappUpdate ? { whatsappUpdate } : {}),
    });
  }

  if (action === "send_mapped_order_template") {
    const idTarget = String(body.orderId || body.id || body.orderno || "").trim();
    if (!idTarget) {
      return NextResponse.json(
        { ok: false, error: "Order ID is required." },
        { status: 400 }
      );
    }
    const foundOrder = await getOrderRecordByIdOrNo(idTarget);
    if (!foundOrder) {
      return NextResponse.json(
        { ok: false, error: "Order not found." },
        { status: 404 }
      );
    }
    const waRes = await dispatchMappedOrderUpdateTemplate({
      order: foundOrder,
      triggerSource: "MANUAL_ONE_CLICK",
      actorName: user.name,
      forceResend: Boolean(body.forceResend),
      overrideTemplateName: body.templateName
        ? String(body.templateName).trim()
        : undefined,
    });
    const refreshed = waRes.sent
      ? (await getOrderRecordByIdOrNo(foundOrder.id).catch(() => null)) || foundOrder
      : foundOrder;
    return NextResponse.json({
      ok: waRes.ok && waRes.sent,
      whatsappUpdate: waRes,
      order: refreshed,
      ...(waRes.sent
        ? {}
        : {
            error:
              waRes.error ||
              (waRes.skippedReason === "template_not_approved"
                ? `Template "${waRes.templateName}" is not Meta-approved yet.`
                : waRes.skippedReason === "already_sent_for_stage"
                ? `Template "${waRes.templateName}" was already sent for this order.`
                : "Could not send WhatsApp order update."),
          }),
    });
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
