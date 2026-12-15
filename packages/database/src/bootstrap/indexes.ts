import type { Client } from "@libsql/client";
import { isPostgresDatabaseActive } from "@cc/database/clients/env-config";
import { getRawLibSqlClient } from "@cc/database/clients/handles";

async function applyIndexesSafely(client: Client, statements: string[]): Promise<void> {
  for (const sql of statements) {
    try {
      await client.execute(sql);
    } catch (err) {
      const msg = (err as Error)?.message || String(err);
      if (!/already exists/i.test(msg)) {
        console.warn("[db-bootstrap] Index creation skipped/failed:", msg);
      }
    }
  }
}

export async function ensureAllDatabaseIndexes(): Promise<void> {
  const auth = getRawLibSqlClient("core_auth");
  const conv = getRawLibSqlClient("conversations");
  const contacts = getRawLibSqlClient("contacts");
  const crm = getRawLibSqlClient("crm_orders");
  const mkt = getRawLibSqlClient("marketing");
  const bill = getRawLibSqlClient("billing_ops");
  const queue = getRawLibSqlClient("queue_jobs");

  await Promise.all([
    applyIndexesSafely(auth, [
      `CREATE INDEX IF NOT EXISTS idx_email_logs_created ON email_dispatch_logs (created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id)`,
      `CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions (expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_users_status ON users (status)`,
    ]),
    applyIndexesSafely(conv, [
      `CREATE INDEX IF NOT EXISTS idx_conv_assign_conv ON conversation_assignments (conversation_id, assigned_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_assign_staff ON conversation_assignments (to_staff_id, assigned_at)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_assign_assigned_at ON conversation_assignments (assigned_at DESC, to_team_id, to_staff_id)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_assign_open ON conversation_assignments (conversation_id, assigned_at DESC) WHERE ended_at IS NULL`,
      `CREATE INDEX IF NOT EXISTS idx_conv_assign_phone ON conversation_assignments (customer_phone, assigned_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_status_last_msg ON conversations (status, last_message_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_team_status ON conversations (assigned_team_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_phone ON conversations (customer_phone)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_last_msg ON conversations (last_message_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_staff_status ON conversations (assigned_staff_id, status, last_message_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_waiting ON conversations (waiting_since, assigned_staff_id)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_created ON conversations (created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_resolved ON conversations (status, resolved_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_conv_resolved_only ON conversations (resolved_at DESC) WHERE resolved_at IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS idx_scs_user_pinned ON staff_conversation_states (user_id, pinned_at)`,
      `CREATE INDEX IF NOT EXISTS idx_scs_user_unread ON staff_conversation_states (user_id, unread_count)`,
      `CREATE INDEX IF NOT EXISTS idx_scs_conv ON staff_conversation_states (conversation_id)`,
      `CREATE INDEX IF NOT EXISTS idx_scs_conv_user ON staff_conversation_states (conversation_id, user_id)`,
      `CREATE INDEX IF NOT EXISTS idx_staff_notif_staff_read ON staff_notifications (staff_id, is_read, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_staff_notif_staff_arch_read ON staff_notifications (staff_id, is_archived, is_read, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_callback_status_created ON callback_requests (status, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_callback_conv_status ON callback_requests (conversation_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_team_members_staff ON team_members (staff_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_team_members_team_staff ON team_members (team_id, staff_id)`,
      `CREATE INDEX IF NOT EXISTS idx_msg_conv_created ON messages (conversation_id, created_at ASC)`,
      `CREATE INDEX IF NOT EXISTS idx_msg_conv_dir_created ON messages (conversation_id, direction, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_msg_conv_sender_created ON messages (conversation_id, sender_type, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_msg_failed_created ON messages (created_at DESC) WHERE delivery_status = 'FAILED'`,
      `CREATE INDEX IF NOT EXISTS idx_msg_inbound_conv_created ON messages (conversation_id, created_at DESC) WHERE direction = 'INBOUND'`,
      `CREATE INDEX IF NOT EXISTS idx_msg_tpl_name_created ON messages (template_name, created_at DESC) WHERE template_name IS NOT NULL AND template_name != ''`,
      `CREATE INDEX IF NOT EXISTS idx_conv_window_exp ON conversations (status, window_expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_msg_wa_id ON messages (wa_message_id)`,
      `CREATE INDEX IF NOT EXISTS idx_msg_created_dir ON messages (created_at DESC, direction)`,
      `CREATE INDEX IF NOT EXISTS idx_quick_replies_staff ON staff_quick_replies (staff_id, is_shared)`,
      `CREATE INDEX IF NOT EXISTS idx_ai_train_ex_enabled ON ai_training_examples (is_enabled, category)`,
      `CREATE INDEX IF NOT EXISTS idx_call_queue_status ON call_dispatch_queue (status, assigned_staff_id, created_at DESC)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_links_code_unique ON custom_links (LOWER(code))`,
      `CREATE INDEX IF NOT EXISTS idx_custom_links_slug ON custom_links (LOWER(product_slug))`,
      `CREATE INDEX IF NOT EXISTS idx_lead_fwd_created ON lead_forwards (created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_lead_fwd_status_created ON lead_forwards (delivery_status, created_at ASC)`,
      `CREATE INDEX IF NOT EXISTS idx_lead_fwd_staff_status ON lead_forwards (staff_id, delivery_status, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_tasks_staff_status_due ON staff_tasks (assigned_staff_id, status, due_at)`,
      `CREATE INDEX IF NOT EXISTS idx_tasks_status_due ON staff_tasks (status, due_at)`,
      `CREATE INDEX IF NOT EXISTS idx_tasks_conv_status_created ON staff_tasks (conversation_id, status, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_call_queue_staff_created ON call_dispatch_queue (assigned_staff_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_csm_phone_created ON customer_shared_media (customer_phone, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_csm_conv_created ON customer_shared_media (conversation_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_csm_wa_media ON customer_shared_media (wa_media_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_msg_wa_id_unique ON messages (wa_message_id) WHERE wa_message_id IS NOT NULL AND TRIM(wa_message_id) != ''`,
    ]),
    applyIndexesSafely(contacts, [
      `CREATE INDEX IF NOT EXISTS idx_contacts_stage ON contacts (stage, opt_in_marketing)`,
      `CREATE INDEX IF NOT EXISTS idx_contacts_updated ON contacts (updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_contacts_city ON contacts (city)`,
      `CREATE INDEX IF NOT EXISTS idx_contacts_pref_staff ON contacts (preferred_staff_id)`,
      `CREATE INDEX IF NOT EXISTS idx_contacts_source_stage ON contacts (source, stage)`,
    ]),
    applyIndexesSafely(crm, [
      `CREATE INDEX IF NOT EXISTS idx_order_trackings_lookup ON order_trackings (lookup_key)`,
      `CREATE INDEX IF NOT EXISTS idx_order_trackings_lower_awb ON order_trackings (LOWER(awb_number))`,
      `CREATE INDEX IF NOT EXISTS idx_order_trackings_phone ON order_trackings (customer_phone)`,
      `CREATE INDEX IF NOT EXISTS idx_order_trackings_updated ON order_trackings (updated_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_eco_enq_created ON ecosystem_enquiries (created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_eco_enq_phone ON ecosystem_enquiries (customer_phone)`,
      `CREATE INDEX IF NOT EXISTS idx_eco_enq_brand_status ON ecosystem_enquiries (brand, status)`,
      `CREATE INDEX IF NOT EXISTS idx_cust_orders_phone_date ON customer_orders (customer_phone, ordered_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_cust_orders_cust_id ON customer_orders (customer_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_cust_orders_ext_id ON customer_orders (external_order_id) WHERE external_order_id IS NOT NULL`,
      `CREATE INDEX IF NOT EXISTS idx_cust_orders_orderstatus ON customer_orders (orderstatus, ordered_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_co_ordered_at ON customer_orders (ordered_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_quotations_created ON quotations (created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_quot_status_created ON quotations (msgstatus, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_quotations_phone ON quotations (customer_phone)`,
      `CREATE INDEX IF NOT EXISTS idx_jd_leadid ON justdial_leads (leadid)`,
      `CREATE INDEX IF NOT EXISTS idx_jd_received_at ON justdial_leads (received_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_cust_rel_phone_date ON customer_relations (customer_phone, occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_cust_rel_cust_id ON customer_relations (customer_id)`,
      `CREATE INDEX IF NOT EXISTS idx_customers_optin ON customers (opt_in_marketing, lifetime_value_inr DESC)`,
    ]),
    applyIndexesSafely(mkt, [
      `CREATE INDEX IF NOT EXISTS idx_bc_rec_broadcast_status ON broadcast_recipients (broadcast_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_br_wa_msg_id ON broadcast_recipients (wa_message_id)`,
      `CREATE INDEX IF NOT EXISTS idx_br_bc_status_sched ON broadcast_recipients (broadcast_id, status, scheduled_at ASC, created_at ASC)`,
      `CREATE INDEX IF NOT EXISTS idx_br_status_sched ON broadcast_recipients (status, scheduled_at)`,
      `CREATE INDEX IF NOT EXISTS idx_br_status_sent ON broadcast_recipients (status, sent_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_bc_rec_phone_sent ON broadcast_recipients (customer_phone, sent_at)`,
      `CREATE INDEX IF NOT EXISTS idx_broadcasts_queue ON broadcasts (status, next_dispatch_at, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_broadcasts_created ON broadcasts (created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_utm_visitor_brand_occ ON utm_events (visitor_hash, brand, occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_templates_approval ON templates (approval_status)`,
      `CREATE INDEX IF NOT EXISTS idx_utm_events_occurred ON utm_events (occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_utm_events_brand_occurred ON utm_events (brand, occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_utm_events_type_bot_occurred ON utm_events (event_type, is_bot, occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_utm_events_source_medium ON utm_events (utm_source, utm_medium, occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_utm_events_campaign ON utm_events (utm_campaign, occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_utm_events_shortcode ON utm_events (short_code, occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_utm_events_product ON utm_events (brand, product_slug, occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_utm_events_visitor ON utm_events (visitor_hash, occurred_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_utm_campaigns_brand ON utm_saved_campaigns (brand, created_at DESC)`,
    ]),
    applyIndexesSafely(bill, [
      `CREATE INDEX IF NOT EXISTS idx_ledger_billed_at ON message_billing_ledger (billed_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_ledger_conv ON message_billing_ledger (conversation_id)`,
      `CREATE INDEX IF NOT EXISTS idx_ledger_broadcast ON message_billing_ledger (broadcast_id)`,
      `CREATE INDEX IF NOT EXISTS idx_ai_trace_ts ON ai_trace_logs (timestamp_utc DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_ai_trace_web_ts ON ai_trace_logs (website, timestamp_utc DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_ai_trace_outcome ON ai_trace_logs (outcome_source)`,
      `CREATE INDEX IF NOT EXISTS idx_ai_trace_outcome_ts ON ai_trace_logs (outcome_source, timestamp_utc DESC)`,
    ]),
    applyIndexesSafely(queue, [
      `CREATE INDEX IF NOT EXISTS idx_jobs_queue_status ON jobs (queue_name, status, run_after)`,
      `CREATE INDEX IF NOT EXISTS idx_jobs_status_run_after ON jobs (status, run_after ASC)`,
      `CREATE INDEX IF NOT EXISTS idx_jobs_status_proc ON jobs (status, processed_at)`,
      `CREATE INDEX IF NOT EXISTS idx_jobs_processing ON jobs (processed_at) WHERE status = 'PROCESSING'`,
      `CREATE INDEX IF NOT EXISTS idx_jobs_cleanup ON jobs (status, created_at)`,
    ]),
  ]);

  if (isPostgresDatabaseActive()) {
    const hasPgTrgm = await conv
      .execute(`CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public`)
      .then(async () => {
        await conv
          .execute(`ALTER EXTENSION pg_trgm SET SCHEMA public`)
          .catch(() => {});
        return true;
      })
      .catch((err) => {
        console.warn(
          "[db-bootstrap] Could not ensure pg_trgm extension:",
          (err as Error)?.message || String(err)
        );
        return false;
      });
    await Promise.all([
      applyIndexesSafely(conv, [
        `CREATE INDEX IF NOT EXISTS idx_conv_phone_suffix10 ON conversations (RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10))`,
        `CREATE INDEX IF NOT EXISTS idx_conv_assign_phone_suffix10 ON conversation_assignments (RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10), assigned_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_csm_phone_suffix10 ON customer_shared_media (RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10))`,
        `CREATE INDEX IF NOT EXISTS idx_callback_phone_suffix10 ON callback_requests (RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10))`,
        ...(hasPgTrgm
          ? [
              `CREATE INDEX IF NOT EXISTS idx_conv_cust_name_trgm ON conversations USING GIN (customer_name public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_conv_cust_phone_trgm ON conversations USING GIN (customer_phone public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_conv_preview_trgm ON conversations USING GIN (last_message_preview public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_msg_body_trgm ON messages USING GIN (body public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_tasks_title_trgm ON staff_tasks USING GIN (title public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_tasks_cust_name_trgm ON staff_tasks USING GIN (customer_name public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_tasks_cust_phone_trgm ON staff_tasks USING GIN (customer_phone public.gin_trgm_ops)`,
            ]
          : []),
      ]),
      hasPgTrgm
        ? applyIndexesSafely(contacts, [
            `CREATE INDEX IF NOT EXISTS idx_contacts_phone_suffix10 ON contacts (RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 10))`,
            `CREATE INDEX IF NOT EXISTS idx_contacts_name_trgm ON contacts USING GIN (name public.gin_trgm_ops)`,
            `CREATE INDEX IF NOT EXISTS idx_contacts_phone_trgm ON contacts USING GIN (phone public.gin_trgm_ops)`,
            `CREATE INDEX IF NOT EXISTS idx_contacts_company_trgm ON contacts USING GIN (company_name public.gin_trgm_ops)`,
            `CREATE INDEX IF NOT EXISTS idx_contacts_email_trgm ON contacts USING GIN (email public.gin_trgm_ops)`,
          ])
        : applyIndexesSafely(contacts, [
            `CREATE INDEX IF NOT EXISTS idx_contacts_phone_suffix10 ON contacts (RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 10))`,
          ]),
      applyIndexesSafely(crm, [
        `CREATE INDEX IF NOT EXISTS idx_eco_phone_suffix10 ON ecosystem_enquiries (RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10))`,
        `CREATE INDEX IF NOT EXISTS idx_customers_phone_suffix10 ON customers (RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 10))`,
        `CREATE INDEX IF NOT EXISTS idx_co_lower_orderno ON customer_orders (LOWER(orderno))`,
        `CREATE INDEX IF NOT EXISTS idx_co_lower_order_num ON customer_orders (LOWER(order_number))`,
        `CREATE INDEX IF NOT EXISTS idx_co_lower_eff_orderno ON customer_orders (LOWER(COALESCE(NULLIF(orderno, ''), order_number)))`,
        `CREATE INDEX IF NOT EXISTS idx_co_phone_suffix10 ON customer_orders (RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10))`,
        `CREATE INDEX IF NOT EXISTS idx_co_lower_id ON customer_orders (LOWER(id))`,
        `CREATE INDEX IF NOT EXISTS idx_co_alnum_order_num ON customer_orders (REGEXP_REPLACE(LOWER(COALESCE(order_number, '')), '[^a-z0-9]', '', 'g'))`,
        `CREATE INDEX IF NOT EXISTS idx_ot_alnum_orderid ON order_trackings (REGEXP_REPLACE(LOWER(COALESCE(order_id, '')), '[^a-z0-9]', '', 'g'))`,
        `CREATE INDEX IF NOT EXISTS idx_ot_alnum_awb ON order_trackings (REGEXP_REPLACE(LOWER(COALESCE(awb_no, '')), '[^a-z0-9]', '', 'g'))`,
        ...(hasPgTrgm
          ? [
              `CREATE INDEX IF NOT EXISTS idx_co_orderno_trgm ON customer_orders USING GIN (orderno public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_co_order_num_trgm ON customer_orders USING GIN (order_number public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_co_custname_trgm ON customer_orders USING GIN (custname public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_co_custmobile_trgm ON customer_orders USING GIN (custmobile public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_co_awb_trgm ON customer_orders USING GIN (awb_no public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_eco_custname_trgm ON ecosystem_enquiries USING GIN (customer_name public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_eco_custphone_trgm ON ecosystem_enquiries USING GIN (customer_phone public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_eco_product_trgm ON ecosystem_enquiries USING GIN (product_name public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_jd_name_trgm ON justdial_leads USING GIN (name public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_jd_mobile_trgm ON justdial_leads USING GIN (mobile public.gin_trgm_ops)`,
              `CREATE INDEX IF NOT EXISTS idx_jd_company_trgm ON justdial_leads USING GIN (company public.gin_trgm_ops)`,
            ]
          : []),
      ]),
    ]);
  }
}
