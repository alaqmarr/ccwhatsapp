import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  deleteJustdialLead,
  ensureDatabasesBootstrapped,
  ensureJustdialLeadsTable,
  getJustdialLeadById,
  getJustdialLeadsStats,
  getRawLibSqlClient,
  listActiveNonClientStaff,
  listJustdialLeads,
  normalizeWhatsAppPhone,
  parseJustdialLeadPayload,
  updateJustdialLead,
  upsertJustdialLead,
  upsertSyncedContact,
  type JustdialLeadStatus,
} from "@cc/database";
import { hasPermission, isSuperAdminCapable, type UserRole } from "@cc/rbac";
import { socketHub } from "@cc/sockets";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const ALLOWED_STATUSES: ReadonlySet<JustdialLeadStatus> = new Set([
  "New",
  "Contacted",
  "Quoted",
  "Converted",
  "Closed",
]);

function canManageJustdialConfig(role: UserRole | null | undefined): boolean {
  return (
    isSuperAdminCapable(role) || role === "ADMIN" || role === "MANAGER"
  );
}

export async function GET(req: Request) {
  const user = await getCurrentUser().catch(() => null);
  if (!user || !hasPermission(user.role, "inbox:view", user.status)) {
    return NextResponse.json(
      { ok: false, error: "Active staff access required." },
      { status: 403 }
    );
  }

  await ensureDatabasesBootstrapped();
  await ensureJustdialLeadsTable();

  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status") || "ALL";
  const search = (searchParams.get("search") || "").trim();
  const dndOnly = searchParams.get("dndOnly") === "1";
  const limit = Math.min(500, Math.max(1, Number(searchParams.get("limit") || 250)));

  const [leads, stats, allStaff] = await Promise.all([
    listJustdialLeads({ status, search, dndOnly, limit }),
    getJustdialLeadsStats(),
    listActiveNonClientStaff().catch(() => []),
  ]);

  const staffList = allStaff.filter(
    (s) => s.role !== "DEV" || user.role === "DEV"
  );

  return NextResponse.json({
    ok: true,
    leads,
    stats,
    staffList,
    canManageApi: canManageJustdialConfig(user.role),
    integration: {
      endpointUrl: "https://api.ccapl.cc/v1/justdial/leads",
      guidePdfUrl: "/downloads/Classic-Concepts-Justdial-Leads-API-Guide.pdf",
      feedbackEmail:
        process.env.JUSTDIAL_FEEDBACK_EMAIL || "sales@classicconcepts.in",
    },
  });
}

