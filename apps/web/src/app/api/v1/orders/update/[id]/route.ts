import { NextResponse } from "next/server";
import { updateExternalOrderById } from "@cc/database";
import { socketHub } from "@cc/sockets";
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

  socketHub.emit("order:updated", { order: result.order });

  return NextResponse.json(
    {
      ok: true,
      id: result.order.externalOrderId ?? result.order.id,
      orderId: result.order.id,
      orderno: result.order.orderno,
      order: result.order,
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
