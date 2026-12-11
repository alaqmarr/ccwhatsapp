"use client";

import React, { useEffect, useState } from "react";

export interface ThinkingLineProps {
  steps: string[];
  intervalMs?: number;
  showTrack?: boolean;
  size?: "xs" | "sm";
  className?: string;
}

const DEFAULT_STEPS = ["Working on it..."];

export const ThinkingLine = React.memo(function ThinkingLine({
  steps,
  intervalMs = 2200,
  showTrack = false,
  size = "sm",
  className = "",
}: ThinkingLineProps) {
  const safeSteps = steps.length > 0 ? steps : DEFAULT_STEPS;
  const stepsKey = steps.join("|");
  const [stepIdx, setStepIdx] = useState(0);

  useEffect(() => {
    setStepIdx(0);
    if (safeSteps.length <= 1) return;
    const timer = window.setInterval(() => {
      setStepIdx((prev) => (prev + 1) % safeSteps.length);
    }, Math.max(900, intervalMs));
    return () => window.clearInterval(timer);
  }, [intervalMs, safeSteps.length, stepsKey]);

  const currentLabel = safeSteps[stepIdx % safeSteps.length];

  return (
    <div className={`min-w-0 flex-1 space-y-1.5 ${className}`}>
      <div
        key={`${stepIdx}_${currentLabel}`}
        className={`cc-thinking-step-in font-medium leading-snug truncate ${
          size === "xs" ? "text-[11.5px]" : "text-[12.5px]"
        }`}
      >
        <span className="cc-thinking-shimmer">{currentLabel}</span>
      </div>
      {showTrack && (
        <div className="cc-progress-indeterminate rounded-full" aria-hidden="true" />
      )}
    </div>
  );
});
