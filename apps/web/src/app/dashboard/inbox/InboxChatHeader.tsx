"use client";

import React, { useEffect, useState } from "react";
import {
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

export function InboxChatHeader({
  detail,
  messages,
  nowMs,
  syncingThread,
  isAcrioHandling,
  hasUnreadOutboundByCustomer,
  summarizingChat,
  takingOver,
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
  const [copiedPhone, setCopiedPhone] = useState(false);
  const setMobilePane = useInboxStore((s) => s.setMobilePane);
  const showRightDrawer = useInboxStore((s) => s.showRightDrawer);
  const setShowRightDrawer = useInboxStore((s) => s.setShowRightDrawer);

  useEffect(() => {
    if (!showHeaderMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowHeaderMenu(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showHeaderMenu]);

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
          className="cc-press lg:hidden p-2 -ml-1 rounded-full text-[#54656f] hover:bg-[#e9edef] cursor-pointer shrink-0"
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
          className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer group"
          title="View contact info"
        >
          {isAcrioHandling && activeConv.status !== "RESOLVED" ? (
            <div className="w-10 h-10 rounded-full bg-[#e8f5f0] border border-[#008069]/25 flex items-center justify-center shrink-0">
              <AiThinkingOrb
                state="breathing"
                size={32}
                theme="light"
                label="Handled by ACRIO AI"
              />
            </div>
          ) : (
            <div className="w-10 h-10 rounded-full bg-[#dfe5e7] text-[#3b4a54] flex items-center justify-center text-xs font-semibold shrink-0">
              {getInitials(activeConv.customerName)}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="font-display text-[15px] sm:text-[16px] font-semibold tracking-tight text-[#111b21] truncate group-hover:text-[#008069] transition-colors">
                {activeConv.customerName}
              </h2>
              {syncingThread && (
                <span className="text-[10.5px] text-[#667781] shrink-0">Syncing...</span>
              )}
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
                  className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold shrink-0 ${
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

      <div className="flex items-center gap-1.5 shrink-0 relative">
        {activeConv.status !== "RESOLVED" && isAcrioHandling && (
          <button
            type="button"
            onClick={onTakeOverChat}
            disabled={takingOver}
            className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <UserCheck className="w-4 h-4" />
            <span>{takingOver ? "Joining..." : "Take Over"}</span>
          </button>
        )}

        {activeConv.status === "RESOLVED" ? (
          <button
            type="button"
            onClick={onReopen}
            className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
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
              className="cc-btn cc-btn-sm bg-white border border-[#d1d7db] hover:border-[#008069] hover:text-[#008069] text-[#111b21] cursor-pointer"
            >
              <Check className="w-4 h-4 text-[#008069]" />
              <span className="hidden sm:inline">Done</span>
            </button>
          )
        )}

        {onTogglePinChat && (
          <button
            type="button"
            onClick={() => onTogglePinChat(!Boolean(activeConv.pinnedAt))}
            title={activeConv.pinnedAt ? "Unpin chat" : "Pin chat to top"}
            aria-label={activeConv.pinnedAt ? "Unpin chat" : "Pin chat"}
            className={`cc-press w-9 h-9 rounded-full inline-flex items-center justify-center cursor-pointer transition-colors ${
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
            className="cc-press w-9 h-9 rounded-full inline-flex items-center justify-center text-[#54656f] hover:bg-[#e9edef] cursor-pointer transition-colors"
          >
            <Search className="w-4 h-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => setMobilePane("INFO")}
          title="Contact info"
          aria-label="Contact info"
          className="cc-press lg:hidden w-9 h-9 rounded-full inline-flex items-center justify-center text-[#54656f] hover:bg-[#e9edef] cursor-pointer"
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
            className="cc-press w-9 h-9 rounded-full inline-flex items-center justify-center hover:bg-[#e9edef] text-[#54656f] cursor-pointer transition-colors"
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {showHeaderMenu && (
            <>
              <div
                className="fixed inset-0 z-30"
                onClick={() => setShowHeaderMenu(false)}
              />
              <div
                style={{ ["--transform-origin" as string]: "top right" }}
                className="cc-popover-in absolute right-0 top-full mt-1.5 w-56 rounded-xl bg-white border border-neutral-200 shadow-xl py-1 z-40 text-xs"
              >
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
                    <span>Mark customer Read (test)</span>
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
