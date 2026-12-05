import { NextResponse } from "next/server";
import {
  getOrderRecordByIdOrNo,
  normalizeOrderStatusStage,
  updateExternalOrderById,
} from "@cc/database";
import { socketHub } from "@cc/sockets";
import { dispatchMappedOrderUpdateTemplate } from "@cc/workers";
import {
  authorizeAndParseExternalPost,
  methodNotAllowedResponse,
} from "@/lib/api/v1-external";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const guard = await authorizeAndParseExternalPost(req, "v1_orders_update");
  if (!guard.ok) return guard.response;

  const { id } = await context.params;
  const result = await updateExternalOrderById(id, guard.body);
  if (!result.ok || !result.order) {
    return NextResponse.json(
      { ok: false, error: result.error || "Could not update order." },
      { status: result.status }
    );
  }

  let finalOrder = result.order;
  let whatsappUpdate: Record<string, unknown> | null = null;
  const prevStage = normalizeOrderStatusStage(result.previousOrderStatus || "");
  const nextStage = normalizeOrderStatusStage(result.order.orderstatus);
  const stageChanged = prevStage !== nextStage;
  const newlyDispatchedWithAwb =
    nextStage === "shipped" &&
    !String(result.previousAwbNo || "").trim() &&
    Boolean(String(result.order.awbNo || "").trim());

  if (
    guard.body.skipAutoTemplate !== true &&
    (stageChanged || newlyDispatchedWithAwb)
  ) {
    const waRes = await dispatchMappedOrderUpdateTemplate({
      order: result.order,
      triggerSource: "EXTERNAL_API_UPDATE",
      actorName: "Order Updates",
      forceResend: newlyDispatchedWithAwb && !stageChanged,
    }).catch((err) => {
      console.error("[Orders] dispatchMappedOrderUpdateTemplate error:", err);
      return null;
    });
    if (waRes) {
      whatsappUpdate = waRes;
      if (waRes.sent) {
        const refreshed = await getOrderRecordByIdOrNo(result.order.id).catch(
          () => null
        );
        if (refreshed) finalOrder = refreshed;
      }
    }
  }

  socketHub.emit("order:updated", { order: finalOrder });

  return NextResponse.json(
    {
      ok: true,
      id: finalOrder.externalOrderId ?? finalOrder.id,
      orderId: finalOrder.id,
      orderno: finalOrder.orderno,
      order: finalOrder,
      ...(whatsappUpdate ? { whatsappUpdate } : {}),
    },
    { status: 200 }
  );
}

export function GET() {
  return methodNotAllowedResponse();
}

export function PUT() {
  return methodNotAllowedResponse();
}

export function PATCH() {
  return methodNotAllowedResponse();
}

export function DELETE() {
  return methodNotAllowedResponse();
}
