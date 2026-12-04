import React, { Suspense } from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import {
  normalizeInboxAudienceTab,
  normalizeInboxQuickFilter,
} from "@/lib/inbox-filter-helpers";
import InboxLoading from "./loading";
import { InboxDataBoundary } from "./InboxDataBoundary";

export const dynamic = "force-dynamic";

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ chat?: string; filter?: string; tab?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }
  if (!hasPermission(user.role, "inbox:view", user.status)) {
    redirect("/onboarding");
  }

  const sp = await searchParams;
  const initialFilter = normalizeInboxQuickFilter(sp?.filter);
  const initialAudienceTab = normalizeInboxAudienceTab(sp?.tab);

  return (
    <Suspense fallback={<InboxLoading />}>
      <InboxDataBoundary
        userId={user.id}
        userName={user.name}
        userRole={user.role}
        selectedConversationId={sp?.chat}
        initialFilter={initialFilter}
        initialAudienceTab={initialAudienceTab}
      />
    </Suspense>
  );
}
