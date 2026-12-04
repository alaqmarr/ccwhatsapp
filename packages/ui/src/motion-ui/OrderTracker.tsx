"use client";

import React, { useState } from "react";

export interface OrderTrackerStage {
  key: string;
  label: string;
  description?: string;
}

export interface OrderTrackerProps {
  stages: ReadonlyArray<OrderTrackerStage>;
  activeIndex: number;
  compact?: boolean;
  className?: string;
}

export function OrderTracker({
  stages,
  activeIndex,
  compact = false,
  className = "",
}: OrderTrackerProps) {
  const safeCount = stages.length;
  const clampedActive =
    safeCount > 0 ? Math.max(0, Math.min(safeCount - 1, activeIndex)) : 0;
  const [inspectedIdx, setInspectedIdx] = useState<number | null>(null);

  if (safeCount === 0) return null;

  const shownIdx =
    inspectedIdx !== null && inspectedIdx >= 0 && inspectedIdx < safeCount
      ? inspectedIdx
      : clampedActive;
  const shownStage = stages[shownIdx];

  return (
    <div className={`space-y-3.5 ${className}`}>
      {/* Desktop connected horizontal stepper */}
      <div className="hidden md:block">
        <div
          className="relative grid gap-0"
          style={{ gridTemplateColumns: `repeat(${safeCount}, minmax(0, 1fr))` }}
        >
          {stages.map((st, idx) => {
            const isCompleted = idx < clampedActive;
            const isCurrent = idx === clampedActive;
            const isSelected = inspectedIdx === idx;
            const hasNext = idx < safeCount - 1;
            const isSegmentDone = idx < clampedActive;
            return (
              <div
                key={st.key}
                className="relative flex flex-col items-center"
              >
                {hasNext && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute z-0"
                    style={{
                      top: "18px",
                      left: "calc(50% + 18px)",
                      width: "calc(100% - 36px)",
                      borderTop: isSegmentDone
                        ? "2.5px solid #008069"
                        : "2.5px dotted #94a3b8",
                      opacity: isSegmentDone ? 1 : 0.75,
                      transform: "translateY(-50%)",
                    }}
                  />
                )}
                <button
                  type="button"
                  onClick={() =>
                    setInspectedIdx((prev) => (prev === idx ? null : idx))
                  }
                  className={`relative z-10 w-full cc-no-press flex flex-col items-center text-center group cursor-pointer focus-visible:rounded-lg px-1 pt-1 pb-0.5 ${
                    isSelected ? "rounded-lg bg-[#e8f5f0]/55" : ""
                  }`}
                >
                  <span
                    className={`relative z-10 w-7 h-7 rounded-full text-[11px] font-bold inline-flex items-center justify-center transition-colors ${
                      isCurrent
                        ? "cc-tracker-node-active bg-[#008069] text-white ring-4 ring-[#e8f5f0]"
                        : isCompleted
                        ? "bg-[#008069] text-white"
                        : "bg-white border-2 border-slate-200 text-slate-400 group-hover:border-slate-300"
                    }`}
                  >
                    {isCompleted ? (
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2.3}
                        className="w-3.5 h-3.5"
                        aria-hidden="true"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="m3.5 8.5 3 3 6-6.5"
                        />
                      </svg>
                    ) : (
                      idx + 1
                    )}
                  </span>
                  <span
                    className={`mt-2 text-xs font-semibold leading-tight ${
                      isCurrent
                        ? "text-[#008069]"
                        : isCompleted
                        ? "text-[#111b21]"
                        : "text-slate-400"
                    }`}
                  >
                    {st.label}
                  </span>
                  {isCurrent && !compact && (
                    <span className="mt-1 px-2 py-0.5 rounded-full bg-[#e8f5f0] text-[#008069] text-[10px] font-semibold">
                      Current step
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Mobile vertical connected timeline */}
      <div className="md:hidden space-y-2">
        {stages.map((st, idx) => {
          const isCompleted = idx < clampedActive;
          const isCurrent = idx === clampedActive;
          const hasNext = idx < safeCount - 1;
          return (
            <div key={st.key} className="flex items-start gap-3">
              <div className="flex flex-col items-center shrink-0">
                <span
                  className={`w-6 h-6 rounded-full text-[10.5px] font-bold inline-flex items-center justify-center ${
                    isCurrent
                      ? "cc-tracker-node-active bg-[#008069] text-white ring-3 ring-[#e8f5f0]"
                      : isCompleted
                      ? "bg-[#008069] text-white"
                      : "bg-white border-2 border-slate-200 text-slate-400"
                  }`}
                >
                  {isCompleted ? (
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.3}
                      className="w-3 h-3"
                      aria-hidden="true"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="m3.5 8.5 3 3 6-6.5"
                      />
                    </svg>
                  ) : (
                    idx + 1
                  )}
                </span>
                {hasNext && (
                  <span
                    aria-hidden="true"
                    className="h-5 mt-1"
                    style={{
                      borderLeft: isCompleted
                        ? "2.5px solid #008069"
                        : "2.5px dotted #94a3b8",
                      opacity: isCompleted ? 1 : 0.75,
                    }}
                  />
                )}
              </div>
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`text-xs font-semibold ${
                      isCurrent
                        ? "text-[#008069]"
                        : isCompleted
                        ? "text-[#111b21]"
                        : "text-slate-400"
                    }`}
                  >
                    {st.label}
                  </span>
                  {isCurrent && (
                    <span className="px-2 py-0.5 rounded-full bg-[#e8f5f0] text-[#008069] text-[10px] font-semibold">
                      Current step
                    </span>
                  )}
                </div>
                {!compact && isCurrent && st.description && (
                  <p className="text-[11.5px] text-[#54656f] mt-0.5 leading-snug">
                    {st.description}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Contextual stage note strip for full view */}
      {!compact && shownStage?.description && (
        <div
          key={`${shownIdx}_${shownStage.key}`}
          className="hidden md:flex cc-thinking-step-in items-center justify-between gap-3 rounded-xl bg-[#f7f8fa] border border-slate-200/80 px-3.5 py-2.5 text-xs"
        >
          <div className="min-w-0">
            <span className="font-semibold text-[#111b21]">
              Step {shownIdx + 1} of {safeCount} • {shownStage.label}:
            </span>{" "}
            <span className="text-[#54656f]">{shownStage.description}</span>
          </div>
          {inspectedIdx !== null && inspectedIdx !== clampedActive && (
            <button
              type="button"
              onClick={() => setInspectedIdx(null)}
              className="text-[11px] font-semibold text-[#008069] hover:underline shrink-0 cursor-pointer"
            >
              Back to current
            </button>
          )}
        </div>
      )}
    </div>
  );
}
