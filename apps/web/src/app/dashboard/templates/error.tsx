"use client";

import React from "react";
import { RouteErrorRecovery } from "@/components/RouteErrorRecovery";

export default function TemplatesError({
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
      title="Could not load Message Templates Studio"
      fallbackMessage="Could not load WhatsApp templates right now. It will retry automatically when online."
    />
  );
}
