"use client";

import { create } from "zustand";
import type {
  PreSendFileConfirmationTarget,
  StagedComposerAttachment,
} from "@/components/media-tools/types";
import type { QuotedMessageRef } from "@/lib/inbox-server-data";
import type { InboxAudienceTab, InboxQuickFilter } from "./inbox-filter-helpers";

export const MY_LEADS_THREAD_ID = "__MY_LEADS__" as const;

export type { InboxAudienceTab, InboxQuickFilter };

export type InboxComposerMode = "REPLY" | "TEMPLATE" | "NOTE";
export type InboxRightTab = "PROFILE" | "ORDERS" | "NOTES" | "MEDIA" | "HISTORY";
export type InboxMobilePane = "LIST" | "CHAT" | "INFO";

interface InboxUiState {
  selectedId: string | null;
  mobilePane: InboxMobilePane;
  showRightDrawer: boolean;
  rightTab: InboxRightTab;

  // Thread list filters & bulk selection
  audienceTab: InboxAudienceTab;
  quickFilter: InboxQuickFilter;
  teamFilter: string;
  staffFilter: string;
  searchQuery: string;
  bulkMode: boolean;
  selectedThreadIds: string[];

  // Composer UI state (drafts stored per `${convId}|${mode}`)
  composerMode: InboxComposerMode;
  draftsByKey: Record<string, string>;
  replyingToByConvId: Record<string, QuotedMessageRef | null>;
  stagedAttachmentsByConvId: Record<string, StagedComposerAttachment[]>;
  replyingTo: QuotedMessageRef | null;
  stagedAttachment: StagedComposerAttachment | null;
  stagedAttachments: StagedComposerAttachment[];
  pendingSendConfirm: PreSendFileConfirmationTarget | null;
  highlightedMsgId: string | null;

  // Actions
  hydrateDraftsFromStorage: () => void;
  initSelectedId: (id: string | null) => void;
  setSelectedId: (id: string | null) => void;
  selectConversation: (id: string) => void;
  setMobilePane: (pane: InboxMobilePane) => void;
  initShowRightDrawer: (next: boolean) => void;
  setShowRightDrawer: (next: boolean | ((prev: boolean) => boolean)) => void;
  setRightTab: (tab: InboxRightTab) => void;

  setAudienceTab: (tab: InboxAudienceTab) => void;
  setQuickFilter: (f: InboxQuickFilter) => void;
  setTeamFilter: (teamId: string) => void;
  setStaffFilter: (staffId: string) => void;
  setSearchQuery: (q: string) => void;
  setBulkMode: (next: boolean | ((prev: boolean) => boolean)) => void;
  setSelectedThreadIds: (ids: string[]) => void;
  toggleBulkThreadId: (id: string) => void;
  clearBulkSelection: () => void;

  setComposerMode: (mode: InboxComposerMode) => void;
  setDraft: (
    convId: string | null,
    mode: InboxComposerMode,
    next: string | ((prev: string) => string)
  ) => void;
  moveReplyDraftToNote: (convId: string | null, text: string) => void;
  setReplyingTo: (ref: QuotedMessageRef | null) => void;
  setStagedAttachment: (att: StagedComposerAttachment | null) => void;
  setStagedAttachments: (atts: StagedComposerAttachment[]) => void;
  setStagedAttachmentsForConv: (convId: string | null, atts: StagedComposerAttachment[]) => void;
  addStagedAttachments: (atts: StagedComposerAttachment[]) => void;
  addStagedAttachmentsForConv: (convId: string | null, atts: StagedComposerAttachment[]) => void;
  removeStagedAttachmentAt: (index: number) => void;
  setPendingSendConfirm: (target: PreSendFileConfirmationTarget | null) => void;
  setHighlightedMsgId: (id: string | null) => void;
  resetInboxState: () => void;
}

const INBOX_DRAFTS_STORAGE_KEY = "cc_inbox_drafts_v1";

let draftsPersistTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDraftsSnapshot: Record<string, string> | null = null;
let draftsUnloadBound = false;

function writeDraftsToStorageNow(draftsByKey: Record<string, string>) {
  if (typeof window === "undefined") return;
  try {
    const entries = Object.entries(draftsByKey)
      .filter(([k, v]) => k && typeof v === "string" && v.trim().length > 0)
      .slice(-60);
    window.localStorage.setItem(
      INBOX_DRAFTS_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(entries))
    );
  } catch {
    // ignore storage quota errors
  }
}

function flushScheduledDraftsPersist() {
  if (draftsPersistTimer) {
    clearTimeout(draftsPersistTimer);
    draftsPersistTimer = null;
  }
  if (pendingDraftsSnapshot) {
    const snap = pendingDraftsSnapshot;
    pendingDraftsSnapshot = null;
    writeDraftsToStorageNow(snap);
  }
}

