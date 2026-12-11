import React from "react";
import type { UserRole } from "@cc/rbac";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadOrdersDashboardPayload } from "@/lib/loaders/orders";
import { OrdersClient } from "./OrdersClient";

export async function OrdersDataBoundary({ userRole }: { userRole: UserRole }) {
  const initialData = await fetchGoApiOnServer("/api/orders?limit=150", () =>
    loadOrdersDashboardPayload({
      userRole,
      limit: 150,
    })
  );
  return <OrdersClient initialData={initialData} />;
}
