import { NextResponse } from "next/server";
import { insertExternalQuotation } from "@cc/database";
import { socketHub } from "@cc/sockets";
import {
  authorizeAndParseExternalPost,
  methodNotAllowedResponse,
} from "@/lib/api/v1-external";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const guard = await authorizeAndParseExternalPost(req, "v1_quotations_insert");
  if (!guard.ok) return guard.response;

  const result = await insertExternalQuotation(guard.body, "EXTERNAL_API");
  if (!result.ok || !result.quotation) {
    return NextResponse.json(
      { ok: false, error: result.error || "Could not insert quotation." },
      { status: result.status }
    );
  }

  socketHub.emit("quotation:updated", { quotation: result.quotation });

  return NextResponse.json(
    {
      ok: true,
      id: result.quotation.id,
      quotation: result.quotation,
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
