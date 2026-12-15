"use client";

import React from "react";
import { RouteErrorRecovery } from "@/components/RouteErrorRecovery";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <RouteErrorRecovery
      error={error}
      reset={reset}
      title="Could not load this workspace page"
      fallbackMessage="Something went wrong while loading data. It will retry automatically when online."
    />
  );
}
