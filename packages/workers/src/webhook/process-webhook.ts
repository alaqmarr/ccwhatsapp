import { ensureDatabasesBootstrapped } from "@cc/database";
import { enqueueJob } from "@cc/queue";
import { handleInboundMessage } from "./inbound-message";
import { handleSmbMessageEchoes, handleStatusReceipts } from "./status-receipts";
import { handleTemplateStatusUpdate } from "./template-status";

export async function processWhatsAppWebhookPayload(
  payload: any,
  nowIso = new Date().toISOString(),
  options?: { asyncStatusReceipts?: boolean }
): Promise<boolean> {
  await ensureDatabasesBootstrapped();
  let enqueuedAsync = false;

  for (const entry of payload?.entry || []) {
    for (const change of entry?.changes || []) {
      const val = change?.value || {};
      const contacts = val?.contacts || [];

      if (change?.field === "message_template_status_update") {
        await handleTemplateStatusUpdate(val, nowIso);
        continue;
      }

      if (change?.field === "smb_message_echoes") {
        await handleSmbMessageEchoes(val?.message_echoes || val?.messages || [], nowIso);
        continue;
      }

      for (const msg of val?.messages || []) {
        await handleInboundMessage(msg, contacts, nowIso);
      }

      if (Array.isArray(val?.statuses) && val.statuses.length > 0) {
        if (options?.asyncStatusReceipts) {
          await enqueueJob("webhook:status_receipts", {
            statuses: val.statuses,
          });
          enqueuedAsync = true;
        } else {
          await handleStatusReceipts(val.statuses);
        }
      }
    }
  }

  return enqueuedAsync;
}
