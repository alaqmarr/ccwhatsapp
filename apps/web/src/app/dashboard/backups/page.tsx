import React from "react";
import { redirect } from "next/navigation";
import { isDevRole } from "@cc/rbac";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadDevBackupsPayload } from "@/lib/loaders/crm";
import { getCurrentUser } from "@/lib/session";
import type { DevBackupsPayload } from "@/app/dashboard/dev/dev-types";
import { BackupsClient } from "./BackupsClient";

export const dynamic = "force-dynamic";

export default async function BackupsPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }
  if (user.status !== "ACTIVE") {
    redirect("/onboarding");
  }
  if (!isDevRole(user.role)) {
    redirect(user.role === "CLIENT" ? "/dashboard/pricing" : "/dashboard/inbox");
  }

  const initialData = (await fetchGoApiOnServer("/api/dev/backups", () =>
    loadDevBackupsPayload()
  )) as DevBackupsPayload;

  return <BackupsClient initialData={initialData} />;
}
