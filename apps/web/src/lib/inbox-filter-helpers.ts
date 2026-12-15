export const INBOX_QUICK_FILTERS = [
  "ALL",
  "MINE",
  "NEEDS_REPLY",
  "ACTIVE",
  "LEAD_ASSIGNED",
  "WAITING",
  "EXPIRING_SOON",
  "ACRIO",
  "UNREAD",
  "RESOLVED",
] as const;

export type InboxQuickFilter = (typeof INBOX_QUICK_FILTERS)[number];

export const INBOX_AUDIENCE_TABS = ["CUSTOMERS", "STAFF_ADMIN"] as const;

export type InboxAudienceTab = (typeof INBOX_AUDIENCE_TABS)[number];

export interface FilterableConversationSummary {
  id: string;
  status: string;
  assignedStaffId: string | null;
  waitingSince: string | null;
  unreadCount: number;
  pinnedAt?: string | null;
  lastMessageAt?: string;
  windowExpiresAt?: string | null;
  collaborators?: ReadonlyArray<{ staffId: string }>;
  isInternalTeamChat?: boolean;
}

const QUICK_FILTER_SET: ReadonlySet<string> = new Set(INBOX_QUICK_FILTERS);

export function normalizeInboxAudienceTab(
  raw: string | null | undefined
): InboxAudienceTab | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (
    normalized === "staff" ||
    normalized === "admin" ||
    normalized === "staff_admin" ||
    normalized === "team"
  ) {
    return "STAFF_ADMIN";
  }
  if (normalized === "customers" || normalized === "customer") {
    return "CUSTOMERS";
  }
  return undefined;
}

export function matchesInboxAudienceTab(
  t: Pick<FilterableConversationSummary, "isInternalTeamChat">,
  audienceTab: InboxAudienceTab
): boolean {
  if (audienceTab === "STAFF_ADMIN") {
    return Boolean(t.isInternalTeamChat);
  }
  return !t.isInternalTeamChat;
}

export function normalizeInboxQuickFilter(
  raw: string | null | undefined
): InboxQuickFilter | undefined {
  if (!raw) return undefined;
  const upper = raw.trim().toUpperCase();
  return QUICK_FILTER_SET.has(upper) ? (upper as InboxQuickFilter) : undefined;
}

export function isConversationMine(
  t: Pick<FilterableConversationSummary, "assignedStaffId" | "collaborators">,
  currentUserId: string
): boolean {
  return (
    t.assignedStaffId === currentUserId ||
    Boolean(t.collaborators?.some((c) => c.staffId === currentUserId))
  );
}

export function matchesInboxQuickFilter(
  t: FilterableConversationSummary,
  quickFilter: InboxQuickFilter,
  currentUserId: string
): boolean {
  if (quickFilter === "MINE") {
    return isConversationMine(t, currentUserId);
  }
  if (quickFilter === "NEEDS_REPLY") {
    return (
      t.status !== "RESOLVED" &&
      isConversationMine(t, currentUserId) &&
      (t.unreadCount > 0 || Boolean(t.waitingSince))
    );
  }
  if (quickFilter === "ACTIVE") {
    return t.status !== "RESOLVED";
  }
  if (quickFilter === "LEAD_ASSIGNED") {
    return (
      t.status !== "RESOLVED" &&
      Boolean(t.assignedStaffId) &&
      t.assignedStaffId !== "ACRIO"
    );
  }
  if (quickFilter === "WAITING") {
    return t.status !== "RESOLVED" && Boolean(t.waitingSince);
  }
  if (quickFilter === "EXPIRING_SOON") {
    if (t.status === "RESOLVED" || !t.windowExpiresAt) return false;
    const diffMs = toTimestampMs(t.windowExpiresAt) - Date.now();
    return diffMs > 0 && diffMs <= 3 * 60 * 60 * 1000;
  }
  if (quickFilter === "ACRIO") {
    return t.status !== "RESOLVED" && t.assignedStaffId === "ACRIO";
  }
  if (quickFilter === "UNREAD") {
    return t.unreadCount > 0;
  }
  if (quickFilter === "RESOLVED") {
    return t.status === "RESOLVED";
  }
  return true;
}

export function pickInitialConversationId(params: {
  threads: ReadonlyArray<FilterableConversationSummary>;
  currentUserId: string;
  selectedConversationId?: string;
  initialFilter?: InboxQuickFilter;
  audienceTab?: InboxAudienceTab;
}): string | null {
  const {
    threads,
    currentUserId,
    selectedConversationId,
    initialFilter,
    audienceTab,
  } = params;

  if (
    selectedConversationId &&
    threads.some((t) => t.id === selectedConversationId)
  ) {
    return selectedConversationId;
  }

  const scopedThreads = audienceTab
    ? threads.filter((t) => matchesInboxAudienceTab(t, audienceTab))
    : threads;

  if (initialFilter) {
    const matched = scopedThreads.find((t) =>
      matchesInboxQuickFilter(t, initialFilter, currentUserId)
    );
    return matched?.id ?? null;
  }

  const mineFirst = scopedThreads.find((t) =>
    isConversationMine(t, currentUserId)
  );
  return mineFirst?.id || scopedThreads[0]?.id || null;
}

function toTimestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(String(iso));
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Sorts chats in 3 clear tiers:
 * 1) Pinned chats (newest pinnedAt first)
 * 2) Unread chats (newest lastMessageAt first)
 * 3) Read / answered chats (newest lastMessageAt first)
 */
export function sortConversationsByPinnedAndDate<
  T extends Pick<FilterableConversationSummary, "pinnedAt" | "lastMessageAt"> & {
    unreadCount?: number;
  },
>(threads: ReadonlyArray<T>): T[] {
  return [...threads].sort((a, b) => {
    const aPinned = a.pinnedAt ? toTimestampMs(a.pinnedAt) : 0;
    const bPinned = b.pinnedAt ? toTimestampMs(b.pinnedAt) : 0;
    if (aPinned !== bPinned) {
      if (aPinned > 0 && bPinned === 0) return -1;
      if (bPinned > 0 && aPinned === 0) return 1;
      return bPinned - aPinned;
    }
    const aUnread = Number(a.unreadCount ?? 0) > 0;
    const bUnread = Number(b.unreadCount ?? 0) > 0;
    if (aUnread !== bUnread) {
      return aUnread ? -1 : 1;
    }
    return toTimestampMs(b.lastMessageAt) - toTimestampMs(a.lastMessageAt);
  });
}
