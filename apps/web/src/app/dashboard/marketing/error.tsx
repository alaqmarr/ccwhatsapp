"use client";

import React from "react";
import { RouteErrorRecovery } from "@/components/RouteErrorRecovery";

export default function MarketingError({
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
      title="Could not load Broadcast Queue & Short Links"
      fallbackMessage="Could not load broadcast queue data. It will retry automatically when online."
    />
  );
}
