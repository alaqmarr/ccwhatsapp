"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import type { NormalizedMessageMedia } from "@/components/media-tools/types";
import type { NewChatModalMode } from "@/components/NewChatTemplateModal";
import type {
  ApprovedTemplateOption,
  ChatMessage,
  ConversationDetailBundle,
  InitialInboxPayload,
  QuickReplyItem,
  StaffOption,
  TeamMemberPhotoEntry,
  TeamOption,
} from "@/lib/inbox-server-data";
import { mergeChatAndVaultSharedMedia } from "./inbox-helpers";
import type { MyLeadItem } from "@/lib/leads-types";
import {
  getDraftKey,
  type InboxQuickFilter,
  MY_LEADS_THREAD_ID,
  useInboxStore,
} from "@/lib/inbox-store";
import {
  normalizeInboxAudienceTab,
  normalizeInboxQuickFilter,
} from "@/lib/inbox-filter-helpers";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
  useUrlParamState,
} from "@/lib/url-state";
import { inboxKeys } from "@/lib/inbox-queries";
import { useInboxRealtimeAndData } from "./useInboxRealtimeAndData";
import { useInboxComposerHelpers } from "./useInboxComposerHelpers";
import { useInboxMessagingActions } from "./useInboxMessagingActions";
import { useInboxWorkflowActions } from "./useInboxWorkflowActions";
import { InboxSidebarPane } from "./InboxSidebarPane";
import { InboxConversationPane } from "./InboxConversationPane";
import { InboxRightDrawer } from "./InboxRightDrawer";
import { InboxModalsHost } from "./InboxModalsHost";

