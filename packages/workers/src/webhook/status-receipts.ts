import {
  processWhatsAppStatusReceiptsBatch,
  recordExternalOutboundEcho,
} from "@cc/workers/core/message-receipts";
import { extractAdReferral } from "./parse-inbound";

export async function handleStatusReceipts(statuses: any[]): Promise<void> {
  await processWhatsAppStatusReceiptsBatch(statuses);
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

    const echoReferral = extractAdReferral(item);
    await recordExternalOutboundEcho({
      waMessageId,
      toPhone,
      bodyText,
      messageType: templateName ? "TEMPLATE" : rawType.toUpperCase(),
      templateName,
      timestampIso: tsIso,
      extraMetadata: echoReferral ? { adReferral: echoReferral } : null,
    }).catch((err) => {
      console.error("[WA] handleSmbMessageEchoes failed:", err);
    });
  }
}
