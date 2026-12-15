import "./dashboard-astryx.css";
import { headers } from "next/headers";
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

export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [{ setup, user }, pendingApprovals] = await Promise.all([
    getAppBootContext(),
    countPendingStaffApprovals(),
  ]);

  if (!setup.hasDevAccount) {
    redirect("/setup");
  }

  if (!user) {
    const hdrs = await headers();
    const nextPath = hdrs.get("x-cc-next-path") || "";
    if (nextPath.startsWith("/dashboard") && !nextPath.startsWith("//")) {
      redirect(`/login?next=${encodeURIComponent(nextPath)}`);
    }
    redirect("/login");
  }

  // Unapproved staff accounts cannot enter live /dashboard/* until SUPERADMIN or DEV approves them!
  if (user.status !== "ACTIVE") {
    redirect("/onboarding");
  }

  const pendingCount = isSuperAdminCapable(user.role) ? pendingApprovals : 0;

  return (
    <Theme theme={themes[defaultThemeSlug]} mode="light">
      <QueryProvider>
        <AuthSessionGuard />
        <AppUpdateBanner />
        <AppShell user={user} pendingApprovalsCount={pendingCount}>
          {children}
        </AppShell>
      </QueryProvider>
    </Theme>
  );
}
