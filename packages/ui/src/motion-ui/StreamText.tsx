"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";

export interface StreamTextProps {
  text: string;
  animate?: boolean;
  wordDelayMs?: number;
  wordsPerStep?: number;
  showCursor?: boolean;
  className?: string;
  onComplete?: () => void;
}

export const StreamText = React.memo(function StreamText({
  text,
  animate = true,
  wordDelayMs = 26,
  wordsPerStep = 2,
  showCursor = true,
  className = "",
  onComplete,
}: StreamTextProps) {
  const { tokens, endOffsets } = useMemo(() => {
    if (!text) return { tokens: [] as string[], endOffsets: [] as number[] };
    const matched = text.match(/\S+\s*/g) || [text];
    const offsets: number[] = new Array(matched.length);
    let cursor = 0;
    for (let i = 0; i < matched.length; i++) {
      cursor += matched[i].length;
      offsets[i] = cursor;
    }
    return { tokens: matched, endOffsets: offsets };
  }, [text]);

  const [reducedMotion, setReducedMotion] = useState(false);
  const [visibleCount, setVisibleCount] = useState<number>(() =>
    animate ? Math.min(tokens.length, wordsPerStep) : tokens.length
  );
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const handler = (ev: MediaQueryListEvent) => setReducedMotion(ev.matches);
    mq.addEventListener?.("change", handler);
    return () => mq.removeEventListener?.("change", handler);
  }, []);

  useEffect(() => {
    completedRef.current = false;
    if (!animate || reducedMotion || tokens.length === 0) {
      setVisibleCount(tokens.length);
      if (!completedRef.current && tokens.length > 0) {
        completedRef.current = true;
        onCompleteRef.current?.();
      }
      return;
    }

    setVisibleCount(Math.min(tokens.length, wordsPerStep));
    const step = Math.max(1, wordsPerStep);
    const timer = window.setInterval(() => {
      setVisibleCount((prev) => {
        const next = Math.min(tokens.length, prev + step);
        if (next >= tokens.length) {
          window.clearInterval(timer);
          if (!completedRef.current) {
            completedRef.current = true;
            queueMicrotask(() => onCompleteRef.current?.());
          }
        }
        return next;
      });
    }, Math.max(12, wordDelayMs));

    return () => window.clearInterval(timer);
  }, [animate, reducedMotion, tokens, wordDelayMs, wordsPerStep]);

  if (!text) return null;

  if (!animate || reducedMotion || visibleCount >= tokens.length) {
    return <span className={className}>{text}</span>;
  }

  const settledEnd = Math.max(0, visibleCount - Math.max(1, wordsPerStep));
  const settledText =
    settledEnd > 0 ? text.slice(0, endOffsets[settledEnd - 1]) : "";
  const fadingSlice = tokens.slice(settledEnd, visibleCount);

  return (
    <span className={className} aria-live="polite">
      {settledText}
      {fadingSlice.map((tok, i) => (
        <span key={`${settledEnd + i}`} className="cc-stream-token">
          {tok}
        </span>
      ))}
      {showCursor && <span className="cc-stream-cursor" aria-hidden="true" />}
    </span>
  );
});
