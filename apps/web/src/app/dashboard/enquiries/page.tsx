import React from "react";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { EnquiriesDataBoundary } from "./EnquiriesDataBoundary";

export const dynamic = "force-dynamic";

export default async function UnifiedWebsiteEnquiriesPage() {
  const user = await getCurrentUser();
  if (!user || user.status !== "ACTIVE") {
    redirect("/login");
  }
  if (user.role === "CLIENT") {
    redirect("/dashboard/pricing");
  }

  return <EnquiriesDataBoundary />;
}
