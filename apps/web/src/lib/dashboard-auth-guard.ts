import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import type { AuthenticatedUser } from "@cc/auth";
import { getCurrentUser } from "@/lib/session";

type RequiredPermission = Parameters<typeof hasPermission>[1];

export async function requireActiveDashboardAccess(
  permission?: RequiredPermission,
  options?: {
    loginRedirect?: string;
    unauthorizedRedirect?: string;
  }
): Promise<AuthenticatedUser> {
  const user = await getCurrentUser();
  if (!user) {
    redirect(options?.loginRedirect || "/login");
  }
  if (user.status !== "ACTIVE") {
    redirect("/onboarding");
  }
  if (permission && !hasPermission(user.role, permission, user.status)) {
    const fallback =
      user.role === "CLIENT"
        ? "/dashboard/pricing"
        : options?.unauthorizedRedirect || "/dashboard/inbox";
    redirect(fallback);
  }
  return user;
}