function scheduleDraftsPersist(draftsByKey: Record<string, string>) {
  if (typeof window === "undefined") return;
  pendingDraftsSnapshot = draftsByKey;
  if (!draftsUnloadBound) {
    draftsUnloadBound = true;
    window.addEventListener("beforeunload", flushScheduledDraftsPersist);
    window.addEventListener("pagehide", flushScheduledDraftsPersist);
  }
  if (draftsPersistTimer) clearTimeout(draftsPersistTimer);
  draftsPersistTimer = setTimeout(() => {
    draftsPersistTimer = null;
    if (pendingDraftsSnapshot) {
      const snap = pendingDraftsSnapshot;
      pendingDraftsSnapshot = null;
      writeDraftsToStorageNow(snap);
    }
  }, 350);
}

export function getDraftKey(
  convId: string | null | undefined,
  mode: InboxComposerMode
): string {
  return `${convId || ""}|${mode}`;
}

export const useInboxStore = create<InboxUiState>((set) => ({
  selectedId: null,
  mobilePane: "LIST",
  showRightDrawer: true,
  rightTab: "PROFILE",

  audienceTab: "CUSTOMERS",
  quickFilter: "ALL",
  teamFilter: "ALL",
  staffFilter: "ALL",
  searchQuery: "",
  bulkMode: false,
  selectedThreadIds: [],

  composerMode: "REPLY",
  draftsByKey: {},
  replyingToByConvId: {},
  stagedAttachmentsByConvId: {},
  replyingTo: null,
  stagedAttachment: null,
  stagedAttachments: [],
  pendingSendConfirm: null,
  highlightedMsgId: null,

  hydrateDraftsFromStorage: () => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(INBOX_DRAFTS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object") return;
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string" && v.length > 0) {
          cleaned[k] = v;
        }
      }
      set((s) => ({
        draftsByKey: { ...cleaned, ...s.draftsByKey },
      }));
    } catch {
      // ignore invalid storage payload
    }
  },

  initSelectedId: (id) =>
    set((s) => (s.selectedId === null ? { selectedId: id } : s)),

  setSelectedId: (selectedId) => set({ selectedId }),

  selectConversation: (id) =>
    set((s) => {
      if (s.selectedId === id) {
        return { mobilePane: "CHAT" };
      }
      const nextReplyingMap = s.selectedId
        ? { ...s.replyingToByConvId, [s.selectedId]: s.replyingTo }
        : s.replyingToByConvId;
      const nextStagedMap = s.selectedId
        ? { ...s.stagedAttachmentsByConvId, [s.selectedId]: s.stagedAttachments }
        : s.stagedAttachmentsByConvId;
      const restoredAtts = nextStagedMap[id] ?? [];
      const restoredReply = nextReplyingMap[id] ?? null;
      return {
        selectedId: id,
        mobilePane: "CHAT",
        composerMode: "REPLY",
        replyingToByConvId: nextReplyingMap,
        stagedAttachmentsByConvId: nextStagedMap,
        replyingTo: restoredReply,
        highlightedMsgId: null,
        stagedAttachments: restoredAtts,
        stagedAttachment: restoredAtts[0] ?? null,
        pendingSendConfirm: null,
      };
    }),

  setMobilePane: (mobilePane) => set({ mobilePane }),
  initShowRightDrawer: (showRightDrawer) => set({ showRightDrawer }),
  setShowRightDrawer: (next) =>
    set((s) => {
      const value = typeof next === "function" ? next(s.showRightDrawer) : next;
      try {
        if (typeof window !== "undefined") {
          window.localStorage.setItem(
            "cc_inbox_right_drawer",
            value ? "1" : "0"
          );
        }
      } catch {
        // ignore storage errors
      }
      return { showRightDrawer: value };
    }),
  setRightTab: (rightTab) => set({ rightTab }),

  setAudienceTab: (audienceTab) => set({ audienceTab }),
  setQuickFilter: (quickFilter) => set({ quickFilter }),
  setTeamFilter: (teamFilter) => set({ teamFilter }),
  setStaffFilter: (staffFilter) => set({ staffFilter }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setBulkMode: (next) =>
    set((s) => {
      const enabled = typeof next === "function" ? next(s.bulkMode) : next;
      return enabled ? { bulkMode: true } : { bulkMode: false, selectedThreadIds: [] };
    }),
  setSelectedThreadIds: (selectedThreadIds) => set({ selectedThreadIds }),
  toggleBulkThreadId: (id) =>
    set((s) => ({
      selectedThreadIds: s.selectedThreadIds.includes(id)
        ? s.selectedThreadIds.filter((x) => x !== id)
        : [...s.selectedThreadIds, id],
    })),
  clearBulkSelection: () => set({ selectedThreadIds: [] }),

  setComposerMode: (composerMode) => set({ composerMode }),
  setDraft: (convId, mode, next) =>
    set((s) => {
      const key = getDraftKey(convId, mode);
      const prev = s.draftsByKey[key] ?? "";
      const text = typeof next === "function" ? next(prev) : next;
      if (prev === text) return s;
      const nextDrafts = { ...s.draftsByKey };
      if (text) {
        nextDrafts[key] = text;
      } else {
        delete nextDrafts[key];
      }
      scheduleDraftsPersist(nextDrafts);
      return {
        draftsByKey: nextDrafts,
      };
    }),
  moveReplyDraftToNote: (convId, text) =>
    set((s) => {
      const nextDrafts = {
        ...s.draftsByKey,
        [getDraftKey(convId, "NOTE")]: text,
      };
      delete nextDrafts[getDraftKey(convId, "REPLY")];
      if (draftsPersistTimer) {
        clearTimeout(draftsPersistTimer);
        draftsPersistTimer = null;
      }
      pendingDraftsSnapshot = null;
      writeDraftsToStorageNow(nextDrafts);
      return {
        composerMode: "NOTE",
        draftsByKey: nextDrafts,
      };
    }),
  setReplyingTo: (replyingTo) =>
    set((s) => ({
      replyingTo,
      ...(s.selectedId
        ? {
            replyingToByConvId: {
              ...s.replyingToByConvId,
              [s.selectedId]: replyingTo,
            },
          }
        : {}),
    })),
  setStagedAttachment: (stagedAttachment) =>
    set((s) => {
      const nextAtts = stagedAttachment ? [stagedAttachment] : [];
      return {
        stagedAttachment,
        stagedAttachments: nextAtts,
        ...(s.selectedId
          ? {
              stagedAttachmentsByConvId: {
                ...s.stagedAttachmentsByConvId,
                [s.selectedId]: nextAtts,
              },
            }
          : {}),
      };
    }),
  setStagedAttachments: (stagedAttachments) =>
    set((s) => ({
      stagedAttachments,
      stagedAttachment: stagedAttachments[0] ?? null,
      ...(s.selectedId
        ? {
            stagedAttachmentsByConvId: {
              ...s.stagedAttachmentsByConvId,
              [s.selectedId]: stagedAttachments,
            },
          }
        : {}),
    })),
  setStagedAttachmentsForConv: (convId, atts) =>
    set((s) => {
      if (!convId) return s;
      const nextMap = { ...s.stagedAttachmentsByConvId, [convId]: atts };
      if (s.selectedId !== convId) {
        return { stagedAttachmentsByConvId: nextMap };
      }
      return {
        stagedAttachments: atts,
        stagedAttachment: atts[0] ?? null,
        stagedAttachmentsByConvId: nextMap,
      };
    }),
  addStagedAttachments: (atts) =>
    set((s) => {
      if (atts.length === 0) return s;
      const merged = [...s.stagedAttachments, ...atts];
      return {
        stagedAttachments: merged,
        stagedAttachment: merged[0] ?? null,
        ...(s.selectedId
          ? {
              stagedAttachmentsByConvId: {
                ...s.stagedAttachmentsByConvId,
                [s.selectedId]: merged,
              },
            }
          : {}),
      };
    }),
  addStagedAttachmentsForConv: (convId, atts) =>
    set((s) => {
      if (!convId || atts.length === 0) return s;
      const existing =
        s.selectedId === convId
          ? s.stagedAttachments
          : s.stagedAttachmentsByConvId[convId] ?? [];
      const merged = [...existing, ...atts];
      const nextMap = { ...s.stagedAttachmentsByConvId, [convId]: merged };
      if (s.selectedId !== convId) {
        return { stagedAttachmentsByConvId: nextMap };
      }
      return {
        stagedAttachments: merged,
        stagedAttachment: merged[0] ?? null,
        stagedAttachmentsByConvId: nextMap,
      };
    }),
  removeStagedAttachmentAt: (index) =>
    set((s) => {
      const next = s.stagedAttachments.filter((_, idx) => idx !== index);
      return {
        stagedAttachments: next,
        stagedAttachment: next[0] ?? null,
        ...(s.selectedId
          ? {
              stagedAttachmentsByConvId: {
                ...s.stagedAttachmentsByConvId,
                [s.selectedId]: next,
              },
            }
          : {}),
      };
    }),
  setPendingSendConfirm: (pendingSendConfirm) => set({ pendingSendConfirm }),
  setHighlightedMsgId: (highlightedMsgId) => set({ highlightedMsgId }),
  resetInboxState: () => {
    if (draftsPersistTimer) {
      clearTimeout(draftsPersistTimer);
      draftsPersistTimer = null;
    }
    pendingDraftsSnapshot = null;
    try {
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(INBOX_DRAFTS_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
    set({
      selectedId: null,
      mobilePane: "LIST",
      bulkMode: false,
      selectedThreadIds: [],
      replyingTo: null,
      replyingToByConvId: {},
      stagedAttachment: null,
      stagedAttachments: [],
      stagedAttachmentsByConvId: {},
      draftsByKey: {},
      pendingSendConfirm: null,
      highlightedMsgId: null,
    });
  },
}));