export function InboxClient({
  initialData,
  emptyChatSlot,
}: {
  initialData: InitialInboxPayload;
  emptyChatSlot?: React.ReactNode;
}) {
  const storeSelectedId = useInboxStore((s) => s.selectedId);
  const [hasHydratedSelection, setHasHydratedSelection] = useState(false);
  const hasHydratedSelectionRef = useRef(false);
  const selectedId = hasHydratedSelection
    ? storeSelectedId
    : initialData.initialSelectedId;
  const initSelectedId = useInboxStore((s) => s.initSelectedId);
  const setSelectedId = useInboxStore((s) => s.setSelectedId);
  const selectConversationInStore = useInboxStore((s) => s.selectConversation);

  const mobilePane = useInboxStore((s) => s.mobilePane);
  const setMobilePane = useInboxStore((s) => s.setMobilePane);
  const showRightDrawer = useInboxStore((s) => s.showRightDrawer);
  const initShowRightDrawer = useInboxStore((s) => s.initShowRightDrawer);
  const setShowRightDrawer = useInboxStore((s) => s.setShowRightDrawer);
  const setQuickFilter = useInboxStore((s) => s.setQuickFilter);
  const audienceTab = useInboxStore((s) => s.audienceTab);
  const setAudienceTab = useInboxStore((s) => s.setAudienceTab);
  const quickFilter = useInboxStore((s) => s.quickFilter);
  const teamFilter = useInboxStore((s) => s.teamFilter);
  const setTeamFilter = useInboxStore((s) => s.setTeamFilter);
  const staffFilter = useInboxStore((s) => s.staffFilter);
  const setStaffFilter = useInboxStore((s) => s.setStaffFilter);
  const searchQuery = useInboxStore((s) => s.searchQuery);
  const setSearchQuery = useInboxStore((s) => s.setSearchQuery);
  const bulkMode = useInboxStore((s) => s.bulkMode);
  const setBulkMode = useInboxStore((s) => s.setBulkMode);
  const selectedThreadIds = useInboxStore((s) => s.selectedThreadIds);
  const setSelectedThreadIds = useInboxStore((s) => s.setSelectedThreadIds);
  const toggleBulkThreadId = useInboxStore((s) => s.toggleBulkThreadId);

  const [teams, setTeams] = useState<TeamOption[]>(initialData.teams);
  const [staffList] = useState<StaffOption[]>(initialData.staffList);
  const teamPhotos: TeamMemberPhotoEntry[] = initialData.teamPhotos || [];
  const [templates] = useState<ApprovedTemplateOption[]>(initialData.templates);
  const [customQuickReplies, setCustomQuickReplies] = useState<QuickReplyItem[]>(
    initialData.quickReplies || []
  );
  const [showQuickRepliesModal, setShowQuickRepliesModal] = useState(false);

  const isAdminOrSuperadmin =
    initialData.currentUserRole === "DEV" ||
    initialData.currentUserRole === "SUPERADMIN" ||
    initialData.currentUserRole === "ADMIN" ||
    initialData.currentUserRole === "MANAGER";
  const canUseChatFilters = initialData.canUseChatFilters;

  const composerMode = useInboxStore((s) => s.composerMode);
  const setComposerMode = useInboxStore((s) => s.setComposerMode);
  const setDraft = useInboxStore((s) => s.setDraft);
  const moveReplyDraftToNote = useInboxStore((s) => s.moveReplyDraftToNote);
  const getReplyText = useCallback(() => {
    const st = useInboxStore.getState();
    const targetId = hasHydratedSelectionRef.current
      ? st.selectedId
      : initialData.initialSelectedId;
    return st.draftsByKey[getDraftKey(targetId, st.composerMode)] ?? "";
  }, [initialData.initialSelectedId]);
  const setReplyText = useCallback(
    (next: string | ((prev: string) => string)) => {
      const st = useInboxStore.getState();
      const targetId = hasHydratedSelectionRef.current
        ? st.selectedId
        : initialData.initialSelectedId;
      const targetMode = st.composerMode;
      setDraft(targetId, targetMode, next);
    },
    [initialData.initialSelectedId, setDraft]
  );
  const replyingTo = useInboxStore((s) => s.replyingTo);
  const setReplyingTo = useInboxStore((s) => s.setReplyingTo);
  const highlightedMsgId = useInboxStore((s) => s.highlightedMsgId);
  const setHighlightedMsgId = useInboxStore((s) => s.setHighlightedMsgId);
  const stagedAttachment = useInboxStore((s) => s.stagedAttachment);
  const setStagedAttachment = useInboxStore((s) => s.setStagedAttachment);
  const stagedAttachments = useInboxStore((s) => s.stagedAttachments);
  const setStagedAttachments = useInboxStore((s) => s.setStagedAttachments);
  const addStagedAttachments = useInboxStore((s) => s.addStagedAttachments);
  const removeStagedAttachmentAt = useInboxStore(
    (s) => s.removeStagedAttachmentAt
  );
  const pendingSendConfirm = useInboxStore((s) => s.pendingSendConfirm);
  const setPendingSendConfirm = useInboxStore((s) => s.setPendingSendConfirm);

  const [toast, setToast] = useState("");
  const [showResolveModal, setShowResolveModal] = useState(false);
  const [resolveSummary, setResolveSummary] = useState("");
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [assignTeamId, setAssignTeamId] = useState("team_sales");
  const [assignStaffId, setAssignStaffId] = useState("");
  const [assignTier, setAssignTier] = useState<"P0" | "P1" | "P2">("P0");
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [newChatInitialMode, setNewChatInitialMode] =
    useState<NewChatModalMode>("TEMPLATE");
  const [simPhone, setSimPhone] = useState("");
  const [simName, setSimName] = useState("");
  const [showNoteForNonOwner, setShowNoteForNonOwner] = useState(false);
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [showAttachmentPicker, setShowAttachmentPicker] = useState(false);
  const [showLocationPopover, setShowLocationPopover] = useState(false);
  const [previewMedia, setPreviewMedia] =
    useState<NormalizedMessageMedia | null>(null);

  const lastDraftChatRef = useRef<string | null>(
    initialData.initialSelectedId || null
  );
  const lastAppliedNavKeyRef = useRef<string | null>(null);
  const [inboxUrlHydrated, setInboxUrlHydrated] = useState(false);
  const inboxFromPopstateRef = useRef(false);
  const pushedMobileChatCountRef = useRef(0);
  const pushedMobileInfoRef = useRef(false);
  const skipNextFilterClearRef = useRef(false);
  const prevFilterSigRef = useRef<string | null>(null);
  const timelineScrollRef = useRef<((msgId: string) => void) | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const unreadCountOnOpenRef = useRef<{ convId: string | null; count: number }>({
    convId: initialData.initialSelectedId || null,
    count:
      initialData.threads.find((c) => c.id === initialData.initialSelectedId)
        ?.unreadCount || 0,
  });
  const [unreadDividerCount, setUnreadDividerCount] = useState<number>(
    unreadCountOnOpenRef.current.count
  );
  const [correctAiDraft, setCorrectAiDraft] = useState<{
    title: string;
    customerQuestion: string;
    doNotSay: string;
    idealAnswer: string;
    saving: boolean;
  } | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast("");
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const syncProfileFields = useCallback((bundle: ConversationDetailBundle) => {
    setShowNoteForNonOwner(false);
    setResolveSummary(
      bundle.acrio?.resolutionDraft ||
        `Resolved enquiry with ${bundle.conversation.customerName}.`
    );
  }, []);

  const rt = useInboxRealtimeAndData({
    initialData,
    selectedId,
    setSelectedId,
    setMobilePane,
    setTeams,
    setComposerMode,
    setTemplateDialogOpen,
    setReplyText,
    composerInputRef,
    syncProfileFields,
    showToast,
  });

  useEffect(() => {
    useInboxStore.getState().hydrateDraftsFromStorage();
    try {
      const savedDrawer = window.localStorage.getItem("cc_inbox_right_drawer");
      if (savedDrawer === "0") {
        initShowRightDrawer(false);
      } else if (savedDrawer === "1") {
        initShowRightDrawer(true);
      } else if (window.innerWidth >= 1024 && window.innerWidth < 1440) {
        initShowRightDrawer(false);
      }
    } catch {
      // ignore storage errors
    }
  }, [initShowRightDrawer]);

  useEffect(() => {
    const navKey = `${initialData.requestedChatId || ""}|${initialData.initialFilter || ""}|${initialData.initialAudienceTab || ""}`;
    if (lastAppliedNavKeyRef.current !== navKey) {
      lastAppliedNavKeyRef.current = navKey;
      const curStore = useInboxStore.getState();
      const targetAudience = initialData.initialAudienceTab || "CUSTOMERS";
      const targetFilter =
        targetAudience === "STAFF_ADMIN"
          ? initialData.initialFilter || "ALL"
          : !canUseChatFilters
          ? "MINE"
          : initialData.initialFilter || "ALL";
      const resetSearch = Boolean(
        targetAudience === "STAFF_ADMIN" || initialData.initialFilter
      );
      const targetSearch = resetSearch ? "" : curStore.searchQuery;
      const filterWillChange =
        targetAudience !== curStore.audienceTab ||
        targetFilter !== curStore.quickFilter ||
        curStore.teamFilter !== "ALL" ||
        curStore.staffFilter !== "ALL" ||
        targetSearch.trim() !== curStore.searchQuery.trim();
      if (filterWillChange) {
        skipNextFilterClearRef.current = true;
      }

      setAudienceTab(targetAudience);
      if (initialData.initialFilter && (targetAudience === "STAFF_ADMIN" || canUseChatFilters)) {
        setQuickFilter(initialData.initialFilter);
      } else {
        setQuickFilter(targetFilter);
      }
      setTeamFilter("ALL");
      setStaffFilter("ALL");
      if (resetSearch) {
        setSearchQuery("");
      }

      if (initialData.initialSelectedId) {
        selectConversationInStore(initialData.initialSelectedId);
        const nextUnread =
          initialData.threads.find((t) => t.id === initialData.initialSelectedId)?.unreadCount || 0;
        unreadCountOnOpenRef.current = { convId: initialData.initialSelectedId, count: nextUnread };
        setUnreadDividerCount(nextUnread);
      } else {
        setSelectedId(null);
        unreadCountOnOpenRef.current = { convId: null, count: 0 };
        setUnreadDividerCount(0);
      }
      rt.selectedIdRef.current = initialData.initialSelectedId;
      setMobilePane(initialData.initialSelectedId ? "CHAT" : "LIST");
      hasHydratedSelectionRef.current = true;
      setHasHydratedSelection(true);
    } else if (!hasHydratedSelectionRef.current) {
      initSelectedId(initialData.initialSelectedId);
      hasHydratedSelectionRef.current = true;
      setHasHydratedSelection(true);
    }
    if (initialData.initialSelectedId && initialData.initialDetail) {
      rt.queryClient.setQueryData(
        inboxKeys.detail(initialData.initialSelectedId),
        (existing: ConversationDetailBundle | undefined) =>
          existing ?? initialData.initialDetail ?? undefined
      );
    }
  }, [
    canUseChatFilters,
    initialData.requestedChatId,
    initialData.initialFilter,
    initialData.initialAudienceTab,
    initialData.initialSelectedId,
    initialData.initialDetail,
    rt.queryClient,
    initSelectedId,
    selectConversationInStore,
    setSelectedId,
    setMobilePane,
    setAudienceTab,
    setQuickFilter,
    setTeamFilter,
    setStaffFilter,
    setSearchQuery,
  ]);

  useEffect(() => {
    if (lastDraftChatRef.current !== (selectedId || null)) {
      lastDraftChatRef.current = selectedId || null;
      setTemplateDialogOpen(false);
      setShowAttachmentPicker(false);
      setShowLocationPopover(false);
    }
  }, [selectedId]);

  const { detail, queryClient } = rt;
  const activeConv = detail?.conversation || null;
  const selectedThreadSummary = useMemo(
    () =>
      selectedId ? rt.threads.find((t) => t.id === selectedId) || null : null,
    [rt.threads, selectedId]
  );
  const messages = detail?.messages || [];

  const internalNotes = useMemo(
    () => messages.filter((m) => m.messageType === "INTERNAL_NOTE"),
    [messages]
  );
  const unifiedSharedMedia = useMemo(
    () =>
      mergeChatAndVaultSharedMedia(
        messages,
        detail?.sharedMediaVault,
        activeConv?.customerPhone || ""
      ),
    [messages, detail?.sharedMediaVault, activeConv?.customerPhone]
  );

  const isAcrioHandling = activeConv?.assignedStaffId === "ACRIO";
  const activeCollaborators = useMemo(
    () => activeConv?.collaborators || [],
    [activeConv?.collaborators]
  );
  const isOwnerOfActiveChat = Boolean(
    activeConv && activeConv.assignedStaffId === initialData.currentUserId
  );
  const isCollaboratorOfActiveChat = Boolean(
    activeConv &&
      activeCollaborators.some((c) => c.staffId === initialData.currentUserId)
  );
  const isAssignedToCurrentUser = Boolean(
    activeConv && (isOwnerOfActiveChat || isCollaboratorOfActiveChat)
  );
  const effectiveWindowExpiresAt = useMemo(() => {
    const candidates = [
      activeConv?.windowExpiresAt,
      selectedThreadSummary?.windowExpiresAt,
    ];
    let bestStr: string | null = null;
    let bestMs = -Infinity;
    for (const c of candidates) {
      if (!c) continue;
      const ms = new Date(String(c)).getTime();
      if (Number.isFinite(ms) && ms > bestMs) {
        bestMs = ms;
        bestStr = String(c);
      }
    }
    return bestStr;
  }, [activeConv?.windowExpiresAt, selectedThreadSummary?.windowExpiresAt]);

  const isWindowOpen = Boolean(
    effectiveWindowExpiresAt &&
      new Date(effectiveWindowExpiresAt).getTime() > rt.nowMs
  );

  useEffect(() => {
    if (!activeConv) return;
    if (!isWindowOpen && composerMode === "REPLY") {
      setComposerMode("TEMPLATE");
    }
  }, [activeConv, isWindowOpen, composerMode, setComposerMode]);
  const hasUnreadOutboundByCustomer = useMemo(
    () =>
      messages.some(
        (m) =>
          m.direction === "OUTBOUND" &&
          (m.deliveryStatus === "SENT" || m.deliveryStatus === "DELIVERED")
      ),
    [messages]
  );

  const handleSelectConversation = useCallback((convId: string) => {
    const isMobileViewport =
      typeof window !== "undefined" && window.innerWidth < 1024;
    setMobilePane("CHAT");
    if (convId === MY_LEADS_THREAD_ID) {
      if (useInboxStore.getState().audienceTab !== "CUSTOMERS") {
        skipNextFilterClearRef.current = true;
      }
      setAudienceTab("CUSTOMERS");
      selectConversationInStore(MY_LEADS_THREAD_ID);
      rt.selectedIdRef.current = MY_LEADS_THREAD_ID;
      if (!inboxFromPopstateRef.current) {
        if (isMobileViewport) {
          pushedMobileChatCountRef.current += 1;
        }
        syncUrlParams(
          { chat: MY_LEADS_THREAD_ID, pane: isMobileViewport ? "chat" : null },
          "push"
        );
      }
      rt.refreshMyLeads();
      return;
    }
    const targetThread = rt.threads.find((t) => t.id === convId);
    if (targetThread) {
      const nextTab = targetThread.isInternalTeamChat ? "STAFF_ADMIN" : "CUSTOMERS";
      if (useInboxStore.getState().audienceTab !== nextTab) {
        skipNextFilterClearRef.current = true;
      }
      setAudienceTab(nextTab);
    }
    if (convId === selectedId && (detail || rt.syncingThread)) return;
    const nextUnread = targetThread?.unreadCount || 0;
    unreadCountOnOpenRef.current = { convId, count: nextUnread };
    setUnreadDividerCount(nextUnread);
    selectConversationInStore(convId);
    rt.selectedIdRef.current = convId;
    if (!inboxFromPopstateRef.current) {
      const hadModalOpen = Boolean(getClientSearchParams().get("modal"));
      if (isMobileViewport) {
        pushedMobileChatCountRef.current += 1;
      }
      syncUrlParams(
        {
          chat: convId,
          pane: isMobileViewport ? "chat" : null,
          ...(hadModalOpen ? { modal: null } : {}),
        },
        hadModalOpen ? "replace" : "push"
      );
    }
    const cached = queryClient.getQueryData<ConversationDetailBundle>(
      inboxKeys.detail(convId)
    );
    if (cached) {
      rt.lastSyncedProfileConvIdRef.current = convId;
      syncProfileFields(cached);
    } else {
      rt.lastSyncedProfileConvIdRef.current = null;
    }
    const detailState = queryClient.getQueryState(inboxKeys.detail(convId));
    const isFreshCached =
      Boolean(cached) &&
      Boolean(detailState?.dataUpdatedAt) &&
      Date.now() - Number(detailState?.dataUpdatedAt || 0) < 8_000;
    if (!isFreshCached) {
      void queryClient.invalidateQueries({ queryKey: inboxKeys.detail(convId) });
    }
  }, [detail, queryClient, rt, selectConversationInStore, selectedId, setAudienceTab, setMobilePane, syncProfileFields]);

  const closingToMobileListRef = useRef(false);

  const handleMobileBackToList = useCallback(() => {
    if (typeof window !== "undefined" && pushedMobileChatCountRef.current > 0) {
      pushedMobileChatCountRef.current = Math.max(
        0,
        pushedMobileChatCountRef.current - 1
      );
      closingToMobileListRef.current = true;
      window.history.back();
      return;
    }
    closingToMobileListRef.current = false;
    setSelectedId(null);
    rt.selectedIdRef.current = null;
    setMobilePane("LIST");
    syncUrlParams({ chat: null, pane: null, modal: null }, "replace");
  }, [rt, setMobilePane, setSelectedId]);

  const handleMobileBackToChat = useCallback(() => {
    if (typeof window !== "undefined" && pushedMobileInfoRef.current) {
      pushedMobileInfoRef.current = false;
      window.history.back();
      return;
    }
    setMobilePane("CHAT");
    syncUrlParams({ pane: "chat" }, "replace");
  }, [setMobilePane]);

  const handleSelectQuickFilter = useCallback(
    (nextFilter: InboxQuickFilter) => {
      const cur = useInboxStore.getState();
      const nextSig = `${cur.audienceTab}|${nextFilter}|${cur.teamFilter}|${cur.staffFilter}|${cur.searchQuery.trim()}`;
      prevFilterSigRef.current = nextSig;
      if (rt.selectedIdRef.current !== null || selectedId !== null) {
        setSelectedId(null);
        rt.selectedIdRef.current = null;
      }
      setMobilePane("LIST");
      setQuickFilter(nextFilter);
      syncUrlParams(
        {
          chat: null,
          convo: null,
          conversation: null,
          conversationId: null,
          id: null,
          pane: null,
          modal: null,
          q: cur.searchQuery.trim() || null,
          tab: cur.audienceTab === "STAFF_ADMIN" ? "staff" : null,
          filter: nextFilter,
        },
        "replace"
      );
    },
    [rt, selectedId, setMobilePane, setQuickFilter, setSelectedId]
  );

  const activeInboxModal: string | null = showAssignModal
    ? "assign"
    : showResolveModal
    ? "resolve"
    : templateDialogOpen
    ? "template"
    : showNewChatModal
    ? "new_chat"
    : showQuickRepliesModal
    ? "quick_replies"
    : null;

  const restoreInboxModal = useCallback((nextModal: string | null) => {
    setShowAssignModal(nextModal === "assign");
    setShowResolveModal(nextModal === "resolve");
    setTemplateDialogOpen(nextModal === "template");
    setShowNewChatModal(nextModal === "new_chat");
    setShowQuickRepliesModal(nextModal === "quick_replies");
  }, []);

  useUrlParamState("modal", activeInboxModal, restoreInboxModal, {
    mode: "push",
    closeMode: "replace",
    skipInitialSync: true,
  });

  useEffect(() => {
    const sp = getClientSearchParams();
    const urlQ = sp.get("q");
    if (urlQ && urlQ.trim()) {
      skipNextFilterClearRef.current = true;
      setSearchQuery(urlQ);
    }
    const urlPane = (sp.get("pane") || "").toLowerCase();
    const urlChat = sp.get("chat");
    if (urlChat === MY_LEADS_THREAD_ID) {
      selectConversationInStore(MY_LEADS_THREAD_ID);
      rt.selectedIdRef.current = MY_LEADS_THREAD_ID;
      setMobilePane("CHAT");
      if (urlPane === "info") {
        syncUrlParams({ pane: "chat" }, "replace");
      }
      rt.refreshMyLeads();
    } else if (urlChat && !initialData.initialSelectedId) {
      syncUrlParams({ chat: null, pane: null }, "replace");
    } else if (urlChat || initialData.initialSelectedId) {
      if (urlPane === "info") {
        setMobilePane("INFO");
      } else if (urlPane === "chat") {
        setMobilePane("CHAT");
      }
    }
    if (sp.get("convo") || sp.get("conversation") || sp.get("conversationId")) {
      syncUrlParams({ convo: null, conversation: null, conversationId: null }, "replace");
    }
    setInboxUrlHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  usePopstateSync((params) => {
    inboxFromPopstateRef.current = true;
    const urlTab =
      normalizeInboxAudienceTab(params.get("tab") ?? undefined) ?? "CUSTOMERS";
    const urlFilter =
      normalizeInboxQuickFilter(params.get("filter") ?? undefined) ??
      (urlTab === "STAFF_ADMIN" || canUseChatFilters ? "ALL" : "MINE");
    const urlQ = params.get("q") || "";
    const curStore = useInboxStore.getState();
    if (
      urlTab !== curStore.audienceTab ||
      ((canUseChatFilters || urlTab === "STAFF_ADMIN") && urlFilter !== curStore.quickFilter) ||
      urlQ !== curStore.searchQuery
    ) {
      skipNextFilterClearRef.current = true;
    }
    setAudienceTab(urlTab);
    if (canUseChatFilters || urlTab === "STAFF_ADMIN") {
      setQuickFilter(urlFilter);
    }
    setSearchQuery(urlQ);

    const forceMobileList = closingToMobileListRef.current;
    closingToMobileListRef.current = false;
    if (forceMobileList) {
      pushedMobileChatCountRef.current = 0;
      pushedMobileInfoRef.current = false;
      setSelectedId(null);
      rt.selectedIdRef.current = null;
      setMobilePane("LIST");
      if (params.get("chat") || params.get("pane") || params.get("modal")) {
        syncUrlParams({ chat: null, pane: null, modal: null }, "replace");
      }
      setTimeout(() => {
        inboxFromPopstateRef.current = false;
      }, 0);
      return;
    }

    const urlChat = params.get("chat");
    if (urlChat && urlChat !== selectedId) {
      if (urlChat === MY_LEADS_THREAD_ID) {
        unreadCountOnOpenRef.current = { convId: MY_LEADS_THREAD_ID, count: 0 };
        setUnreadDividerCount(0);
        selectConversationInStore(MY_LEADS_THREAD_ID);
        rt.selectedIdRef.current = MY_LEADS_THREAD_ID;
      } else {
        const nextUnread = rt.threads.find((t) => t.id === urlChat)?.unreadCount || 0;
        unreadCountOnOpenRef.current = { convId: urlChat, count: nextUnread };
        setUnreadDividerCount(nextUnread);
        selectConversationInStore(urlChat);
        rt.selectedIdRef.current = urlChat;
        void queryClient.invalidateQueries({
          queryKey: inboxKeys.detail(urlChat),
        });
      }
    } else if (!urlChat && selectedId !== null) {
      unreadCountOnOpenRef.current = { convId: null, count: 0 };
      setUnreadDividerCount(0);
      setSelectedId(null);
      rt.selectedIdRef.current = null;
    }
    if (!urlChat) {
      pushedMobileChatCountRef.current = 0;
    }

    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      const urlPane = (params.get("pane") || "").toLowerCase();
      if (urlPane === "info") {
        setMobilePane("INFO");
      } else if (urlPane === "chat" || urlChat) {
        pushedMobileInfoRef.current = false;
        setMobilePane("CHAT");
      } else {
        pushedMobileInfoRef.current = false;
        setMobilePane("LIST");
      }
    }

    setTimeout(() => {
      inboxFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!inboxUrlHydrated || inboxFromPopstateRef.current) return;
    if (typeof window === "undefined") return;
    if (window.innerWidth >= 1024) {
      syncUrlParams({ pane: null }, "replace");
      return;
    }
    if (mobilePane === "INFO") {
      pushedMobileInfoRef.current = syncUrlParams({ pane: "info" }, "push");
    } else if (mobilePane === "CHAT") {
      pushedMobileInfoRef.current = false;
      syncUrlParams({ pane: "chat" }, "replace");
    } else {
      pushedMobileInfoRef.current = false;
      syncUrlParams({ pane: null }, "replace");
    }
  }, [mobilePane]);

  useEffect(() => {
    const filterSig = `${audienceTab}|${quickFilter}|${teamFilter}|${staffFilter}|${searchQuery.trim()}`;
    if (!inboxUrlHydrated || inboxFromPopstateRef.current) {
      prevFilterSigRef.current = filterSig;
      skipNextFilterClearRef.current = false;
      return;
    }
    if (prevFilterSigRef.current === null) {
      prevFilterSigRef.current = filterSig;
      skipNextFilterClearRef.current = false;
      return;
    }
    if (prevFilterSigRef.current === filterSig) {
      skipNextFilterClearRef.current = false;
      return;
    }
    prevFilterSigRef.current = filterSig;

    if (skipNextFilterClearRef.current) {
      skipNextFilterClearRef.current = false;
      return;
    }

    const defaultFilter =
      audienceTab === "STAFF_ADMIN" || canUseChatFilters ? "ALL" : "MINE";
    if (rt.selectedIdRef.current !== null) {
      setSelectedId(null);
      rt.selectedIdRef.current = null;
      setMobilePane("LIST");
    }
    syncUrlParams(
      {
        chat: null,
        convo: null,
        conversation: null,
        conversationId: null,
        id: null,
        pane: null,
        modal: null,
        tab: audienceTab === "STAFF_ADMIN" ? "staff" : null,
        filter: quickFilter !== defaultFilter ? quickFilter : null,
      },
      "replace"
    );
  }, [
    audienceTab,
    canUseChatFilters,
    inboxUrlHydrated,
    quickFilter,
    rt.selectedIdRef,
    searchQuery,
    setMobilePane,
    setSelectedId,
    staffFilter,
    teamFilter,
  ]);

  useEffect(() => {
    if (!inboxUrlHydrated || inboxFromPopstateRef.current) return;
    const timer = window.setTimeout(() => {
      syncUrlParams({ q: searchQuery.trim() || null }, "replace");
    }, 250);
    return () => window.clearTimeout(timer);
  }, [inboxUrlHydrated, searchQuery]);

  useEffect(() => {
    const onOpenChat = (ev: Event) => {
      const cid = (ev as CustomEvent<{ conversationId?: string }>).detail
        ?.conversationId;
      if (cid) handleSelectConversation(cid);
    };
    window.addEventListener("cc:open-chat", onOpenChat);
    return () => window.removeEventListener("cc:open-chat", onOpenChat);
  }, [handleSelectConversation]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.key.toLowerCase() === "u") {
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        ev.preventDefault();
        const candidates = rt.filteredThreads.filter(
          (t) =>
            !t.isInternalTeamChat &&
            (t.unreadCount > 0 || t.status === "OPEN")
        );
        if (candidates.length === 0) {
          showToast("All open chats are caught up right now.");
          return;
        }
        const curIdx = candidates.findIndex((t) => t.id === selectedId);
        const next = candidates[(curIdx + 1) % candidates.length] || candidates[0];
        if (next && next.id !== selectedId) {
          handleSelectConversation(next.id);
        } else {
          showToast("No other chat needing reply in this list.");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSelectConversation, rt.filteredThreads, selectedId, showToast]);

  const openCorrectAiModal = useCallback(
    (aiMsg: ChatMessage) => {
      const idx = messages.findIndex((x) => x.id === aiMsg.id);
      let prevInbound = "";
      for (let i = idx - 1; i >= 0; i--) {
        const cand = messages[i];
        if (cand && cand.direction === "INBOUND" && cand.body.trim()) {
          prevInbound = cand.body.trim();
          break;
        }
      }
      const cleanQuestion = prevInbound || `Customer enquiry (${activeConv?.customerName || "WhatsApp"})`;
      const previewLabel = cleanQuestion.replace(/\s+/g, " ").slice(0, 48);
      setCorrectAiDraft({
        title: `Correction: ${previewLabel}`,
        customerQuestion: cleanQuestion,
        doNotSay: aiMsg.body.trim().slice(0, 350),
        idealAnswer: "",
        saving: false,
      });
    },
    [activeConv?.customerName, messages]
  );

  const handleSaveAiCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!correctAiDraft || correctAiDraft.saving) return;
    if (!correctAiDraft.idealAnswer.trim()) {
      showToast("Please write the correct reply ACRIO should give next time.");
      return;
    }
    setCorrectAiDraft((prev) => (prev ? { ...prev, saving: true } : prev));
    try {
      const res = await fetch("/api/ai-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_example",
          title: correctAiDraft.title.trim() || "Inbox AI Correction",
          category: "Inbox Correction",
          guidanceType: "FIXED_ANSWER",
          customerQuestion: correctAiDraft.customerQuestion.trim(),
          idealAnswer: correctAiDraft.idealAnswer.trim(),
          doNotSay: correctAiDraft.doNotSay.trim(),
          priority: "HIGH",
          isEnabled: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        showToast(data?.error || "Could not save training correction.");
        setCorrectAiDraft((prev) => (prev ? { ...prev, saving: false } : prev));
        return;
      }
      setCorrectAiDraft(null);
      showToast("Saved to ACRIO training. Future replies will use this answer.");
    } catch {
      showToast("Network error while saving AI correction.");
      setCorrectAiDraft((prev) => (prev ? { ...prev, saving: false } : prev));
    }
  };

  async function handleUpdateLeadStatus(
    callQueueId: string,
    status: "IN_PROGRESS" | "RESOLVED"
  ) {
    const res = await fetch("/api/call-queue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: status === "RESOLVED" ? "resolve" : "pick_up",
        id: callQueueId,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      showToast(data?.error || "Could not update lead status.");
      return;
    }
    rt.refreshMyLeads();
    showToast(status === "RESOLVED" ? "Lead marked as done." : "Lead picked up.");
  }

  async function handleForwardLead(
    lead: MyLeadItem,
    targetStaffId: string
  ): Promise<boolean> {
    try {
      const res = await fetch("/api/leads/forward", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leadId: lead.id,
          targetStaffId,
          conversationId: lead.conversationId || "",
          customerName: lead.customerName,
          customerPhone: lead.customerPhone,
          title: lead.title,
          body: lead.body,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        showToast(data?.error || "Could not forward lead.");
        return false;
      }
      rt.refreshMyLeads();
      void rt.refreshThreadsSilently();
      showToast(data.message || `Lead forwarded to ${data.assignedStaffName}.`);
      return true;
    } catch {
      showToast("Network error while forwarding lead.");
      return false;
    }
  }

  const isMyLeadsSelected = selectedId === MY_LEADS_THREAD_ID;
  const latestMyLead =
    rt.myLeads.length > 0 ? rt.myLeads[rt.myLeads.length - 1] : null;
  const myLeadsPreview = latestMyLead
    ? `${latestMyLead.customerName}: ${latestMyLead.body || latestMyLead.title}`.slice(
        0,
        90
      )
    : "";
  const myLeadsLatestAt = latestMyLead ? latestMyLead.createdAt : null;

  const handleOpenNewChatWithPhone = useCallback((phone: string) => {
    setSimPhone(phone);
    setSimName("");
    setNewChatInitialMode("TEMPLATE");
    setShowNewChatModal(true);
  }, []);

  const helpers = useInboxComposerHelpers({
    detail,
    messages,
    selectedId,
    composerMode,
    setComposerMode,
    setReplyText,
    setReplyingTo,
    setHighlightedMsgId,
    moveReplyDraftToNote,
    composerInputRef,
    timelineScrollRef,
    customQuickReplies,
    showToast,
  });

  const msgActions = useInboxMessagingActions({
    selectedId,
    detail,
    currentUserName: initialData.currentUserName,
    staffList,
    composerMode,
    setComposerMode,
    getReplyText,
    replyingTo,
    setReplyingTo,
    stagedAttachment,
    setStagedAttachment,
    stagedAttachments,
    setStagedAttachments,
    setDraft,
    setPendingSendConfirm,
    setShowAttachmentPicker,
    setTemplateDialogOpen,
    setShowTrackPopover: helpers.setShowTrackPopover,
    setShowLocationPopover,
    trackOrderId: helpers.trackOrderId,
    trackBrand: helpers.trackBrand,
    trackProviderKey: helpers.trackProviderKey,
    trackAwbNumber: helpers.trackAwbNumber,
    trackProviderUrl: helpers.trackProviderUrl,
    trackButtonLabel: helpers.trackButtonLabel,
    trackMessageText: helpers.trackMessageText,
    resolveActiveVerifiedLocation: helpers.resolveActiveVerifiedLocation,
    buildVerifiedLocationMessageText: helpers.buildVerifiedLocationMessageText,
    optimisticSeqRef: rt.optimisticSeqRef,
    appendOptimisticMessage: rt.appendOptimisticMessage,
    patchOptimisticMessage: rt.patchOptimisticMessage,
    removeOptimisticMessage: rt.removeOptimisticMessage,
    fetchAndCacheDetail: rt.fetchAndCacheDetail,
    refreshThreadsSilently: rt.refreshThreadsSilently,
    scheduleThreadsRefresh: rt.scheduleThreadsRefresh,
    showToast,
    moveDraftToNote: helpers.moveDraftToNote,
    effectiveWindowExpiresAt,
    effectiveNowMs: rt.nowMs,
  });

  const onAfterMarkUnreadCb = useCallback(
    (convId: string) => {
      void queryClient.cancelQueries({ queryKey: inboxKeys.detail(convId) });
      if (rt.selectedIdRef.current === convId || selectedId === convId) {
        setSelectedId(null);
        rt.selectedIdRef.current = null;
        setMobilePane("LIST");
        syncUrlParams({ chat: null, pane: null }, "replace");
      }
    },
    [queryClient, rt.selectedIdRef, selectedId, setMobilePane, setSelectedId]
  );

  const wfActions = useInboxWorkflowActions({
    queryClient,
    selectedId,
    detail,
    currentUserId: initialData.currentUserId,
    currentUserName: initialData.currentUserName,
    teams,
    staffList,
    selectedThreadIds,
    setSelectedThreadIds,
    setBulkMode,
    assignTeamId,
    assignStaffId,
    assignTier,
    resolveSummary,
    setShowAssignModal,
    setShowResolveModal,
    setShowNoteForNonOwner,
    optimisticSeqRef: rt.optimisticSeqRef,
    appendOptimisticMessage: rt.appendOptimisticMessage,
    patchOptimisticMessage: rt.patchOptimisticMessage,
    fetchAndCacheDetail: rt.fetchAndCacheDetail,
    refreshThreadsSilently: rt.refreshThreadsSilently,
    onAfterMarkUnread: onAfterMarkUnreadCb,
    showToast,
  });

  const handleRefreshThreadsCb = useCallback(() => {
    rt.refreshMyLeads();
    void rt.refreshThreadsSilently(true);
  }, [rt.refreshMyLeads, rt.refreshThreadsSilently]);

  const handleOpenNewChatCb = useCallback(() => {
    setSimPhone("");
    setSimName("");
    setNewChatInitialMode("TEMPLATE");
    setShowNewChatModal(true);
  }, []);

  const handleSelectMyLeadsCb = useCallback(
    () => handleSelectConversation(MY_LEADS_THREAD_ID),
    [handleSelectConversation]
  );

  const handleToggleBulkCb = useCallback(
    (convId: string, ev?: React.MouseEvent) => {
      if (ev) ev.stopPropagation();
      toggleBulkThreadId(convId);
    },
    [toggleBulkThreadId]
  );

  const handleTogglePinCb = useCallback(
    (convId: string, nextPinned: boolean) => {
      void wfActions.handleTogglePinChat(convId, nextPinned);
    },
    [wfActions.handleTogglePinChat]
  );

  const handleBulkAssignToMeCb = useCallback(() => {
    void wfActions.handleBulkAssignToMe();
  }, [wfActions.handleBulkAssignToMe]);

  const handleOpenAssignModalCb = useCallback(() => {
    if (!activeConv) return;
    setAssignTeamId(activeConv.assignedTeamId || "team_sales");
    setAssignStaffId(
      activeConv.assignedStaffId && activeConv.assignedStaffId !== "ACRIO"
        ? activeConv.assignedStaffId
        : ""
    );
    setAssignTier(
      activeConv.escalationLevel === "P1" || activeConv.escalationLevel === "P2"
        ? activeConv.escalationLevel
        : "P0"
    );
    setShowAssignModal(true);
  }, [activeConv]);

  const handleOpenResolveModalCb = useCallback(() => setShowResolveModal(true), []);

  const pendingAcrioCard = useMemo(
    () =>
      msgActions.pendingAcrioNote &&
      msgActions.pendingAcrioNote.conversationId === selectedId
        ? {
            mode: "NOTE_REPLY" as const,
            prompt: msgActions.pendingAcrioNote.prompt,
          }
        : wfActions.summarizingChat && selectedId
        ? { mode: "SUMMARY" as const, prompt: "" }
        : null,
    [msgActions.pendingAcrioNote, selectedId, wfActions.summarizingChat]
  );

  const handleRetryDetailCb = useCallback(() => {
    if (selectedId) void rt.fetchAndCacheDetail(selectedId, true);
  }, [rt.fetchAndCacheDetail, selectedId]);

  const handleGenerateSummaryCb = useCallback(() => {
    void wfActions.handleGenerateSummary();
  }, [wfActions.handleGenerateSummary]);

  const handleOpenTemplateDialogCb = useCallback(() => {
    setTemplateDialogOpen(true);
  }, []);

  const handleUseAiDraftCb = useCallback(
    (reply: string) => {
      setComposerMode("REPLY");
      setReplyText(reply);
      if (
        typeof window !== "undefined" &&
        window.innerWidth < 1024 &&
        useInboxStore.getState().mobilePane === "INFO"
      ) {
        handleMobileBackToChat();
      }
      setTimeout(() => composerInputRef.current?.focus(), 20);
    },
    [handleMobileBackToChat, setComposerMode, setReplyText]
  );

  const handleAttachMediaListCb = useCallback(
    (atts: import("@/components/media-tools/types").StagedComposerAttachment[]) => {
      addStagedAttachments(atts);
      setComposerMode("REPLY");
      setMobilePane("CHAT");
      showToast(
        atts.length > 1
          ? `Attached ${atts.length} files to chat composer`
          : `Attached ${atts[0]?.fileName || "file"}`
      );
      setTimeout(() => composerInputRef.current?.focus(), 20);
    },
    [addStagedAttachments, setComposerMode, setMobilePane, showToast]
  );

  useEffect(() => {
    if (!correctAiDraft) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !correctAiDraft.saving) {
        e.preventDefault();
        setCorrectAiDraft(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [correctAiDraft, setCorrectAiDraft]);

  const handleNewChatCompletedCb = useCallback(
    async (convId: string, msg: string) => {
      const isMobileViewport =
        typeof window !== "undefined" && window.innerWidth < 1024;
      selectConversationInStore(convId);
      rt.selectedIdRef.current = convId;
      rt.lastSyncedProfileConvIdRef.current = null;
      if (isMobileViewport) {
        pushedMobileChatCountRef.current += 1;
        setMobilePane("CHAT");
      }
      syncUrlParams(
        { chat: convId, pane: isMobileViewport ? "chat" : null, modal: null },
        "replace"
      );
      await Promise.all([
        rt.refreshThreadsSilently(),
        rt.fetchAndCacheDetail(convId, true),
      ]);
      showToast(msg);
    },
    [rt, selectConversationInStore, setMobilePane, showToast]
  );

  return (
    <div className="flex-1 min-h-0 h-full w-full flex overflow-hidden bg-[#f0f2f5] select-text relative">
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="cc-toast-in fixed bottom-20 sm:bottom-6 left-1/2 -translate-x-1/2 w-[calc(100%-1.5rem)] sm:w-auto sm:max-w-md z-[60] px-4 py-2.5 rounded-xl bg-neutral-900 text-white text-xs font-medium shadow-xl text-center [overflow-wrap:anywhere]"
        >
          {toast}
        </div>
      )}

      <InboxSidebarPane
        mobilePane={mobilePane}
        audienceTab={rt.audienceTab}
        customerThreadsCount={rt.customerThreadsCount}
        customerUnreadCount={rt.customerUnreadCount}
        staffAdminCount={rt.staffAdminCount}
        staffAdminUnreadCount={rt.staffAdminUnreadCount}
        waitingThreadsCount={rt.waitingThreadsCount}
        acrioThreadsCount={rt.acrioThreadsCount}
        leadAssignedCount={rt.leadAssignedThreadsCount}
        refreshingThreads={rt.refreshingThreads}
        isAdminOrSuperadmin={isAdminOrSuperadmin}
        canUseChatFilters={canUseChatFilters}
        staffList={staffList}
        teams={teams}
        onRefreshThreads={handleRefreshThreadsCb}
        onOpenNewChat={handleOpenNewChatCb}
        onSelectQuickFilter={handleSelectQuickFilter}
        filteredThreads={rt.filteredThreads}
        selectedId={selectedId}
        bulkMode={bulkMode}
        selectedThreadIds={selectedThreadIds}
        callbackConvIds={rt.callbackConvIds}
        taskConvIds={rt.taskConvIds}
        unreadMentionConvIds={rt.unreadMentionConvIds}
        nowMs={rt.nowMs}
        serverNowMs={initialData.serverNowMs}
        threadsError={rt.threadsError}
        isMyLeadsSelected={isMyLeadsSelected}
        myLeadsCount={rt.myLeadsCount}
        myLeadsPendingCount={rt.myLeadsPendingCount}
        myLeadsPreview={myLeadsPreview}
        myLeadsLatestAt={myLeadsLatestAt}
        onSelectMyLeads={handleSelectMyLeadsCb}
        onPrefetch={rt.prefetchDetail}
        onSelect={handleSelectConversation}
        onToggleBulk={handleToggleBulkCb}
        onTogglePin={handleTogglePinCb}
        bulkBusy={wfActions.bulkBusy}
        onBulkAssignToMe={handleBulkAssignToMeCb}
        onBulkResolveSelected={wfActions.handleBulkResolveSelected}
      />

      <InboxConversationPane
        mobilePane={mobilePane}
        selectedId={selectedId}
        selectedThreadSummary={selectedThreadSummary}
        unreadCountOnOpen={unreadDividerCount}
        detail={detail}
        syncingThread={rt.syncingThread}
        detailError={rt.detailError}
        emptyChatSlot={emptyChatSlot}
        fetchAndCacheDetail={rt.fetchAndCacheDetail}
        messages={messages}
        nowMs={rt.nowMs}
        windowOpen={isWindowOpen}
        effectiveWindowExpiresAt={effectiveWindowExpiresAt}
        onMobileBackToList={handleMobileBackToList}
        templates={templates}
        sendTemplateMessage={msgActions.sendTemplateMessage}
        isAcrioHandling={isAcrioHandling}
        hasUnreadOutboundByCustomer={hasUnreadOutboundByCustomer}
        summarizingChat={wfActions.summarizingChat}
        takingOver={wfActions.takingOver}
        handleGenerateSummary={wfActions.handleGenerateSummary}
        handleTakeOverChat={wfActions.handleTakeOverChat}
        handleSmartAssignSalesP0={wfActions.handleSmartAssignSalesP0}
        onOpenAssignModal={handleOpenAssignModalCb}
        onOpenResolveModal={handleOpenResolveModalCb}
        handleReopen={wfActions.handleReopen}
        handleReturnToAcrio={wfActions.handleReturnToAcrio}
        handleSimulateCustomerRead={msgActions.handleSimulateCustomerRead}
        handleTogglePinChat={wfActions.handleTogglePinChat}
        handleMarkUnread={wfActions.handleMarkUnread}
        showToast={showToast}
        loadingOlderMessages={rt.loadingOlderMessages}
        handleLoadOlderMessages={rt.handleLoadOlderMessages}
        staffList={staffList}
        teamPhotos={teamPhotos}
        isAssignedToCurrentUser={isAssignedToCurrentUser}
        highlightedMsgId={highlightedMsgId}
        acrioActionBusyId={msgActions.acrioActionBusyId}
        pendingAcrioCard={pendingAcrioCard}
        startReplyToMessage={helpers.startReplyToMessage}
        setComposerMode={setComposerMode}
        composerInputRef={composerInputRef}
        jumpToQuotedMessage={helpers.jumpToQuotedMessage}
        setPreviewMedia={setPreviewMedia}
        handleOpenNewChatWithPhone={handleOpenNewChatWithPhone}
        handleSendNoteInChat={msgActions.handleSendNoteInChat}
        handleMoveNoteToReplyBox={helpers.handleMoveNoteToReplyBox}
        handleConfirmAcrioAction={msgActions.handleConfirmAcrioAction}
        handleUploadCompanyDocForNote={msgActions.handleUploadCompanyDocForNote}
        setReplyText={setReplyText}
        timelineScrollRef={timelineScrollRef}
        showAttachmentPicker={showAttachmentPicker}
        setShowAttachmentPicker={setShowAttachmentPicker}
        showTrackPopover={helpers.showTrackPopover}
        setShowTrackPopover={helpers.setShowTrackPopover}
        showLocationPopover={showLocationPopover}
        setShowLocationPopover={setShowLocationPopover}
        showShortLinksPicker={helpers.showShortLinksPicker}
        setShowShortLinksPicker={helpers.setShowShortLinksPicker}
        setStagedAttachment={setStagedAttachment}
        stagedAttachments={stagedAttachments}
        setStagedAttachments={setStagedAttachments}
        addStagedAttachments={addStagedAttachments}
        removeStagedAttachmentAt={removeStagedAttachmentAt}
        executeComposerSend={msgActions.executeComposerSend}
        onRetryFailedMessage={msgActions.handleRetryFailedMessage}
        onCorrectAcrioMessage={openCorrectAiModal}
        trackOrderId={helpers.trackOrderId}
        setTrackOrderId={helpers.setTrackOrderId}
        trackBrand={helpers.trackBrand}
        setTrackBrand={helpers.setTrackBrand}
        trackProviderKey={helpers.trackProviderKey}
        setTrackProviderKey={helpers.setTrackProviderKey}
        trackAwbNumber={helpers.trackAwbNumber}
        setTrackAwbNumber={helpers.setTrackAwbNumber}
        trackProviderUrl={helpers.trackProviderUrl}
        setTrackProviderUrl={helpers.setTrackProviderUrl}
        trackButtonLabel={helpers.trackButtonLabel}
        setTrackButtonLabel={helpers.setTrackButtonLabel}
        trackMessageText={helpers.trackMessageText}
        setTrackMessageText={helpers.setTrackMessageText}
        sendingTrackBtn={msgActions.sendingTrackBtn}
        openTrackPopoverForOrder={helpers.openTrackPopoverForOrder}
        handleSendOrderTracking={msgActions.handleSendOrderTracking}
        appendToComposer={helpers.appendToComposer}
        resolveActiveVerifiedLocation={helpers.resolveActiveVerifiedLocation}
        buildVerifiedLocationMessageText={
          helpers.buildVerifiedLocationMessageText
        }
        sendingLocationPin={msgActions.sendingLocationPin}
        handleSendVerifiedLocationNow={msgActions.handleSendVerifiedLocationNow}
        composerMode={composerMode}
        replyingTo={replyingTo}
        setReplyingTo={setReplyingTo}
        stagedAttachment={stagedAttachment}
        allQuickReplies={helpers.allQuickReplies}
        showNoteForNonOwner={showNoteForNonOwner}
        setShowNoteForNonOwner={setShowNoteForNonOwner}
        pendingCallback={rt.pendingCallback}
        markPendingCallbackDone={rt.markPendingCallbackDone}
        pendingTasks={rt.activeConvTasks}
        onMarkTaskDone={rt.markTaskDone}
        onSnoozeTask={rt.snoozeTask}
        onSendTaskNow={rt.sendScheduledTaskNow}
        onCancelTask={rt.cancelScheduledTask}
        onScheduleReplyMessage={rt.scheduleReplyMessage}
        setTemplateDialogOpen={setTemplateDialogOpen}
        setShowQuickRepliesModal={setShowQuickRepliesModal}
        moveDraftToNote={helpers.moveDraftToNote}
        handleComposerSubmit={msgActions.handleComposerSubmit}
        isMyLeadsSelected={isMyLeadsSelected}
        myLeads={rt.myLeads}
        myLeadsLoading={rt.myLeadsLoading}
        myLeadsError={rt.myLeadsError}
        isAdminOrSuperadmin={isAdminOrSuperadmin}
        myLeadsScopeAll={rt.myLeadsScopeAll}
        currentUserId={initialData.currentUserId}
        onToggleMyLeadsScopeAll={rt.setMyLeadsScopeAll}
        onRefreshMyLeads={rt.refreshMyLeads}
        onOpenLeadChat={handleSelectConversation}
        onUpdateLeadStatus={handleUpdateLeadStatus}
        onForwardLead={handleForwardLead}
      />

      {!isMyLeadsSelected && Boolean(selectedId) && (
        <InboxRightDrawer
        selectedId={selectedId}
        detail={detail}
        internalNotes={internalNotes}
        unifiedSharedMedia={unifiedSharedMedia}
        staffList={staffList}
        windowOpen={isWindowOpen}
        syncingThread={rt.syncingThread}
        detailError={rt.detailError}
        isAssignedToCurrentUser={isAssignedToCurrentUser}
        summarizingChat={wfActions.summarizingChat}
        onRetryDetail={handleRetryDetailCb}
        onCopyToast={showToast}
        onGenerateSummary={handleGenerateSummaryCb}
        onOpenTemplateDialog={handleOpenTemplateDialogCb}
        onUseAiDraft={handleUseAiDraftCb}
        onSaveProfile={wfActions.handleSaveCustomerProfile}
        onAddCollaborator={wfActions.handleAddCollaborator}
        onRemoveCollaborator={wfActions.handleRemoveCollaborator}
        onAddOrder={wfActions.handleAddOrder}
        onOpenTrackPopoverForOrder={helpers.openTrackPopoverForOrder}
        onSaveQuickNote={wfActions.handleQuickNoteSave}
        onOpenNewChatWithPhone={handleOpenNewChatWithPhone}
        onOpenMediaPreview={setPreviewMedia}
        onAttachMediaList={handleAttachMediaListCb}
        onMobileBackToChat={handleMobileBackToChat}
      />
      )}

      {!isMyLeadsSelected && Boolean(selectedId) && !showRightDrawer && (
        <button
          type="button"
          onClick={() => setShowRightDrawer(true)}
          title="Slide open customer panel (Alt+D)"
          aria-label="Show customer details panel"
          className="cc-press hidden lg:flex absolute right-0 top-1/2 -translate-y-1/2 z-30 h-14 w-7 rounded-l-lg bg-white border border-r-0 border-[#d1d7db] shadow-md hover:bg-[#e8f5f0] hover:text-[#008069] text-[#54656f] items-center justify-center cursor-pointer transition-colors duration-150"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
      )}

      <InboxModalsHost
        detail={detail}
        nowMs={rt.nowMs}
        effectiveWindowExpiresAt={effectiveWindowExpiresAt}
        composerMode={composerMode}
        templateDialogOpen={templateDialogOpen}
        setTemplateDialogOpen={setTemplateDialogOpen}
        templates={templates}
        sendTemplateMessage={msgActions.sendTemplateMessage}
        previewMedia={previewMedia}
        setPreviewMedia={setPreviewMedia}
        pendingSendConfirm={pendingSendConfirm}
        setPendingSendConfirm={setPendingSendConfirm}
        stagedAttachment={stagedAttachment}
        pendingPolish={msgActions.pendingPolish}
        onSendPolishedChoice={msgActions.handleSendPolishedChoice}
        onCancelPolish={msgActions.handleCancelPolish}
        executeComposerSend={msgActions.executeComposerSend}
        sendingComposer={msgActions.sendingComposer}
        showAssignModal={showAssignModal}
        setShowAssignModal={setShowAssignModal}
        teams={teams}
        staffList={staffList}
        currentUserRole={initialData.currentUserRole}
        assignTeamId={assignTeamId}
        setAssignTeamId={setAssignTeamId}
        assignStaffId={assignStaffId}
        setAssignStaffId={setAssignStaffId}
        assignTier={assignTier}
        setAssignTier={setAssignTier}
        handleManualAssignSubmit={wfActions.handleManualAssignSubmit}
        showResolveModal={showResolveModal}
        setShowResolveModal={setShowResolveModal}
        resolveSummary={resolveSummary}
        setResolveSummary={setResolveSummary}
        handleSmartResolve={wfActions.handleSmartResolve}
        showNewChatModal={showNewChatModal}
        setShowNewChatModal={setShowNewChatModal}
        threads={rt.threads}
        simPhone={simPhone}
        simName={simName}
        newChatInitialMode={newChatInitialMode}
        handleSelectConversation={handleSelectConversation}
        onNewChatCompleted={handleNewChatCompletedCb}
        showQuickRepliesModal={showQuickRepliesModal}
        setShowQuickRepliesModal={setShowQuickRepliesModal}
        customQuickReplies={customQuickReplies}
        setCustomQuickReplies={setCustomQuickReplies}
        showToast={showToast}
      />

      {correctAiDraft && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Correct ACRIO AI reply"
          onClick={(e) => {
            if (e.target === e.currentTarget && !correctAiDraft.saving) {
              setCorrectAiDraft(null);
            }
          }}
        >
          <form
            onSubmit={(e) => void handleSaveAiCorrection(e)}
            className="w-full max-w-lg rounded-2xl bg-white border border-neutral-200 shadow-xl p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-3 border-b border-neutral-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-neutral-900">
                  Correct ACRIO &amp; Save to Training
                </h3>
                <p className="text-xs text-neutral-600 mt-0.5">
                  Save what ACRIO should answer next time a customer asks a similar question.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCorrectAiDraft(null)}
                className="px-2.5 py-1 rounded-lg border border-neutral-200 text-xs font-semibold text-neutral-600 hover:bg-neutral-50 cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="space-y-1">
                <label className="font-semibold text-neutral-800 block">
                  Customer Question or Situation
                </label>
                <textarea
                  rows={2}
                  value={correctAiDraft.customerQuestion}
                  onChange={(e) =>
                    setCorrectAiDraft((p) =>
                      p ? { ...p, customerQuestion: e.target.value } : p
                    )
                  }
                  className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 focus:outline-none focus:border-[#008069]"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-neutral-800 block">
                  Correct Answer ACRIO Should Send
                </label>
                <textarea
                  rows={4}
                  autoFocus
                  placeholder="Write the exact plain-English answer ACRIO should give next time..."
                  value={correctAiDraft.idealAnswer}
                  onChange={(e) =>
                    setCorrectAiDraft((p) =>
                      p ? { ...p, idealAnswer: e.target.value } : p
                    )
                  }
                  className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 focus:outline-none focus:border-[#008069]"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-neutral-700 block">
                  What to Avoid (Optional)
                </label>
                <textarea
                  rows={2}
                  value={correctAiDraft.doNotSay}
                  onChange={(e) =>
                    setCorrectAiDraft((p) =>
                      p ? { ...p, doNotSay: e.target.value } : p
                    )
                  }
                  className="w-full rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-700 focus:outline-none focus:border-[#008069]"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-neutral-200">
              <button
                type="button"
                onClick={() => setCorrectAiDraft(null)}
                className="cc-btn cc-btn-sm cc-btn-secondary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={correctAiDraft.saving}
                className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
              >
                {correctAiDraft.saving ? "Saving..." : "Save to AI Training"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
