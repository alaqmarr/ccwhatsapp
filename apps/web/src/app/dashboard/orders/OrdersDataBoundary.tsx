import React from "react";
import type { UserRole } from "@cc/rbac";
import { loadOrdersDashboardPayload } from "@/lib/loaders/orders";
import { OrdersClient } from "./OrdersClient";

export async function OrdersDataBoundary({ userRole }: { userRole: UserRole }) {
  const initialData = await loadOrdersDashboardPayload({
    userRole,
    limit: 300,
  });
  return <OrdersClient initialData={initialData} />;
}
