import { NextResponse } from "next/server";
import {
  ensureDatabasesBootstrapped,
  extractExternalApiKeyFromHeaders,
  verifyExternalOrdersApiKey,
} from "@cc/database";
import { enforcePublicRateLimit } from "@/lib/rate-limit";

export function methodNotAllowedResponse() {
  return NextResponse.json(
    {
      ok: false,
      error: "Method Not Allowed. This endpoint only accepts POST requests.",
    },
    {
      status: 405,
      headers: {
        Allow: "POST",
      },
    }
  );
}

export async function authorizeAndParseExternalPost(
  req: Request,
  bucket: string
): Promise<
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; response: NextResponse }
> {
  const limited = enforcePublicRateLimit(req, {
    bucket,
    maxRequests: 300,
    windowMs: 60_000,
  });
  if (limited) {
    return { ok: false, response: limited };
  }

  await ensureDatabasesBootstrapped();

  const candidateKey = extractExternalApiKeyFromHeaders(req.headers);
  const authorized = await verifyExternalOrdersApiKey(candidateKey);
  if (!authorized) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          ok: false,
          error:
            "Unauthorized. Pass a valid API key using 'x-api-key' header or 'Authorization: Bearer <key>'.",
        },
        { status: 401 }
      ),
    };
  }

  let parsed: unknown = null;
  try {
    parsed = await req.json();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        {
          ok: false,
          error: "Invalid JSON request body. Send Content-Type: application/json.",
        },
        { status: 400 }
      ),
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: "JSON body must be an object." },
        { status: 400 }
      ),
    };
  }

  return { ok: true, body: parsed as Record<string, unknown> };
}
