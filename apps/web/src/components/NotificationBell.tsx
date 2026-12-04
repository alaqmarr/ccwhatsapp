"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Archive,
  ArchiveRestore,
  AtSign,
  Bell,
  Bot,
  CheckCheck,
  CheckSquare,
  Clock,
  PhoneCall,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  dispatchChromeNotification,
  formatInboundMessageNotification,
  formatTabTitleWithUnread,
  getBrowserNotificationPreferences,
  playNotificationChime,
  registerNotificationServiceWorker,
  requestChromeNotificationPermission,
  setChromeNotificationSoundEnabled,
  setChromeNotificationsEnabled,
  shouldShowChromeNotification,
  type BrowserNotifPreferences,
} from "@/lib/browser-notifications";
import { useInboxStore } from "@/lib/inbox-store";
import {
  parseRealtimeEventPayload,
  subscribeRealtimeEvent,
} from "@/lib/realtime-client";

interface Notif {
  id: string;
  type: "MENTION" | "ACRIO_REPLY" | "CALLBACK" | "TASK_REMINDER" | "TASK_ASSIGNED";
  conversationId: string;
  fromName: string;
  customerName: string;
  text: string;
  isRead: boolean;
  createdAt: string;
}

function timeAgo(iso: string): string {
  const s = Math.max(
    0,
    Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  );
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/**
 * Bell with unread @mentions / ACRIO replies plus Chrome desktop notifications
 * and sound alerts matching web.whatsapp.com across all dashboard tabs.
 */
export function NotificationBell({
  userId,
  userName,
}: {
  userId: string;
  userName?: string;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const [open, setOpen] = useState(false);
  const [viewTab, setViewTab] = useState<"ACTIVE" | "ARCHIVED">("ACTIVE");
  const viewTabRef = useRef<"ACTIVE" | "ARCHIVED">("ACTIVE");
  viewTabRef.current = viewTab;

  const [items, setItems] = useState<Notif[]>([]);
  const [unread, setUnread] = useState(0);
  const [archivedCount, setArchivedCount] = useState(0);
  const [busyAction, setBusyAction] = useState(false);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [bgUnreadMessages, setBgUnreadMessages] = useState(0);
  const [chromePrefs, setChromePrefs] = useState<BrowserNotifPreferences>(() =>
    getBrowserNotificationPreferences()
  );

  const panelRef = useRef<HTMLDivElement | null>(null);
  const dropRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const baseTitleRef = useRef<string>("");
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 80,
    left: 12,
    width: 384,
  });

  const navigateToChat = useCallback(
    (conversationId: string, targetUrl: string) => {
      if (pathnameRef.current === "/dashboard/inbox" && conversationId) {
        window.dispatchEvent(
          new CustomEvent("cc:open-chat", { detail: { conversationId } })
        );
      } else {
        router.push(targetUrl);
      }
    },
    [router]
  );

  const syncPrefs = useCallback(() => {
    setChromePrefs(getBrowserNotificationPreferences());
  }, []);

  // Keep Service Worker active if permission is granted, and listen for notification clicks.
  useEffect(() => {
    syncPrefs();
    if (getBrowserNotificationPreferences().permission === "granted") {
      void registerNotificationServiceWorker();
    }
    if (
      typeof navigator === "undefined" ||
      !("serviceWorker" in navigator)
    ) {
      return;
    }
    const onSwMessage = (ev: MessageEvent) => {
      const data = ev.data as
        | { type?: string; conversationId?: string; url?: string }
        | undefined;
      if (data?.type === "CC_OPEN_CHAT") {
        const cid = String(data.conversationId || "");
        const url = String(
          data.url ||
            (cid
              ? `/dashboard/inbox?chat=${encodeURIComponent(cid)}`
              : "/dashboard/inbox")
        );
        navigateToChat(cid, url);
      }
    };
    navigator.serviceWorker.addEventListener("message", onSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener("message", onSwMessage);
    };
  }, [navigateToChat, syncPrefs]);

  // Clear background incoming badge and update Chrome tab title when user focuses the tab.
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!baseTitleRef.current) {
      baseTitleRef.current = document.title.replace(/^\(\d+\)\s+/, "");
    }
    document.title = formatTabTitleWithUnread(
      bgUnreadMessages,
      baseTitleRef.current
    );
  }, [bgUnreadMessages, pathname]);

  useEffect(() => {
    const onFocusOrVisible = () => {
      if (document.visibilityState === "visible" && document.hasFocus()) {
        setBgUnreadMessages(0);
      }
      syncPrefs();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [syncPrefs]);

  // The sidebar is its own stacking layer, so the dropdown renders on body.
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = btnRef.current?.getBoundingClientRect();
      const vw = window.innerWidth;
      const width = Math.min(384, vw - 16);
      const left = r ? Math.min(Math.max(8, r.left), vw - width - 8) : 12;
      setPos({ top: (r ? r.bottom : 72) + 8, left, width });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  const load = useCallback(async (tabOverride?: "ACTIVE" | "ARCHIVED") => {
    const activeTab = tabOverride || viewTabRef.current;
    try {
      const qs = activeTab === "ARCHIVED" ? "?archived=1" : "";
      const res = await fetch(`/api/notifications${qs}`, { cache: "no-store" });
      const data = await res.json();
      if (data?.ok) {
        setItems(data.notifications || []);
        setUnread(data.unreadCount || 0);
        setArchivedCount(data.archivedCount || 0);
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

  useEffect(() => {
    void load();

    const checkTabFocused = () =>
      typeof document !== "undefined" &&
      document.visibilityState === "visible" &&
      document.hasFocus();

    const maybeNotify = (alert: {
      title: string;
      body: string;
      conversationId?: string;
      tag: string;
      dedupKey?: string;
    }) => {
      const isFocused = checkTabFocused();
      const activeId = useInboxStore.getState().selectedId;
      const shouldPop = shouldShowChromeNotification({
        conversationId: alert.conversationId,
        activeConversationId: activeId,
        pathname: pathnameRef.current,
        isTabVisibleAndFocused: isFocused,
      });
      if (!shouldPop) return;

      if (!isFocused) {
        setBgUnreadMessages((c) => c + 1);
      }
      void dispatchChromeNotification(alert, navigateToChat);
    };

    const unsubMention = subscribeRealtimeEvent(
      "staff:mention",
      (evt: MessageEvent) => {
        const payload = parseRealtimeEventPayload(evt);
        if (payload.staffId !== userId) return;
        void load();
        if (payload.silent) return;

        const nType = String(payload.type || "MENTION");
        const fromName = String(payload.fromName || "Teammate");
        const custName = String(payload.customerName || "Customer");
        const text = String(payload.text || "").slice(0, 140);
        const convId = payload.conversationId
          ? String(payload.conversationId)
          : "";
        maybeNotify({
          title:
            nType === "ACRIO_REPLY"
              ? `ACRIO answered you (${custName})`
              : nType === "CALLBACK"
              ? `New lead or callback: ${custName}`
              : nType === "TASK_REMINDER"
              ? `Task due now (${custName})`
              : nType === "TASK_ASSIGNED"
              ? `New task assigned (${custName})`
              : `${fromName} mentioned you`,
          body: text || (convId ? `Open chat with ${custName}` : custName),
          conversationId: convId,
          tag: `cc-mention-${convId || nType}`,
          dedupKey: `mention:${convId}:${text.slice(0, 32)}`,
        });
      }
    );

    const unsubInbound = subscribeRealtimeEvent(
      "message:new",
      (evt: MessageEvent) => {
        const payload = parseRealtimeEventPayload(evt);
        const alert = formatInboundMessageNotification(payload);
        if (!alert) return;
        maybeNotify(alert);
      }
    );

    const unsubAssigned = subscribeRealtimeEvent(
      "conversation:assigned",
      (evt: MessageEvent) => {
        const payload = parseRealtimeEventPayload(evt);
        const targetStaffId = payload.staffId ? String(payload.staffId) : "";
        const targetStaffName = payload.staffName
          ? String(payload.staffName)
          : payload.assignedStaffName
          ? String(payload.assignedStaffName)
          : "";
        const isForMe =
          (targetStaffId && targetStaffId === userId) ||
          (Boolean(userName) &&
            targetStaffName.toLowerCase() === userName?.toLowerCase());
        if (!isForMe) return;

        const convId = payload.conversationId
          ? String(payload.conversationId)
          : "";
        maybeNotify({
          title: "Chat assigned to you",
          body: "Open Inbox to reply to this customer.",
          conversationId: convId,
          tag: `cc-assign-${convId}`,
          dedupKey: `assign:${convId}:${userId}`,
        });
      }
    );

    return () => {
      unsubMention();
      unsubInbound();
      unsubAssigned();
    };
  }, [load, navigateToChat, userId, userName]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        panelRef.current?.contains(target) ||
        dropRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function markAllRead() {
    if (busyAction) return;
    setBusyAction(true);
    try {
      await fetch("/api/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      await load();
    } finally {
      setBusyAction(false);
    }
  }

  async function archiveItems(ids?: string[], restore = false) {
    if (busyAction) return;
    setBusyAction(true);
    try {
      await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: restore ? "unarchive" : "archive",
          ...(ids ? { ids } : {}),
        }),
      });
      await load();
    } finally {
      setBusyAction(false);
    }
  }

  async function deleteItems(opts: {
    ids?: string[];
    scope?: "ACTIVE" | "ARCHIVED" | "ALL";
  }) {
    if (busyAction) return;
    setBusyAction(true);
    try {
      await fetch("/api/notifications", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(opts),
      });
      setConfirmDeleteAll(false);
      await load();
    } finally {
      setBusyAction(false);
    }
  }

  function switchTab(nextTab: "ACTIVE" | "ARCHIVED") {
    if (nextTab === viewTab) return;
    setConfirmDeleteAll(false);
    setViewTab(nextTab);
    viewTabRef.current = nextTab;
    void load(nextTab);
  }

  async function openItem(n: Notif) {
    setOpen(false);
    setConfirmDeleteAll(false);
    if (!n.isRead) {
      await fetch("/api/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [n.id] }),
      });
      void load();
    }
  }

  async function handleEnableChromeAlerts() {
    const res = await requestChromeNotificationPermission();
    syncPrefs();
    if (res === "granted") {
      await dispatchChromeNotification(
        {
          title: "Classic Concepts WhatsApp",
          body: "Chrome notifications are active for new customer messages and leads.",
          tag: "cc-notif-enabled",
          dedupKey: `test:${Date.now()}`,
        },
        navigateToChat
      );
    }
  }

  async function handleSendTestAlert() {
    if (chromePrefs.permission !== "granted") {
      await handleEnableChromeAlerts();
      return;
    }
    if (!chromePrefs.enabled) {
      setChromeNotificationsEnabled(true);
      syncPrefs();
    }
    if (chromePrefs.soundEnabled) {
      playNotificationChime();
    }
    await dispatchChromeNotification(
      {
        title: "Test WhatsApp Alert",
        body: "This is how Chrome alerts look when a customer messages you.",
        tag: "cc-notif-test",
        dedupKey: `test:${Date.now()}`,
      },
      navigateToChat
    );
  }

  return (
    <div className="relative" ref={panelRef}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => {
          setConfirmDeleteAll(false);
          setOpen((v) => !v);
        }}
        className="relative p-1.5 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
        aria-label="Notifications"
      >
        <Bell className="w-4.5 h-4.5" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-rose-600 text-white text-[10.5px] font-semibold flex items-center justify-center tabular-nums">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={dropRef}
            style={{ top: pos.top, left: pos.left, width: pos.width }}
            className="fixed z-[1000] rounded-2xl bg-white border border-[#d1d7db] shadow-2xl overflow-hidden cc-popover-in"
          >
            <div className="px-3.5 py-2.5 border-b border-neutral-200 bg-neutral-50 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[#111b21]">
                  Notifications
                </span>
                <div className="inline-flex items-center rounded-lg bg-neutral-200/75 p-0.5 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => switchTab("ACTIVE")}
                    className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors ${
                      viewTab === "ACTIVE"
                        ? "bg-white text-[#111b21] shadow-2xs"
                        : "text-[#54656f] hover:text-[#111b21]"
                    }`}
                  >
                    Active
                  </button>
                  <button
                    type="button"
                    onClick={() => switchTab("ARCHIVED")}
                    className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors inline-flex items-center gap-1 ${
                      viewTab === "ARCHIVED"
                        ? "bg-white text-[#111b21] shadow-2xs"
                        : "text-[#54656f] hover:text-[#111b21]"
                    }`}
                  >
                    <span>Archived</span>
                    {archivedCount > 0 && (
                      <span className="px-1 rounded bg-neutral-200 text-[#111b21] text-[10px] tabular-nums">
                        {archivedCount}
                      </span>
                    )}
                  </button>
                </div>
              </div>

              {items.length > 0 &&
                (confirmDeleteAll ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-rose-50 border border-rose-200 px-2.5 py-1.5 text-[11px]">
                    <span className="font-semibold text-rose-800">
                      {viewTab === "ARCHIVED"
                        ? "Delete all archived notifications?"
                        : "Delete all active notifications?"}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() =>
                          void deleteItems({ scope: viewTab })
                        }
                        className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer disabled:opacity-50"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => setConfirmDeleteAll(false)}
                        className="px-2 py-0.5 rounded bg-white border border-neutral-300 text-neutral-700 hover:bg-neutral-100 font-medium cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2.5">
                      {viewTab === "ACTIVE" && (
                        <button
                          type="button"
                          onClick={() => void markAllRead()}
                          disabled={unread === 0 || busyAction}
                          className="font-medium text-[#008069] hover:underline disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <CheckCheck className="w-3.5 h-3.5" /> Mark read
                        </button>
                      )}
                      {viewTab === "ACTIVE" ? (
                        <button
                          type="button"
                          onClick={() => void archiveItems(undefined, false)}
                          disabled={busyAction}
                          className="font-medium text-[#54656f] hover:text-[#111b21] hover:underline disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Archive className="w-3.5 h-3.5" /> Archive all
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void archiveItems(undefined, true)}
                          disabled={busyAction}
                          className="font-medium text-[#008069] hover:underline disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <ArchiveRestore className="w-3.5 h-3.5" /> Restore all
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteAll(true)}
                      disabled={busyAction}
                      className="font-medium text-rose-700 hover:text-rose-800 hover:underline disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete all
                    </button>
                  </div>
                ))}
            </div>

            {chromePrefs.supported && (
              <div className="px-3.5 py-2 border-b border-neutral-200 bg-neutral-50/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[#54656f]">
                  Desktop alerts:{" "}
                  <strong className="text-[#111b21]">
                    {chromePrefs.permission === "denied"
                      ? "Blocked in browser"
                      : chromePrefs.permission !== "granted"
                      ? "Not enabled"
                      : chromePrefs.enabled
                      ? "On"
                      : "Paused"}
                  </strong>
                </span>
                <div className="flex items-center gap-1.5">
                  {chromePrefs.permission === "default" && (
                    <button
                      type="button"
                      onClick={() => void handleEnableChromeAlerts()}
                      className="px-2.5 py-1 rounded-md bg-[#008069] hover:bg-[#006b57] text-white font-semibold cursor-pointer"
                    >
                      Enable
                    </button>
                  )}
                  {chromePrefs.permission === "granted" && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setChromeNotificationsEnabled(!chromePrefs.enabled);
                          syncPrefs();
                        }}
                        className={`px-2 py-1 rounded-md border font-medium cursor-pointer ${
                          chromePrefs.enabled
                            ? "bg-[#e8f5f0] border-emerald-200 text-[#008069]"
                            : "bg-white border-neutral-300 text-[#54656f]"
                        }`}
                      >
                        {chromePrefs.enabled ? "Pause" : "Turn on"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setChromeNotificationSoundEnabled(
                            !chromePrefs.soundEnabled
                          );
                          syncPrefs();
                        }}
                        title={
                          chromePrefs.soundEnabled
                            ? "Mute notification chime"
                            : "Unmute notification chime"
                        }
                        className="p-1 rounded-md border border-neutral-300 bg-white text-[#54656f] hover:bg-neutral-100 cursor-pointer"
                      >
                        {chromePrefs.soundEnabled ? (
                          <Volume2 className="w-3.5 h-3.5 text-[#008069]" />
                        ) : (
                          <VolumeX className="w-3.5 h-3.5 text-slate-400" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSendTestAlert()}
                        className="px-2 py-1 rounded-md border border-neutral-300 bg-white hover:bg-neutral-100 text-[#111b21] font-medium cursor-pointer"
                      >
                        Test
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            <div className="max-h-[65dvh] overflow-y-auto scroll-contain divide-y divide-neutral-100">
              {items.length === 0 ? (
                <p className="p-5 text-center text-xs text-[#667781]">
                  {viewTab === "ARCHIVED"
                    ? "No archived notifications yet."
                    : "Nothing yet. When a teammate writes @your name in a chat note, or ACRIO answers your question, it shows up here."}
                </p>
              ) : (
                items.map((n) => (
                  <div
                    key={n.id}
                    className={`flex items-start gap-1 pr-2 hover:bg-neutral-50 ${
                      n.isRead ? "" : "bg-[#e8f5f0]/60"
                    }`}
                  >
                    <Link
                      href={
                        n.conversationId
                          ? `/dashboard/inbox?chat=${encodeURIComponent(
                              n.conversationId
                            )}`
                          : "/dashboard/tasks"
                      }
                      onClick={() => openItem(n)}
                      className="flex flex-1 min-w-0 gap-2.5 pl-3.5 py-2.5"
                    >
                      <span
                        className={`mt-0.5 w-6 h-6 rounded-full shrink-0 flex items-center justify-center ${
                          n.type === "ACRIO_REPLY"
                            ? "bg-[#e8f5f0] text-[#008069]"
                            : n.type === "CALLBACK"
                            ? "bg-rose-100 text-rose-700"
                            : n.type === "TASK_REMINDER"
                            ? "bg-amber-100 text-amber-800"
                            : n.type === "TASK_ASSIGNED"
                            ? "bg-emerald-100 text-[#008069]"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {n.type === "ACRIO_REPLY" ? (
                          <Bot className="w-3.5 h-3.5" />
                        ) : n.type === "CALLBACK" ? (
                          <PhoneCall className="w-3.5 h-3.5" />
                        ) : n.type === "TASK_REMINDER" ? (
                          <Clock className="w-3.5 h-3.5" />
                        ) : n.type === "TASK_ASSIGNED" ? (
                          <CheckSquare className="w-3.5 h-3.5" />
                        ) : (
                          <AtSign className="w-3.5 h-3.5" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-[#111b21] truncate">
                            {n.type === "ACRIO_REPLY"
                              ? "ACRIO answered you"
                              : n.type === "CALLBACK"
                              ? "New callback request"
                              : n.type === "TASK_REMINDER"
                              ? "Task due now"
                              : n.type === "TASK_ASSIGNED"
                              ? "New task assigned"
                              : `${n.fromName} mentioned you`}
                          </span>
                          <span className="text-[11px] text-[#667781] tabular-nums shrink-0">
                            {timeAgo(n.createdAt)}
                          </span>
                        </span>
                        <span className="block text-[11px] text-[#54656f] truncate">
                          {n.conversationId
                            ? `Chat with ${n.customerName}`
                            : n.customerName || "Team task"}
                        </span>
                        <span className="block text-xs text-[#111b21] line-clamp-2 mt-0.5 [overflow-wrap:anywhere]">
                          {n.text}
                        </span>
                      </span>
                    </Link>

                    <div className="flex flex-col items-end gap-1 pt-2.5 shrink-0">
                      {!n.isRead && (
                        <span className="w-2 h-2 rounded-full bg-rose-500 mr-1" />
                      )}
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() =>
                            void archiveItems([n.id], viewTab === "ARCHIVED")
                          }
                          title={
                            viewTab === "ARCHIVED"
                              ? "Restore notification"
                              : "Archive notification"
                          }
                          aria-label={
                            viewTab === "ARCHIVED"
                              ? "Restore notification"
                              : "Archive notification"
                          }
                          className="p-1 rounded text-[#667781] hover:text-[#008069] hover:bg-neutral-100 cursor-pointer disabled:opacity-40"
                        >
                          {viewTab === "ARCHIVED" ? (
                            <ArchiveRestore className="w-3.5 h-3.5" />
                          ) : (
                            <Archive className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void deleteItems({ ids: [n.id] })}
                          title="Delete notification"
                          aria-label="Delete notification"
                          className="p-1 rounded text-[#667781] hover:text-rose-700 hover:bg-rose-50 cursor-pointer disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
