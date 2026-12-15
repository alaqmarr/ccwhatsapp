"use client";

import React from "react";
import dynamic from "next/dynamic";
import type { UserRole } from "@cc/rbac";
import type {
  NormalizedMessageMedia,
  PreSendFileConfirmationTarget,
  StagedComposerAttachment,
} from "@/components/media-tools/types";
import { getDraftKey, useInboxStore } from "@/lib/inbox-store";
import type { NewChatModalMode } from "@/components/NewChatTemplateModal";
import type { TemplateSendPayload } from "@/components/TemplateSendDialog";
import type {
  ApprovedTemplateOption,
  ConversationDetailBundle,
  ConversationSummary,
  QuickReplyItem,
  StaffOption,
  TeamOption,
} from "@/lib/inbox-server-data";
import { CANNED_QUICK_REPLIES } from "./inbox-helpers";
import type { MessageAiTranslationData } from "./inbox-helpers";
import type { MessagePolishModalState } from "./MessagePolishModal";

const MessagePolishModal = dynamic(
  () => import("./MessagePolishModal").then((m) => m.MessagePolishModal),
  { ssr: false }
);

const MediaPreviewLightbox = dynamic(
  () =>
    import("@/components/media-tools/MediaPreviewModal").then(
      (m) => m.MediaPreviewLightbox
    ),
  { ssr: false }
);
const PreSendFileConfirmModal = dynamic(
  () =>
    import("@/components/media-tools/MediaPreviewModal").then(
      (m) => m.PreSendFileConfirmModal
    ),
  { ssr: false }
);
const NewChatTemplateModal = dynamic(
  () =>
    import("@/components/NewChatTemplateModal").then(
      (m) => m.NewChatTemplateModal
    ),
  { ssr: false }
);
const QuickRepliesModal = dynamic(
  () =>
    import("@/components/QuickRepliesModal").then((m) => m.QuickRepliesModal),
  { ssr: false }
);
const TemplateSendDialog = dynamic(
  () =>
    import("@/components/TemplateSendDialog").then((m) => m.TemplateSendDialog),
  { ssr: false }
);
const AssignTeamModal = dynamic(
  () => import("./InboxModals").then((m) => m.AssignTeamModal),
  { ssr: false }
);
const ResolveChatModal = dynamic(
  () => import("./InboxModals").then((m) => m.ResolveChatModal),
  { ssr: false }
);

