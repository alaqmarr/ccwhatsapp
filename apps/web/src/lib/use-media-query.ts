"use client";

import { useSyncExternalStore } from "react";

/**
 * Tracks a CSS media query safely without SSR hydration mismatch or route-transition flicker.
 */
export function useMediaQuery(query: string, defaultValue = false): boolean {
  return useSyncExternalStore(
    (onStoreChange) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return () => {};
      }
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onStoreChange);
      return () => {
        mql.removeEventListener("change", onStoreChange);
      };
    },
    () => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return defaultValue;
      }
      return window.matchMedia(query).matches;
    },
    () => defaultValue
  );
}

export function useIsDesktopMd(): boolean {
  return useMediaQuery("(min-width: 768px)", false);
}

export function useIsDesktopLg(): boolean {
  return useMediaQuery("(min-width: 1024px)", false);
}

export function useIsDesktopXl(): boolean {
  return useMediaQuery("(min-width: 1280px)", false);
}
