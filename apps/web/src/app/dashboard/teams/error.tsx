"use client";

import React from "react";
import { RouteErrorRecovery } from "@/components/RouteErrorRecovery";

export default function TeamsError({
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
      title="Could not load Teams & Escalation"
      fallbackMessage="Could not load team routing settings. It will retry automatically when online."
    />
  );
}
