import { NextResponse } from "next/server";
import { insertExternalOrder } from "@cc/database";
import { socketHub } from "@cc/sockets";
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

  socketHub.emit("order:updated", { order: result.order });

  return NextResponse.json(
    {
      ok: true,
      action: result.action,
      id: result.order.externalOrderId ?? result.order.id,
      orderId: result.order.id,
      orderno: result.order.orderno,
      order: result.order,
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
