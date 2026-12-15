import React from "react";
import { requireActiveDashboardAccess } from "@/lib/dashboard-auth-guard";
import {
  normalizeInboxAudienceTab,
  normalizeInboxQuickFilter,
} from "@/lib/inbox-filter-helpers";
import { InboxDataBoundary } from "./InboxDataBoundary";

export const dynamic = "force-dynamic";

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ chat?: string; filter?: string; tab?: string }>;
}) {
  const user = await requireActiveDashboardAccess("inbox:view", {
    unauthorizedRedirect: "/onboarding",
  });

  const sp = await searchParams;
  const initialFilter = normalizeInboxQuickFilter(sp?.filter);
  const initialAudienceTab = normalizeInboxAudienceTab(sp?.tab);

  return (
    <InboxDataBoundary
      userId={user.id}
      userName={user.name}
      userRole={user.role}
      selectedConversationId={sp?.chat}
      initialFilter={initialFilter}
      initialAudienceTab={initialAudienceTab}
    />
  );
}
