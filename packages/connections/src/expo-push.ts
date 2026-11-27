import {
  listPushTokensForStaff,
  unregisterStaffPushToken,
} from "@cc/database";

export interface StaffPushNotificationInput {
  staffIds?: string[];
  title: string;
  body: string;
  conversationId?: string;
  kind?: "message" | "mention" | "assignment" | "callback";
}

function isExpoPushToken(token: string): boolean {
  return /^(ExponentPushToken|ExpoPushToken)\[[^\]]+\]$/.test(token);
}

/**
 * Dispatches high-priority push notifications to registered Expo (Android FCM + iOS APNs) staff devices.
 * Automatically removes invalid/unregistered device tokens returned by Expo Push API.
 */
export async function dispatchExpoPushToStaff(
  input: StaffPushNotificationInput
): Promise<{ sent: number; skipped: number }> {
  if (process.env.NODE_ENV === "test") {
    return { sent: 0, skipped: 0 };
  }
  const records = await listPushTokensForStaff(input.staffIds).catch(() => []);
  const validTokens = Array.from(
    new Set(records.map((r) => r.token).filter(isExpoPushToken))
  );
  if (validTokens.length === 0) {
    return { sent: 0, skipped: records.length };
  }

  const messages = validTokens.map((to) => ({
    to,
    sound: "default",
    priority: "high",
    channelId: "whatsapp_messages",
    title: input.title.slice(0, 120),
    body: input.body.slice(0, 220),
    data: {
      conversationId: input.conversationId || "",
      kind: input.kind || "message",
    },
  }));

  try {
    const res = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Accept-Encoding": "gzip, deflate",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(messages),
    });
    const json = (await res.json().catch(() => null)) as
      | { data?: Array<{ status?: string; details?: { error?: string } }> }
      | null;
    if (json && Array.isArray(json.data)) {
      for (let i = 0; i < json.data.length; i++) {
        const ticket = json.data[i];
        if (
          ticket?.status === "error" &&
          ticket?.details?.error === "DeviceNotRegistered" &&
          validTokens[i]
        ) {
          void unregisterStaffPushToken(validTokens[i]).catch(() => {});
        }
      }
    }
    return { sent: validTokens.length, skipped: records.length - validTokens.length };
  } catch {
    return { sent: 0, skipped: validTokens.length };
  }
}
