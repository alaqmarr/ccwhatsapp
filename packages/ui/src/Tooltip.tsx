"use client";

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

export type TooltipSide = "top" | "bottom" | "left" | "right";

export interface TooltipProps {
  content: string;
  side?: TooltipSide;
  shortcut?: string;
  children: React.ReactNode;
  className?: string;
}

interface ActiveTooltipState {
  id: number;
  text: string;
  shortcut?: string;
  preferredSide: TooltipSide;
  anchor: HTMLElement;
}

interface ComputedPosition {
  top: number;
  left: number;
  resolvedSide: TooltipSide;
  arrowOffset: number;
  ready: boolean;
}

const TOOLTIP_ID = "cc-global-tooltip";
const HOVER_DELAY_MS = 220;
const WARM_HANDOFF_MS = 350;
const GAP_PX = 9;
const VIEWPORT_PAD_PX = 10;

function promoteNativeTitle(el: Element | null): HTMLElement | null {
  if (!(el instanceof HTMLElement)) return null;
  const tag = el.tagName.toLowerCase();
  if (tag === "iframe" || tag === "option" || tag === "html" || tag === "body") {
    return null;
  }
  const rawTitle = el.getAttribute("title");
  if (rawTitle !== null) {
    const trimmed = rawTitle.trim();
    if (trimmed) {
      el.setAttribute("data-tooltip", trimmed);
      el.setAttribute("data-tooltip-from-title", "1");
    }
    if (
      trimmed &&
      (!el.hasAttribute("aria-label") || el.getAttribute("data-tooltip-from-title") === "1") &&
      !el.hasAttribute("aria-labelledby") &&
      !String(el.textContent || "").trim()
    ) {
      el.setAttribute("aria-label", trimmed);
    }
    el.removeAttribute("title");
  }
  const text = String(el.getAttribute("data-tooltip") || "").trim();
  return text ? el : null;
}

function resolveTooltipTarget(raw: EventTarget | null): HTMLElement | null {
  if (!(raw instanceof Element)) return null;
  const matched = raw.closest?.("[data-tooltip], [title]");
  if (!matched) return null;
  return promoteNativeTitle(matched);
}

/**
 * Application-wide custom hover & focus-visible tooltip manager.
 * Mounted once in RootLayout so every `[title]` and `[data-tooltip]` element
 * renders the unified custom crisp tooltip instead of OS/browser native black boxes.
 */
