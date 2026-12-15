"use client";

import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { ArrowLeft, ChevronsRight, Copy, FileText, Plus } from "lucide-react";
import { AiThinkingOrb, ElementErrorState, RightDrawerSkeleton } from "@cc/ui";
import type {
  NormalizedMessageMedia,
  StagedComposerAttachment,
} from "@/components/media-tools/types";
import type {
  ChatMessage,
  ConversationDetailBundle,
  CustomerSharedMediaRecord,
  StaffOption,
} from "@/lib/inbox-server-data";
import { useInboxStore } from "@/lib/inbox-store";
import {
  RightDrawerProfileTab,
  type SaveCustomerProfilePayload,
} from "./RightDrawerProfileTab";

const RightDrawerOrdersTab = dynamic(
  () => import("./RightDrawerActivityTabs").then((m) => m.RightDrawerOrdersTab),
  { ssr: false }
);
const RightDrawerNotesTab = dynamic(
  () => import("./RightDrawerActivityTabs").then((m) => m.RightDrawerNotesTab),
  { ssr: false }
);
const RightDrawerMediaTab = dynamic(
  () => import("./RightDrawerActivityTabs").then((m) => m.RightDrawerMediaTab),
  { ssr: false }
);
const RightDrawerHistoryTab = dynamic(
  () => import("./RightDrawerActivityTabs").then((m) => m.RightDrawerHistoryTab),
  { ssr: false }
);

