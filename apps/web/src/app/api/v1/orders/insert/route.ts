import { NextResponse } from "next/server";
import {
  getOrderRecordByIdOrNo,
  insertExternalOrder,
} from "@cc/database";
import { socketHub } from "@cc/sockets";
import { dispatchMappedOrderUpdateTemplate } from "@cc/workers";
import {
  authorizeAndParseExternalPost,
  methodNotAllowedResponse,
} from "@/lib/api/v1-external";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const guard = await authorizeAndParseExternalPost(req, "v1_orders_insert");
  if (!guard.ok) return guard.response;

  const result = await insertExternalOrder(guard.body, "EXTERNAL_API");
  if (!result.ok || !result.order) {
    return NextResponse.json(
      { ok: false, error: result.error || "Could not insert order." },
      { status: result.status }
    );
  }

  let finalOrder = result.order;
  let whatsappUpdate: Record<string, unknown> | null = null;
  if (result.action === "inserted" && guard.body.skipAutoTemplate !== true) {
    const waRes = await dispatchMappedOrderUpdateTemplate({
      order: result.order,
      triggerSource: "EXTERNAL_API_INSERT",
      actorName: "Order Updates",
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
      action: result.action,
      id: finalOrder.externalOrderId ?? finalOrder.id,
      orderId: finalOrder.id,
      orderno: finalOrder.orderno,
      order: finalOrder,
      ...(whatsappUpdate ? { whatsappUpdate } : {}),
    },
    { status: result.status }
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
