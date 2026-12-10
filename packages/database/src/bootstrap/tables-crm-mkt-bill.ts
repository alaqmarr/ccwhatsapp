import { getRawLibSqlClient } from "@cc/database/clients/handles";

export async function createCrmMarketingBillingQueueTables(): Promise<void> {
  const crm = getRawLibSqlClient("crm_orders");
  const mkt = getRawLibSqlClient("marketing");
  const bill = getRawLibSqlClient("billing_ops");
  const queue = getRawLibSqlClient("queue_jobs");

  await crm.batch(
    [
      `CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        phone TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        email TEXT,
        company_name TEXT,
        organization_type TEXT DEFAULT 'Business',
        city TEXT,
        gst_number TEXT,
        acrio_segment TEXT NOT NULL DEFAULT 'Active Prospect',
        tags_json TEXT NOT NULL DEFAULT '[]',
        lifetime_value_inr REAL NOT NULL DEFAULT 0,
        total_orders_count INTEGER NOT NULL DEFAULT 0,
        opt_in_marketing INTEGER NOT NULL DEFAULT 1,
        notes TEXT DEFAULT '',
        last_interaction_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS customer_orders (
        id TEXT PRIMARY KEY,
        external_order_id INTEGER,
        order_number TEXT NOT NULL UNIQUE,
        orderno TEXT NOT NULL DEFAULT '',
        customer_id TEXT NOT NULL,
        customer_phone TEXT NOT NULL,
        custname TEXT NOT NULL DEFAULT '',
        custmobile TEXT NOT NULL DEFAULT '',
        items_summary TEXT NOT NULL,
        itemname TEXT NOT NULL DEFAULT '',
        quantity INTEGER NOT NULL DEFAULT 1,
        qty TEXT NOT NULL DEFAULT '1',
        total_amount_inr REAL NOT NULL,
        ordamt TEXT NOT NULL DEFAULT '0',
        paidamt TEXT NOT NULL DEFAULT '0',
        dueamt TEXT NOT NULL DEFAULT '0',
        salesperson TEXT NOT NULL DEFAULT '',
        dispatchdate TEXT NOT NULL DEFAULT '',
        orderstatus TEXT NOT NULL DEFAULT 'pending',
        msgstatus TEXT NOT NULL DEFAULT 'pending',
        courier_name TEXT NOT NULL DEFAULT '',
        awb_no TEXT NOT NULL DEFAULT '',
        payment_status TEXT NOT NULL DEFAULT 'PAID',
        fulfillment_status TEXT NOT NULL DEFAULT 'PENDING',
        invoice_url TEXT,
        source TEXT NOT NULL DEFAULT 'EXTERNAL_API',
        ordered_at TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT ''
      )`,
      `CREATE TABLE IF NOT EXISTS quotations (
        id TEXT PRIMARY KEY,
        external_quotation_id TEXT DEFAULT '',
        quotation_no TEXT DEFAULT '',
        quotation_link TEXT NOT NULL,
        custname TEXT NOT NULL DEFAULT '',
        custmobile TEXT NOT NULL DEFAULT '',
        customer_phone TEXT NOT NULL,
        customer_id TEXT,
        conversation_id TEXT,
        amount TEXT DEFAULT '',
        salesperson TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        msgstatus TEXT NOT NULL DEFAULT 'pending',
        last_sent_at TEXT,
        last_sent_by TEXT,
        source TEXT NOT NULL DEFAULT 'EXTERNAL_API',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS _crm_migrations (
        id TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS customer_relations (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL,
        customer_phone TEXT NOT NULL,
        relation_type TEXT NOT NULL,
        summary TEXT NOT NULL,
        handled_by TEXT NOT NULL,
        occurred_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS order_trackings (
        id TEXT PRIMARY KEY,
        external_order_id INTEGER,
        order_id TEXT NOT NULL UNIQUE,
        lookup_key TEXT NOT NULL UNIQUE,
        brand TEXT NOT NULL DEFAULT 'CLASSIC_CONCEPTS',
        customer_name TEXT NOT NULL DEFAULT '',
        customer_phone TEXT NOT NULL DEFAULT '',
        conversation_id TEXT,
        items_summary TEXT NOT NULL DEFAULT '',
        qty TEXT NOT NULL DEFAULT '1',
        ordamt TEXT NOT NULL DEFAULT '0',
        paidamt TEXT NOT NULL DEFAULT '0',
        dueamt TEXT NOT NULL DEFAULT '0',
        salesperson TEXT NOT NULL DEFAULT '',
        dispatchdate TEXT NOT NULL DEFAULT '',
        orderstatus TEXT NOT NULL DEFAULT '',
        msgstatus TEXT NOT NULL DEFAULT 'pending',
        provider_code TEXT NOT NULL DEFAULT 'DELHIVERY',
        provider_name TEXT NOT NULL DEFAULT 'Delhivery',
        awb_number TEXT NOT NULL DEFAULT '',
        provider_tracking_url TEXT NOT NULL DEFAULT '',
        shipment_status TEXT NOT NULL DEFAULT 'DISPATCHED',
        estimated_delivery TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        lookups_count INTEGER NOT NULL DEFAULT 0,
        last_looked_up_at TEXT,
        created_by_name TEXT NOT NULL DEFAULT 'System',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS website_enquiry_sync_logs (
        id TEXT PRIMARY KEY,
        external_key TEXT NOT NULL UNIQUE,
        brand TEXT NOT NULL,
        customer_phone TEXT NOT NULL DEFAULT '',
        customer_email TEXT NOT NULL DEFAULT '',
        customer_name TEXT NOT NULL DEFAULT '',
        conversation_id TEXT,
        smart_reply_text TEXT DEFAULT '',
        assigned_staff_name TEXT DEFAULT '',
        whatsapp_dispatched INTEGER NOT NULL DEFAULT 0,
        email_dispatched INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS ecosystem_enquiries (
        id TEXT PRIMARY KEY,
        external_id TEXT NOT NULL,
        brand TEXT NOT NULL,
        brand_label TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        customer_email TEXT NOT NULL DEFAULT '',
        customer_phone TEXT NOT NULL DEFAULT '',
        product_name TEXT DEFAULT '',
        source TEXT NOT NULL DEFAULT 'Website Form',
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'New',
        ai_suggested_reply TEXT DEFAULT '',
        last_reply_text TEXT DEFAULT '',
        last_reply_channel TEXT DEFAULT '',
        replied_by_name TEXT DEFAULT '',
        replied_at TEXT,
        conversation_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS justdial_leads (
        id TEXT PRIMARY KEY,
        leadid TEXT NOT NULL,
        leadtype TEXT NOT NULL DEFAULT '',
        prefix TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '',
        mobile TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        normalized_phone TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        lead_date TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        city TEXT NOT NULL DEFAULT '',
        area TEXT NOT NULL DEFAULT '',
        brancharea TEXT NOT NULL DEFAULT '',
        dncmobile INTEGER NOT NULL DEFAULT 0,
        dncphone INTEGER NOT NULL DEFAULT 0,
        company TEXT NOT NULL DEFAULT '',
        pincode TEXT NOT NULL DEFAULT '',
        lead_time TEXT NOT NULL DEFAULT '',
        branchpin TEXT NOT NULL DEFAULT '',
        parentid TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'New',
        assigned_staff_id TEXT,
        assigned_staff_name TEXT NOT NULL DEFAULT '',
        claimed_by_id TEXT NOT NULL DEFAULT '',
        claimed_by_name TEXT NOT NULL DEFAULT '',
        claimed_at TEXT,
        notes TEXT NOT NULL DEFAULT '',
        conversation_id TEXT,
        raw_payload_json TEXT NOT NULL DEFAULT '{}',
        request_method TEXT NOT NULL DEFAULT 'POST',
        received_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_jd_leadid ON justdial_leads (leadid)`,
      `CREATE INDEX IF NOT EXISTS idx_jd_received ON justdial_leads (received_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_jd_status ON justdial_leads (status, received_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_jd_phone ON justdial_leads (normalized_phone)`,
    ],
    "write"
  );

  for (const ddl of [
    `ALTER TABLE customers ADD COLUMN preferred_staff_id TEXT`,
    `ALTER TABLE customers ADD COLUMN preferred_staff_name TEXT DEFAULT ''`,
    `ALTER TABLE customer_orders ADD COLUMN external_order_id INTEGER`,
    `ALTER TABLE customer_orders ADD COLUMN orderno TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE customer_orders ADD COLUMN custname TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE customer_orders ADD COLUMN custmobile TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE customer_orders ADD COLUMN itemname TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE customer_orders ADD COLUMN qty TEXT NOT NULL DEFAULT '1'`,
    `ALTER TABLE customer_orders ADD COLUMN ordamt TEXT NOT NULL DEFAULT '0'`,
    `ALTER TABLE customer_orders ADD COLUMN paidamt TEXT NOT NULL DEFAULT '0'`,
    `ALTER TABLE customer_orders ADD COLUMN dueamt TEXT NOT NULL DEFAULT '0'`,
    `ALTER TABLE customer_orders ADD COLUMN salesperson TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE customer_orders ADD COLUMN dispatchdate TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE customer_orders ADD COLUMN orderstatus TEXT NOT NULL DEFAULT 'pending'`,
    `ALTER TABLE customer_orders ADD COLUMN msgstatus TEXT NOT NULL DEFAULT 'pending'`,
    `ALTER TABLE customer_orders ADD COLUMN courier_name TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE customer_orders ADD COLUMN awb_no TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE customer_orders ADD COLUMN source TEXT NOT NULL DEFAULT 'EXTERNAL_API'`,
    `ALTER TABLE customer_orders ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`,
  ]) {
    try {
      await crm.execute(ddl);
    } catch {
      // Column already exists
    }
  }

  // One-time migration on next update: clear legacy demo/old rows from customer_orders
  const clearOrdersMigrationId = "clear_orders_for_erp_v1_20261201";
  const migCheck = await crm.execute({
    sql: `SELECT id FROM _crm_migrations WHERE id = ? LIMIT 1`,
    args: [clearOrdersMigrationId],
  });
  if (migCheck.rows.length === 0) {
    const nowIso = new Date().toISOString();
    await crm.batch(
      [
        { sql: `DELETE FROM customer_orders`, args: [] },
        {
          sql: `INSERT OR IGNORE INTO _crm_migrations (id, applied_at) VALUES (?, ?)`,
          args: [clearOrdersMigrationId, nowIso],
        },
      ],
      "write"
    );
  }

  await mkt.batch(
    [
      `CREATE TABLE IF NOT EXISTS templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        language TEXT NOT NULL DEFAULT 'en',
        category TEXT NOT NULL,
        header_text TEXT,
        body_text TEXT NOT NULL,
        footer_text TEXT,
        cta_label TEXT,
        cta_url TEXT,
        approval_status TEXT NOT NULL DEFAULT 'APPROVED',
        sent_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS marketing_lists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        source_type TEXT NOT NULL DEFAULT 'ACRIO_SMART',
        acrio_prompt TEXT,
        filter_rules_json TEXT NOT NULL DEFAULT '{}',
        member_phones_json TEXT NOT NULL DEFAULT '[]',
        members_count INTEGER NOT NULL DEFAULT 0,
        created_by_name TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS broadcasts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        list_id TEXT NOT NULL,
        list_name TEXT NOT NULL,
        template_id TEXT NOT NULL,
        template_name TEXT NOT NULL,
        billing_category TEXT NOT NULL DEFAULT 'MARKETING',
        custom_link_code TEXT,
        status TEXT NOT NULL DEFAULT 'COMPLETED',
        total_recipients INTEGER NOT NULL DEFAULT 0,
        sent_count INTEGER NOT NULL DEFAULT 0,
        delivered_count INTEGER NOT NULL DEFAULT 0,
        read_count INTEGER NOT NULL DEFAULT 0,
        client_billed_inr REAL NOT NULL DEFAULT 0,
        actual_meta_cost_inr REAL NOT NULL DEFAULT 0,
        created_by_name TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS broadcast_queue_settings (
        id TEXT PRIMARY KEY,
        default_pacing_mode TEXT NOT NULL DEFAULT 'SAFE_STEADY',
        delay_seconds INTEGER NOT NULL DEFAULT 4,
        batch_size INTEGER NOT NULL DEFAULT 25,
        batch_pause_seconds INTEGER NOT NULL DEFAULT 20,
        skip_recent_hours INTEGER NOT NULL DEFAULT 24,
        daily_marketing_cap INTEGER NOT NULL DEFAULT 250,
        auto_pause_on_consecutive_failures INTEGER NOT NULL DEFAULT 3,
        quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
        updated_by TEXT NOT NULL DEFAULT 'System',
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS broadcast_recipients (
        id TEXT PRIMARY KEY,
        broadcast_id TEXT NOT NULL,
        customer_name TEXT NOT NULL DEFAULT '',
        customer_phone TEXT NOT NULL,
        variables_json TEXT NOT NULL DEFAULT '[]',
        rendered_body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'QUEUED',
        skip_or_error_reason TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        scheduled_at TEXT NOT NULL,
        sent_at TEXT,
        wa_message_id TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS utm_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL DEFAULT 'PAGE_VIEW',
        brand TEXT NOT NULL DEFAULT 'CLASSIC_CONCEPTS',
        short_code TEXT,
        short_link_id TEXT,
        short_link_title TEXT,
        full_url TEXT NOT NULL,
        host TEXT NOT NULL DEFAULT '',
        pathname TEXT NOT NULL DEFAULT '/',
        product_slug TEXT,
        product_category TEXT,
        utm_source TEXT,
        utm_medium TEXT,
        utm_campaign TEXT,
        utm_content TEXT,
        utm_term TEXT,
        utm_id TEXT,
        click_id_type TEXT,
        click_id_value TEXT,
        extra_params_json TEXT NOT NULL DEFAULT '{}',
        visitor_hash TEXT NOT NULL,
        session_id TEXT NOT NULL,
        is_unique_visitor INTEGER NOT NULL DEFAULT 1,
        is_bot INTEGER NOT NULL DEFAULT 0,
        bot_name TEXT,
        referrer_url TEXT,
        referrer_domain TEXT,
        channel_group TEXT NOT NULL DEFAULT 'Direct',
        device_type TEXT NOT NULL DEFAULT 'Desktop',
        os_name TEXT NOT NULL DEFAULT 'Unknown',
        browser_name TEXT NOT NULL DEFAULT 'Unknown',
        user_agent TEXT,
        viewport_width INTEGER,
        viewport_height INTEGER,
        language TEXT,
        timezone TEXT,
        country_code TEXT,
        region_name TEXT,
        city_name TEXT,
        conversion_value_inr REAL,
        page_title TEXT,
        event_label TEXT,
        duration_ms INTEGER,
        created_by_staff TEXT,
        occurred_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS utm_saved_campaigns (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        brand TEXT NOT NULL DEFAULT 'CLASSIC_CONCEPTS',
        destination_url TEXT NOT NULL,
        final_utm_url TEXT NOT NULL,
        short_code TEXT,
        short_url TEXT,
        utm_source TEXT NOT NULL,
        utm_medium TEXT NOT NULL,
        utm_campaign TEXT NOT NULL,
        utm_content TEXT,
        utm_term TEXT,
        utm_id TEXT,
        notes TEXT DEFAULT '',
        created_by_name TEXT NOT NULL DEFAULT 'Staff',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    ],
    "write"
  );

  const extraMarketingColumns = [
    `ALTER TABLE templates ADD COLUMN header_type TEXT NOT NULL DEFAULT 'NONE'`,
    `ALTER TABLE templates ADD COLUMN header_media_url TEXT`,
    `ALTER TABLE templates ADD COLUMN header_location_json TEXT`,
    `ALTER TABLE templates ADD COLUMN buttons_json TEXT NOT NULL DEFAULT '[]'`,
    `ALTER TABLE templates ADD COLUMN variables_schema_json TEXT NOT NULL DEFAULT '[]'`,
    `ALTER TABLE templates ADD COLUMN meta_template_id TEXT`,
    `ALTER TABLE templates ADD COLUMN meta_quality_score TEXT NOT NULL DEFAULT 'GREEN'`,
    `ALTER TABLE templates ADD COLUMN rejection_reason TEXT`,
    `ALTER TABLE templates ADD COLUMN allow_category_change INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE templates ADD COLUMN code_expiration_minutes INTEGER`,
    `ALTER TABLE templates ADD COLUMN created_by_name TEXT DEFAULT 'System'`,
    `ALTER TABLE templates ADD COLUMN updated_at TEXT`,
    `ALTER TABLE templates ADD COLUMN flow_config_json TEXT NOT NULL DEFAULT '{}'`,
    `ALTER TABLE broadcasts ADD COLUMN pacing_mode TEXT NOT NULL DEFAULT 'SAFE_STEADY'`,
    `ALTER TABLE broadcasts ADD COLUMN delay_seconds INTEGER NOT NULL DEFAULT 4`,
    `ALTER TABLE broadcasts ADD COLUMN batch_size INTEGER NOT NULL DEFAULT 25`,
    `ALTER TABLE broadcasts ADD COLUMN batch_pause_seconds INTEGER NOT NULL DEFAULT 20`,
    `ALTER TABLE broadcasts ADD COLUMN skip_recent_hours INTEGER NOT NULL DEFAULT 24`,
    `ALTER TABLE broadcasts ADD COLUMN queued_count INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE broadcasts ADD COLUMN skipped_count INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE broadcasts ADD COLUMN failed_count INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE broadcasts ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE broadcasts ADD COLUMN paused_reason TEXT`,
    `ALTER TABLE broadcasts ADD COLUMN scheduled_for TEXT`,
    `ALTER TABLE broadcasts ADD COLUMN next_dispatch_at TEXT`,
    `ALTER TABLE broadcasts ADD COLUMN started_at TEXT`,
    `ALTER TABLE broadcasts ADD COLUMN completed_at TEXT`,
  ];
  for (const ddl of extraMarketingColumns) {
    try {
      await mkt.execute(ddl);
    } catch {
      // Column already exists
    }
  }

  await bill.batch(
    [
      `CREATE TABLE IF NOT EXISTS pricing_config (
        id TEXT PRIMARY KEY,
        client_marketing_rate_inr REAL NOT NULL DEFAULT 1.25,
        client_other_rate_inr REAL NOT NULL DEFAULT 0.45,
        client_free_request_rate_inr REAL NOT NULL DEFAULT 0.25,
        monthly_platform_fee_inr REAL NOT NULL DEFAULT 5500.0,
        monthly_minimum_bill_inr REAL NOT NULL DEFAULT 6750.0,
        actual_meta_marketing_rate_inr REAL NOT NULL DEFAULT 0.8631,
        actual_meta_utility_rate_inr REAL NOT NULL DEFAULT 0.115,
        actual_meta_auth_rate_inr REAL NOT NULL DEFAULT 0.115,
        actual_meta_service_rate_inr REAL NOT NULL DEFAULT 0.0,
        gst_rate_pct REAL NOT NULL DEFAULT 18.0,
        usd_to_inr_rate REAL NOT NULL DEFAULT 93.40,
        currency TEXT NOT NULL DEFAULT 'INR',
        updated_by TEXT DEFAULT 'System',
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS message_billing_ledger (
        id TEXT PRIMARY KEY,
        message_id TEXT,
        broadcast_id TEXT,
        conversation_id TEXT,
        customer_phone TEXT NOT NULL,
        category TEXT NOT NULL,
        client_unit_rate_inr REAL NOT NULL,
        actual_meta_unit_cost_inr REAL NOT NULL,
        margin_inr REAL NOT NULL,
        delivery_mode TEXT NOT NULL DEFAULT 'LIVE_META_CLOUD',
        staff_name TEXT NOT NULL,
        billed_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS backup_settings (
        id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        midnight_hour_ist INTEGER NOT NULL DEFAULT 0,
        midnight_minute_ist INTEGER NOT NULL DEFAULT 0,
        timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        google_drive_folder_id TEXT DEFAULT '',
        google_service_account_email TEXT DEFAULT '',
        google_private_key TEXT DEFAULT '',
        google_oauth_refresh_token TEXT DEFAULT '',
        google_client_id TEXT DEFAULT '',
        google_client_secret TEXT DEFAULT '',
        retention_days INTEGER NOT NULL DEFAULT 30,
        include_main_website_db INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        last_run_status TEXT,
        updated_by TEXT DEFAULT 'System',
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS backup_logs (
        id TEXT PRIMARY KEY,
        started_at TEXT NOT NULL,
        completed_at TEXT NOT NULL,
        trigger_source TEXT NOT NULL,
        status TEXT NOT NULL,
        databases_count INTEGER NOT NULL DEFAULT 6,
        total_bytes INTEGER NOT NULL DEFAULT 0,
        local_folder_path TEXT NOT NULL,
        google_drive_file_id TEXT,
        google_drive_link TEXT,
        details_message TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS ai_trace_logs (
        id TEXT PRIMARY KEY,
        timestamp_utc TEXT NOT NULL,
        website TEXT NOT NULL,
        outcome_source TEXT NOT NULL,
        response_cache_status TEXT NOT NULL,
        catalog_cache_status TEXT NOT NULL,
        product_lookup_triggered INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        thinking_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
        error_text TEXT,
        payload_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS ai_log_sync_state (
        file_path TEXT PRIMARY KEY,
        last_byte_offset INTEGER NOT NULL DEFAULT 0,
        last_size_bytes INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`,
    ],
    "write"
  );

  for (const alterSql of [
    `ALTER TABLE pricing_config ADD COLUMN gst_rate_pct REAL NOT NULL DEFAULT 18.0`,
    `ALTER TABLE pricing_config ADD COLUMN usd_to_inr_rate REAL NOT NULL DEFAULT 93.40`,
    `ALTER TABLE pricing_config ADD COLUMN client_free_request_rate_inr REAL NOT NULL DEFAULT 0.25`,
    `ALTER TABLE pricing_config ADD COLUMN monthly_platform_fee_inr REAL NOT NULL DEFAULT 5500.0`,
    `ALTER TABLE pricing_config ADD COLUMN monthly_minimum_bill_inr REAL NOT NULL DEFAULT 6750.0`,
    `ALTER TABLE message_billing_ledger ADD COLUMN delivery_mode TEXT NOT NULL DEFAULT 'LIVE_META_CLOUD'`,
  ]) {
    try {
      await bill.execute(alterSql);
    } catch {
      // Column already exists
    }
  }

  await queue.batch(
    [
      `CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        queue_name TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        run_after TEXT NOT NULL,
        error_text TEXT,
        processed_at TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS worker_heartbeats (
        worker_name TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        last_beat_at TEXT NOT NULL,
        processed_count INTEGER NOT NULL DEFAULT 0,
        info_json TEXT DEFAULT '{}'
      )`,
    ],
    "write"
  );
}