export const InboxRightDrawer = React.memo(function InboxRightDrawer({
  selectedId,
  detail,
  internalNotes,
  unifiedSharedMedia,
  staffList,
  windowOpen,
  syncingThread,
  detailError,
  isAssignedToCurrentUser,
  summarizingChat,
  onRetryDetail,
  onCopyToast,
  onGenerateSummary,
  onOpenTemplateDialog,
  onUseAiDraft,
  onSaveProfile,
  onAddCollaborator,
  onRemoveCollaborator,
  onAddOrder,
  onOpenTrackPopoverForOrder,
  onSaveQuickNote,
  onOpenNewChatWithPhone,
  onOpenMediaPreview,
  onAttachMediaList,
  onMobileBackToChat,
}: {
  selectedId: string | null;
  detail: ConversationDetailBundle | null;
  internalNotes: ChatMessage[];
  unifiedSharedMedia: CustomerSharedMediaRecord[];
  staffList: StaffOption[];
  windowOpen: boolean;
  syncingThread: boolean;
  detailError: string;
  isAssignedToCurrentUser: boolean;
  summarizingChat: boolean;
  onRetryDetail: () => void;
  onCopyToast: (msg: string) => void;
  onGenerateSummary: () => void;
  onOpenTemplateDialog: () => void;
  onUseAiDraft: (reply: string) => void;
  onSaveProfile: (payload: SaveCustomerProfilePayload) => Promise<void>;
  onAddCollaborator: (staffId: string) => Promise<void>;
  onRemoveCollaborator: (staffId: string) => Promise<void>;
  onAddOrder: (order: {
    itemsSummary: string;
    quantity: number;
    totalAmountInr: number;
  }) => Promise<boolean | void>;
  onOpenTrackPopoverForOrder: (prefill: {
    orderId: string;
    itemsSummary: string;
  }) => void;
  onSaveQuickNote: (noteText: string) => Promise<boolean | void>;
  onOpenNewChatWithPhone: (phone: string, rawDisplay: string) => void;
  onOpenMediaPreview: (media: NormalizedMessageMedia) => void;
  onAttachMediaList?: (atts: StagedComposerAttachment[]) => void;
  onMobileBackToChat?: () => void;
}) {
  const mobilePane = useInboxStore((s) => s.mobilePane);
  const setMobilePane = useInboxStore((s) => s.setMobilePane);
  const showRightDrawer = useInboxStore((s) => s.showRightDrawer);
  const setShowRightDrawer = useInboxStore((s) => s.setShowRightDrawer);
  const rightTab = useInboxStore((s) => s.rightTab);
  const setRightTab = useInboxStore((s) => s.setRightTab);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated || !showRightDrawer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        return;
      }
      if (
        e.key === "Escape" &&
        typeof window !== "undefined" &&
        window.innerWidth >= 1024 &&
        window.innerWidth < 1440
      ) {
        setShowRightDrawer(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hydrated, showRightDrawer, setShowRightDrawer]);

  const activeConv = detail?.conversation || null;

  return (
    <>
      {hydrated && showRightDrawer && (
        <div
          aria-hidden="true"
          onClick={() => setShowRightDrawer(false)}
          className="hidden lg:block min-[1440px]:hidden absolute inset-0 z-30 bg-neutral-900/25"
        />
      )}
      <div
        className={`${
          mobilePane === "INFO"
            ? "flex w-full min-w-0 h-full overflow-hidden"
            : "hidden"
        } ${
          showRightDrawer
            ? `${
                hydrated ? "lg:flex" : "lg:hidden"
              } lg:absolute lg:inset-y-0 lg:right-0 lg:z-40 lg:w-[355px] lg:shadow-2xl lg:border-l lg:border-[#d1d7db] min-[1440px]:static min-[1440px]:flex min-[1440px]:z-auto min-[1440px]:w-[355px] min-[1440px]:shadow-none`
            : "lg:hidden min-[1440px]:hidden"
        } shrink-0 bg-white flex-col overflow-hidden`}
      >
      <div className="w-full lg:min-w-[320px] xl:min-w-[355px] flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="hidden lg:flex h-[60px] px-3.5 bg-[#f0f2f5] border-b border-[#d1d7db] items-center justify-between shrink-0">
          <span className="text-xs font-semibold text-[#54656f]">
            Customer details
          </span>
          <button
            type="button"
            onClick={() => setShowRightDrawer(false)}
            title="Hide customer panel (Alt+D)"
            aria-label="Hide customer details panel"
            className="cc-press cc-btn cc-btn-sm bg-white border border-[#d1d7db] hover:bg-neutral-50 text-[11px] font-medium text-[#3b4a54] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/35"
          >
            <ChevronsRight className="w-3.5 h-3.5" />
            <span>Hide</span>
          </button>
        </div>

        <div className="lg:hidden h-[50px] px-3.5 bg-[#f0f2f5] border-b border-[#d1d7db] flex items-center justify-between shrink-0">
        <button
          type="button"
          onClick={() => (onMobileBackToChat ? onMobileBackToChat() : setMobilePane("CHAT"))}
          className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-0 px-2 -ml-2 text-xs font-semibold text-[#111b21] cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/35"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Chat</span>
        </button>
        <span className="text-xs font-semibold text-[#54656f] truncate max-w-[180px]">
          {activeConv?.customerName || "Customer Details"}
        </span>
      </div>

      {activeConv && (
        <div className="px-3.5 py-2.5 bg-neutral-50 border-b border-[#e9edef] space-y-2 text-xs shrink-0">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-bold text-neutral-900 truncate">
                {detail?.customer?.name || activeConv.customerName}
              </div>
              <div className="text-[11px] font-mono text-neutral-600 flex items-center gap-1">
                <span>{activeConv.customerPhone}</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(activeConv.customerPhone);
                    onCopyToast("Phone copied.");
                  }}
                  title="Copy number"
                  aria-label="Copy customer phone number"
                  className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1 rounded hover:bg-neutral-200 text-neutral-500 inline-flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/35"
                >
                  <Copy className="w-3 h-3 sm:w-2.5 sm:h-2.5" />
                </button>
              </div>
            </div>
            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-white border border-neutral-200 text-[11px] font-semibold text-neutral-700 shrink-0">
              <span>{detail?.customer?.city || "No city"}</span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1 text-[11px] text-neutral-600">
            <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-900 font-semibold">
              {detail?.customer?.acrioSegment || "WhatsApp Lead"}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-white border border-neutral-200 font-medium">
              {detail?.orders?.length
                ? `${detail.orders.length} order${
                    detail.orders.length > 1 ? "s" : ""
                  } • ₹${(detail.customer?.lifetimeValueInr || 0).toLocaleString(
                    "en-IN"
                  )}`
                : "0 orders"}
            </span>
            {detail?.customer?.preferredStaffName && (
              <span className="px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-800 font-medium">
                Prefers: {detail.customer.preferredStaffName}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <button
              type="button"
              disabled={summarizingChat}
              onClick={onGenerateSummary}
              className="px-2 py-1 rounded-md bg-[#e8f5f0] hover:bg-[#d8efe6] text-[#008069] border border-emerald-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <AiThinkingOrb
                state="weaving"
                size={20}
                theme="light"
                paused={!summarizingChat}
                label="Generate AI summary"
              />
              <span>{summarizingChat ? "Summarizing..." : "Summary"}</span>
            </button>
            <button
              type="button"
              onClick={() => setRightTab("ORDERS")}
              className="px-2 py-1 rounded-md bg-white hover:bg-neutral-50 text-[#111b21] border border-neutral-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3 h-3 text-[#008069]" />
              <span>Order</span>
            </button>
            {isAssignedToCurrentUser && (
              <button
                type="button"
                onClick={onOpenTemplateDialog}
                className="px-2 py-1 rounded-md bg-white hover:bg-neutral-50 text-[#111b21] border border-neutral-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <FileText className="w-3 h-3 text-[#008069]" />
                <span>Template</span>
              </button>
            )}
            {windowOpen && detail?.acrio?.suggestedReplies?.[0] && isAssignedToCurrentUser && (
              <button
                type="button"
                onClick={() => onUseAiDraft(detail.acrio!.suggestedReplies[0])}
                title="Insert ACRIO's suggested reply into the composer"
                className="px-2 py-1 rounded-md bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <AiThinkingOrb
                  state="composing"
                  size={20}
                  theme="light"
                  paused
                  label="AI Draft"
                />
                <span>AI Draft</span>
              </button>
            )}
          </div>
        </div>
      )}

      <div
        role="tablist"
        aria-label="Customer details sections"
        className="flex items-center overflow-x-auto border-b border-[#e9edef] text-[11px] font-semibold shrink-0 bg-[#f0f2f5]"
      >
        {(
          [
            { key: "PROFILE", label: "Details" },
            { key: "ORDERS", label: `Orders (${detail?.orders.length || 0})` },
            { key: "NOTES", label: `Notes (${internalNotes.length})` },
            { key: "MEDIA", label: `Media (${unifiedSharedMedia.length})` },
            { key: "HISTORY", label: "Logs" },
          ] as const
        ).map((tb) => (
          <button
            key={tb.key}
            type="button"
            role="tab"
            aria-selected={rightTab === tb.key}
            onClick={() => setRightTab(tb.key)}
            className={`flex-1 min-w-[60px] min-h-[44px] sm:min-h-0 py-2.5 text-center border-b-2 cursor-pointer transition-colors whitespace-nowrap px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#008069]/35 ${
              rightTab === tb.key
                ? "border-[#008069] text-[#008069] bg-white"
                : "border-transparent text-[#54656f] hover:text-[#111b21]"
            }`}
          >
            {tb.label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
        {!(mobilePane === "INFO" || (hydrated && showRightDrawer)) ? null : !detail ? (
          selectedId && syncingThread ? (
            <RightDrawerSkeleton />
          ) : selectedId && detailError ? (
            <ElementErrorState
              compact
              title="Customer details unavailable"
              message={detailError}
              onRetry={onRetryDetail}
              retrying={syncingThread}
            />
          ) : (
            <p className="text-xs text-[#667781]">
              Select a chat to view customer details.
            </p>
          )
        ) : rightTab === "PROFILE" ? (
          <RightDrawerProfileTab
            detail={detail}
            staffList={staffList}
            unifiedMedia={unifiedSharedMedia}
            onOpenMediaTab={() => setRightTab("MEDIA")}
            onOpenPreview={onOpenMediaPreview}
            onSaveProfile={onSaveProfile}
            onAddCollaborator={onAddCollaborator}
            onRemoveCollaborator={onRemoveCollaborator}
          />
        ) : rightTab === "ORDERS" ? (
          <RightDrawerOrdersTab
            detail={detail}
            onAddOrder={onAddOrder}
            onOpenTrackPopoverForOrder={onOpenTrackPopoverForOrder}
          />
        ) : rightTab === "NOTES" ? (
          <RightDrawerNotesTab
            internalNotes={internalNotes}
            sharedMediaVault={unifiedSharedMedia}
            staffList={staffList}
            summarizingChat={summarizingChat}
            onGenerateSummary={onGenerateSummary}
            onSaveQuickNote={onSaveQuickNote}
            onOpenPreview={onOpenMediaPreview}
            onPhoneClick={onOpenNewChatWithPhone}
          />
        ) : rightTab === "MEDIA" ? (
          <RightDrawerMediaTab
            items={unifiedSharedMedia}
            customerPhone={detail.conversation.customerPhone}
            onOpenPreview={onOpenMediaPreview}
            onCopyToast={onCopyToast}
            onAttachSelected={onAttachMediaList}
          />
        ) : (
          <RightDrawerHistoryTab detail={detail} />
        )}
      </div>
      </div>
    </div>
    </>
  );
});
