"use client";

import React, { useEffect, useState } from "react";
import {
  AlarmClock,
  ArrowLeft,
  Check,
  Copy,
  Download,
  Info,
  Link2,
  Mail,
  MoreVertical,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  PinOff,
  RotateCcw,
  Search,
  UserCheck,
  Users,
} from "lucide-react";
import {
  AiThinkingOrb,
  WhatsAppMessageTicks,
  formatDateTimeShortIst,
} from "@cc/ui";
import type { ChatMessage, ConversationDetailBundle } from "@/lib/inbox-server-data";
import { useInboxStore } from "@/lib/inbox-store";
import {
  formatWindowCountdown,
  getInitials,
} from "./inbox-helpers";

export interface HeaderPresenceViewer {
  userId: string;
  userName: string;
  state: "VIEWING" | "TYPING";
}

export function InboxChatHeader({
  detail,
  messages,
  nowMs,
  syncingThread,
  isAcrioHandling,
  hasUnreadOutboundByCustomer,
  summarizingChat,
  takingOver,
  otherViewers = [],
  onGenerateSummary,
  onTakeOverChat,
  onSmartAssignSalesP0,
  onOpenAssignModal,
  onOpenResolveModal,
  onReopen,
  onReturnToAcrio,
  onSimulateCustomerRead,
  onTogglePinChat,
  onMarkUnread,
  onToggleSearch,
  onCopyToast,
}: {
  detail: ConversationDetailBundle;
  messages: ChatMessage[];
  nowMs: number;
  syncingThread: boolean;
  isAcrioHandling: boolean;
  hasUnreadOutboundByCustomer: boolean;
  summarizingChat: boolean;
  takingOver: boolean;
  otherViewers?: HeaderPresenceViewer[];
  onGenerateSummary: () => void;
  onTakeOverChat: () => void;
  onSmartAssignSalesP0: () => void;
  onOpenAssignModal: () => void;
  onOpenResolveModal: () => void;
  onReopen: () => void;
  onReturnToAcrio: () => void;
  onSimulateCustomerRead: () => void;
  onTogglePinChat?: (nextPinned: boolean) => void;
  onMarkUnread?: () => void;
  onToggleSearch?: () => void;
  onCopyToast: (msg: string) => void;
}) {
  const [showHeaderMenu, setShowHeaderMenu] = useState(false);
  const [showSnoozeMenu, setShowSnoozeMenu] = useState(false);
  const [snoozeBusy, setSnoozeBusy] = useState(false);
  const [snoozeCustomDt, setSnoozeCustomDt] = useState("");
  const [copiedPhone, setCopiedPhone] = useState(false);
  const setMobilePane = useInboxStore((s) => s.setMobilePane);
  const showRightDrawer = useInboxStore((s) => s.showRightDrawer);
  const setShowRightDrawer = useInboxStore((s) => s.setShowRightDrawer);

  useEffect(() => {
    setShowSnoozeMenu(false);
    setShowHeaderMenu(false);
  }, [detail.conversation.id]);

  useEffect(() => {
    if (!showHeaderMenu && !showSnoozeMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowHeaderMenu(false);
        setShowSnoozeMenu(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showHeaderMenu, showSnoozeMenu]);

  async function scheduleChatSnooze(dueAtIso: string, friendlyLabel: string) {
    setSnoozeBusy(true);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: detail.conversation.id,
          customerName: detail.conversation.customerName,
          customerPhone: detail.conversation.customerPhone,
          title: `Follow up with ${detail.conversation.customerName}`,
          taskType: "FOLLOW_UP",
          priority: "NORMAL",
          dueAt: dueAtIso,
        }),
      });
      if (res.ok) {
        onCopyToast(`Reminder set for ${friendlyLabel}.`);
        setShowSnoozeMenu(false);
      } else {
        onCopyToast("Could not set reminder right now.");
      }
    } catch {
      onCopyToast("Could not set reminder right now.");
    } finally {
      setSnoozeBusy(false);
    }
  }

  const activeConv = detail.conversation;
  const windowStatus = formatWindowCountdown(activeConv.windowExpiresAt, nowMs);
  const showSeparatePhone =
    activeConv.customerName.trim() !== activeConv.customerPhone.trim();

  const subtitleParts: string[] = [];
  if (showSeparatePhone) subtitleParts.push(activeConv.customerPhone);
  if (detail.customer?.companyName) subtitleParts.push(detail.customer.companyName);
  if (activeConv.status === "RESOLVED") {
    subtitleParts.push("Marked done");
  } else if (isAcrioHandling) {
    subtitleParts.push("Auto-reply (ACRIO)");
  } else if (activeConv.assignedStaffName) {
    subtitleParts.push(activeConv.assignedStaffName.split(" ")[0]);
  }

  return (
    <header className="h-[60px] px-3 sm:px-4 cc-chrome-glass border-b border-[#d1d7db] flex items-center justify-between gap-2.5 shrink-0">
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <button
          type="button"
          onClick={() => setMobilePane("LIST")}
          aria-label="Back to chats list"
          className="cc-press lg:hidden min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-2 -ml-1 rounded-full text-[#54656f] hover:bg-[#e9edef] inline-flex items-center justify-center cursor-pointer shrink-0"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={() => {
            if (window.innerWidth < 1024) {
              setMobilePane("INFO");
            } else {
              setShowRightDrawer((p) => !p);
            }
          }}
          className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1 text-left cursor-pointer group"
          title="View contact info"
        >
          {isAcrioHandling && activeConv.status !== "RESOLVED" ? (
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#e8f5f0] border border-[#008069]/25 flex items-center justify-center shrink-0">
              <AiThinkingOrb
                state="breathing"
                size={32}
                theme="light"
                paused
                label="Handled by ACRIO AI"
              />
            </div>
          ) : (
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#dfe5e7] text-[#3b4a54] flex items-center justify-center text-xs font-semibold shrink-0">
              {getInitials(activeConv.customerName)}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="font-display text-[15px] sm:text-[16px] font-semibold tracking-tight text-[#111b21] truncate group-hover:text-[#008069] transition-colors">
                {activeConv.customerName}
              </h2>
              {syncingThread && (
                <span className="text-[11px] text-[#667781] shrink-0">Syncing...</span>
              )}
              {otherViewers.length > 0 && (() => {
                const typingUser = otherViewers.find((v) => v.state === "TYPING");
                const primary = typingUser || otherViewers[0];
                const firstName = primary.userName.split(" ")[0] || primary.userName;
                const extraCount = otherViewers.length - 1;
                const label = typingUser
                  ? `${firstName} is typing...`
                  : extraCount > 0
                  ? `${firstName} +${extraCount} viewing`
                  : `${firstName} is viewing`;
                return (
                  <span
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${
                      typingUser
                        ? "bg-amber-100 text-amber-900 border border-amber-200"
                        : "bg-sky-50 text-sky-800 border border-sky-200"
                    }`}
                    title={otherViewers.map((v) => `${v.userName} (${v.state.toLowerCase()})`).join(", ")}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        typingUser ? "bg-amber-500 animate-pulse" : "bg-sky-500"
                      }`}
                    />
                    <span>{label}</span>
                  </span>
                );
              })()}
            </div>
            <div className="flex items-center gap-1.5 text-[11.5px] text-[#54656f] truncate">
              <span className="truncate">
                {subtitleParts.join(" • ") || activeConv.customerPhone}
              </span>
              {windowStatus.open &&
              windowStatus.remainingMinutes !== null &&
              windowStatus.remainingMinutes <= 180 ? (
                <span
                  suppressHydrationWarning
                  title={windowStatus.label}
                  className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${
                    windowStatus.remainingMinutes <= 45
                      ? "bg-rose-100 text-rose-800 border border-rose-200"
                      : "bg-amber-100 text-amber-800 border border-amber-200"
                  }`}
                >
                  Closes in {windowStatus.shortLabel}
                </span>
              ) : !windowStatus.open ? (
                <span
                  suppressHydrationWarning
                  className="text-amber-700 font-medium shrink-0"
                >
                  • Template only
                </span>
              ) : null}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard?.writeText(activeConv.customerPhone);
              setCopiedPhone(true);
              onCopyToast("Copied customer phone number.");
              setTimeout(() => setCopiedPhone(false), 1600);
            } catch {
              onCopyToast("Could not copy phone number.");
            }
          }}
          title={`Copy ${activeConv.customerPhone}`}
          aria-label="Copy customer phone number"
          className="cc-press hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/80 hover:bg-white border border-[#d1d7db]/80 text-[11px] font-mono text-[#54656f] hover:text-[#111b21] cursor-pointer shrink-0"
        >
          {copiedPhone ? (
            <Check className="w-3 h-3 text-[#008069]" />
          ) : (
            <Copy className="w-3 h-3" />
          )}
          <span className="hidden md:inline">
            {copiedPhone ? "Copied" : "Copy Phone"}
          </span>
        </button>
      </div>

      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0 relative">
        {activeConv.status !== "RESOLVED" && isAcrioHandling && (
          <button
            type="button"
            onClick={onTakeOverChat}
            disabled={takingOver}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <UserCheck className="w-4 h-4" />
            <span>{takingOver ? "Joining..." : "Take Over"}</span>
          </button>
        )}

        {activeConv.status === "RESOLVED" ? (
          <button
            type="button"
            onClick={onReopen}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Reopen</span>
          </button>
        ) : (
          !isAcrioHandling && (
            <button
              type="button"
              onClick={onOpenResolveModal}
              title="Mark chat as done"
              aria-label="Mark chat as done"
              className="cc-btn cc-btn-sm min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 bg-white border border-[#d1d7db] hover:border-[#008069] hover:text-[#008069] text-[#111b21] cursor-pointer"
            >
              <Check className="w-4 h-4 text-[#008069]" />
              <span className="hidden sm:inline">Done</span>
            </button>
          )
        )}

        {activeConv.status !== "RESOLVED" && (
          <div className="relative hidden sm:block">
            <button
              type="button"
              onClick={() => {
                setShowHeaderMenu(false);
                setShowSnoozeMenu((v) => !v);
              }}
              title="Snooze chat and set follow-up reminder"
              aria-label="Snooze chat reminder"
              aria-expanded={showSnoozeMenu}
              className={`cc-press w-11 h-11 sm:w-9 sm:h-9 rounded-full inline-flex items-center justify-center cursor-pointer transition-colors ${
                showSnoozeMenu
                  ? "bg-[#e8f5f0] text-[#008069]"
                  : "text-[#54656f] hover:bg-[#e9edef]"
              }`}
            >
              <AlarmClock className="w-4 h-4" />
            </button>

            {showSnoozeMenu && (
              <>
                <div
                  aria-hidden="true"
                  className="fixed inset-0 z-30"
                  onClick={() => setShowSnoozeMenu(false)}
                />
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Snooze chat reminder"
                  style={{ ["--transform-origin" as string]: "top right" }}
                  className="cc-popover-in absolute right-0 top-full mt-1.5 w-60 max-w-[calc(100vw-1rem)] rounded-2xl bg-white border border-[#d1d7db] shadow-xl p-2.5 z-40 space-y-1.5 text-xs"
                >
                  <div className="px-1.5 py-0.5 text-[11px] font-semibold text-[#54656f]">
                    Remind me about this chat
                  </div>
                  <button
                    type="button"
                    disabled={snoozeBusy}
                    onClick={() =>
                      void scheduleChatSnooze(
                        new Date(Date.now() + 3600000).toISOString(),
                        "1 hour"
                      )
                    }
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#f0f2f5] text-[#111b21] font-medium cursor-pointer"
                  >
                    In 1 hour
                  </button>
                  <button
                    type="button"
                    disabled={snoozeBusy}
                    onClick={() => {
                      const ist = new Date(Date.now() + 19800000);
                      ist.setUTCHours(16, 0, 0, 0);
                      let targetMs = ist.getTime() - 19800000;
                      let label = "Today 4:00 PM";
                      if (targetMs <= Date.now()) {
                        const tmrw = new Date(Date.now() + 19800000 + 86400000);
                        tmrw.setUTCHours(16, 0, 0, 0);
                        targetMs = tmrw.getTime() - 19800000;
                        label = "Tomorrow 4:00 PM";
                      }
                      void scheduleChatSnooze(new Date(targetMs).toISOString(), label);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#f0f2f5] text-[#111b21] font-medium cursor-pointer"
                  >
                    Today 4:00 PM
                  </button>
                  <button
                    type="button"
                    disabled={snoozeBusy}
                    onClick={() => {
                      const tmrw = new Date(Date.now() + 19800000 + 86400000);
                      tmrw.setUTCHours(10, 0, 0, 0);
                      void scheduleChatSnooze(
                        new Date(tmrw.getTime() - 19800000).toISOString(),
                        "Tomorrow 10:00 AM"
                      );
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#f0f2f5] text-[#111b21] font-medium cursor-pointer"
                  >
                    Tomorrow 10:00 AM
                  </button>
                  <div className="pt-1.5 border-t border-neutral-100 space-y-1.5">
                    <input
                      type="datetime-local"
                      aria-label="Custom reminder date and time"
                      value={snoozeCustomDt}
                      onChange={(e) => setSnoozeCustomDt(e.target.value)}
                      className="w-full px-2 py-1 rounded-lg border border-neutral-200 bg-neutral-50 text-[11px] text-neutral-800"
                    />
                    <button
                      type="button"
                      disabled={snoozeBusy || !snoozeCustomDt}
                      onClick={() => {
                        const parsed = Date.parse(`${snoozeCustomDt}:00+05:30`);
                        if (!Number.isNaN(parsed)) {
                          void scheduleChatSnooze(
                            new Date(parsed).toISOString(),
                            formatDateTimeShortIst(new Date(parsed).toISOString())
                          );
                        }
                      }}
                      className="w-full py-1.5 rounded-lg bg-[#008069] hover:bg-[#006b57] disabled:opacity-45 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      Set Custom Reminder
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {onTogglePinChat && (
          <button
            type="button"
            onClick={() => onTogglePinChat(!Boolean(activeConv.pinnedAt))}
            title={activeConv.pinnedAt ? "Unpin chat" : "Pin chat to top"}
            aria-label={activeConv.pinnedAt ? "Unpin chat" : "Pin chat"}
            className={`cc-press hidden sm:inline-flex w-11 h-11 sm:w-9 sm:h-9 rounded-full items-center justify-center cursor-pointer transition-colors ${
              activeConv.pinnedAt
                ? "bg-[#e8f5f0] text-[#008069]"
                : "text-[#54656f] hover:bg-[#e9edef]"
            }`}
          >
            {activeConv.pinnedAt ? (
              <PinOff className="w-4 h-4" />
            ) : (
              <Pin className="w-4 h-4" />
            )}
          </button>
        )}

        {onToggleSearch && (
          <button
            type="button"
            onClick={onToggleSearch}
            title="Search messages in this chat (Ctrl+F)"
            aria-label="Search messages in this chat"
            className="cc-press hidden sm:inline-flex w-11 h-11 sm:w-9 sm:h-9 rounded-full items-center justify-center text-[#54656f] hover:bg-[#e9edef] cursor-pointer transition-colors"
          >
            <Search className="w-4 h-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => setMobilePane("INFO")}
          title="Contact info"
          aria-label="Contact info"
          className="cc-press lg:hidden w-11 h-11 sm:w-9 sm:h-9 rounded-full inline-flex items-center justify-center text-[#54656f] hover:bg-[#e9edef] cursor-pointer"
        >
          <Info className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => setShowRightDrawer((p) => !p)}
          title={
            showRightDrawer
              ? "Hide contact info (Alt+D)"
              : "Show contact info (Alt+D)"
          }
          aria-label="Toggle contact info panel"
          className={`cc-press hidden lg:inline-flex w-9 h-9 rounded-full items-center justify-center cursor-pointer transition-colors ${
            showRightDrawer
              ? "bg-[#e8f5f0] text-[#008069]"
              : "hover:bg-[#e9edef] text-[#54656f]"
          }`}
        >
          {showRightDrawer ? (
            <PanelRightClose className="w-4 h-4" />
          ) : (
            <PanelRightOpen className="w-4 h-4" />
          )}
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setShowHeaderMenu((v) => !v)}
            title="Chat options"
            aria-label="Chat options"
            aria-expanded={showHeaderMenu}
            className="cc-press w-11 h-11 sm:w-9 sm:h-9 rounded-full inline-flex items-center justify-center hover:bg-[#e9edef] text-[#54656f] cursor-pointer transition-colors"
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {showHeaderMenu && (
            <>
              <div
                aria-hidden="true"
                className="fixed inset-0 z-30"
                onClick={() => setShowHeaderMenu(false)}
              />
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Chat options"
                style={{ ["--transform-origin" as string]: "top right" }}
                className="cc-popover-in absolute right-0 top-full mt-1.5 w-56 max-w-[calc(100vw-1rem)] rounded-xl bg-white border border-neutral-200 shadow-xl py-1 z-40 text-xs"
              >
                {onToggleSearch && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowHeaderMenu(false);
                      onToggleSearch();
                    }}
                    className="sm:hidden w-full text-left px-3 py-2.5 hover:bg-neutral-50 flex items-center gap-2 text-[#111b21] cursor-pointer"
                  >
                    <Search className="w-3.5 h-3.5 text-[#54656f]" />
                    <span>Search messages</span>
                  </button>
                )}

                {activeConv.status !== "RESOLVED" && (
                  <button
                    type="button"
                    disabled={snoozeBusy}
                    onClick={() => {
                      setShowHeaderMenu(false);
                      void scheduleChatSnooze(
                        new Date(Date.now() + 3600000).toISOString(),
                        "1 hour"
                      );
                    }}
                    className="sm:hidden w-full text-left px-3 py-2.5 hover:bg-neutral-50 flex items-center gap-2 text-[#111b21] cursor-pointer"
                  >
                    <AlarmClock className="w-3.5 h-3.5 text-[#54656f]" />
                    <span>Snooze reminder (1 hour)</span>
                  </button>
                )}
                {activeConv.status !== "RESOLVED" && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowHeaderMenu(false);
                      onOpenAssignModal();
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-neutral-50 flex items-center gap-2 text-[#111b21] cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5 text-[#00a884]" />
                    <span>Assign staff or team</span>
                  </button>
                )}

                {activeConv.status !== "RESOLVED" && isAcrioHandling && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowHeaderMenu(false);
                      onSmartAssignSalesP0();
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-neutral-50 flex items-center gap-2 text-[#111b21] cursor-pointer"
                  >
                    <UserCheck className="w-3.5 h-3.5 text-[#00a884]" />
                    <span>Auto-assign to Sales</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={summarizingChat}
                  onClick={() => {
                    setShowHeaderMenu(false);
                    onGenerateSummary();
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-neutral-50 flex items-center gap-2 text-[#111b21] cursor-pointer disabled:opacity-50"
                >
                  <AiThinkingOrb
                    state="weaving"
                    size={20}
                    theme="light"
                    paused={!summarizingChat}
                    label="Create AI summary note"
                  />
                  <span>{summarizingChat ? "Summarizing..." : "Create AI summary note"}</span>
                </button>

                {activeConv.status !== "RESOLVED" && !isAcrioHandling && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowHeaderMenu(false);
                      onReturnToAcrio();
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-neutral-50 flex items-center gap-2 text-[#111b21] cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-[#54656f]" />
                    <span>Turn auto-reply back on</span>
                  </button>
                )}

                {activeConv.status !== "RESOLVED" && isAcrioHandling && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowHeaderMenu(false);
                      onOpenResolveModal();
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-neutral-50 flex items-center gap-2 text-[#008069] font-medium cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Mark chat done</span>
                  </button>
                )}

                {onTogglePinChat && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowHeaderMenu(false);
                      onTogglePinChat(!Boolean(activeConv.pinnedAt));
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-neutral-50 flex items-center gap-2 text-[#111b21] cursor-pointer"
                  >
                    {activeConv.pinnedAt ? (
                      <>
                        <PinOff className="w-3.5 h-3.5 text-[#54656f]" />
                        <span>Unpin chat</span>
                      </>
                    ) : (
                      <>
                        <Pin className="w-3.5 h-3.5 text-[#008069]" />
                        <span>Pin chat to top</span>
                      </>
                    )}
                  </button>
                )}

                {onMarkUnread && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowHeaderMenu(false);
                      onMarkUnread();
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-neutral-50 flex items-center gap-2 text-[#111b21] cursor-pointer"
                  >
                    <Mail className="w-3.5 h-3.5 text-[#008069]" />
                    <span>Mark as unread</span>
                  </button>
                )}

                <div className="my-1 border-t border-neutral-100" />

                <button
                  type="button"
                  onClick={() => {
                    setShowHeaderMenu(false);
                    void navigator.clipboard?.writeText(activeConv.customerPhone);
                    onCopyToast(`Copied ${activeConv.customerPhone}`);
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-neutral-50 flex items-center gap-2 text-[#54656f] cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy phone number</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowHeaderMenu(false);
                    const url = `${window.location.origin}/dashboard/inbox?chat=${encodeURIComponent(
                      activeConv.id
                    )}`;
                    void navigator.clipboard?.writeText(url);
                    onCopyToast("Copied direct chat link.");
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-neutral-50 flex items-center gap-2 text-[#54656f] cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>Copy chat link</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowHeaderMenu(false);
                    const lines = messages.map(
                      (m) =>
                        `[${formatDateTimeShortIst(m.createdAt)}] ${m.senderName} (${m.direction}): ${m.body}`
                    );
                    const blob = new Blob([lines.join("\n\n")], {
                      type: "text/plain;charset=utf-8",
                    });
                    const a = document.createElement("a");
                    a.href = URL.createObjectURL(blob);
                    a.download = `chat_${activeConv.customerPhone.replace(/\D/g, "")}.txt`;
                    a.click();
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-neutral-50 flex items-center gap-2 text-[#54656f] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download chat (.txt)</span>
                </button>
                {hasUnreadOutboundByCustomer && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowHeaderMenu(false);
                      onSimulateCustomerRead();
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-neutral-50 flex items-center gap-2 text-[#0088cc] cursor-pointer"
                  >
                    <WhatsAppMessageTicks
                      status="READ"
                      showLabel={false}
                      size={13}
                    />
                    <span>Mark messages as read</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
