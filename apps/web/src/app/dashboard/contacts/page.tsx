import React from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { ContactsDataBoundary } from "./ContactsDataBoundary";

export const dynamic = "force-dynamic";

export default async function ContactsDatabasePage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }
  if (user.status !== "ACTIVE") {
    redirect("/onboarding");
  }
  if (!hasPermission(user.role, "contacts:view", user.status)) {
    redirect(user.role === "CLIENT" ? "/dashboard/pricing" : "/dashboard/inbox");
  }

  return <ContactsDataBoundary user={user} />;
}
