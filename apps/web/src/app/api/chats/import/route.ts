import { NextResponse } from "next/server";
import {
  extractChatTextFromZipBuffer,
  importWhatsAppChatTranscript,
} from "@cc/database";
import { hasPermission } from "@cc/rbac";
import { socketHub } from "@cc/sockets";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user.role, "contacts:manage", user.status)) {
    return NextResponse.json(
      { ok: false, error: "Forbidden. Only active team members can import chats." },
      { status: 403 }
    );
  }

  const contentType = (req.headers.get("content-type") || "").toLowerCase();
  let customerPhone = "";
  let customerName = "";
  let businessSenderNames: string[] = [];
  let rawText = "";

  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    customerPhone = String(form.get("customerPhone") || "").trim();
    customerName = String(form.get("customerName") || "").trim();
    const rawBiz = String(form.get("businessSenderNames") || "").trim();
    if (rawBiz) {
      businessSenderNames = rawBiz
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }

    const file = form.get("file");
    const pastedText = String(form.get("rawText") || "").trim();
    if (file instanceof File) {
      if (file.size > MAX_IMPORT_BYTES) {
        return NextResponse.json(
          { ok: false, error: "Uploaded file exceeds 10 MB limit." },
          { status: 400 }
        );
      }
      const buf = Buffer.from(await file.arrayBuffer());
      if (file.name.toLowerCase().endsWith(".zip") || file.type.includes("zip")) {
        const extracted = extractChatTextFromZipBuffer(buf);
        if (!extracted) {
          return NextResponse.json(
            {
              ok: false,
              error:
                "Could not find a WhatsApp .txt chat file inside this .zip archive.",
            },
            { status: 400 }
          );
        }
        rawText = extracted;
      } else {
        rawText = buf.toString("utf8");
      }
    } else {
      rawText = pastedText;
    }
  } else {
    const body = (await req.json().catch(() => ({}))) as {
      customerPhone?: string;
      customerName?: string;
      businessSenderNames?: string[] | string;
      rawText?: string;
    };
    customerPhone = String(body.customerPhone || "").trim();
    customerName = String(body.customerName || "").trim();
    rawText = String(body.rawText || "");
    if (Array.isArray(body.businessSenderNames)) {
      businessSenderNames = body.businessSenderNames.map(String).filter(Boolean);
    } else if (typeof body.businessSenderNames === "string") {
      businessSenderNames = body.businessSenderNames
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  if (!rawText.trim()) {
    return NextResponse.json(
      { ok: false, error: "Please attach a WhatsApp Export Chat (.txt or .zip) file or paste chat text." },
      { status: 400 }
    );
  }

  const result = await importWhatsAppChatTranscript({
    customerPhone,
    customerName,
    businessSenderNames,
    rawText,
    importedByName: user.name,
  });

  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error || "Could not import WhatsApp chat." },
      { status: result.status }
    );
  }

  if (result.conversationId) {
    socketHub.emit("conversation:updated", {
      conversationId: result.conversationId,
      importedCount: result.importedCount,
    });
  }

  return NextResponse.json(result);
}
