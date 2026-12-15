"use client";

import React from "react";
import { RouteErrorRecovery } from "@/components/RouteErrorRecovery";

export default function TasksError({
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
      title="Could not load your tasks"
      fallbackMessage="Something went wrong while loading follow-ups. It will retry automatically when online."
      fullHeight
    />
  );
}
