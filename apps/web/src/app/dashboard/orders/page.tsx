import React, { Suspense } from "react";
import { redirect } from "next/navigation";
import { hasPermission } from "@cc/rbac";
import { TableRowsSkeleton } from "@cc/ui";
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

  return (
    <Suspense
      fallback={
        <div className="w-full px-4 sm:px-6 py-5">
          <TableRowsSkeleton rows={8} />
        </div>
      }
    >
      <OrdersDataBoundary userRole={user.role} />
    </Suspense>
  );
}
