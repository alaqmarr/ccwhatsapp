import {
  fetchWebsiteEnquiriesForCustomer,
  getRawLibSqlClient,
  getVerifiedLiveBrandAndTeamInfo,
  listCustomerSharedMediaForCustomer,
  listOrderTrackings,
  parseConversationCollaborators,
} from "@cc/database";
import { listCustomAdminLinks, rememberWhatsAppCache } from "@cc/storage";
import { upsertStaffConvRead } from "@/lib/api/conversation-detail/staff-conv-state";
import { extractQuotedMediaFromMessageRow } from "@/lib/api/conversation-detail/shared";
import type {
  AcrioCopilot,
  ChatMessage,
  ConversationAssignmentItem,
  ConversationDetailBundle,
  CustomerOrder,
  CustomerRelation,
} from "./types";

export async function getConversationDetailServer(
  conversationId: string,
  markRead = true,
  viewerUserId?: string
): Promise<ConversationDetailBundle | null> {
  const conv = getRawLibSqlClient("conversations");
  const crm = getRawLibSqlClient("crm_orders");

  const convRes = await conv.execute(
    viewerUserId
      ? {
          sql: `SELECT c.*,
                       COALESCE(scs.unread_count, c.unread_count, 0) AS eff_unread_count,
                       scs.pinned_at AS eff_pinned_at
                FROM conversations c
                LEFT JOIN staff_conversation_states scs
                  ON scs.conversation_id = c.id AND scs.user_id = ?
                WHERE c.id = ?
                LIMIT 1`,
          args: [viewerUserId, conversationId],
        }
      : {
          sql: `SELECT c.*,
                       COALESCE(c.unread_count, 0) AS eff_unread_count,
                       NULL AS eff_pinned_at
                FROM conversations c
                WHERE c.id = ?
                LIMIT 1`,
          args: [conversationId],
        }
  );
  if (!convRes.rows[0]) return null;

  const cRow = convRes.rows[0] as Record<string, unknown>;
  const customerPhone = String(cRow.customer_phone);
  const effectiveUnread = Number(cRow.eff_unread_count ?? cRow.unread_count ?? 0);

  const [
    msgRes,
    assignRes,
    custRes,
    ordersRes,
    relationsRes,
    customLinks,
    orderTrackings,
    liveBrandInfo,
    sharedMediaVault,
    phoneEnquiries,
  ] = await Promise.all([
    conv.execute({
      sql: `SELECT * FROM (
              SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 251
            ) ORDER BY created_at ASC`,
      args: [conversationId],
    }),
    conv.execute({
      sql: `SELECT * FROM conversation_assignments WHERE conversation_id = ? ORDER BY assigned_at DESC`,
      args: [conversationId],
    }),
    crm.execute({
      sql: `SELECT * FROM customers WHERE phone = ? LIMIT 1`,
      args: [customerPhone],
    }),
    crm.execute({
      sql: `SELECT * FROM customer_orders WHERE customer_phone = ? ORDER BY ordered_at DESC`,
      args: [customerPhone],
    }),
    crm.execute({
      sql: `SELECT * FROM customer_relations WHERE customer_phone = ? ORDER BY occurred_at DESC`,
      args: [customerPhone],
    }),
    listCustomAdminLinks(),
    listOrderTrackings({ customerPhone }).catch(() => []),
    getVerifiedLiveBrandAndTeamInfo().catch(() => null),
    listCustomerSharedMediaForCustomer({ customerPhone, conversationId }).catch(() => []),
    rememberWhatsAppCache(
      `customer-enq:${customerPhone}`,
      ["customer-history"],
      300,
      () => fetchWebsiteEnquiriesForCustomer(customerPhone)
    ),
    markRead && effectiveUnread > 0 && viewerUserId
      ? upsertStaffConvRead(
          conv,
          viewerUserId,
          conversationId,
          new Date().toISOString()
        )
      : Promise.resolve(null),
  ]);

  const customerRow = custRes.rows[0] as Record<string, unknown> | undefined;
  const customerEmail = customerRow?.email ? String(customerRow.email).trim() : "";
  const websiteEnquiries = customerEmail
    ? await rememberWhatsAppCache(
        `customer-enq:${customerEmail}`,
        ["customer-history"],
        300,
        () => fetchWebsiteEnquiriesForCustomer(customerEmail)
      )
    : phoneEnquiries;

  const rawMsgRows = msgRes.rows;
  const hasOlderMessages = rawMsgRows.length > 250;
  const trimmedMsgRows = hasOlderMessages
    ? rawMsgRows.slice(rawMsgRows.length - 250)
    : rawMsgRows;

  const messages: ChatMessage[] = trimmedMsgRows.map((m) => {
    let metadata: Record<string, unknown> | null = null;
    if (m.metadata_json) {
      try {
        metadata = JSON.parse(String(m.metadata_json));
      } catch {
        metadata = null;
      }
    }
    return {
      id: String(m.id),
      direction: String(m.direction),
      senderType: String(m.sender_type),
      senderName: String(m.sender_name),
      messageType: String(m.message_type),
      billingCategory: String(m.billing_category),
      body: String(m.body),
      templateName: m.template_name ? String(m.template_name) : null,
      waMessageId: m.wa_message_id ? String(m.wa_message_id) : null,
      deliveryStatus: String(m.delivery_status),
      createdAt: String(m.created_at),
      metadata,
    };
  });

  // Backfill media previews onto historical replies whose stored metadata.replyTo omitted mediaUrl/mediaType
  const msgById = new Map<string, ChatMessage>();
  const msgByWaId = new Map<string, ChatMessage>();
  for (const msg of messages) {
    msgById.set(msg.id, msg);
    if (msg.waMessageId) msgByWaId.set(msg.waMessageId, msg);
  }

  const missingIds = new Set<string>();
  const missingWaIds = new Set<string>();
  for (const msg of messages) {
    const rawReply =
      msg.metadata?.replyTo && typeof msg.metadata.replyTo === "object"
        ? (msg.metadata.replyTo as Record<string, unknown>)
        : null;
    if (!rawReply || rawReply.mediaUrl) continue;
    const refId = rawReply.messageId ? String(rawReply.messageId) : "";
    const refWaId = rawReply.waMessageId ? String(rawReply.waMessageId) : "";
    const foundLocal = (refId && msgById.get(refId)) || (refWaId && msgByWaId.get(refWaId));
    if (!foundLocal) {
      if (refId) missingIds.add(refId);
      if (refWaId) missingWaIds.add(refWaId);
    }
  }

  if (missingIds.size > 0 || missingWaIds.size > 0) {
    const idList = Array.from(missingIds).slice(0, 60);
    const waList = Array.from(missingWaIds).slice(0, 60);
    const clauses: string[] = [];
    const args: unknown[] = [conversationId];
    if (idList.length > 0) {
      clauses.push(`id IN (${idList.map(() => "?").join(",")})`);
      args.push(...idList);
    }
    if (waList.length > 0) {
      clauses.push(`wa_message_id IN (${waList.map(() => "?").join(",")})`);
      args.push(...waList);
    }
    const extraRes = await conv
      .execute({
        sql: `SELECT id, wa_message_id, sender_type, sender_name, direction, message_type, body, metadata_json
              FROM messages
              WHERE conversation_id = ? AND (${clauses.join(" OR ")})`,
        args: args as (string | number | null)[],
      })
      .catch(() => ({ rows: [] as Record<string, unknown>[] }));

    for (const row of extraRes.rows) {
      let extraMeta: Record<string, unknown> | null = null;
      if (row.metadata_json) {
        try {
          extraMeta = JSON.parse(String(row.metadata_json));
        } catch {
          extraMeta = null;
        }
      }
      const synthetic: ChatMessage = {
        id: String(row.id),
        direction: String(row.direction || ""),
        senderType: String(row.sender_type || ""),
        senderName: String(row.sender_name || ""),
        messageType: String(row.message_type || "TEXT"),
        billingCategory: "FREE_CHAT",
        body: String(row.body || ""),
        templateName: null,
        waMessageId: row.wa_message_id ? String(row.wa_message_id) : null,
        deliveryStatus: "SAVED",
        createdAt: "",
        metadata: extraMeta,
      };
      msgById.set(synthetic.id, synthetic);
      if (synthetic.waMessageId) msgByWaId.set(synthetic.waMessageId, synthetic);
    }
  }

  for (const msg of messages) {
    const rawReply =
      msg.metadata?.replyTo && typeof msg.metadata.replyTo === "object"
        ? (msg.metadata.replyTo as Record<string, unknown>)
        : null;
    if (!rawReply || rawReply.mediaUrl) continue;
    const refId = rawReply.messageId ? String(rawReply.messageId) : "";
    const refWaId = rawReply.waMessageId ? String(rawReply.waMessageId) : "";
    const orig = (refId && msgById.get(refId)) || (refWaId && msgByWaId.get(refWaId));
    if (!orig) continue;
    const qMedia = extractQuotedMediaFromMessageRow({
      message_type: orig.messageType,
      metadata: orig.metadata || null,
    });
    if (qMedia.mediaUrl || qMedia.mediaType) {
      rawReply.mediaType = rawReply.mediaType || qMedia.mediaType;
      rawReply.mediaUrl = rawReply.mediaUrl || qMedia.mediaUrl;
      rawReply.fileName = rawReply.fileName || qMedia.fileName;
      rawReply.mimeType = rawReply.mimeType || qMedia.mimeType;
    }
  }

  const assignments: ConversationAssignmentItem[] = assignRes.rows.map((a) => ({
    id: String(a.id),
    conversationId: String(a.conversation_id),
    fromStaffId: a.from_staff_id ? String(a.from_staff_id) : null,
    fromStaffName: a.from_staff_name ? String(a.from_staff_name) : null,
    fromTeamName: a.from_team_name ? String(a.from_team_name) : null,
    toStaffId: a.to_staff_id ? String(a.to_staff_id) : null,
    toStaffName: String(a.to_staff_name || ""),
    toTeamId: a.to_team_id ? String(a.to_team_id) : null,
    toTeamName: String(a.to_team_name || ""),
    escalationLevel: String(a.escalation_level || "P0"),
    assignmentSource: String(a.assignment_source || "MANUAL_ASSIGN"),
    assignedByName: String(a.assigned_by_name || "System"),
    reason: String(a.reason || ""),
    assignedAt: String(a.assigned_at),
    firstResponseAt: a.first_response_at ? String(a.first_response_at) : null,
    firstResponseSeconds:
      a.first_response_seconds !== null && a.first_response_seconds !== undefined
        ? Number(a.first_response_seconds)
        : null,
    firstResponseMessageId: a.first_response_message_id
      ? String(a.first_response_message_id)
      : null,
    endedAt: a.ended_at ? String(a.ended_at) : null,
    outcome: String(a.outcome || "ACTIVE"),
  }));

  const orders: CustomerOrder[] = ordersRes.rows.map((o) => ({
    id: String(o.id),
    orderNumber: String(o.order_number),
    itemsSummary: String(o.items_summary),
    quantity: Number(o.quantity ?? 1),
    totalAmountInr: Number(o.total_amount_inr ?? 0),
    paymentStatus: String(o.payment_status),
    fulfillmentStatus: String(o.fulfillment_status),
    invoiceUrl: o.invoice_url ? String(o.invoice_url) : null,
    orderedAt: String(o.ordered_at),
  }));

  const relations: CustomerRelation[] = relationsRes.rows.map((r) => ({
    id: String(r.id),
    relationType: String(r.relation_type),
    summary: String(r.summary),
    handledBy: String(r.handled_by),
    occurredAt: String(r.occurred_at),
  }));

  const acrio: AcrioCopilot | null = null;

  return {
    conversation: {
      id: String(cRow.id),
      customerPhone,
      customerName: String(cRow.customer_name),
      status: String(cRow.status),
      priority: String(cRow.priority),
      smartCategory: String(cRow.smart_category),
      assignedStaffId: cRow.assigned_staff_id ? String(cRow.assigned_staff_id) : null,
      assignedStaffName: cRow.assigned_staff_name
        ? String(cRow.assigned_staff_name)
        : null,
      assignedTeamId: cRow.assigned_team_id ? String(cRow.assigned_team_id) : null,
      assignedTeamName: cRow.assigned_team_name ? String(cRow.assigned_team_name) : null,
      escalationLevel: String(cRow.escalation_level || "P0"),
      waitingSince: cRow.waiting_since ? String(cRow.waiting_since) : null,
      lastResponseSeconds:
        cRow.last_response_seconds !== null && cRow.last_response_seconds !== undefined
          ? Number(cRow.last_response_seconds)
          : null,
      escalatedAt: cRow.escalated_at ? String(cRow.escalated_at) : null,
      resolutionSummary: cRow.resolution_summary ? String(cRow.resolution_summary) : null,
      resolvedByName: cRow.resolved_by_name ? String(cRow.resolved_by_name) : null,
      windowExpiresAt: cRow.window_expires_at ? String(cRow.window_expires_at) : null,
      pinnedAt: cRow.eff_pinned_at ? String(cRow.eff_pinned_at) : null,
      collaborators: parseConversationCollaborators(cRow.collaborators_json),
    },
    messages,
    hasOlderMessages,
    oldestMessageCursor: messages[0]?.createdAt || null,
    assignments,
    customer: customerRow
      ? {
          id: String(customerRow.id),
          phone: String(customerRow.phone),
          name: String(customerRow.name),
          email: customerRow.email ? String(customerRow.email) : null,
          companyName: customerRow.company_name ? String(customerRow.company_name) : null,
          organizationType: String(customerRow.organization_type || "Business"),
          city: customerRow.city ? String(customerRow.city) : null,
          gstNumber: customerRow.gst_number ? String(customerRow.gst_number) : null,
          acrioSegment: String(customerRow.acrio_segment || "Active Lead"),
          lifetimeValueInr: Number(customerRow.lifetime_value_inr ?? 0),
          totalOrdersCount: Number(customerRow.total_orders_count ?? 0),
          notes: String(customerRow.notes || ""),
          preferredStaffId: customerRow.preferred_staff_id
            ? String(customerRow.preferred_staff_id)
            : null,
          preferredStaffName: customerRow.preferred_staff_name
            ? String(customerRow.preferred_staff_name)
            : null,
          tags: (() => {
            try {
              const p = JSON.parse(String(customerRow.tags_json || "[]"));
              return Array.isArray(p) ? p.map(String).filter(Boolean) : [];
            } catch {
              return [];
            }
          })(),
        }
      : null,
    orders,
    orderTrackings,
    relations,
    websiteEnquiries,
    acrio,
    customLinks,
    sharedMediaVault,
    drawerHydrated: true,
    verifiedLocation: {
      placeName:
        liveBrandInfo?.placeName || "Classic Concepts Acrylic Private Limited",
      address:
        liveBrandInfo?.address ||
        "1-6-44/2 Muthyam Reddy Estate, Yadamma Nagar, Kanajiguda, Alwal, Secunderabad, Telangana 500015",
      businessHours:
        liveBrandInfo?.businessHours ||
        "Monday - Saturday: 10:00 AM to 7:00 PM (Sunday: Closed)",
      phone: liveBrandInfo?.officePhones?.[0] || "+91 79016 50662",
      mapsUrl:
        liveBrandInfo?.mapsUrl || "https://maps.google.com/?q=17.4947378,78.496725",
      latitude: liveBrandInfo?.latitude ?? 17.4947378,
      longitude: liveBrandInfo?.longitude ?? 78.496725,
    },
  };
}
