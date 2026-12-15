"use client";

import React from "react";
import { ThinkingOrb, type OrbSize, type OrbState, type OrbTheme } from "thinking-orbs";

export type AiOrbState = OrbState;
export type AiOrbSize = OrbSize;
export type AiOrbTheme = OrbTheme;

/**
 * Shared ThinkingOrb wrapper for all ACRIO, translation, formatting, and AI
 * training workflows. Defaults to theme="light" so dark-ink dots stay crisp on
 * our light-mode cards even if a teammate uses OS Dark Mode. Pass theme="dark"
 * when placing inside a solid dark or brand-teal button.
 */
export const AiThinkingOrb = React.memo(function AiThinkingOrb({
  state = "working",
  size = 20,
  theme = "light",
  speed = 1,
  paused = false,
  label,
  className = "",
}: {
  state?: OrbState;
  size?: OrbSize;
  theme?: OrbTheme;
  speed?: number;
  paused?: boolean;
  label?: string;
  className?: string;
}) {
  if (paused) {
    const dotSize = Math.max(3, Math.round(size / 5));
    const dotColor = theme === "dark" ? "#ffffff" : "#111b21";
    return (
      <span
        role={label ? "img" : undefined}
        aria-label={label}
        className={`inline-flex items-center justify-center shrink-0 align-middle ${className}`}
        style={{ width: size, height: size, gap: Math.max(2, Math.round(dotSize / 2)) }}
      >
        <span
          className="rounded-full opacity-80"
          style={{ width: dotSize, height: dotSize, backgroundColor: dotColor }}
        />
        <span
          className="rounded-full opacity-60"
          style={{ width: dotSize, height: dotSize, backgroundColor: dotColor }}
        />
        <span
          className="rounded-full opacity-40"
          style={{ width: dotSize, height: dotSize, backgroundColor: dotColor }}
        />
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center justify-center shrink-0 align-middle ${className}`}
    >
      <ThinkingOrb
        state={state}
        size={size}
        theme={theme}
        speed={speed}
        paused={false}
        aria-label={label}
      />
    </span>
  );
});

/** Inline status row with an active dotted orb and accessible status text. */
export const AiStatusRow = React.memo(function AiStatusRow({
  state = "working",
  label,
  theme = "light",
  className = "",
}: {
  state?: OrbState;
  label: string;
  theme?: OrbTheme;
  className?: string;
}) {
  return (
    <span
      role="status"
      aria-live="polite"
      className={`inline-flex items-center gap-2 ${className}`}
    >
      <AiThinkingOrb state={state} size={20} theme={theme} label={label} />
      <span>{label}</span>
    </span>
  );
});
