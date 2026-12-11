import React from "react";
import type { UserRole } from "@cc/rbac";
import type {
  InboxAudienceTab,
  InboxQuickFilter,
} from "@/lib/inbox-filter-helpers";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { getInitialInboxPayload } from "@/lib/inbox-server-data";
import { InboxClient } from "./InboxClient";
import { InboxEmptyStateCard } from "./InboxEmptyStateCard";

export async function InboxDataBoundary({
  userId,
  userName,
  userRole,
  selectedConversationId,
  initialFilter,
  initialAudienceTab,
}: {
  userId: string;
  userName: string;
  userRole: UserRole;
  selectedConversationId?: string;
  initialFilter?: InboxQuickFilter;
  initialAudienceTab?: InboxAudienceTab;
}) {
  const qs = new URLSearchParams();
  if (selectedConversationId) qs.set("chat", selectedConversationId);
  if (initialFilter) qs.set("filter", initialFilter);
  if (initialAudienceTab) qs.set("tab", initialAudienceTab);
  const qStr = qs.toString();
  const goPath = qStr ? `/api/inbox/bootstrap?${qStr}` : "/api/inbox/bootstrap";

  const initialData = await fetchGoApiOnServer(goPath, () =>
    getInitialInboxPayload({
      userId,
      userName,
      userRole,
      selectedConversationId,
      initialFilter,
      initialAudienceTab,
    })
  );

  return (
    <InboxClient
      initialData={initialData}
      emptyChatSlot={<InboxEmptyStateCard />}
    />
  );
}
