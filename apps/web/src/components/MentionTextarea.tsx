"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bot } from "lucide-react";

export interface MentionPerson {
  id: string;
  name: string;
  role?: string;
}

function formatMentionRole(role: string, isAcrio?: boolean): string {
  if (isAcrio) return role;
  const trimmed = role.trim();
  if (!trimmed) return "";
  if (trimmed.includes("_") || trimmed === trimmed.toUpperCase()) {
    return trimmed
      .split("_")
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join(" ");
  }
  return trimmed;
}

/**
 * Textarea that opens a small list when you type "@": pick a teammate to ping them,
 * or "ACRIO" to ask ACRIO a question that it answers in a private note.
 * Supports auto-grow height and clipboard paste interception (Ctrl+V images/files).
 */
export const MentionTextarea = React.memo(function MentionTextarea({
  value,
  onChange,
  people,
  rows = 2,
  placeholder,
  className,
  textareaRef,
  onKeyDown,
  onPaste,
  autoGrow = false,
  enabled = true,
  placement = "top",
  onPickMention,
}: {
  value: string;
  onChange: (next: string) => void;
  people: MentionPerson[];
  rows?: number;
  placeholder?: string;
  className?: string;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste?: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  autoGrow?: boolean;
  /** Turn mention suggestions on or off. */
  enabled?: boolean;
  /** Where the mention menu opens relative to the textarea. */
  placement?: "top" | "bottom";
  /** Called when someone picks a name from the list (used to switch a reply box into note mode). */
  onPickMention?: (nextText: string) => void;
}) {
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const lastValueLenRef = useRef<number>(value.length);
  const lastHeightRef = useRef<number>(0);
  const ref = textareaRef || innerRef;

  const updateCaret = useCallback((next: number) => {
    setCaret((prev) => (prev === next ? prev : next));
  }, []);

  useEffect(() => {
    if (!autoGrow) return;
    const el = ref.current;
    if (!el) return;
    const prevLen = lastValueLenRef.current;
    const curLen = value.length;
    lastValueLenRef.current = curLen;

    if (curLen === 0) {
      if (lastHeightRef.current !== 0) {
        el.style.height = "";
        lastHeightRef.current = 0;
      }
      return;
    }

    const rafId = window.requestAnimationFrame(() => {
      const target = ref.current;
      if (!target) return;
      const mayShrink = curLen < prevLen;
      // Avoid forcing synchronous layout reset on every forward single-line character.
      if (!mayShrink && lastHeightRef.current >= 132) {
        return;
      }
      if (mayShrink || lastHeightRef.current === 0) {
        target.style.height = "auto";
      }
      const nextHeight = Math.min(target.scrollHeight, 132);
      if (nextHeight !== lastHeightRef.current) {
        target.style.height = `${nextHeight}px`;
        lastHeightRef.current = nextHeight;
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [value, autoGrow, ref]);

  const trigger = useMemo(() => {
    if (!enabled) return null;
    const before = value.slice(0, caret);
    const m = before.match(/(^|[\s(])@([A-Za-z0-9._-]*(?: [A-Za-z0-9._-]*)?)$/);
    if (!m) return null;
    const start = before.length - m[2].length - 1; // index of "@"
    if (dismissedAt === start) return null;
    return { start, query: m[2] };
  }, [value, caret, enabled, dismissedAt]);

  const options = useMemo(() => {
    if (!trigger) return [];
    const q = trigger.query.trim().toLowerCase();
    const all: (MentionPerson & { isAcrio?: boolean })[] = [
      { id: "ACRIO", name: "ACRIO", role: "Ask a question", isAcrio: true },
      ...people,
    ];
    return all
      .filter((p) => {
        if (!q) return true;
        const name = p.name.toLowerCase();
        return name.startsWith(q) || name.split(/\s+/).some((w) => w.startsWith(q));
      })
      .slice(0, 6);
  }, [people, trigger]);

  const open = Boolean(trigger) && options.length > 0;

  useEffect(() => {
    if (!open) return;
    optionRefs.current[active]?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  function pick(person: MentionPerson) {
    if (!trigger) return;
    const before = value.slice(0, trigger.start);
    const after = value.slice(caret);
    const insert = `@${person.name} `;
    const next = `${before}${insert}${after}`;
    onChange(next);
    onPickMention?.(next);
    setActive(0);
    const pos = before.length + insert.length;
    requestAnimationFrame(() => {
      const el = ref.current;
      if (el) {
        el.focus();
        el.setSelectionRange(pos, pos);
        updateCaret(pos);
      }
    });
  }

  return (
    <div className="relative flex-1 min-w-0 flex">
      {open && (
        <div
          className={`absolute left-0 w-64 max-w-full rounded-xl bg-white border border-[#d1d7db] shadow-xl overflow-hidden z-40 cc-popover-in ${
            placement === "bottom" ? "top-full mt-2" : "bottom-full mb-2"
          }`}
        >
          <div className="px-3 py-1.5 text-[11px] font-semibold text-[#54656f] bg-neutral-50 border-b border-neutral-100">
            Mention a teammate or ACRIO
          </div>
          <div role="listbox" aria-label="Mention suggestions" className="max-h-56 overflow-y-auto">
            {options.map((p, i) => (
              <button
                key={p.id}
                ref={(el) => {
                  optionRefs.current[i] = el;
                }}
                id={`mention-opt-${p.id}`}
                type="button"
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(p);
                }}
                onMouseEnter={() => setActive(i)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-xs cursor-pointer transition-colors ${
                  i === active ? "bg-[#e8f5f0]" : "bg-white hover:bg-neutral-50"
                }`}
              >
                <span
                  className={`w-6 h-6 rounded-full shrink-0 flex items-center justify-center text-[11px] font-semibold ${
                    p.id === "ACRIO" ? "bg-[#e8f5f0] text-[#008069]" : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {p.id === "ACRIO" ? <Bot className="w-3.5 h-3.5" /> : p.name.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-[#111b21] truncate">{p.name}</span>
                  {p.role && (
                    <span className="block text-[11px] text-[#54656f] truncate">
                      {formatMentionRole(p.role, p.isAcrio)}
                    </span>
                  )}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
      <textarea
        ref={ref as React.RefObject<HTMLTextAreaElement>}
        rows={rows}
        value={value}
        placeholder={placeholder}
        enterKeyHint="send"
        aria-activedescendant={
          open && options[active] ? `mention-opt-${options[active].id}` : undefined
        }
        className={`block w-full ${className || ""}`}
        onPaste={onPaste}
        onFocus={(e) => {
          updateCaret(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
          setDismissedAt(null);
        }}
        onSelect={(e) => updateCaret(e.currentTarget.selectionStart ?? 0)}
        onChange={(e) => {
          onChange(e.target.value);
          updateCaret(e.currentTarget.selectionStart ?? e.target.value.length);
          setDismissedAt(null);
        }}
        onClick={(e) => updateCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
        onKeyUp={(e) => {
          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
            updateCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0);
          }
        }}
        onKeyDown={(e) => {
          if (open) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => (a + 1) % options.length);
              return;
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => (a - 1 + options.length) % options.length);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              pick(options[Math.min(active, options.length - 1)]);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (trigger) setDismissedAt(trigger.start);
              return;
            }
          }
          onKeyDown?.(e);
        }}
      />
    </div>
  );
});
