import React from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { getCurrentUser } from "@/lib/session";
import { OrdersDataBoundary } from "./OrdersDataBoundary";

export const dynamic = "force-dynamic";

export default async function OrdersDashboardPage() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    redirect("/login");
  }
  if (!hasPermission(user.role, "crm:view_customer_360", user.status)) {
    redirect("/dashboard/inbox");
  }

  return <OrdersDataBoundary userRole={user.role} />;
}
