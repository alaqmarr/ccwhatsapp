"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Search } from "lucide-react";
import type { NavItem } from "./navConfig";

/**
 * Instant 0ms keyboard-driven navigation palette (Cmd/Ctrl + K).
 * Zero open/close animation by design so high-frequency switching feels instantaneous.
 */
export function QuickJumpPalette({
  open,
  items,
  onClose,
}: {
  open: boolean;
  items: NavItem[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIdx(0);
      return;
    }
    inputRef.current?.focus();
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.label.toLowerCase().includes(q));
  }, [items, query]);

  if (!open) return null;

  const choose = (item: NavItem) => {
    onClose();
    router.push(item.href);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Quick navigation"
      className="fixed inset-0 z-[75] flex items-start justify-center pt-[12vh] px-3 sm:px-4"
    >
      <div className="fixed inset-0 bg-slate-900/35 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-md bg-white border border-[#d1d7db] rounded-2xl shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-neutral-200">
          <Search className="w-4 h-4 text-[#54656f] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
                return;
              }
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) =>
                  filtered.length ? (i - 1 + filtered.length) % filtered.length : 0
                );
                return;
              }
              if (e.key === "Enter" && filtered[activeIdx]) {
                e.preventDefault();
                choose(filtered[activeIdx]);
              }
            }}
            placeholder="Jump to page... (Esc to close)"
            className="w-full text-sm text-[#111b21] placeholder:text-[#667781] focus:outline-none bg-transparent"
          />
          <button
            type="button"
            onClick={onClose}
            className="hidden sm:inline-flex px-1.5 py-0.5 text-[11px] font-mono bg-neutral-100 hover:bg-neutral-200 border border-neutral-200 rounded text-[#54656f] cursor-pointer shrink-0"
          >
            Esc
          </button>
        </div>

        <div className="max-h-72 overflow-y-auto scroll-contain p-1.5 space-y-0.5">
          {filtered.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-[#667781]">
              No matching pages.
            </p>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const safeIdx = Math.min(activeIdx, Math.max(0, filtered.length - 1));
              const selected = idx === safeIdx;
              return (
                <button
                  key={item.href}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => choose(item)}
                  className={`cc-press w-full px-3 py-2 rounded-[10px] flex items-center justify-between gap-3 text-left text-[13px] cursor-pointer ${
                    selected
                      ? "bg-[#e8f5f0] text-[#008069] font-semibold"
                      : "text-[#111b21] hover:bg-neutral-50"
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    {item.badge && (
                      <span className="cc-pill cc-pill-sm bg-amber-100 text-amber-900 text-[11px] font-semibold">
                        <span>{item.badge}</span>
                      </span>
                    )}
                    <ArrowRight className="w-3.5 h-3.5 opacity-60" />
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
