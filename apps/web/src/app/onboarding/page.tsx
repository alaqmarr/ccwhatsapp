import { redirect } from "next/navigation";
import { countPendingStaffApprovals } from "@cc/auth";
import { isSuperAdminCapable } from "@cc/rbac";
import { AppShell } from "@/components/AppShell";
import { getAppBootContext } from "@/lib/session";
import { OnboardingClient } from "./OnboardingClient";

export const dynamic = "force-dynamic";

export default async function OnboardingPage() {
  const [{ setup, user }, pendingApprovals] = await Promise.all([
    getAppBootContext(),
    countPendingStaffApprovals(),
  ]);

  if (!setup.hasDevAccount) {
    redirect("/setup");
  }

  if (!user) {
    redirect("/login");
  }

  const pendingCount = isSuperAdminCapable(user.role) ? pendingApprovals : 0;

  return (
    <AppShell user={user} pendingApprovalsCount={pendingCount}>
      <OnboardingClient initialUser={user} />
    </AppShell>
  );
}
