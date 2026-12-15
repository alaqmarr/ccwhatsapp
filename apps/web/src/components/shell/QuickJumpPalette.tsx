"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  CheckSquare,
  ClipboardList,
  Contact2,
  Loader2,
  Mail,
  MessageSquare,
  Search,
} from "lucide-react";
import type { NavItem } from "./navConfig";

interface GlobalSearchHit {
  id: string;
  kind: "chat" | "contact" | "order" | "enquiry" | "task";
  title: string;
  subtitle: string;
  href: string;
  badge?: string;
}

interface SearchGroups {
  chats: GlobalSearchHit[];
  contacts: GlobalSearchHit[];
  orders: GlobalSearchHit[];
  enquiries: GlobalSearchHit[];
  tasks: GlobalSearchHit[];
}

interface FlattenedRow {
  key: string;
  group: string;
  title: string;
  subtitle?: string;
  href: string;
  badge?: string;
  icon: React.ComponentType<{ className?: string }>;
}

const KIND_META: Record<
  GlobalSearchHit["kind"],
  { group: string; icon: React.ComponentType<{ className?: string }> }
> = {
  chat: { group: "Customer Chats", icon: MessageSquare },
  contact: { group: "Contacts", icon: Contact2 },
  order: { group: "Orders & Tracking", icon: ClipboardList },
  enquiry: { group: "Website Enquiries", icon: Mail },
  task: { group: "Tasks", icon: CheckSquare },
};

/**
 * Keyboard-driven universal Ctrl+K command palette across pages, chats, contacts, orders, enquiries, and tasks.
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
  const [searching, setSearching] = useState(false);
  const [remoteGroups, setRemoteGroups] = useState<SearchGroups | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIdx(0);
      setRemoteGroups(null);
      setSearching(false);
      return;
    }
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const clean = query.trim();
    if (clean.length < 2) {
      setRemoteGroups(null);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(clean)}`, {
        signal: controller.signal,
        cache: "no-store",
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.ok && d.results) {
            setRemoteGroups(d.results as SearchGroups);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) {
            setSearching(false);
          }
        });
    }, 180);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const rows = useMemo<FlattenedRow[]>(() => {
    const q = query.trim().toLowerCase();
    const matchedPages: FlattenedRow[] = (
      q ? items.filter((item) => item.label.toLowerCase().includes(q)) : items
    ).map((item) => ({
      key: `page:${item.href}`,
      group: "Pages",
      title: item.label,
      href: item.href,
      badge: item.badge,
      icon: item.icon,
    }));

    if (!remoteGroups || q.length < 2) {
      return matchedPages;
    }

    const hitList = [
      ...remoteGroups.chats,
      ...remoteGroups.contacts,
      ...remoteGroups.orders,
      ...remoteGroups.enquiries,
      ...remoteGroups.tasks,
    ];

    const remoteRows: FlattenedRow[] = hitList.map((hit) => {
      const meta = KIND_META[hit.kind];
      return {
        key: `${hit.kind}:${hit.id}`,
        group: meta.group,
        title: hit.title,
        subtitle: hit.subtitle,
        href: hit.href,
        badge: hit.badge,
        icon: meta.icon,
      };
    });

    return [...matchedPages, ...remoteRows];
  }, [items, query, remoteGroups]);

  const safeIdx = Math.min(activeIdx, Math.max(0, rows.length - 1));
  const activeOptionId =
    rows.length > 0 ? `cc-qj-opt-${safeIdx}` : undefined;

  useEffect(() => {
    if (!open || rows.length === 0) return;
    optionRefs.current[safeIdx]?.scrollIntoView({ block: "nearest" });
  }, [open, safeIdx, rows.length]);

  if (!open) return null;

  const choose = (row: FlattenedRow) => {
    onClose();
    router.push(row.href);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Quick search and navigation"
      className="fixed inset-0 z-[75] flex items-start justify-center pt-[10vh] px-3 sm:px-4"
    >
      <div
        className="fixed inset-0 bg-neutral-900/35 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div className="relative z-10 w-full max-w-lg bg-white border border-[#d1d7db] rounded-2xl shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-neutral-200">
          {searching ? (
            <Loader2 className="w-4 h-4 text-[#008069] shrink-0 animate-spin" />
          ) : (
            <Search className="w-4 h-4 text-[#54656f] shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls="cc-quick-jump-listbox"
            aria-activedescendant={activeOptionId}
            aria-label="Quick search and navigation"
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
                setActiveIdx((i) => (rows.length ? (i + 1) % rows.length : 0));
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) =>
                  rows.length ? (i - 1 + rows.length) % rows.length : 0
                );
                return;
              }
              const targetRow =
                rows[Math.min(activeIdx, Math.max(0, rows.length - 1))];
              if (e.key === "Enter" && targetRow) {
                e.preventDefault();
                choose(targetRow);
              }
            }}
            placeholder="Search pages, chats, contacts, orders, tasks... (Esc)"
            className="w-full text-sm text-[#111b21] placeholder:text-[#667781] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069] rounded-md px-1 bg-transparent"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick jump"
            className="hidden sm:inline-flex px-1.5 py-0.5 text-[11px] font-mono bg-neutral-100 hover:bg-neutral-200 border border-neutral-200 rounded text-[#54656f] cursor-pointer shrink-0"
          >
            Esc
          </button>
        </div>

        <div
          id="cc-quick-jump-listbox"
          role="listbox"
          aria-label="Quick jump results"
          className="max-h-[60dvh] sm:max-h-80 overflow-y-auto scroll-contain p-1.5 space-y-0.5"
        >
          {rows.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-[#667781]">
              {searching ? "Searching workspace..." : "No matching pages or records."}
            </p>
          ) : (
            rows.map((row, idx) => {
              const Icon = row.icon;
              const selected = idx === safeIdx;
              const showGroupHeader = idx === 0 || rows[idx - 1].group !== row.group;
              return (
                <React.Fragment key={row.key}>
                  {showGroupHeader && (
                    <div className="px-2.5 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-[#667781]">
                      {row.group}
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      optionRefs.current[idx] = el;
                    }}
                    id={`cc-qj-opt-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => choose(row)}
                    className={`cc-press w-full px-3 min-h-11 sm:min-h-0 py-2.5 sm:py-2 rounded-[10px] flex items-center justify-between gap-3 text-left text-[13px] cursor-pointer ${
                      selected
                        ? "bg-[#e8f5f0] text-[#008069] font-semibold"
                        : "text-[#111b21] hover:bg-neutral-50"
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="min-w-0">
                        <span className="block truncate">{row.title}</span>
                        {row.subtitle && (
                          <span className="block text-[11px] font-normal text-[#667781] truncate">
                            {row.subtitle}
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="flex items-center gap-2 shrink-0">
                      {row.badge && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[11px] font-semibold">
                          <span>{row.badge}</span>
                        </span>
                      )}
                      <ArrowRight className="w-3.5 h-3.5 opacity-60" />
                    </span>
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