export const InboxModalsHost = React.memo(function InboxModalsHost({
  detail,
  nowMs,
  effectiveWindowExpiresAt,
  composerMode,
  templateDialogOpen,
  setTemplateDialogOpen,
  templates,
  sendTemplateMessage,
  previewMedia,
  setPreviewMedia,
  pendingSendConfirm,
  setPendingSendConfirm,
  stagedAttachment,
  pendingPolish,
  onSendPolishedChoice,
  onCancelPolish,
  executeComposerSend,
  sendingComposer = false,
  showAssignModal,
  setShowAssignModal,
  teams,
  staffList,
  currentUserRole,
  assignTeamId,
  setAssignTeamId,
  assignStaffId,
  setAssignStaffId,
  assignTier,
  setAssignTier,
  handleManualAssignSubmit,
  showResolveModal,
  setShowResolveModal,
  resolveSummary,
  setResolveSummary,
  handleSmartResolve,
  showNewChatModal,
  setShowNewChatModal,
  threads,
  simPhone,
  simName,
  newChatInitialMode,
  handleSelectConversation,
  onNewChatCompleted,
  showQuickRepliesModal,
  setShowQuickRepliesModal,
  customQuickReplies,
  setCustomQuickReplies,
  showToast,
}: {
  detail: ConversationDetailBundle | null;
  nowMs: number;
  effectiveWindowExpiresAt?: string | null;
  composerMode: "REPLY" | "TEMPLATE" | "NOTE";
  templateDialogOpen: boolean;
  setTemplateDialogOpen: (v: boolean) => void;
  templates: ApprovedTemplateOption[];
  sendTemplateMessage: (
    payload: TemplateSendPayload
  ) => Promise<{ ok: boolean; error?: string }>;
  previewMedia: NormalizedMessageMedia | null;
  setPreviewMedia: (m: NormalizedMessageMedia | null) => void;
  pendingSendConfirm: PreSendFileConfirmationTarget | null;
  setPendingSendConfirm: (t: PreSendFileConfirmationTarget | null) => void;
  stagedAttachment: StagedComposerAttachment | null;
  pendingPolish: MessagePolishModalState | null;
  onSendPolishedChoice: (
    chosenText: string,
    aiTranslationMeta?: MessageAiTranslationData | null
  ) => Promise<void>;
  onCancelPolish: () => void;
  executeComposerSend: (opts?: {
    targetConvId?: string;
    overrideAttachment?: StagedComposerAttachment | null;
    overrideCaption?: string;
    modeOverride?: "REPLY" | "NOTE";
  }) => Promise<boolean | void>;
  sendingComposer?: boolean;
  showAssignModal: boolean;
  setShowAssignModal: (v: boolean) => void;
  teams: TeamOption[];
  staffList: StaffOption[];
  currentUserRole: UserRole;
  assignTeamId: string;
  setAssignTeamId: (v: string) => void;
  assignStaffId: string;
  setAssignStaffId: (v: string) => void;
  assignTier: "P0" | "P1" | "P2";
  setAssignTier: (v: "P0" | "P1" | "P2") => void;
  handleManualAssignSubmit: (e: React.FormEvent) => Promise<void>;
  showResolveModal: boolean;
  setShowResolveModal: (v: boolean) => void;
  resolveSummary: string;
  setResolveSummary: (v: string) => void;
  handleSmartResolve: () => Promise<void>;
  showNewChatModal: boolean;
  setShowNewChatModal: (v: boolean) => void;
  threads: ConversationSummary[];
  simPhone: string;
  simName: string;
  newChatInitialMode: NewChatModalMode;
  handleSelectConversation: (convId: string) => void;
  onNewChatCompleted: (convId: string, msg: string) => Promise<void>;
  showQuickRepliesModal: boolean;
  setShowQuickRepliesModal: (v: boolean) => void;
  customQuickReplies: QuickReplyItem[];
  setCustomQuickReplies: (next: QuickReplyItem[]) => void;
  showToast: (msg: string) => void;
}) {
  const activeConv = detail?.conversation || null;
  void composerMode;

  return (
    <>
      {detail && activeConv && templateDialogOpen && (
        <TemplateSendDialog
          open
          onClose={() => setTemplateDialogOpen(false)}
          templates={templates}
          isExistingChatOrCustomer={Boolean(
            detail.messages.some((m) => m.messageType !== "INTERNAL_NOTE") ||
              (detail.orders?.length ?? 0) > 0 ||
              (detail.customer?.totalOrdersCount ?? 0) > 0
          )}
          windowOpen={Boolean(
            (effectiveWindowExpiresAt ?? activeConv.windowExpiresAt) &&
              new Date(
                String(effectiveWindowExpiresAt ?? activeConv.windowExpiresAt)
              ).getTime() > nowMs
          )}
          customer={{
            name:
              detail.customer?.name?.trim() ||
              activeConv.customerName ||
              activeConv.customerPhone ||
              "",
            phone: activeConv.customerPhone || "",
            companyName: detail.customer?.companyName || null,
            city: detail.customer?.city || null,
            latestOrderNumber: detail.orders?.[0]?.orderNumber || null,
          }}
          onSend={sendTemplateMessage}
        />
      )}

      {previewMedia && (
        <MediaPreviewLightbox
          media={previewMedia}
          onClose={() => setPreviewMedia(null)}
        />
      )}

      {pendingPolish && (
        <MessagePolishModal
          state={pendingPolish}
          onSendChosen={(txt, aiTr) => void onSendPolishedChoice(txt, aiTr)}
          onCancel={onCancelPolish}
        />
      )}

      {pendingSendConfirm && (
        <PreSendFileConfirmModal
          target={pendingSendConfirm}
          busy={sendingComposer}
          onCancel={() => {
            if (!sendingComposer) setPendingSendConfirm(null);
          }}
          onConfirmSend={() => {
            const st = useInboxStore.getState();
            const targetConvId = pendingSendConfirm.convId || activeConv?.id || st.selectedId;
            if (!targetConvId || (st.selectedId && targetConvId !== st.selectedId)) {
              setPendingSendConfirm(null);
              return;
            }
            const curDraft = (
              st.draftsByKey[getDraftKey(targetConvId, st.composerMode)] ?? ""
            ).trim();
            void executeComposerSend({
              targetConvId,
              overrideAttachment:
                pendingSendConfirm.staged || stagedAttachment,
              overrideCaption:
                pendingSendConfirm.captionPreview ?? curDraft,
              modeOverride: "REPLY",
            });
          }}
        />
      )}

      {showAssignModal && activeConv && (
        <AssignTeamModal
          open
          teams={teams}
          staffList={staffList}
          currentUserRole={currentUserRole}
          assignTeamId={assignTeamId}
          setAssignTeamId={setAssignTeamId}
          assignStaffId={assignStaffId}
          setAssignStaffId={setAssignStaffId}
          assignTier={assignTier}
          setAssignTier={setAssignTier}
          onSubmit={(e) => handleManualAssignSubmit(e)}
          onClose={() => setShowAssignModal(false)}
        />
      )}

      {showResolveModal && (
        <ResolveChatModal
          open
          resolveSummary={resolveSummary}
          setResolveSummary={setResolveSummary}
          onResolve={() => handleSmartResolve()}
          onClose={() => setShowResolveModal(false)}
        />
      )}

      {showNewChatModal && (
        <NewChatTemplateModal
          open
          onClose={() => setShowNewChatModal(false)}
          templates={templates}
          threads={threads}
          initialPhone={simPhone}
          initialName={simName}
          initialMode={newChatInitialMode}
          onOpenExistingChat={(convId) => {
            handleSelectConversation(convId);
          }}
          onCompleted={onNewChatCompleted}
        />
      )}

      {showQuickRepliesModal && (
        <QuickRepliesModal
          open
          onClose={() => setShowQuickRepliesModal(false)}
          customReplies={customQuickReplies}
          builtInReplies={CANNED_QUICK_REPLIES}
          onSaved={(next) => {
            setCustomQuickReplies(next);
            showToast("Quick replies updated.");
          }}
        />
      )}
    </>
  );
});