export async function POST(req: Request) {
  const user = await getCurrentUser().catch(() => null);
  if (!user || !hasPermission(user.role, "inbox:view", user.status)) {
    return NextResponse.json(
      { ok: false, error: "Active staff access required." },
      { status: 403 }
    );
  }

  await ensureDatabasesBootstrapped();
  await ensureJustdialLeadsTable();

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action || "").trim();

  if (action === "send_test_lead") {
    if (!canManageJustdialConfig(user.role)) {
      return NextResponse.json(
        { ok: false, error: "Manager or Admin role required." },
        { status: 403 }
      );
    }
    const now = new Date();
    const ist = new Date(now.getTime() + 19_800_000);
    const sampleId = `JDTEST${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const parsed = parseJustdialLeadPayload({
      leadid: sampleId,
      leadtype: "category",
      prefix: "Mr",
      name: "Sample Justdial Caller",
      mobile: "9848000111",
      phone: "04023456789",
      email: "sample.buyer@example.com",
      date: ist.toISOString().slice(0, 10),
      category: "Acrylic Podium Manufacturers",
      city: "Hyderabad",
      area: "Secunderabad",
      brancharea: "Ranigunj",
      dncmobile: 0,
      dncphone: 0,
      company: "Deccan Institutions",
      pincode: "500003",
      time: ist.toISOString().slice(11, 19),
      branchpin: "500003",
      parentid: "PXX40.XX40.TEST0001",
    });
    if (!parsed.ok) {
      return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
    }
    const saved = await upsertJustdialLead(parsed.payload, "TEST");
    socketHub.emit("justdial:updated", {
      action: saved.action,
      id: saved.lead.id,
      leadid: saved.lead.leadid,
      status: saved.lead.status,
    });
    return NextResponse.json({ ok: true, lead: saved.lead });
  }

  const id = String(body.id || "").trim();
  if (!id) {
    return NextResponse.json(
      { ok: false, error: "Lead ID is required." },
      { status: 400 }
    );
  }

  const existing = await getJustdialLeadById(id);
  if (!existing) {
    return NextResponse.json(
      { ok: false, error: "Justdial lead not found." },
      { status: 404 }
    );
  }

  if (action === "update_status") {
    const nextStatus = String(body.status || "") as JustdialLeadStatus;
    if (!ALLOWED_STATUSES.has(nextStatus)) {
      return NextResponse.json(
        { ok: false, error: "Invalid status value." },
        { status: 400 }
      );
    }
    const updated = await updateJustdialLead(id, { status: nextStatus });
    socketHub.emit("justdial:updated", {
      action: "updated",
      id,
      leadid: existing.leadid,
      status: nextStatus,
    });
    return NextResponse.json({ ok: true, lead: updated });
  }

  if (action === "claim" || action === "unclaim") {
    const nowIso = new Date().toISOString();
    const updated = await updateJustdialLead(
      id,
      action === "claim"
        ? {
            claimedById: user.id,
            claimedByName: user.name,
            claimedAt: nowIso,
          }
        : {
            claimedById: "",
            claimedByName: "",
            claimedAt: null,
          }
    );
    socketHub.emit("justdial:updated", {
      action: "updated",
      id,
      leadid: existing.leadid,
      status: updated?.status || existing.status,
    });
    return NextResponse.json({ ok: true, lead: updated });
  }

  if (action === "assign") {
    const staffId = body.staffId ? String(body.staffId).trim() : null;
    let staffName = "";
    if (staffId) {
      const staffList = await listActiveNonClientStaff().catch(() => []);
      staffName = staffList.find((s) => s.id === staffId)?.name || "";
    }
    const updated = await updateJustdialLead(id, {
      assignedStaffId: staffId,
      assignedStaffName: staffName,
    });
    socketHub.emit("justdial:updated", {
      action: "updated",
      id,
      leadid: existing.leadid,
      status: updated?.status || existing.status,
    });
    return NextResponse.json({ ok: true, lead: updated });
  }

  if (action === "save_notes") {
    const notes = String(body.notes ?? "").trim().slice(0, 2000);
    const updated = await updateJustdialLead(id, { notes });
    socketHub.emit("justdial:updated", {
      action: "updated",
      id,
      leadid: existing.leadid,
      status: updated?.status || existing.status,
    });
    return NextResponse.json({ ok: true, lead: updated });
  }

  if (action === "start_whatsapp_chat") {
    const normalizedPhone =
      existing.normalizedPhone ||
      normalizeWhatsAppPhone(existing.mobile) ||
      normalizeWhatsAppPhone(existing.phone);

    if (!normalizedPhone) {
      return NextResponse.json(
        {
          ok: false,
          error: "This Justdial lead does not have a valid WhatsApp mobile number.",
        },
        { status: 400 }
      );
    }

    const conv = getRawLibSqlClient("conversations");
    const nowIso = new Date().toISOString();
    const displayName =
      [existing.prefix, existing.name].filter(Boolean).join(" ").trim() ||
      existing.company ||
      normalizedPhone;

    const synced = await upsertSyncedContact({
      phone: normalizedPhone,
      name: displayName,
      email: existing.email || undefined,
      companyName: existing.company || undefined,
      city: existing.city || undefined,
      source: "JUSTDIAL",
      optInMarketing: existing.dncmobile === 1 ? false : undefined,
      lastContactedAt: nowIso,
    }).catch(() => ({ id: null }));

    const existingConv = await conv.execute({
      sql: `SELECT id FROM conversations WHERE customer_phone = ? LIMIT 1`,
      args: [normalizedPhone],
    });

    let conversationId = existingConv.rows[0]?.id
      ? String(existingConv.rows[0].id)
      : "";

    const previewLine = existing.category
      ? `Justdial Lead: ${existing.category}`
      : "Justdial Lead";

    if (!conversationId) {
      conversationId = `conv_${crypto.randomUUID().slice(0, 8)}`;
      await conv.execute({
        sql: `INSERT INTO conversations (
          id, customer_phone, customer_name, customer_id, status, priority, smart_category,
          assigned_staff_id, assigned_staff_name, assigned_team_name, escalation_level,
          unread_count, last_message_preview, last_message_at, waiting_since, window_expires_at,
          tags_json, created_at
        ) VALUES (?, ?, ?, ?, 'ASSIGNED', 'NORMAL', 'General Enquiry', ?, ?, 'Sales Team', 'P0', 0, ?, ?, NULL, NULL, ?, ?)`,
        args: [
          conversationId,
          normalizedPhone,
          displayName,
          synced?.id || null,
          user.id,
          user.name,
          previewLine.slice(0, 140),
          nowIso,
          JSON.stringify(["Classic Concepts", "Justdial Lead"]),
          nowIso,
        ],
      });
    }

    const noteId = `msg_jd_ctx_${crypto.randomUUID().slice(0, 8)}`;
    const dndNote =
      existing.dncmobile === 1 || existing.dncphone === 1
        ? " | DND Flagged (do not send bulk promos)"
        : "";
    const noteBody = [
      `Justdial Lead Opened (${existing.leadid})${dndNote}`,
      existing.category ? `Category: ${existing.category}` : "",
      existing.company ? `Company: ${existing.company}` : "",
      [existing.area, existing.city, existing.pincode].filter(Boolean).length > 0
        ? `Location: ${[existing.area, existing.city, existing.pincode].filter(Boolean).join(", ")}`
        : "",
      existing.notes ? `Notes: ${existing.notes}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    await conv
      .execute({
        sql: `INSERT INTO messages (
          id, conversation_id, direction, sender_type, sender_staff_id, sender_name,
          message_type, billing_category, body, metadata_json, delivery_status, created_at
        ) VALUES (?, ?, 'INTERNAL', 'STAFF', ?, ?, 'INTERNAL_NOTE', 'INTERNAL', ?, ?, 'SAVED', ?)`,
        args: [
          noteId,
          conversationId,
          user.id,
          user.name,
          noteBody,
          JSON.stringify({ justdialLeadId: existing.id, justdialExternalId: existing.leadid }),
          nowIso,
        ],
      })
      .catch(() => {});

    const updated = await updateJustdialLead(id, {
      conversationId,
      claimedById: existing.claimedById || user.id,
      claimedByName: existing.claimedByName || user.name,
      claimedAt: existing.claimedAt || nowIso,
    });

    socketHub.emit("conversation:updated", { conversationId });
    socketHub.emit("justdial:updated", {
      action: "updated",
      id,
      leadid: existing.leadid,
      status: updated?.status || existing.status,
    });

    return NextResponse.json({
      ok: true,
      conversationId,
      lead: updated,
    });
  }

  if (action === "delete") {
    if (
      !isSuperAdminCapable(user.role) &&
      user.role !== "ADMIN"
    ) {
      return NextResponse.json(
        { ok: false, error: "Only Admin, Superadmin, or Dev can delete leads." },
        { status: 403 }
      );
    }
    await deleteJustdialLead(id);
    socketHub.emit("justdial:updated", {
      action: "deleted",
      id,
      leadid: existing.leadid,
    });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json(
    { ok: false, error: "Unsupported Justdial action." },
    { status: 400 }
  );
}
