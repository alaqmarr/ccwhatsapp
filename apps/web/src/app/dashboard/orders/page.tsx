import React from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { OrdersDataBoundary } from "./OrdersDataBoundary";

export const dynamic = "force-dynamic";

export default async function OrdersDashboardPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }
  if (user.status !== "ACTIVE") {
    redirect("/onboarding");
  }
  if (!hasPermission(user.role, "crm:view_customer_360", user.status)) {
    redirect(user.role === "CLIENT" ? "/dashboard/pricing" : "/dashboard/inbox");
  }

  return <OrdersDataBoundary userRole={user.role} />;
}
