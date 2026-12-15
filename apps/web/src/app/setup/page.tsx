import { redirect } from "next/navigation";
import { isDevRole } from "@cc/rbac";
import { loadSetupPayload } from "@/lib/loaders/core";
import { SetupClient } from "./SetupClient";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  const initialData = await loadSetupPayload();
  if (initialData.hasDevAccount) {
    if (!initialData.currentUser) {
      redirect("/login");
    }
    if (initialData.currentUser.status !== "ACTIVE") {
      redirect("/onboarding");
    }
    if (initialData.currentUser.role === "CLIENT") {
      redirect("/dashboard/pricing");
    }
    if (!isDevRole(initialData.currentUser.role)) {
      redirect("/dashboard/inbox");
    }
  }

  return <SetupClient initialData={initialData} />;
}
