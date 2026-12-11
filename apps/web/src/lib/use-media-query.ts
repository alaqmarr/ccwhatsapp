"use client";

import { useEffect, useState } from "react";

/**
 * Tracks a CSS media query safely without SSR hydration mismatch.
 * Returns `defaultValue` on SSR and initial hydration pass, then syncs in useEffect.
 */
export function useMediaQuery(query: string, defaultValue = true): boolean {
  const [matches, setMatches] = useState<boolean>(defaultValue);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia(query);
    setMatches(mql.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setMatches(event.matches);
    };
    mql.addEventListener("change", onChange);
    return () => {
      mql.removeEventListener("change", onChange);
    };
  }, [query]);

  return matches;
}

export function useIsDesktopMd(): boolean {
  return useMediaQuery("(min-width: 768px)", true);
}

export function useIsDesktopLg(): boolean {
  return useMediaQuery("(min-width: 1024px)", true);
}

export function useIsDesktopXl(): boolean {
  return useMediaQuery("(min-width: 1280px)", true);
}
