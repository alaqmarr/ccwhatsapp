import {
  ensureDatabasesBootstrapped,
  getRawLibSqlClient,
  getVerifiedLiveBrandAndTeamInfo,
  matchStaffPhotoFromTeamDirectory,
  parseConversationCollaborators,
} from "@cc/database";
import { canAssignToDev, type UserRole } from "@cc/rbac";
import { resolveChatFilterEnabled } from "@cc/auth";
import { rememberWhatsAppCache } from "@cc/storage";
import { ensureBackgroundWorkersRunning } from "@cc/workers";
import { getConversationDetailServer } from "./detail";
import {
  classifyConversationAudience,
  getInternalTeamPhoneMap,
} from "./internal-team-phones";
import { mapApprovedTemplateRow } from "./template-mapper";
import {
  matchesInboxAudienceTab,
  matchesInboxQuickFilter,
  type InboxAudienceTab,
  type InboxQuickFilter,
} from "@/lib/inbox-filter-helpers";
import type {
  ApprovedTemplateOption,
  ConversationSummary,
  InitialInboxPayload,
  QuickReplyItem,
  StaffOption,
  TeamMemberPhotoEntry,
  TeamOption,
} from "./types";

async function fetchMissingLastMessageFallback(
  conv: ReturnType<typeof getRawLibSqlClient>,
  missingIds: string[]
): Promise<Map<string, { direction: string; status: string }>> {
  const fallbackMap = new Map<string, { direction: string; status: string }>();
  if (missingIds.length === 0) return fallbackMap;

  const placeholders = missingIds.map(() => "?").join(",");
  const res = await conv.execute({
    sql: `SELECT conversation_id, direction, delivery_status
          FROM (
            SELECT conversation_id, direction, delivery_status,
                   ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY created_at DESC, id DESC) AS rn
            FROM messages
            WHERE conversation_id IN (${placeholders})
              AND direction IN ('INBOUND', 'OUTBOUND')
          )
          WHERE rn = 1`,
    args: missingIds,
  });

  for (const row of res.rows) {
    fallbackMap.set(String(row.conversation_id), {
      direction: String(row.direction),
      status: String(row.delivery_status),
    });
  }
  return fallbackMap;
}

