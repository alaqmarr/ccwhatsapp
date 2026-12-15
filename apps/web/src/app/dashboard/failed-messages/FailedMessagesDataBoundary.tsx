import React from "react";
import type { AuthenticatedUser } from "@cc/auth";
import { hasPermission } from "@cc/rbac";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { FailedMessagesClient } from "./FailedMessagesClient";
import type { FailedMessagesResponse } from "./types";

export async function FailedMessagesDataBoundary({
  user,
}: {
  user: AuthenticatedUser;
}) {
  const initialData = await fetchGoApiOnServer<FailedMessagesResponse | null>(
    "/api/failed-messages?range=30d&reason=ALL&type=ALL&limit=150",
    async () => null
  );

  const canReply = hasPermission(user.role, "inbox:reply", user.status);

  return (
    <FailedMessagesClient initialData={initialData} canReply={canReply} />
  );
}
