import { NextResponse } from "next/server";
import {
  ensureDatabasesBootstrapped,
  ensureEcosystemEnquiriesTable,
  ensureJustdialLeadsTable,
  ensureStaffTasksTable,
  getRawLibSqlClient,
  listOrdersAndQuotations,
} from "@cc/database";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export interface GlobalSearchHit {
  id: string;
  kind: "chat" | "contact" | "order" | "enquiry" | "task";
  title: string;
  subtitle: string;
  href: string;
  badge?: string;
}

export async function GET(req: Request) {
  const user = await getCurrentUser().catch(() => null);
  if (!user || user.status !== "ACTIVE" || user.role === "CLIENT") {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const rawQ = String(searchParams.get("q") || "").trim();
  if (rawQ.length < 2) {
    return NextResponse.json({
      ok: true,
      results: {
        chats: [] as GlobalSearchHit[],
        contacts: [] as GlobalSearchHit[],
        orders: [] as GlobalSearchHit[],
        enquiries: [] as GlobalSearchHit[],
        tasks: [] as GlobalSearchHit[],
      },
    });
  }

  await ensureDatabasesBootstrapped();
  await Promise.all([
    ensureStaffTasksTable().catch(() => {}),
    ensureEcosystemEnquiriesTable().catch(() => {}),
    ensureJustdialLeadsTable().catch(() => {}),
  ]);

  const like = `%${rawQ}%`;
  const conv = getRawLibSqlClient("conversations");
  const contactsDb = getRawLibSqlClient("contacts");
  const crm = getRawLibSqlClient("crm_orders");

  const [chatsRes, contactsRes, ordersRes, enquiriesRes, justdialRes, tasksRes] =
    await Promise.all([
      conv
        .execute({
          sql: `SELECT id, customer_name, customer_phone, last_message_preview, status
                FROM conversations
                WHERE customer_name LIKE ? OR customer_phone LIKE ? OR last_message_preview LIKE ?
                ORDER BY last_message_at DESC
                LIMIT 5`,
          args: [like, like, like],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] })),
      contactsDb
        .execute({
          sql: `SELECT id, name, phone, company_name, city
                FROM contacts
                WHERE name LIKE ? OR phone LIKE ? OR company_name LIKE ?
                ORDER BY updated_at DESC
                LIMIT 5`,
          args: [like, like, like],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] })),
      listOrdersAndQuotations({ query: rawQ, limit: 5 }).catch(() => ({
        orders: [],
      })),
      crm
        .execute({
          sql: `SELECT id, customer_name, customer_phone, product_name, status, brand
                FROM ecosystem_enquiries
                WHERE customer_name LIKE ? OR customer_phone LIKE ? OR product_name LIKE ? OR message LIKE ?
                ORDER BY created_at DESC
                LIMIT 5`,
          args: [like, like, like, like],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] })),
      crm
        .execute({
          sql: `SELECT id, leadid, name, mobile, company, category, status
                FROM justdial_leads
                WHERE name LIKE ? OR mobile LIKE ? OR phone LIKE ? OR company LIKE ? OR category LIKE ? OR leadid LIKE ?
                ORDER BY received_at DESC
                LIMIT 5`,
          args: [like, like, like, like, like, like],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] })),
      conv
        .execute({
          sql: `SELECT id, title, customer_name, customer_phone, status, due_label, conversation_id
                FROM staff_tasks
                WHERE title LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ?
                ORDER BY CASE status WHEN 'PENDING' THEN 0 ELSE 1 END, updated_at DESC
                LIMIT 5`,
          args: [like, like, like],
        })
        .catch(() => ({ rows: [] as Record<string, unknown>[] })),
    ]);

  const chats: GlobalSearchHit[] = chatsRes.rows.map((r) => {
    const id = String(r.id);
    const name = String(r.customer_name || r.customer_phone || "Chat");
    const phone = String(r.customer_phone || "");
    const preview = String(r.last_message_preview || "").slice(0, 60);
    return {
      id,
      kind: "chat",
      title: name,
      subtitle: [phone, preview].filter(Boolean).join(" • "),
      href: `/dashboard/inbox?chat=${encodeURIComponent(id)}`,
      badge: String(r.status || "") === "RESOLVED" ? "Done" : "Open",
    };
  });

  const contacts: GlobalSearchHit[] = contactsRes.rows.map((r) => ({
    id: String(r.id),
    kind: "contact",
    title: String(r.name || r.phone || "Contact"),
    subtitle: [
      String(r.phone || ""),
      String(r.company_name || ""),
      String(r.city || ""),
    ]
      .filter(Boolean)
      .join(" • "),
    href: "/dashboard/contacts",
  }));

  const orders: GlobalSearchHit[] = (ordersRes.orders || [])
    .slice(0, 5)
    .map((o) => ({
      id: String(o.id),
      kind: "order",
      title: `${o.orderno || o.orderNumber} (${o.custname || o.customerPhone})`,
      subtitle: [o.itemname || o.itemsSummary, o.awbNo ? `AWB: ${o.awbNo}` : ""]
        .filter(Boolean)
        .join(" • "),
      href: o.awbNo ? "/dashboard/tracking" : "/dashboard/orders",
      badge: o.orderstatus || o.fulfillmentStatus || "Order",
    }));

  const enquiries: GlobalSearchHit[] = [
    ...justdialRes.rows.map((r) => ({
      id: String(r.id),
      kind: "enquiry" as const,
      title: String(r.name || r.company || r.mobile || r.leadid || "Justdial Lead"),
      subtitle: [
        String(r.mobile || ""),
        String(r.category || ""),
        String(r.company || ""),
      ]
        .filter(Boolean)
        .join(" • "),
      href: `/dashboard/justdial?lead=${encodeURIComponent(String(r.id))}`,
      badge: `Justdial • ${String(r.status || "New")}`,
    })),
    ...enquiriesRes.rows.map((r) => ({
      id: String(r.id),
      kind: "enquiry" as const,
      title: String(r.customer_name || r.customer_phone || "Enquiry"),
      subtitle: [
        String(r.customer_phone || ""),
        String(r.product_name || ""),
        String(r.brand || "") === "CLASSIC_EDGE_53"
          ? "Classic Edge 53"
          : "Classic Concepts",
      ]
        .filter(Boolean)
        .join(" • "),
      href: "/dashboard/enquiries",
      badge: String(r.status || "New"),
    })),
  ].slice(0, 6);

  const tasks: GlobalSearchHit[] = tasksRes.rows.map((r) => {
    const convId = r.conversation_id ? String(r.conversation_id) : "";
    return {
      id: String(r.id),
      kind: "task",
      title: String(r.title || "Task"),
      subtitle: [
        String(r.customer_name || r.customer_phone || ""),
        String(r.due_label || ""),
      ]
        .filter(Boolean)
        .join(" • "),
      href: convId
        ? `/dashboard/inbox?chat=${encodeURIComponent(convId)}`
        : "/dashboard/tasks",
      badge: String(r.status || "PENDING"),
    };
  });

  return NextResponse.json({
    ok: true,
    results: { chats, contacts, orders, enquiries, tasks },
  });
}
