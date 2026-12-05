import {
  applyWhatsAppMessageReceipt,
  recordExternalOutboundEcho,
} from "@cc/workers";

const RECEIPT_BATCH_SIZE = 15;
const VALID_RECEIPT_STATUSES = new Set(["SENT", "DELIVERED", "READ", "FAILED"]);

export async function handleStatusReceipts(statuses: any[]): Promise<void> {
  if (!Array.isArray(statuses) || statuses.length === 0) return;

  const validItems = statuses.filter((st) => {
    const waId = String(st?.id || "");
    const rawStatus = String(st?.status || "").toUpperCase();
    return Boolean(waId && VALID_RECEIPT_STATUSES.has(rawStatus));
  });

  for (let i = 0; i < validItems.length; i += RECEIPT_BATCH_SIZE) {
    const batch = validItems.slice(i, i + RECEIPT_BATCH_SIZE);
    await Promise.all(
      batch.map((st) => {
        const waId = String(st?.id || "");
        const rawStatus = String(st?.status || "").toUpperCase() as
          | "SENT"
          | "DELIVERED"
          | "READ"
          | "FAILED";
        const recipientId = st?.recipient_id ? String(st.recipient_id).trim() : null;
        const pricingCategory = st?.pricing?.category
          ? String(st.pricing.category).trim().toUpperCase()
          : null;
        const conversationOriginType = st?.conversation?.origin?.type
          ? String(st.conversation.origin.type).trim().toUpperCase()
          : null;
        const firstErr =
          Array.isArray(st?.errors) && st.errors.length > 0 ? st.errors[0] : null;
        const errorCode = firstErr?.code != null ? String(firstErr.code) : null;
        const errorMessage =
          firstErr?.message ||
          firstErr?.title ||
          firstErr?.error_data?.details ||
          null;
        const errorDetails = firstErr?.error_data?.details || null;

        let stTimestampIso: string | undefined;
        if (st?.timestamp) {
          const epochSec = Number(st.timestamp);
          if (!Number.isNaN(epochSec) && epochSec > 0) {
            stTimestampIso = new Date(epochSec * 1000).toISOString();
          }
        }

        return applyWhatsAppMessageReceipt({
          waMessageId: waId,
          status: rawStatus,
          errorCode,
          errorMessage,
          errorDetails,
          timestampIso: stTimestampIso,
          recipientId,
          pricingCategory,
          conversationOriginType,
        });
      })
    );
  }
}

export async function handleSmbMessageEchoes(
  echoes: any[],
  nowIso: string
): Promise<void> {
  if (!Array.isArray(echoes) || echoes.length === 0) return;

  for (const item of echoes) {
    const waMessageId = String(item?.id || "").trim();
    const toPhone = String(item?.to || item?.recipient_id || "").trim();
    if (!waMessageId || !toPhone) continue;

    const rawType = String(item?.type || "text").trim().toLowerCase();
    const templateName = item?.template?.name
      ? String(item.template.name).trim()
      : null;

    let bodyText = "";
    if (rawType === "text" && item?.text?.body) {
      bodyText = String(item.text.body).trim();
    } else if (rawType === "template" && templateName) {
      bodyText = `Sent template: ${templateName}`;
    } else if (item?.[rawType]?.caption) {
      bodyText = String(item[rawType].caption).trim();
    } else if (rawType === "image") {
      bodyText = "[Image sent from WhatsApp]";
    } else if (rawType === "document") {
      const fn = item?.document?.filename ? `: ${String(item.document.filename)}` : "";
      bodyText = `[Document sent from WhatsApp${fn}]`;
    } else if (rawType === "video") {
      bodyText = "[Video sent from WhatsApp]";
    } else if (rawType === "audio") {
      bodyText = "[Voice note sent from WhatsApp]";
    } else {
      bodyText = "WhatsApp message sent from business account.";
    }

    let tsIso = nowIso;
    if (item?.timestamp) {
      const epochSec = Number(item.timestamp);
      if (!Number.isNaN(epochSec) && epochSec > 0) {
        tsIso = new Date(epochSec * 1000).toISOString();
      }
    }

    await recordExternalOutboundEcho({
      waMessageId,
      toPhone,
      bodyText,
      messageType: templateName ? "TEMPLATE" : rawType.toUpperCase(),
      templateName,
      timestampIso: tsIso,
    }).catch((err) => {
      console.error("[WA] handleSmbMessageEchoes failed:", err);
    });
  }
}
