import "@/app/dashboard/dashboard-astryx.css";
import { redirect } from "next/navigation";
import { Theme } from "@astryxdesign/core/theme";
import { countPendingStaffApprovals } from "@cc/auth";
import { isSuperAdminCapable } from "@cc/rbac";
import { AppShell } from "@/components/AppShell";
import { AppUpdateBanner } from "@/components/AppUpdateBanner";
import { AuthSessionGuard } from "@/components/AuthSessionGuard";
import { QueryProvider } from "@/components/QueryProvider";
import { defaultThemeSlug, themes } from "@/lib/astryx-themes";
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
    <Theme theme={themes[defaultThemeSlug]} mode="light">
      <QueryProvider>
        <AuthSessionGuard />
        <AppUpdateBanner />
        <AppShell user={user} pendingApprovalsCount={pendingCount}>
          <OnboardingClient initialUser={user} />
        </AppShell>
      </QueryProvider>
    </Theme>
  );
}