export async function getInitialInboxPayload(params: {
  userId: string;
  userName: string;
  userRole: UserRole;
  selectedConversationId?: string;
  initialFilter?: InboxQuickFilter;
  initialAudienceTab?: InboxAudienceTab;
}): Promise<InitialInboxPayload> {
  await ensureDatabasesBootstrapped();
  ensureBackgroundWorkersRunning();

  const conv = getRawLibSqlClient("conversations");
  const auth = getRawLibSqlClient("core_auth");
  const mkt = getRawLibSqlClient("marketing");

  const [
    threadsRes,
    teamsRes,
    staffRes,
    templatesRes,
    quickRepliesRes,
    internalTeamMap,
    brandTeamInfo,
  ] = await Promise.all([
      conv.execute({
        sql: `SELECT c.*,
                     COALESCE(scs.unread_count, c.unread_count, 0) AS eff_unread_count,
                     scs.pinned_at AS eff_pinned_at
              FROM conversations c
              LEFT JOIN staff_conversation_states scs
                ON scs.conversation_id = c.id AND scs.user_id = ?
              ORDER BY
                CASE WHEN scs.pinned_at IS NOT NULL THEN 0 ELSE 1 END,
                scs.pinned_at DESC,
                CASE WHEN COALESCE(scs.unread_count, c.unread_count, 0) > 0 THEN 0 ELSE 1 END,
                datetime(c.last_message_at) DESC,
                c.last_message_at DESC
              LIMIT 80`,
        args: [params.userId],
      }),
      conv.execute(`SELECT * FROM teams ORDER BY priority_rank ASC, name ASC`),
      auth.execute(
        `SELECT id, name, email, whatsapp_number, role, department, COALESCE(assignments_enabled, 1) AS assignments_enabled, chat_filter_enabled
         FROM users
         WHERE status = 'ACTIVE' AND role != 'CLIENT'
         ORDER BY name ASC`
      ),
      mkt.execute(
        `SELECT id, name, category, language, header_text, header_type, header_media_url, body_text, footer_text, cta_url, buttons_json, variables_schema_json
         FROM templates
         WHERE approval_status = 'APPROVED'
         ORDER BY
           CASE WHEN category = 'UTILITY' THEN 0
                WHEN category = 'MARKETING' THEN 1
                ELSE 2 END,
           name ASC`
      ),
      conv
        .execute({
          sql: `SELECT * FROM staff_quick_replies WHERE staff_id = ? OR is_shared = 1 ORDER BY usage_count DESC, updated_at DESC`,
          args: [params.userId],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] })),
      getInternalTeamPhoneMap(),
      Promise.race([
        rememberWhatsAppCache(
          "inbox:brand-team:v1",
          ["company-docs"],
          120,
          () => getVerifiedLiveBrandAndTeamInfo(),
          { skipClone: true }
        ).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 250)),
      ]),
    ]);

  let threadRows = threadsRes.rows as Record<string, unknown>[];
  if (
    params.selectedConversationId &&
    !threadRows.some((r) => String(r.id) === params.selectedConversationId)
  ) {
    const requestedRes = await conv
      .execute({
        sql: `SELECT c.*,
                     COALESCE(scs.unread_count, c.unread_count, 0) AS eff_unread_count,
                     scs.pinned_at AS eff_pinned_at
              FROM conversations c
              LEFT JOIN staff_conversation_states scs
                ON scs.conversation_id = c.id AND scs.user_id = ?
              WHERE c.id = ?
              LIMIT 1`,
        args: [params.userId, params.selectedConversationId],
      })
      .catch(() => null);
    if (requestedRes?.rows[0]) {
      threadRows = [
        ...threadRows,
        requestedRes.rows[0] as Record<string, unknown>,
      ];
    }
  }

  const missingIds = threadRows
    .filter((r) => !r.last_message_direction || !r.last_message_status)
    .map((r) => String(r.id));
  const fallbackMap = await fetchMissingLastMessageFallback(conv, missingIds);

  const threads: ConversationSummary[] = threadRows.map((r) => {
    const cid = String(r.id);
    const fb = fallbackMap.get(cid);
    const resolvedDir = r.last_message_direction
      ? String(r.last_message_direction)
      : fb?.direction || null;
    const resolvedStatus = r.last_message_status
      ? String(r.last_message_status)
      : fb?.status || null;

    const parsedTags: string[] = (() => {
      try {
        const arr = JSON.parse(String(r.tags_json || "[]"));
        return Array.isArray(arr) ? arr.map(String) : [];
      } catch {
        return [];
      }
    })();
    const smartCategory = String(r.smart_category);
    const customerPhone = String(r.customer_phone);
    const audience = classifyConversationAudience({
      customerPhone,
      tags: parsedTags,
      smartCategory,
      teamMap: internalTeamMap,
    });

    return {
      id: cid,
      customerPhone,
      customerName: String(r.customer_name),
      customerId: r.customer_id ? String(r.customer_id) : null,
      status: String(r.status),
      priority: String(r.priority),
      smartCategory,
      assignedStaffId: r.assigned_staff_id ? String(r.assigned_staff_id) : null,
      assignedStaffName: r.assigned_staff_name
        ? String(r.assigned_staff_name)
        : null,
      assignedTeamId: r.assigned_team_id ? String(r.assigned_team_id) : null,
      assignedTeamName: r.assigned_team_name
        ? String(r.assigned_team_name)
        : null,
      escalationLevel: String(r.escalation_level || "P0"),
      waitingSince: r.waiting_since ? String(r.waiting_since) : null,
      lastResponseSeconds:
        r.last_response_seconds !== null && r.last_response_seconds !== undefined
          ? Number(r.last_response_seconds)
          : null,
      escalatedAt: r.escalated_at ? String(r.escalated_at) : null,
      unreadCount: Number(r.eff_unread_count ?? r.unread_count ?? 0),
      lastMessagePreview: String(r.last_message_preview || ""),
      lastMessageAt: String(r.last_message_at),
      lastMessageDirection: resolvedDir,
      lastMessageStatus: resolvedStatus,
      windowExpiresAt: r.window_expires_at ? String(r.window_expires_at) : null,
      resolutionSummary: r.resolution_summary ? String(r.resolution_summary) : null,
      resolvedByName: r.resolved_by_name ? String(r.resolved_by_name) : null,
      tags: parsedTags,
      pinnedAt: r.eff_pinned_at ? String(r.eff_pinned_at) : null,
      collaborators: parseConversationCollaborators(r.collaborators_json),
      isInternalTeamChat: audience.isInternalTeamChat,
      internalTeamRole: audience.internalTeamRole,
    };
  });

  const teams: TeamOption[] = teamsRes.rows.map((t) => ({
    id: String(t.id),
    name: String(t.name),
    brandScope: String(t.brand_scope || "ALL"),
    priorityRank: Number(t.priority_rank ?? 10),
    p0WaitMinutes: Number(t.p0_wait_minutes ?? 5),
    p1WaitMinutes: Number(t.p1_wait_minutes ?? 12),
  }));

  const ccTeamMembers = brandTeamInfo?.teamMembers || [];
  const teamPhotos: TeamMemberPhotoEntry[] = ccTeamMembers
    .filter((m): m is typeof m & { photoUrl: string } => Boolean(m.photoUrl))
    .map((m) => ({
      name: m.name,
      position: m.position,
      photoUrl: m.photoUrl,
    }));

  const allowDevAssign = canAssignToDev(params.userRole);
  const staffList: StaffOption[] = staffRes.rows
    .filter(
      (s) =>
        String(s.role) !== "DEV" ||
        allowDevAssign ||
        String(s.id) === params.userId
    )
    .map((s) => ({
      id: String(s.id),
      name: String(s.name),
      role: String(s.role),
      department: String(s.department || "Operations"),
      assignmentsEnabled: Number(s.assignments_enabled ?? 1) !== 0,
      photoUrl: matchStaffPhotoFromTeamDirectory(
        {
          name: String(s.name),
          email: s.email ? String(s.email) : null,
          whatsappNumber: s.whatsapp_number ? String(s.whatsapp_number) : null,
        },
        ccTeamMembers
      ),
    }));

  const templates: ApprovedTemplateOption[] = templatesRes.rows.map((tpl) =>
    mapApprovedTemplateRow(tpl as Record<string, unknown>)
  );

  const quickReplies: QuickReplyItem[] = quickRepliesRes.rows.map((qr) => ({
    id: String(qr.id),
    staffId: String(qr.staff_id),
    staffName: String(qr.staff_name || ""),
    cmd: String(qr.cmd),
    title: String(qr.title),
    body: String(qr.body),
    isShared: Number(qr.is_shared ?? 0) === 1,
    isMine: String(qr.staff_id) === params.userId,
  }));

  const currentUserRow = staffRes.rows.find(
    (s) => String(s.id) === params.userId
  );
  const canUseChatFilters = resolveChatFilterEnabled(
    params.userRole,
    currentUserRow?.chat_filter_enabled
  );

  let preferredId: string | null = null;
  const requestedChatId = params.selectedConversationId?.trim() || "";
  if (requestedChatId) {
    if (requestedChatId === "__MY_LEADS__") {
      if (params.initialAudienceTab !== "STAFF_ADMIN") {
        preferredId = requestedChatId;
      }
    } else {
      const requestedThread = threads.find((t) => t.id === requestedChatId);
      if (requestedThread) {
        const tabMismatch = Boolean(
          params.initialAudienceTab &&
            !matchesInboxAudienceTab(requestedThread, params.initialAudienceTab)
        );
        const filterMismatch = Boolean(
          params.initialFilter &&
            !matchesInboxQuickFilter(
              requestedThread,
              params.initialFilter,
              params.userId
            )
        );
        const restrictedMismatch = Boolean(
          !canUseChatFilters &&
            !requestedThread.isInternalTeamChat &&
            !matchesInboxQuickFilter(requestedThread, "MINE", params.userId)
        );
        if (!tabMismatch && !filterMismatch && !restrictedMismatch) {
          preferredId = requestedThread.id;
        }
      }
    }
  }

  const matchedSelectedThread =
    preferredId && preferredId !== "__MY_LEADS__"
      ? threads.find((t) => t.id === preferredId)
      : undefined;
  const resolvedAudienceTab: InboxAudienceTab =
    params.initialAudienceTab ||
    (matchedSelectedThread?.isInternalTeamChat ? "STAFF_ADMIN" : "CUSTOMERS");

  const effectiveInitialFilter =
    resolvedAudienceTab === "STAFF_ADMIN"
      ? params.initialFilter || "ALL"
      : canUseChatFilters || params.initialFilter === "ACRIO"
      ? params.initialFilter
      : "MINE";

  const explicitlyRequestedChat = Boolean(preferredId);
  const initialDetail =
    preferredId && preferredId !== "__MY_LEADS__"
      ? await getConversationDetailServer(
          preferredId,
          explicitlyRequestedChat,
          params.userId
        )
      : null;

  if (preferredId && preferredId !== "__MY_LEADS__" && explicitlyRequestedChat) {
    const target = threads.find((t) => t.id === preferredId);
    if (target) target.unreadCount = 0;
  }

  return {
    currentUserId: params.userId,
    currentUserName: params.userName,
    currentUserRole: params.userRole,
    canUseChatFilters,
    serverNowMs: Date.now(),
    threads,
    initialSelectedId: preferredId,
    initialDetail,
    initialFilter: effectiveInitialFilter,
    initialAudienceTab: resolvedAudienceTab,
    requestedChatId: params.selectedConversationId,
    teams,
    staffList,
    teamPhotos,
    templates,
    quickReplies,
  };
}