export function GlobalTooltipProvider() {
  const [mounted, setMounted] = useState(false);
  const [active, setActive] = useState<ActiveTooltipState | null>(null);
  const [coords, setCoords] = useState<ComputedPosition>({
    top: -9999,
    left: -9999,
    resolvedSide: "top",
    arrowOffset: 0,
    ready: false,
  });

  const tipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);
  const activeAnchorRef = useRef<HTMLElement | null>(null);
  const pendingAnchorRef = useRef<HTMLElement | null>(null);
  const lastClosedAtRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hideNow = useCallback(() => {
    const hasActiveOrPending =
      activeAnchorRef.current !== null ||
      pendingAnchorRef.current !== null ||
      timerRef.current !== null;
    if (!hasActiveOrPending) {
      return;
    }
    clearTimer();
    pendingAnchorRef.current = null;
    if (activeAnchorRef.current) {
      if (activeAnchorRef.current.getAttribute("aria-describedby") === TOOLTIP_ID) {
        activeAnchorRef.current.removeAttribute("aria-describedby");
      }
      activeAnchorRef.current = null;
      lastClosedAtRef.current = Date.now();
    }
    setActive(null);
    setCoords((prev) => (prev.ready ? { ...prev, ready: false } : prev));
  }, [clearTimer]);

  const showForAnchor = useCallback(
    (anchor: HTMLElement, immediate = false) => {
      const text = String(anchor.getAttribute("data-tooltip") || "").trim();
      if (!text) return;
      const shortcut = String(anchor.getAttribute("data-tooltip-shortcut") || "").trim() || undefined;
      const rawSide = String(anchor.getAttribute("data-tooltip-side") || "top").toLowerCase();
      const preferredSide: TooltipSide =
        rawSide === "bottom" || rawSide === "left" || rawSide === "right"
          ? rawSide
          : "top";

      if (activeAnchorRef.current === anchor) {
        setActive((prev) =>
          prev ? { ...prev, text, shortcut, preferredSide } : prev
        );
        return;
      }

      clearTimer();
      pendingAnchorRef.current = anchor;

      const commit = () => {
        if (!anchor.isConnected) return;
        promoteNativeTitle(anchor);
        const freshText = String(anchor.getAttribute("data-tooltip") || "").trim();
        if (!freshText) return;
        if (activeAnchorRef.current && activeAnchorRef.current !== anchor) {
          if (activeAnchorRef.current.getAttribute("aria-describedby") === TOOLTIP_ID) {
            activeAnchorRef.current.removeAttribute("aria-describedby");
          }
        }
        activeAnchorRef.current = anchor;
        anchor.setAttribute("aria-describedby", TOOLTIP_ID);
        seqRef.current += 1;
        setCoords({
          top: -9999,
          left: -9999,
          resolvedSide: preferredSide,
          arrowOffset: 0,
          ready: false,
        });
        setActive({
          id: seqRef.current,
          text: freshText,
          shortcut,
          preferredSide,
          anchor,
        });
      };

      const isWarm =
        Boolean(activeAnchorRef.current) ||
        Date.now() - lastClosedAtRef.current <= WARM_HANDOFF_MS;
      if (immediate || isWarm) {
        commit();
      } else {
        timerRef.current = setTimeout(commit, HOVER_DELAY_MS);
      }
    },
    [clearTimer]
  );

  useEffect(() => {
    setMounted(true);

    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const anchor = resolveTooltipTarget(e.target);
      if (!anchor) {
        if (pendingAnchorRef.current || activeAnchorRef.current) {
          const rawEl = e.target instanceof Element ? e.target : null;
          if (
            rawEl &&
            activeAnchorRef.current &&
            activeAnchorRef.current.contains(rawEl)
          ) {
            return;
          }
          hideNow();
        }
        return;
      }
      if (anchor === activeAnchorRef.current || anchor === pendingAnchorRef.current) {
        return;
      }
      showForAnchor(anchor);
    };

    const onPointerOut = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const tracked = activeAnchorRef.current || pendingAnchorRef.current;
      if (!tracked) return;
      const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
      if (related && tracked.contains(related)) return;
      hideNow();
    };

    const onFocusIn = (e: FocusEvent) => {
      const anchor = resolveTooltipTarget(e.target);
      if (!anchor) return;
      try {
        if (!anchor.matches(":focus-visible")) return;
      } catch {
        return;
      }
      showForAnchor(anchor, true);
    };

    const onFocusOut = () => {
      if (activeAnchorRef.current || pendingAnchorRef.current) {
        hideNow();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        hideNow();
      }
    };

    const onDismiss = () => hideNow();

    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerout", onPointerOut, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("pointerdown", onDismiss, true);
    document.addEventListener("scroll", onDismiss, { capture: true, passive: true });
    window.addEventListener("wheel", onDismiss, { passive: true });
    window.addEventListener("resize", onDismiss);
    window.addEventListener("blur", onDismiss);
    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      clearTimer();
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("pointerdown", onDismiss, true);
      document.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("wheel", onDismiss);
      window.removeEventListener("resize", onDismiss);
      window.removeEventListener("blur", onDismiss);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [clearTimer, hideNow, showForAnchor]);

  useLayoutEffect(() => {
    if (!active || !tipRef.current) return;
    if (!active.anchor.isConnected) {
      hideNow();
      return;
    }

    const rect = active.anchor.getBoundingClientRect();
    const tipRect = tipRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const tipW = tipRect.width || 120;
    const tipH = tipRect.height || 28;

    let side = active.preferredSide;
    if (side === "top" && rect.top - tipH - GAP_PX < VIEWPORT_PAD_PX) {
      side = "bottom";
    } else if (side === "bottom" && rect.bottom + tipH + GAP_PX > vh - VIEWPORT_PAD_PX) {
      side = "top";
    } else if (side === "left" && rect.left - tipW - GAP_PX < VIEWPORT_PAD_PX) {
      side = rect.right + tipW + GAP_PX <= vw - VIEWPORT_PAD_PX ? "right" : "top";
    } else if (side === "right" && rect.right + tipW + GAP_PX > vw - VIEWPORT_PAD_PX) {
      side = rect.left - tipW - GAP_PX >= VIEWPORT_PAD_PX ? "left" : "top";
    }

    let top = 0;
    let left = 0;
    let arrowOffset = tipW / 2;

    if (side === "top" || side === "bottom") {
      top =
        side === "top"
          ? Math.max(VIEWPORT_PAD_PX, rect.top - tipH - GAP_PX)
          : Math.min(vh - tipH - VIEWPORT_PAD_PX, rect.bottom + GAP_PX);
      const centerX = rect.left + rect.width / 2;
      left = Math.max(
        VIEWPORT_PAD_PX,
        Math.min(vw - tipW - VIEWPORT_PAD_PX, centerX - tipW / 2)
      );
      arrowOffset = Math.max(10, Math.min(tipW - 10, centerX - left));
    } else {
      left =
        side === "left"
          ? Math.max(VIEWPORT_PAD_PX, rect.left - tipW - GAP_PX)
          : Math.min(vw - tipW - VIEWPORT_PAD_PX, rect.right + GAP_PX);
      const centerY = rect.top + rect.height / 2;
      top = Math.max(
        VIEWPORT_PAD_PX,
        Math.min(vh - tipH - VIEWPORT_PAD_PX, centerY - tipH / 2)
      );
      arrowOffset = Math.max(9, Math.min(tipH - 9, centerY - top));
    }

    setCoords({
      top: Math.round(top),
      left: Math.round(left),
      resolvedSide: side,
      arrowOffset: Math.round(arrowOffset),
      ready: true,
    });
  }, [active, hideNow]);

  if (!mounted || !active) return null;

  const arrowStyle: React.CSSProperties =
    coords.resolvedSide === "top"
      ? { left: coords.arrowOffset - 3.5, bottom: -3.5 }
      : coords.resolvedSide === "bottom"
      ? { left: coords.arrowOffset - 3.5, top: -3.5 }
      : coords.resolvedSide === "left"
      ? { top: coords.arrowOffset - 3.5, right: -3.5 }
      : { top: coords.arrowOffset - 3.5, left: -3.5 };

  return createPortal(
    <div
      style={{
        top: 0,
        left: 0,
        transform: `translate3d(${coords.left}px, ${coords.top}px, 0)`,
      }}
      className="fixed z-[9999] pointer-events-none select-none"
    >
      <div
        ref={tipRef}
        id={TOOLTIP_ID}
        role="tooltip"
        data-side={coords.resolvedSide}
        data-ready={coords.ready ? "true" : "false"}
        className="cc-tooltip relative max-w-[270px] rounded-lg bg-[#111827] text-white px-2.5 py-1.5 text-[11.5px] font-medium leading-[1.35] tracking-[-0.005em] shadow-[0_10px_24px_-6px_rgba(17,24,39,0.42),0_2px_6px_-1px_rgba(17,24,39,0.22)] ring-1 ring-white/10"
      >
        <div className="flex items-center gap-1.5">
          <span className="break-words">{active.text}</span>
          {active.shortcut && (
            <kbd className="rounded bg-white/14 border border-white/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-neutral-100 leading-none shrink-0">
              {active.shortcut}
            </kbd>
          )}
        </div>
        <span aria-hidden="true" style={arrowStyle} className="cc-tooltip-arrow" />
      </div>
    </div>,
    document.body
  );
}

/**
 * Declarative custom tooltip wrapper for components & icons.
 */
export function Tooltip({
  content,
  side = "top",
  shortcut,
  children,
  className = "",
}: TooltipProps) {
  if (!content) return <>{children}</>;

  if (React.isValidElement(children)) {
    const existingProps = (children.props || {}) as Record<string, unknown>;
    return React.cloneElement(
      children as React.ReactElement<Record<string, unknown>>,
      {
        ...existingProps,
        "data-tooltip": content,
        "data-tooltip-side": side,
        ...(shortcut ? { "data-tooltip-shortcut": shortcut } : {}),
      }
    );
  }

  return (
    <span
      data-tooltip={content}
      data-tooltip-side={side}
      data-tooltip-shortcut={shortcut}
      className={className || "inline-flex items-center"}
    >
      {children}
    </span>
  );
}
