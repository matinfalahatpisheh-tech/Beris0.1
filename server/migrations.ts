import type { DatabaseSync } from 'node:sqlite';
import { repairPlaceholderWarehousePolicies } from './policyRepair.ts';
import { ensureAiAssistantConversationSchema } from './services/aiConversationService.ts';

export interface Migration {
  id: number;
  name: string;
  run: (db: DatabaseSync) => void;
}

function tableHasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return cols.some((c) => c.name === column);
}

function addColumnIfMissing(db: DatabaseSync, table: string, column: string, definition: string): void {
  if (!tableHasColumn(db, table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

const MIGRATIONS: Migration[] = [
  {
    id: 1,
    name: '001_initial_tables',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS businesses (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          trade_segment TEXT NOT NULL,
          owner_name TEXT NOT NULL,
          settings_json TEXT NOT NULL,
          demo_unlocked INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          name TEXT NOT NULL,
          phone_or_email TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE(business_id, phone_or_email)
        );

        CREATE TABLE IF NOT EXISTS parties (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          name TEXT NOT NULL,
          type TEXT NOT NULL,
          phone TEXT NOT NULL,
          national_or_economic_id TEXT,
          credit_limit_rial INTEGER NOT NULL DEFAULT 0,
          notes TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS products (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          sku TEXT NOT NULL,
          name TEXT NOT NULL,
          unit TEXT NOT NULL,
          unit_price_rial INTEGER NOT NULL,
          cost_price_rial INTEGER NOT NULL,
          stock_qty INTEGER NOT NULL,
          min_stock_threshold INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS invoices (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          number TEXT NOT NULL,
          type TEXT NOT NULL,
          status TEXT NOT NULL,
          party_id TEXT NOT NULL,
          party_name TEXT NOT NULL,
          issue_date_iso TEXT NOT NULL,
          due_date_iso TEXT NOT NULL,
          data_json TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          confirmed_at TEXT,
          reversed_by_entry_id TEXT
        );

        CREATE TABLE IF NOT EXISTS checks (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          direction TEXT NOT NULL,
          party_id TEXT NOT NULL,
          party_name TEXT NOT NULL,
          sayad_id TEXT NOT NULL,
          serial_number TEXT NOT NULL,
          bank_name TEXT NOT NULL,
          amount_rial INTEGER NOT NULL,
          issue_date_iso TEXT NOT NULL,
          due_date_iso TEXT NOT NULL,
          status TEXT NOT NULL,
          endorsed_to_party_id TEXT,
          endorsed_to_party_name TEXT,
          invoice_id TEXT,
          notes TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS expenses (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          title TEXT NOT NULL,
          category TEXT NOT NULL,
          amount_rial INTEGER NOT NULL,
          payment_source TEXT NOT NULL,
          date_iso TEXT NOT NULL,
          status TEXT NOT NULL,
          notes TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS journal_entries (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          date_iso TEXT NOT NULL,
          reference_type TEXT NOT NULL,
          reference_id TEXT NOT NULL,
          description TEXT NOT NULL,
          lines_json TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          is_reversal INTEGER NOT NULL DEFAULT 0,
          reverses_entry_id TEXT
        );

        CREATE TABLE IF NOT EXISTS review_queue (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          image_data_url TEXT,
          data_json TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          provider_name TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          user_name TEXT NOT NULL,
          user_role TEXT NOT NULL,
          action TEXT NOT NULL,
          target_type TEXT NOT NULL,
          target_id TEXT NOT NULL,
          summary TEXT NOT NULL,
          timestamp_iso TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          party_id TEXT NOT NULL,
          channel TEXT NOT NULL,
          tone TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    id: 2,
    name: '002_version_and_extended_columns',
    run: (db) => {
      addColumnIfMissing(db, 'parties', 'organization_type', "TEXT NOT NULL DEFAULT 'retail'");
      addColumnIfMissing(db, 'parties', 'pricing_tier', "TEXT NOT NULL DEFAULT 'standard'");
      addColumnIfMissing(db, 'parties', 'contract_discount_bps', 'INTEGER NOT NULL DEFAULT 0');
      addColumnIfMissing(db, 'parties', 'version', 'INTEGER NOT NULL DEFAULT 1');
      addColumnIfMissing(db, 'parties', 'updated_at', 'TEXT');

      addColumnIfMissing(db, 'products', 'brand', 'TEXT');
      addColumnIfMissing(db, 'products', 'category', 'TEXT');
      addColumnIfMissing(db, 'products', 'storage_condition', 'TEXT');
      addColumnIfMissing(db, 'products', 'reorder_point', 'INTEGER');
      addColumnIfMissing(db, 'products', 'variants_json', 'TEXT');
      addColumnIfMissing(db, 'products', 'track_batches', 'INTEGER NOT NULL DEFAULT 0');
      addColumnIfMissing(db, 'products', 'version', 'INTEGER NOT NULL DEFAULT 1');
      addColumnIfMissing(db, 'products', 'updated_at', 'TEXT');

      addColumnIfMissing(db, 'invoices', 'doc_kind', "TEXT NOT NULL DEFAULT 'invoice'");
      addColumnIfMissing(db, 'invoices', 'version', 'INTEGER NOT NULL DEFAULT 1');
      addColumnIfMissing(db, 'invoices', 'updated_at', 'TEXT');

      addColumnIfMissing(db, 'checks', 'version', 'INTEGER NOT NULL DEFAULT 1');
    },
  },
  {
    id: 3,
    name: '003_warehouses_batches_movements_contracts',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS warehouses (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          name TEXT NOT NULL,
          code TEXT NOT NULL,
          location TEXT NOT NULL,
          is_default INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS product_batches (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          product_id TEXT NOT NULL,
          warehouse_id TEXT NOT NULL,
          lot_number TEXT NOT NULL,
          mfg_date_iso TEXT NOT NULL,
          expiry_date_iso TEXT NOT NULL,
          qty_on_hand INTEGER NOT NULL,
          cost_price_rial INTEGER NOT NULL,
          supplier_id TEXT,
          recall_status TEXT NOT NULL DEFAULT 'active',
          recall_notes TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS inventory_movements (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          product_id TEXT NOT NULL,
          warehouse_id TEXT NOT NULL,
          batch_id TEXT,
          movement_type TEXT NOT NULL,
          qty_delta INTEGER NOT NULL,
          unit_cost_rial INTEGER NOT NULL,
          reference_type TEXT,
          reference_id TEXT,
          notes TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS institutional_contracts (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          party_id TEXT NOT NULL,
          party_name TEXT NOT NULL,
          title TEXT NOT NULL,
          discount_bps INTEGER NOT NULL DEFAULT 0,
          payment_terms_days INTEGER NOT NULL DEFAULT 30,
          start_date_iso TEXT NOT NULL,
          end_date_iso TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          notes TEXT,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    id: 4,
    name: '004_ai_memory_and_automations',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ai_memories (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          scope TEXT NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'user',
          created_by TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS automations (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          title TEXT NOT NULL,
          prompt_text TEXT NOT NULL,
          trigger_type TEXT NOT NULL,
          action_summary TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          last_run_at TEXT,
          last_result_summary TEXT,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    id: 5,
    name: '005_hr_assets_and_promises',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS payment_promises (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          party_id TEXT NOT NULL,
          party_name TEXT NOT NULL,
          check_id TEXT,
          promised_date_iso TEXT NOT NULL,
          amount_rial INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'open',
          notes TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS employees (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          full_name TEXT NOT NULL,
          role_title TEXT NOT NULL,
          phone TEXT NOT NULL,
          base_salary_rial INTEGER NOT NULL,
          advances_rial INTEGER NOT NULL DEFAULT 0,
          hire_date_iso TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS fixed_assets (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          asset_code TEXT NOT NULL,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          purchase_date_iso TEXT NOT NULL,
          purchase_cost_rial INTEGER NOT NULL,
          useful_life_months INTEGER NOT NULL,
          salvage_value_rial INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS loans_obligations (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          lender_name TEXT NOT NULL,
          principal_rial INTEGER NOT NULL,
          monthly_installment_rial INTEGER NOT NULL,
          remaining_installments INTEGER NOT NULL,
          next_due_date_iso TEXT NOT NULL,
          notes TEXT,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    id: 6,
    name: '006_accountant_shares',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS accountant_shares (
          id TEXT PRIMARY KEY,
          token TEXT UNIQUE NOT NULL,
          business_id TEXT NOT NULL,
          label TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          revoked INTEGER NOT NULL DEFAULT 0,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    id: 7,
    name: '007_catalog_and_party_master',
    run: (db) => {
      // Extended Medical Product Catalog columns
      addColumnIfMissing(db, 'products', 'barcode', 'TEXT');
      addColumnIfMissing(db, 'products', 'purchase_unit', 'TEXT');
      addColumnIfMissing(db, 'products', 'sale_unit', 'TEXT');
      addColumnIfMissing(db, 'products', 'units_per_box', 'INTEGER');
      addColumnIfMissing(db, 'products', 'boxes_per_carton', 'INTEGER');
      addColumnIfMissing(db, 'products', 'packaging_type', 'TEXT');
      addColumnIfMissing(db, 'products', 'wholesale_price_rial', 'INTEGER');
      addColumnIfMissing(db, 'products', 'institutional_price_rial', 'INTEGER');
      addColumnIfMissing(db, 'products', 'vip_price_rial', 'INTEGER');
      addColumnIfMissing(db, 'products', 'safety_stock', 'INTEGER');
      addColumnIfMissing(db, 'products', 'lead_time_days', 'INTEGER');
      addColumnIfMissing(db, 'products', 'model', 'TEXT');
      addColumnIfMissing(db, 'products', 'size_spec', 'TEXT');
      addColumnIfMissing(db, 'products', 'color_spec', 'TEXT');
      addColumnIfMissing(db, 'products', 'sub_category', 'TEXT');
      addColumnIfMissing(db, 'products', 'technical_specs_json', 'TEXT');
      addColumnIfMissing(db, 'products', 'storage_location', 'TEXT');
      addColumnIfMissing(db, 'products', 'image_data_url', 'TEXT');
      addColumnIfMissing(db, 'products', 'similar_product_ids_json', 'TEXT');
      addColumnIfMissing(db, 'products', 'substitute_product_ids_json', 'TEXT');

      // Extended Customer & Supplier Dossier columns
      addColumnIfMissing(db, 'parties', 'secondary_phone', 'TEXT');
      addColumnIfMissing(db, 'parties', 'contact_person', 'TEXT');
      addColumnIfMissing(db, 'parties', 'email', 'TEXT');
      addColumnIfMissing(db, 'parties', 'address', 'TEXT');
      addColumnIfMissing(db, 'parties', 'city', 'TEXT');
      addColumnIfMissing(db, 'parties', 'postal_code', 'TEXT');
      addColumnIfMissing(db, 'parties', 'payment_terms_days', 'INTEGER DEFAULT 30');
      addColumnIfMissing(db, 'parties', 'customer_group', 'TEXT');
      addColumnIfMissing(db, 'parties', 'assigned_salesperson_id', 'TEXT');
      addColumnIfMissing(db, 'parties', 'assigned_salesperson_name', 'TEXT');
      addColumnIfMissing(db, 'parties', 'supplied_categories_json', 'TEXT');
      addColumnIfMissing(db, 'parties', 'supplied_brands_json', 'TEXT');
      addColumnIfMissing(db, 'parties', 'last_contact_iso', 'TEXT');
      addColumnIfMissing(db, 'parties', 'next_follow_up_iso', 'TEXT');
      addColumnIfMissing(db, 'parties', 'follow_up_note', 'TEXT');

      db.exec(`
        CREATE TABLE IF NOT EXISTS product_suppliers (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          product_id TEXT NOT NULL,
          supplier_id TEXT NOT NULL,
          supplier_name TEXT NOT NULL,
          supplier_sku TEXT,
          last_quoted_price_rial INTEGER NOT NULL DEFAULT 0,
          min_order_qty INTEGER NOT NULL DEFAULT 1,
          lead_time_days INTEGER NOT NULL DEFAULT 3,
          payment_terms_days INTEGER NOT NULL DEFAULT 30,
          is_primary INTEGER NOT NULL DEFAULT 0,
          last_quoted_date_iso TEXT NOT NULL,
          notes TEXT,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS party_activities (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          party_id TEXT NOT NULL,
          activity_type TEXT NOT NULL,
          title TEXT NOT NULL,
          notes TEXT,
          date_iso TEXT NOT NULL,
          next_follow_up_iso TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    id: 8,
    name: '008_phase0_valuation_security_idempotency',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS stock_valuation_layers (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          product_id TEXT NOT NULL,
          warehouse_id TEXT,
          batch_id TEXT,
          source_type TEXT NOT NULL,
          source_id TEXT,
          unit_cost_rial INTEGER NOT NULL,
          initial_qty INTEGER NOT NULL,
          remaining_qty INTEGER NOT NULL,
          acquired_date_iso TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_svl_biz_prod
          ON stock_valuation_layers(business_id, product_id, acquired_date_iso);

        CREATE TABLE IF NOT EXISTS idempotency_records (
          business_id TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          method TEXT NOT NULL,
          path TEXT NOT NULL,
          status_code INTEGER NOT NULL,
          response_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (business_id, idempotency_key, method, path)
        );

        CREATE TABLE IF NOT EXISTS user_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          business_id TEXT NOT NULL,
          token_jti TEXT UNIQUE NOT NULL,
          device_label TEXT,
          ip_address TEXT,
          revoked_at TEXT,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_user_sessions_user
          ON user_sessions(user_id, business_id, revoked_at);

        CREATE TABLE IF NOT EXISTS rate_limit_hits (
          bucket_key TEXT NOT NULL,
          hit_ts INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_rate_limit_bucket_ts
          ON rate_limit_hits(bucket_key, hit_ts);
      `);

      addColumnIfMissing(db, 'audit_logs', 'actor_type', "TEXT NOT NULL DEFAULT 'human'");
      addColumnIfMissing(db, 'audit_logs', 'before_json', 'TEXT');
      addColumnIfMissing(db, 'audit_logs', 'after_json', 'TEXT');
      addColumnIfMissing(db, 'audit_logs', 'request_id', 'TEXT');
      addColumnIfMissing(db, 'audit_logs', 'ip_address', 'TEXT');

      db.exec(`
        CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
        BEFORE UPDATE ON audit_logs
        BEGIN
          SELECT RAISE(ABORT, 'audit_logs is append-only');
        END;

        CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
        BEFORE DELETE ON audit_logs
        BEGIN
          SELECT RAISE(ABORT, 'audit_logs is append-only');
        END;
      `);

      // Seed opening valuation layers idempotently for existing products with positive stock
      const existingProducts = db
        .prepare('SELECT id, business_id, stock_qty, cost_price_rial FROM products WHERE stock_qty > 0')
        .all() as Array<{ id: string; business_id: string; stock_qty: number; cost_price_rial: number }>;

      const hasLayerStmt = db.prepare(
        'SELECT 1 FROM stock_valuation_layers WHERE business_id = ? AND product_id = ? LIMIT 1'
      );
      const insertLayerStmt = db.prepare(
        `INSERT OR IGNORE INTO stock_valuation_layers (
          id, business_id, product_id, warehouse_id, batch_id, source_type, source_id,
          unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at
        ) VALUES (?, ?, ?, NULL, NULL, 'opening', 'migration_008', ?, ?, ?, ?, ?)`
      );
      const nowIso = new Date().toISOString();
      const todayDate = nowIso.slice(0, 10);

      for (const p of existingProducts) {
        const exists = hasLayerStmt.get(p.business_id, p.id);
        if (!exists) {
          insertLayerStmt.run(
            `svl_open_${p.id}`,
            p.business_id,
            p.id,
            Math.max(0, p.cost_price_rial),
            p.stock_qty,
            p.stock_qty,
            todayDate,
            nowIso
          );
        }
      }
    },
  },
  {
    id: 9,
    name: '009_policies_pods_payroll',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS user_policies (
          user_id TEXT NOT NULL,
          business_id TEXT NOT NULL,
          full_name TEXT NOT NULL,
          role TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1,
          shift_json TEXT NOT NULL,
          approval_limit_rial INTEGER NOT NULL DEFAULT 2000000000,
          allowed_warehouse_ids_json TEXT NOT NULL DEFAULT '[]',
          allowed_customer_group_ids_json TEXT NOT NULL DEFAULT '[]',
          commission_rate_pct REAL,
          monthly_target_rial INTEGER,
          can_override_after_hours INTEGER NOT NULL DEFAULT 0,
          requires_second_approver_above_rial INTEGER,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (business_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS work_pods (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          name_fa TEXT NOT NULL,
          member_user_ids_json TEXT NOT NULL,
          allowed_kinds_json TEXT NOT NULL,
          auto_draft_for_target_role INTEGER NOT NULL DEFAULT 1,
          pinned_notes_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_work_pods_biz
          ON work_pods(business_id);

        CREATE TABLE IF NOT EXISTS pod_handoff_items (
          id TEXT PRIMARY KEY,
          pod_id TEXT NOT NULL,
          business_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          title_fa TEXT NOT NULL,
          stage TEXT NOT NULL,
          created_by_user_id TEXT NOT NULL,
          assigned_to_user_id TEXT,
          amount_rial INTEGER,
          trace_json TEXT NOT NULL,
          low_confidence_fields_json TEXT NOT NULL DEFAULT '[]',
          created_at_jalali TEXT NOT NULL,
          updated_at_jalali TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pod_handoff_items_biz_pod
          ON pod_handoff_items(business_id, pod_id, updated_at);

        CREATE TABLE IF NOT EXISTS payroll_runs (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          period_jalali TEXT NOT NULL,
          status TEXT NOT NULL,
          policy_disclaimer_fa TEXT NOT NULL,
          lines_json TEXT NOT NULL,
          journal_entry_id TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_payroll_runs_biz
          ON payroll_runs(business_id, created_at);
      `);

      addColumnIfMissing(db, 'review_queue', 'verified_fields_json', 'TEXT');
    },
  },
  {
    id: 10,
    name: '010_work_center_tables',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS work_tasks (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          creator_id TEXT NOT NULL,
          creator_name TEXT NOT NULL,
          assignee_id TEXT,
          assignee_name TEXT,
          pod_id TEXT,
          related_entity_type TEXT,
          related_entity_id TEXT,
          related_doc_label TEXT,
          scope_warehouse_id TEXT,
          priority TEXT NOT NULL DEFAULT 'medium',
          sensitive INTEGER NOT NULL DEFAULT 0,
          due_date_iso TEXT,
          sla_due_iso TEXT,
          status TEXT NOT NULL DEFAULT 'open',
          estimated_hours REAL,
          completed_at_iso TEXT,
          dependency_ids_json TEXT NOT NULL DEFAULT '[]',
          attachment_refs_json TEXT NOT NULL DEFAULT '[]',
          comments_json TEXT NOT NULL DEFAULT '[]',
          history_json TEXT NOT NULL DEFAULT '[]',
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_work_tasks_biz_status
          ON work_tasks(business_id, status, due_date_iso);
        CREATE INDEX IF NOT EXISTS idx_work_tasks_assignee
          ON work_tasks(business_id, assignee_id);

        CREATE TABLE IF NOT EXISTS work_notifications (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          user_id TEXT,
          category TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'info',
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          entity_type TEXT,
          entity_id TEXT,
          dedupe_key TEXT NOT NULL,
          is_read INTEGER NOT NULL DEFAULT 0,
          created_at_iso TEXT NOT NULL,
          read_at_iso TEXT,
          UNIQUE(business_id, dedupe_key)
        );
        CREATE INDEX IF NOT EXISTS idx_work_notifications_biz_user
          ON work_notifications(business_id, user_id, is_read, created_at_iso);

        CREATE TABLE IF NOT EXISTS ai_missions (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          agent_name TEXT NOT NULL,
          mission_type TEXT NOT NULL,
          title TEXT NOT NULL,
          goal TEXT NOT NULL,
          initiated_by_user_id TEXT NOT NULL,
          initiated_by_name TEXT NOT NULL,
          authorized_scope_json TEXT NOT NULL DEFAULT '{}',
          input_refs_json TEXT NOT NULL DEFAULT '[]',
          planned_actions_json TEXT NOT NULL DEFAULT '[]',
          executed_steps_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'queued',
          requires_approval INTEGER NOT NULL DEFAULT 0,
          output_refs_json TEXT NOT NULL DEFAULT '[]',
          error_details TEXT,
          retry_count INTEGER NOT NULL DEFAULT 0,
          ai_usage_json TEXT NOT NULL DEFAULT '{}',
          source_automation_id TEXT,
          started_at_iso TEXT NOT NULL,
          completed_at_iso TEXT,
          updated_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_missions_biz_status
          ON ai_missions(business_id, status, updated_at_iso);
      `);

      addColumnIfMissing(db, 'pod_handoff_items', 'action_state', "TEXT NOT NULL DEFAULT 'sent'");
      addColumnIfMissing(db, 'pod_handoff_items', 'priority', "TEXT NOT NULL DEFAULT 'medium'");
      addColumnIfMissing(db, 'pod_handoff_items', 'due_date_iso', 'TEXT');
      addColumnIfMissing(db, 'pod_handoff_items', 'reason_text', 'TEXT');
      addColumnIfMissing(db, 'pod_handoff_items', 'context_note', 'TEXT');
      addColumnIfMissing(db, 'pod_handoff_items', 'related_task_id', 'TEXT');
      addColumnIfMissing(db, 'pod_handoff_items', 'related_entity_type', 'TEXT');
      addColumnIfMissing(db, 'pod_handoff_items', 'related_entity_id', 'TEXT');
      addColumnIfMissing(db, 'pod_handoff_items', 'status_history_json', "TEXT NOT NULL DEFAULT '[]'");
      addColumnIfMissing(db, 'pod_handoff_items', 'accepted_at_iso', 'TEXT');
      addColumnIfMissing(db, 'pod_handoff_items', 'completed_at_iso', 'TEXT');
    },
  },
  {
    id: 11,
    name: '011_security_hardening_and_handoff_state',
    run: (db) => {
      addColumnIfMissing(db, 'user_policies', 'can_access_payroll', 'INTEGER NOT NULL DEFAULT 0');

      // The runner wraps every migration in a single transaction; do not BEGIN/COMMIT here.
      {
        // Explicit payroll access default for admin and hr only; accountant requires explicit grant
        db.exec("UPDATE user_policies SET can_access_payroll = 1 WHERE role IN ('admin', 'hr')");

        // Backfill inconsistent handoff (stage, action_state) rows without destroying history
        const rows = db
          .prepare('SELECT id, stage, action_state, status_history_json FROM pod_handoff_items')
          .all() as Array<{
          id: string;
          stage: string;
          action_state: string;
          status_history_json: string | null;
        }>;
        const nowIso = new Date().toISOString();
        const updateStmt = db.prepare(
          'UPDATE pod_handoff_items SET action_state = ?, status_history_json = ? WHERE id = ?'
        );

        for (const row of rows) {
          let targetState: string | null = null;
          if (row.stage === 'needs_review' && row.action_state === 'sent') {
            targetState = 'returned';
          } else if (row.stage === 'posted' && row.action_state !== 'completed') {
            targetState = 'completed';
          } else if (
            row.stage === 'approved' &&
            !['accepted', 'in_progress', 'completed'].includes(row.action_state)
          ) {
            targetState = 'accepted';
          } else if (row.stage === 'disputed' && row.action_state !== 'rejected') {
            targetState = 'rejected';
          } else if (row.stage === 'reversed' && row.action_state !== 'cancelled') {
            targetState = 'cancelled';
          } else if (row.stage === 'draft' && row.action_state === 'sent') {
            targetState = 'draft';
          }

          if (targetState && targetState !== row.action_state) {
            let history: Array<Record<string, unknown>> = [];
            try {
              const parsed = JSON.parse(row.status_history_json || '[]');
              if (Array.isArray(parsed)) history = parsed;
            } catch {
              history = [];
            }
            history.push({
              atIso: nowIso,
              actorId: 'system_migration_011',
              actorName: 'همگام‌سازی سیستمی (Migration 011)',
              action: 'اصلاح ناسازگاری وضعیت تحویل کار',
              fromState: row.action_state,
              toState: targetState,
              reason: `Backfill based on stage='${row.stage}'`,
            });
            updateStmt.run(targetState, JSON.stringify(history), row.id);
          }
        }

        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_work_tasks_creator
            ON work_tasks(business_id, creator_id);
          CREATE INDEX IF NOT EXISTS idx_ai_missions_initiator
            ON ai_missions(business_id, initiated_by_user_id);
        `);
      }
    },
  },
  {
    id: 12,
    name: '012_ai_command_center_observability',
    run: (db) => {
      addColumnIfMissing(db, 'ai_missions', 'command_intent_json', 'TEXT');
      addColumnIfMissing(db, 'ai_missions', 'command_plan_json', 'TEXT');
      addColumnIfMissing(db, 'ai_missions', 'command_preview_json', 'TEXT');
      addColumnIfMissing(db, 'ai_missions', 'command_state', 'TEXT');
      addColumnIfMissing(db, 'ai_missions', 'latency_ms', 'INTEGER');

      db.exec(`
        CREATE TABLE IF NOT EXISTS ai_command_metrics (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          mission_id TEXT,
          user_id TEXT NOT NULL,
          event_type TEXT NOT NULL,
          intent_kind TEXT,
          provider_mode TEXT NOT NULL,
          model_id TEXT,
          tool_id TEXT,
          status TEXT NOT NULL,
          latency_ms INTEGER NOT NULL DEFAULT 0,
          injection_blocked INTEGER NOT NULL DEFAULT 0,
          approval_decision TEXT,
          error_code TEXT,
          created_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_cmd_metrics_biz_time
          ON ai_command_metrics(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_ai_cmd_metrics_mission
          ON ai_command_metrics(business_id, mission_id);
      `);
    },
  },
  {
    id: 13,
    name: '013_experience_os_onboarding_and_closing',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS business_onboarding_state (
          business_id TEXT PRIMARY KEY,
          completed_steps_json TEXT NOT NULL DEFAULT '[]',
          skipped_steps_json TEXT NOT NULL DEFAULT '[]',
          active_step_id TEXT,
          dismissed INTEGER NOT NULL DEFAULT 0,
          updated_by_user_id TEXT,
          updated_at_iso TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS daily_closing_logs (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          date_iso TEXT NOT NULL,
          note_text TEXT NOT NULL DEFAULT '',
          kept_risk_ids_json TEXT NOT NULL DEFAULT '[]',
          deferred_task_ids_json TEXT NOT NULL DEFAULT '[]',
          completed_task_ids_json TEXT NOT NULL DEFAULT '[]',
          summary_snapshot_json TEXT NOT NULL DEFAULT '{}',
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL,
          UNIQUE(business_id, user_id, date_iso)
        );

        CREATE INDEX IF NOT EXISTS idx_daily_closing_biz_date
          ON daily_closing_logs(business_id, date_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_daily_closing_user_date
          ON daily_closing_logs(business_id, user_id, date_iso DESC);
      `);
    },
  },
  {
    id: 14,
    name: '014_enterprise_os_integrity_core',
    run: (db) => {
      // A8: Separate physical inventory states on products
      addColumnIfMissing(db, 'products', 'quarantined_qty', 'INTEGER NOT NULL DEFAULT 0');
      addColumnIfMissing(db, 'products', 'damaged_qty', 'INTEGER NOT NULL DEFAULT 0');
      addColumnIfMissing(db, 'products', 'reserved_qty', 'INTEGER NOT NULL DEFAULT 0');

      db.exec(`
        -- A2 / C1: Organizational Structure, Positions, Multi-Assignments & Temporary Delegations
        CREATE TABLE IF NOT EXISTS org_departments (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          name TEXT NOT NULL,
          code TEXT NOT NULL,
          parent_id TEXT,
          manager_user_id TEXT,
          active INTEGER NOT NULL DEFAULT 1,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL,
          UNIQUE(business_id, code)
        );
        CREATE INDEX IF NOT EXISTS idx_org_departments_biz
          ON org_departments(business_id, active);

        CREATE TABLE IF NOT EXISTS org_positions (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          department_id TEXT,
          title TEXT NOT NULL,
          code TEXT NOT NULL,
          permission_role TEXT NOT NULL,
          approval_limit_rial INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL,
          UNIQUE(business_id, code)
        );
        CREATE INDEX IF NOT EXISTS idx_org_positions_biz
          ON org_positions(business_id, department_id, active);

        CREATE TABLE IF NOT EXISTS position_assignments (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          employee_id TEXT,
          position_id TEXT NOT NULL,
          is_primary INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1,
          effective_from_iso TEXT NOT NULL,
          effective_to_iso TEXT,
          assigned_by_user_id TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pos_assign_biz_user
          ON position_assignments(business_id, user_id, active);

        CREATE TABLE IF NOT EXISTS permission_delegations (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          from_user_id TEXT NOT NULL,
          to_user_id TEXT NOT NULL,
          scope_role TEXT NOT NULL,
          max_amount_rial INTEGER NOT NULL DEFAULT 0,
          reason TEXT NOT NULL,
          starts_at_iso TEXT NOT NULL,
          ends_at_iso TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1,
          created_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_delegations_biz_to
          ON permission_delegations(business_id, to_user_id, active);

        -- A4 / B1: Separate Procurement Lifecycle (PR -> PO -> GRN -> QC -> 3-Way Match)
        CREATE TABLE IF NOT EXISTS purchase_requisitions (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          number TEXT NOT NULL,
          requested_by_user_id TEXT NOT NULL,
          requested_by_name TEXT NOT NULL,
          department_id TEXT,
          needed_by_iso TEXT,
          status TEXT NOT NULL DEFAULT 'draft',
          lines_json TEXT NOT NULL,
          estimated_total_rial INTEGER NOT NULL DEFAULT 0,
          notes TEXT NOT NULL DEFAULT '',
          approved_by_user_id TEXT,
          approved_at_iso TEXT,
          rejection_reason TEXT,
          converted_po_id TEXT,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL,
          UNIQUE(business_id, number)
        );
        CREATE INDEX IF NOT EXISTS idx_pr_biz_status
          ON purchase_requisitions(business_id, status, created_at_iso DESC);

        CREATE TABLE IF NOT EXISTS purchase_orders (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          number TEXT NOT NULL,
          requisition_id TEXT,
          supplier_id TEXT NOT NULL,
          supplier_name TEXT NOT NULL,
          warehouse_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft',
          lines_json TEXT NOT NULL,
          total_amount_rial INTEGER NOT NULL DEFAULT 0,
          expected_date_iso TEXT,
          notes TEXT NOT NULL DEFAULT '',
          created_by_user_id TEXT NOT NULL,
          approved_by_user_id TEXT,
          approved_at_iso TEXT,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL,
          UNIQUE(business_id, number)
        );
        CREATE INDEX IF NOT EXISTS idx_po_biz_status
          ON purchase_orders(business_id, status, created_at_iso DESC);

        CREATE TABLE IF NOT EXISTS goods_receipt_notes (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          number TEXT NOT NULL,
          po_id TEXT,
          supplier_id TEXT NOT NULL,
          supplier_name TEXT NOT NULL,
          warehouse_id TEXT NOT NULL,
          received_date_iso TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'posted',
          lines_json TEXT NOT NULL,
          total_received_value_rial INTEGER NOT NULL DEFAULT 0,
          notes TEXT NOT NULL DEFAULT '',
          received_by_user_id TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL,
          UNIQUE(business_id, number)
        );
        CREATE INDEX IF NOT EXISTS idx_grn_biz_po
          ON goods_receipt_notes(business_id, po_id, created_at_iso DESC);

        CREATE TABLE IF NOT EXISTS quality_inspections (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          source_type TEXT NOT NULL,
          source_id TEXT NOT NULL,
          product_id TEXT NOT NULL,
          product_name TEXT NOT NULL,
          warehouse_id TEXT NOT NULL,
          quarantined_qty INTEGER NOT NULL DEFAULT 0,
          accepted_qty INTEGER NOT NULL DEFAULT 0,
          damaged_qty INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'pending',
          notes TEXT NOT NULL DEFAULT '',
          inspector_user_id TEXT,
          inspected_at_iso TEXT,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_qc_biz_status
          ON quality_inspections(business_id, status, created_at_iso DESC);

        CREATE TABLE IF NOT EXISTS three_way_match_records (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          po_id TEXT NOT NULL,
          grn_id TEXT NOT NULL,
          invoice_id TEXT NOT NULL,
          status TEXT NOT NULL,
          tolerance_bps INTEGER NOT NULL DEFAULT 100,
          discrepancy_json TEXT NOT NULL DEFAULT '[]',
          summary_json TEXT NOT NULL DEFAULT '{}',
          matched_by_user_id TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          UNIQUE(business_id, invoice_id)
        );
        CREATE INDEX IF NOT EXISTS idx_3wm_biz_po
          ON three_way_match_records(business_id, po_id, created_at_iso DESC);

        -- A6 / A7: Independent Financial Settlement Payments & Multi-Invoice Allocations
        CREATE TABLE IF NOT EXISTS settlement_payments (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          direction TEXT NOT NULL,
          party_id TEXT NOT NULL,
          party_name TEXT NOT NULL,
          date_iso TEXT NOT NULL,
          method TEXT NOT NULL,
          total_amount_rial INTEGER NOT NULL,
          allocated_amount_rial INTEGER NOT NULL DEFAULT 0,
          unallocated_amount_rial INTEGER NOT NULL DEFAULT 0,
          reference_number TEXT NOT NULL DEFAULT '',
          bank_account_label TEXT NOT NULL DEFAULT '',
          instruments_json TEXT NOT NULL DEFAULT '[]',
          journal_entry_id TEXT,
          status TEXT NOT NULL DEFAULT 'posted',
          reverses_payment_id TEXT,
          notes TEXT NOT NULL DEFAULT '',
          created_by_user_id TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_stl_pay_biz_party
          ON settlement_payments(business_id, party_id, status, date_iso DESC);

        CREATE TABLE IF NOT EXISTS settlement_allocations (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          payment_id TEXT NOT NULL,
          invoice_id TEXT NOT NULL,
          allocated_amount_rial INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          created_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_stl_alloc_biz_inv
          ON settlement_allocations(business_id, invoice_id, status);
        CREATE INDEX IF NOT EXISTS idx_stl_alloc_biz_pay
          ON settlement_allocations(business_id, payment_id, status);
      `);
    },
  },
  {
    id: 15,
    name: '015_enterprise_os_full_operations',
    run: (db) => {
      db.exec(`
        -- A5 / B2: Sales Orders & Explicit Inventory Reservations
        CREATE TABLE IF NOT EXISTS sales_orders (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          number TEXT NOT NULL,
          party_id TEXT NOT NULL,
          party_name TEXT NOT NULL,
          warehouse_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft',
          lines_json TEXT NOT NULL,
          total_amount_rial INTEGER NOT NULL DEFAULT 0,
          expected_delivery_iso TEXT,
          notes TEXT NOT NULL DEFAULT '',
          created_by_user_id TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL,
          UNIQUE(business_id, number)
        );
        CREATE INDEX IF NOT EXISTS idx_so_biz_status
          ON sales_orders(business_id, status, created_at_iso DESC);

        CREATE TABLE IF NOT EXISTS inventory_reservations (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          sales_order_id TEXT NOT NULL,
          product_id TEXT NOT NULL,
          warehouse_id TEXT NOT NULL,
          reserved_qty INTEGER NOT NULL,
          released_qty INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'active',
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_inv_res_biz_so
          ON inventory_reservations(business_id, sales_order_id, status);

        -- B4: Logistics & Delivery Orders
        CREATE TABLE IF NOT EXISTS delivery_orders (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          number TEXT NOT NULL,
          sales_order_id TEXT,
          party_id TEXT NOT NULL,
          party_name TEXT NOT NULL,
          warehouse_id TEXT NOT NULL,
          driver_name TEXT NOT NULL DEFAULT '',
          vehicle_info TEXT NOT NULL DEFAULT '',
          route_label TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'picking',
          lines_json TEXT NOT NULL,
          transport_cost_rial INTEGER NOT NULL DEFAULT 0,
          dispatched_at_iso TEXT,
          delivered_at_iso TEXT,
          proof_of_delivery_note TEXT NOT NULL DEFAULT '',
          failure_reason TEXT NOT NULL DEFAULT '',
          created_by_user_id TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL,
          UNIQUE(business_id, number)
        );
        CREATE INDEX IF NOT EXISTS idx_delivery_biz_status
          ON delivery_orders(business_id, status, created_at_iso DESC);

        -- B5: Treasury, Bank Accounts & Multi-Signal Statement Reconciliation
        CREATE TABLE IF NOT EXISTS bank_accounts (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          label TEXT NOT NULL,
          account_type TEXT NOT NULL DEFAULT 'bank',
          bank_name TEXT NOT NULL DEFAULT '',
          iban_or_number TEXT NOT NULL DEFAULT '',
          opening_balance_rial INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1,
          created_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bank_acc_biz
          ON bank_accounts(business_id, active);

        CREATE TABLE IF NOT EXISTS bank_statements (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          bank_account_id TEXT NOT NULL,
          tx_date_iso TEXT NOT NULL,
          direction TEXT NOT NULL,
          amount_rial INTEGER NOT NULL,
          reference_number TEXT NOT NULL DEFAULT '',
          counterparty_name TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'unmatched',
          matched_payment_id TEXT,
          match_score INTEGER NOT NULL DEFAULT 0,
          match_explanation_json TEXT NOT NULL DEFAULT '[]',
          reconciled_by_user_id TEXT,
          reconciled_at_iso TEXT,
          created_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bank_stmt_biz_status
          ON bank_statements(business_id, status, tx_date_iso DESC);

        -- B9: Customer Support Tickets & Quarantine Return Authorizations
        CREATE TABLE IF NOT EXISTS support_tickets (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          number TEXT NOT NULL,
          party_id TEXT,
          party_name TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'complaint',
          priority TEXT NOT NULL DEFAULT 'medium',
          status TEXT NOT NULL DEFAULT 'open',
          subject TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          related_entity_type TEXT,
          related_entity_id TEXT,
          assigned_to_user_id TEXT,
          sla_due_iso TEXT,
          resolution_note TEXT NOT NULL DEFAULT '',
          created_by_user_id TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL,
          UNIQUE(business_id, number)
        );
        CREATE INDEX IF NOT EXISTS idx_tickets_biz_status
          ON support_tickets(business_id, status, created_at_iso DESC);

        CREATE TABLE IF NOT EXISTS customer_returns (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          number TEXT NOT NULL,
          original_invoice_id TEXT,
          party_id TEXT NOT NULL,
          party_name TEXT NOT NULL,
          warehouse_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'quarantined',
          lines_json TEXT NOT NULL,
          total_return_rial INTEGER NOT NULL DEFAULT 0,
          created_by_user_id TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL,
          UNIQUE(business_id, number)
        );
        CREATE INDEX IF NOT EXISTS idx_cust_ret_biz_status
          ON customer_returns(business_id, status, created_at_iso DESC);

        -- B10: Unified Versioned Document Center
        CREATE TABLE IF NOT EXISTS enterprise_documents (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          title TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'general',
          access_scope TEXT NOT NULL DEFAULT 'internal',
          linked_entity_type TEXT,
          linked_entity_id TEXT,
          expires_at_iso TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          current_version INTEGER NOT NULL DEFAULT 1,
          version_history_json TEXT NOT NULL DEFAULT '[]',
          reference_url_or_code TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          owner_user_id TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ent_docs_biz_cat
          ON enterprise_documents(business_id, category, status);
      `);
    },
  },
  {
    id: 16,
    name: '016_universal_import_staging_and_provenance',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS data_import_batches (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          created_by_user_id TEXT NOT NULL,
          source_name TEXT NOT NULL DEFAULT '',
          source_format TEXT NOT NULL DEFAULT 'normalized-json',
          source_hash TEXT NOT NULL,
          entity_kind TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'staged',
          total_rows INTEGER NOT NULL DEFAULT 0,
          ready_rows INTEGER NOT NULL DEFAULT 0,
          duplicate_rows INTEGER NOT NULL DEFAULT 0,
          invalid_rows INTEGER NOT NULL DEFAULT 0,
          imported_rows INTEGER NOT NULL DEFAULT 0,
          review_required_rows INTEGER NOT NULL DEFAULT 0,
          schema_version INTEGER NOT NULL DEFAULT 1,
          committed_by_user_id TEXT,
          committed_at_iso TEXT,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_import_batches_business_status
          ON data_import_batches(business_id, status, created_at_iso DESC);

        CREATE TABLE IF NOT EXISTS data_import_rows (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          batch_id TEXT NOT NULL,
          row_index INTEGER NOT NULL,
          source_locator TEXT NOT NULL DEFAULT '',
          raw_json TEXT NOT NULL,
          normalized_json TEXT NOT NULL,
          status TEXT NOT NULL,
          warnings_json TEXT NOT NULL DEFAULT '[]',
          errors_json TEXT NOT NULL DEFAULT '[]',
          matched_entity_id TEXT,
          target_entity_id TEXT,
          confidence_json TEXT,
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL,
          UNIQUE(batch_id, row_index)
        );
        CREATE INDEX IF NOT EXISTS idx_import_rows_business_batch
          ON data_import_rows(business_id, batch_id, status, row_index);
      `);
    },
  },
  {
    id: 17,
    name: '017_per_user_notification_receipts',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS work_notification_reads (
          notification_id TEXT NOT NULL,
          business_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          is_read INTEGER NOT NULL DEFAULT 0,
          read_at_iso TEXT,
          created_at_iso TEXT NOT NULL,
          PRIMARY KEY(notification_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_notification_reads_business_user
          ON work_notification_reads(business_id, user_id, is_read, read_at_iso);
        -- Previous broadcast read state was shared and cannot be attributed safely.
        UPDATE work_notifications
          SET is_read = 0, read_at_iso = NULL
          WHERE user_id IS NULL;
      `);
    },
  },
  {
    id: 18,
    name: '018_sales_order_invoice_link',
    run: (db) => {
      addColumnIfMissing(db, 'invoices', 'sales_order_id', 'TEXT');
      addColumnIfMissing(db, 'delivery_orders', 'customer_return_id', 'TEXT');
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_unique_sales_order
          ON invoices(business_id, sales_order_id)
          WHERE sales_order_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_delivery_sales_order_status
          ON delivery_orders(business_id, sales_order_id, status);
      `);
    },
  },
  {
    id: 19,
    name: '019_ai_historical_document_intakes',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ai_historical_document_intakes (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          created_by_user_id TEXT NOT NULL,
          source_name TEXT NOT NULL,
          source_mime_type TEXT NOT NULL,
          source_sha256 TEXT NOT NULL,
          document_kind TEXT NOT NULL,
          overall_confidence REAL NOT NULL DEFAULT 0,
          analysis_json TEXT NOT NULL,
          created_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_historical_intakes_business_created
          ON ai_historical_document_intakes(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_ai_historical_intakes_user_created
          ON ai_historical_document_intakes(business_id, created_by_user_id, created_at_iso DESC);
      `);
    },
  },

  {
    id: 20,
    name: '020_ai_workbook_analyses',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ai_workbook_analyses (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          created_by_user_id TEXT NOT NULL,
          source_name TEXT NOT NULL,
          source_sha256 TEXT NOT NULL,
          evidence_json TEXT NOT NULL,
          interpretation_json TEXT NOT NULL,
          provider_name TEXT NOT NULL,
          model_id TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          UNIQUE(business_id, created_by_user_id, source_sha256)
        );
        CREATE INDEX IF NOT EXISTS idx_ai_workbooks_user_created
          ON ai_workbook_analyses(business_id, created_by_user_id, created_at_iso DESC);
      `);
    },
  },
  {
    id: 21,
    name: '021_ai_user_private_memories',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ai_user_memories (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          memory_type TEXT NOT NULL DEFAULT 'preference',
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'explicit_user_request',
          created_at_iso TEXT NOT NULL,
          updated_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_user_memories_scope
          ON ai_user_memories(business_id, user_id, updated_at_iso DESC);
      `);
    },
  },
  {
    id: 22,
    name: '022_ai_assistant_persistent_conversations',
    run: (db) => ensureAiAssistantConversationSchema(db),
  },
  {
    id: 23,
    name: '023_tenant_query_indexes',
    run: (db) => {
      // Tenant list queries are `WHERE business_id = ? ORDER BY ...`; lead every index with business_id.
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_invoices_biz_issue
          ON invoices(business_id, issue_date_iso DESC, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_invoices_biz_party
          ON invoices(business_id, party_id);
        CREATE INDEX IF NOT EXISTS idx_invoices_biz_status
          ON invoices(business_id, status);

        CREATE INDEX IF NOT EXISTS idx_journal_biz_date
          ON journal_entries(business_id, date_iso DESC, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_journal_biz_reference
          ON journal_entries(business_id, reference_id);

        CREATE INDEX IF NOT EXISTS idx_audit_logs_biz_ts
          ON audit_logs(business_id, timestamp_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_inventory_movements_biz_created
          ON inventory_movements(business_id, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_product_batches_biz_expiry
          ON product_batches(business_id, expiry_date_iso);
        CREATE INDEX IF NOT EXISTS idx_product_batches_biz_product
          ON product_batches(business_id, product_id);

        CREATE INDEX IF NOT EXISTS idx_checks_biz_due
          ON checks(business_id, due_date_iso);
        CREATE INDEX IF NOT EXISTS idx_expenses_biz_date
          ON expenses(business_id, date_iso DESC, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_messages_biz_created
          ON messages(business_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_review_queue_biz_created
          ON review_queue(business_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_review_queue_biz_status
          ON review_queue(business_id, status);

        CREATE INDEX IF NOT EXISTS idx_parties_biz_name
          ON parties(business_id, name);
        CREATE INDEX IF NOT EXISTS idx_products_biz_name
          ON products(business_id, name);
        CREATE INDEX IF NOT EXISTS idx_party_activities_biz_date
          ON party_activities(business_id, date_iso DESC, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_product_suppliers_biz_primary
          ON product_suppliers(business_id, is_primary DESC, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_product_suppliers_biz_product
          ON product_suppliers(business_id, product_id);
        CREATE INDEX IF NOT EXISTS idx_warehouses_biz
          ON warehouses(business_id, is_default DESC, name);
        CREATE INDEX IF NOT EXISTS idx_institutional_contracts_biz_created
          ON institutional_contracts(business_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ai_memories_biz_updated
          ON ai_memories(business_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_automations_biz_created
          ON automations(business_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_payment_promises_biz_date
          ON payment_promises(business_id, promised_date_iso, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_employees_biz_created
          ON employees(business_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_fixed_assets_biz_purchase
          ON fixed_assets(business_id, purchase_date_iso DESC, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_loans_biz_due
          ON loans_obligations(business_id, next_due_date_iso);

        -- idx_svl_biz_prod (008) already covers business_id + product_id + acquired_date_iso;
        -- this one serves the snapshot's ORDER BY acquired_date_iso, created_at without a product filter.
        CREATE INDEX IF NOT EXISTS idx_svl_biz_acquired
          ON stock_valuation_layers(business_id, acquired_date_iso, created_at);
        CREATE INDEX IF NOT EXISTS idx_pod_handoff_items_biz_updated
          ON pod_handoff_items(business_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_work_tasks_biz_updated
          ON work_tasks(business_id, updated_at_iso DESC);
      `);
      // users(business_id) is already served by the UNIQUE(business_id, phone_or_email) autoindex.
    },
  },
  {
    id: 24,
    name: '024_enterprise_list_sort_indexes',
    run: (db) => {
      // Existing (business_id, status, created_at_iso) indexes cannot satisfy ORDER BY created_at_iso without a status filter.
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_pr_biz_created
          ON purchase_requisitions(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_po_biz_created
          ON purchase_orders(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_grn_biz_created
          ON goods_receipt_notes(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_qc_biz_created
          ON quality_inspections(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_3wm_biz_created
          ON three_way_match_records(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_so_biz_created
          ON sales_orders(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_delivery_biz_created
          ON delivery_orders(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_inv_res_biz_created
          ON inventory_reservations(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_tickets_biz_created
          ON support_tickets(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_cust_ret_biz_created
          ON customer_returns(business_id, created_at_iso DESC);
        CREATE INDEX IF NOT EXISTS idx_ent_docs_biz_updated
          ON enterprise_documents(business_id, updated_at_iso DESC);
      `);
    },
  },
  {
    id: 25,
    name: '025_document_sequences_and_invoice_number_unique',
    run: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS document_sequences (
          business_id TEXT NOT NULL,
          prefix TEXT NOT NULL,
          next_value INTEGER NOT NULL,
          PRIMARY KEY (business_id, prefix)
        );
      `);
      // Only enforce uniqueness when existing data already satisfies it; never fail the migration.
      const dup = db
        .prepare('SELECT 1 FROM invoices GROUP BY business_id, number HAVING COUNT(*) > 1 LIMIT 1')
        .get();
      if (!dup) {
        db.exec(`
          CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_unique_number
            ON invoices(business_id, number);
        `);
      }
    },
  },
  {
    id: 26,
    name: '026_housekeeping_indexes',
    run: (db) => {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_idempotency_records_created
          ON idempotency_records(created_at);
        CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_ts
          ON rate_limit_hits(hit_ts);
      `);
    },
  },
  {
    // Converting a quote or order used to insert the new invoice without its status, which moved
    // every later column one place to the left (the document itself landed in due_date_iso). The
    // row is complete, so this puts each value back; no figure and no journal entry changes.
    id: 27,
    name: '027_repair_shifted_converted_invoices',
    run: (db) => {
      const rows = db
        .prepare(
          `SELECT id, due_date_iso, data_json FROM invoices
           WHERE NOT json_valid(data_json) AND json_valid(due_date_iso)`
        )
        .all() as Array<{ id: string; due_date_iso: string; data_json: string }>;
      const now = new Date().toISOString();
      for (const row of rows) {
        const inv = JSON.parse(row.due_date_iso) as Record<string, string | undefined>;
        if (inv?.id !== row.id || !inv.convertedFromId || !inv.businessId) continue;
        db.prepare(
          `UPDATE invoices SET status = ?, party_id = ?, party_name = ?, issue_date_iso = ?, due_date_iso = ?,
             data_json = ?, created_by = ?, created_at = ?, confirmed_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          inv.status ?? 'confirmed',
          inv.partyId ?? '',
          inv.partyName ?? '',
          inv.issueDateIso ?? '',
          inv.dueDateIso ?? '',
          row.due_date_iso,
          inv.createdBy ?? '',
          inv.createdAt ?? now,
          inv.confirmedAt ?? null,
          inv.updatedAt ?? now,
          row.id
        );
        db.prepare(
          `INSERT INTO audit_logs (id, business_id, user_id, user_name, user_role, action, target_type, target_id, summary, timestamp_iso)
           VALUES (?, ?, 'system', 'سیستم', 'system', 'اصلاح ساختار فاکتور تبدیل‌شده', 'invoice', ?, ?, ?)`
        ).run(
          `aud_mig027_${row.id}`,
          inv.businessId,
          row.id,
          `ستون‌های جابه‌جاشده فاکتور ${inv.number ?? ''} به جای خود برگشت؛ مبلغ و سند حسابداری تغییری نکرد.`,
          now
        );
      }
    },
  },
  {
    id: 28,
    name: '028_checks_settlement_link',
    run: (db) => {
      db.exec(`
        ALTER TABLE checks ADD COLUMN settlement_payment_id TEXT;
        CREATE INDEX IF NOT EXISTS idx_checks_invoice ON checks(business_id, invoice_id);
        CREATE INDEX IF NOT EXISTS idx_checks_settlement ON checks(business_id, settlement_payment_id);
      `);
    },
  },
  {
    // Orders were marked delivered after a partial delivery, and were never marked delivered when an
    // earlier delivery had been returned. Only the status is recomputed from the recorded quantities.
    id: 29,
    name: '029_unlock_sales_orders',
    run: (db) => {
      const orders = db
        .prepare("SELECT id, business_id, number, status, lines_json FROM sales_orders WHERE status IN ('delivered', 'in_transit')")
        .all() as Array<{ id: string; business_id: string; number: string; status: string; lines_json: string }>;
      const now = new Date().toISOString();
      for (const order of orders) {
        let lines: Array<{ qty: number; deliveredQty?: number }>;
        try {
          lines = JSON.parse(order.lines_json);
        } catch {
          continue;
        }
        if (!Array.isArray(lines) || lines.length === 0) continue;
        const full = lines.every((l) => (l.deliveredQty ?? 0) === l.qty);
        const statuses = (
          db
            .prepare("SELECT status FROM delivery_orders WHERE business_id = ? AND sales_order_id = ? AND status != 'returned'")
            .all(order.business_id, order.id) as Array<{ status: string }>
        ).map((d) => d.status);
        const arrived = statuses.length > 0 && statuses.every((s) => s === 'delivered');
        const next =
          order.status === 'delivered' && !full
            ? 'partially_delivered'
            : order.status === 'in_transit' && full && arrived
              ? 'delivered'
              : null;
        if (!next) continue;
        db.prepare('UPDATE sales_orders SET status = ?, updated_at_iso = ? WHERE id = ?').run(next, now, order.id);
        db.prepare(
          `INSERT INTO audit_logs (id, business_id, user_id, user_name, user_role, action, target_type, target_id, summary, timestamp_iso)
           VALUES (?, ?, 'system', 'سیستم', 'system', 'اصلاح وضعیت سفارش فروش', 'sales_order', ?, ?, ?)`
        ).run(`aud_mig029_${order.id}`, order.business_id, order.id, `وضعیت سفارش ${order.number} از ${order.status} به ${next} اصلاح شد.`, now);
      }
    },
  },
  {
    // The simple receipt/payment form used to post a journal entry only. Its entries get the settlement
    // row they lacked, applied to the oldest invoices that were open on that day. No entry is changed.
    id: 30,
    name: '030_register_simple_settlements',
    run: (db) => {
      const entries = db
        .prepare(
          `SELECT j.id, j.business_id, j.date_iso, j.lines_json, j.created_by, j.created_at FROM journal_entries j
           WHERE j.id LIKE 'jrn\\_stl\\_stl\\_%' ESCAPE '\\' AND COALESCE(j.is_reversal, 0) = 0
             AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.business_id = j.business_id AND r.reverses_entry_id = j.id)
             AND NOT EXISTS (SELECT 1 FROM settlement_payments p WHERE p.business_id = j.business_id AND p.journal_entry_id = j.id)
           ORDER BY j.date_iso ASC, j.created_at ASC, j.id ASC`
        )
        .all() as Array<{ id: string; business_id: string; date_iso: string; lines_json: string; created_by: string; created_at: string }>;
      const openInvoices = db.prepare(
        `SELECT i.id,
                COALESCE(json_extract(i.data_json, '$.remainingCreditRial'), 0) - COALESCE((
                  SELECT SUM(a.allocated_amount_rial) FROM settlement_allocations a
                  WHERE a.business_id = i.business_id AND a.invoice_id = i.id AND a.status = 'active'), 0) AS open_rial
         FROM invoices i
         WHERE i.business_id = ? AND i.party_id = ? AND i.status = 'confirmed' AND i.type IN (?, ?)
           AND i.issue_date_iso <= ? AND json_valid(i.data_json)
         ORDER BY i.due_date_iso ASC, i.issue_date_iso ASC, i.created_at ASC`
      );
      const now = new Date().toISOString();
      for (const entry of entries) {
        let lines: Array<{ accountCode: string; partyId?: string; debitRial: number; creditRial: number }>;
        try {
          lines = JSON.parse(entry.lines_json);
        } catch {
          continue;
        }
        const partyLine = lines.find((l) => (l.accountCode === '1100' || l.accountCode === '2100') && l.partyId);
        const moneyLine = lines.find((l) => l.accountCode === '1010' || l.accountCode === '1020');
        if (!partyLine?.partyId || !moneyLine || lines.length !== 2) continue;
        const party = db
          .prepare('SELECT name FROM parties WHERE id = ? AND business_id = ?')
          .get(partyLine.partyId, entry.business_id) as { name: string } | undefined;
        if (!party) continue;
        const receive = partyLine.accountCode === '1100';
        const total = moneyLine.debitRial + moneyLine.creditRial;
        const kind = moneyLine.accountCode === '1010' ? 'cash' : 'bank_transfer';
        const paymentId = `spay_mig030_${entry.id}`;

        let left = total;
        const types = receive ? ['sale', 'purchase_return'] : ['purchase', 'sale_return'];
        for (const inv of openInvoices.all(entry.business_id, partyLine.partyId, types[0], types[1], entry.date_iso) as Array<{
          id: string;
          open_rial: number;
        }>) {
          const amount = Math.min(left, Number(inv.open_rial));
          if (amount <= 0) continue;
          db.prepare(
            `INSERT INTO settlement_allocations (id, business_id, payment_id, invoice_id, allocated_amount_rial, status, created_at_iso)
             VALUES (?, ?, ?, ?, ?, 'active', ?)`
          ).run(`sal_mig030_${entry.id}_${inv.id}`, entry.business_id, paymentId, inv.id, amount, now);
          left -= amount;
        }
        db.prepare(
          `INSERT INTO settlement_payments (
             id, business_id, direction, party_id, party_name, date_iso, method, total_amount_rial, allocated_amount_rial,
             unallocated_amount_rial, instruments_json, journal_entry_id, status, notes, created_by_user_id, created_at_iso, updated_at_iso
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?, ?)`
        ).run(
          paymentId, entry.business_id, receive ? 'receive' : 'pay', partyLine.partyId, party.name, entry.date_iso, kind,
          total, total - left, left, JSON.stringify([{ kind, amountRial: total }]), entry.id,
          'ثبت‌شده از سند تسویه نسخه قبلی', entry.created_by, entry.created_at, now
        );
        db.prepare(
          `INSERT INTO audit_logs (id, business_id, user_id, user_name, user_role, action, target_type, target_id, summary, timestamp_iso)
           VALUES (?, ?, 'system', 'سیستم', 'system', 'ثبت تسویه نسخه قبلی', 'settlement_payment', ?, ?, ?)`
        ).run(
          `aud_mig030_${entry.id}`, entry.business_id, paymentId,
          `سند تسویه «${party.name}» به فاکتورهای قدیمی‌تر تخصیص یافت (تخصیص ${total - left} و آزاد ${left} ریال). سند حسابداری تغییری نکرد.`, now
        );
      }
    },
  },
  {
    id: 31,
    name: '031_party_merges',
    run: (db) => {
      // Posted entries keep the party they were posted for; this table says who that party is now.
      db.exec(`
        CREATE TABLE IF NOT EXISTS party_merges (
          merged_party_id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          primary_party_id TEXT NOT NULL,
          party_json TEXT NOT NULL,
          merged_by TEXT NOT NULL,
          merged_at_iso TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_party_merges_primary ON party_merges(business_id, primary_party_id);
      `);
    },
  },
  {
    id: 32,
    name: '032_free_settlements_of_reversed_invoices',
    run: (db) => {
      // Reversing an invoice used to leave its payments tied to it. No journal entry changes here.
      const rows = db
        .prepare(
          `SELECT a.id, a.business_id, a.payment_id, a.allocated_amount_rial AS amount, i.number
           FROM settlement_allocations a
           JOIN invoices i ON i.id = a.invoice_id AND i.business_id = a.business_id
           JOIN settlement_payments p ON p.id = a.payment_id AND p.business_id = a.business_id
           WHERE a.status = 'active' AND i.status = 'reversed' AND p.status = 'posted'`
        )
        .all() as Array<{ id: string; business_id: string; payment_id: string; amount: number; number: string }>;
      const now = new Date().toISOString();
      for (const a of rows) {
        db.prepare("UPDATE settlement_allocations SET status = 'reversed' WHERE id = ?").run(a.id);
        db.prepare(
          `UPDATE settlement_payments SET allocated_amount_rial = allocated_amount_rial - ?,
             unallocated_amount_rial = unallocated_amount_rial + ?, updated_at_iso = ? WHERE id = ?`
        ).run(a.amount, a.amount, now, a.payment_id);
        db.prepare(
          `INSERT INTO audit_logs (id, business_id, user_id, user_name, user_role, action, target_type, target_id, summary, timestamp_iso)
           VALUES (?, ?, 'system', 'سیستم', 'system', 'آزادسازی تسویه فاکتور برگردان‌شده', 'settlement_payment', ?, ?, ?)`
        ).run(`aud_mig032_${a.id}`, a.business_id, a.payment_id, `${a.amount} ریال تخصیص فاکتور برگردان‌شده ${a.number} به اعتبار آزاد برگشت.`, now);
      }
    },
  },
  {
    id: 40,
    name: '040_repair_placeholder_warehouse_policies',
    run: (db) => {
      repairPlaceholderWarehousePolicies(db);
    },
  },
  {
    id: 41,
    name: '041_user_must_change_password',
    run: (db) => {
      db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    id: 42,
    name: '042_product_kind',
    run: (db) => {
      // 'goods' or 'service'. Everything recorded before services existed is goods.
      db.exec("ALTER TABLE products ADD COLUMN kind TEXT NOT NULL DEFAULT 'goods'");
    },
  },
  {
    id: 43,
    name: '043_drop_personal_ai_keys',
    run: (db) => {
      // People no longer connect their own AI accounts, so the keys they saved are not kept.
      db.exec('DROP TABLE IF EXISTS user_ai_credentials');
    },
  },
  {
    id: 44,
    name: '044_stock_by_product_indexes',
    run: (db) => {
      // Asked once per line of every posted document: the stock and the open cost layers of one product.
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_inventory_movements_biz_product
          ON inventory_movements(business_id, product_id, warehouse_id, qty_delta);
        CREATE INDEX IF NOT EXISTS idx_svl_biz_open
          ON stock_valuation_layers(business_id, product_id, acquired_date_iso, created_at, id) WHERE remaining_qty > 0;
      `);
    },
  },
  {
    id: 45,
    name: '045_business_structure',
    run: (db) => {
      // First-run setup: offices (branches), the office a warehouse belongs to, and where each person
      // works. A person can be in several offices and answer for several warehouses.
      db.exec(`
        CREATE TABLE IF NOT EXISTS offices (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          name TEXT NOT NULL,
          location TEXT NOT NULL DEFAULT '',
          activities TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_offices_business ON offices(business_id);
        CREATE TABLE IF NOT EXISTS office_staff (
          business_id TEXT NOT NULL,
          office_id TEXT NOT NULL,
          employee_id TEXT NOT NULL,
          PRIMARY KEY (office_id, employee_id)
        );
        CREATE TABLE IF NOT EXISTS warehouse_staff (
          business_id TEXT NOT NULL,
          warehouse_id TEXT NOT NULL,
          employee_id TEXT NOT NULL,
          PRIMARY KEY (warehouse_id, employee_id)
        );
        CREATE TABLE IF NOT EXISTS structure_staff (
          business_id TEXT NOT NULL,
          employee_id TEXT NOT NULL,
          PRIMARY KEY (business_id, employee_id)
        );
      `);
      db.exec('ALTER TABLE warehouses ADD COLUMN office_id TEXT');
    },
  },
  {
    id: 48,
    name: '048_idempotency_owner',
    run: (db) => {
      // Who sent the request and a hash of what it held, so a reused key cannot fetch another request's answer.
      db.exec('ALTER TABLE idempotency_records ADD COLUMN user_id TEXT');
      db.exec('ALTER TABLE idempotency_records ADD COLUMN request_hash TEXT');
    },
  },
  {
    id: 49,
    name: '049_multibusiness_demo_dataset',
    run: (db) => {
      addColumnIfMissing(db, 'products', 'kind', "TEXT NOT NULL DEFAULT 'goods'");
      db.exec(`
        CREATE TABLE IF NOT EXISTS demo_dataset_imports (
          id TEXT PRIMARY KEY,
          dataset_version TEXT NOT NULL,
          seed INTEGER NOT NULL,
          imported_at_iso TEXT NOT NULL,
          business_count INTEGER NOT NULL,
          document_count INTEGER NOT NULL,
          document_line_count INTEGER NOT NULL,
          journal_entry_count INTEGER NOT NULL,
          journal_line_count INTEGER NOT NULL,
          payment_count INTEGER NOT NULL,
          inventory_movement_count INTEGER NOT NULL,
          extra_record_count INTEGER NOT NULL,
          summary_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS demo_dataset_records (
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          record_type TEXT NOT NULL,
          source_id TEXT NOT NULL,
          data_json TEXT NOT NULL,
          created_at_iso TEXT NOT NULL,
          UNIQUE (business_id, record_type, source_id)
        );
        CREATE INDEX IF NOT EXISTS idx_demo_dataset_records_biz_type
          ON demo_dataset_records(business_id, record_type);
      `);
    },
  },
];

export function runMigrations(db: DatabaseSync, migrations: Migration[] = MIGRATIONS): string[] {
  // Pragmas must be set outside any transaction (foreign_keys / journal_mode are no-ops inside one).
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const existing = new Set(
    (db.prepare('SELECT name FROM schema_migrations').all() as Array<{ name: string }>).map((r) => r.name)
  );

  const newlyApplied: string[] = [];
  const insertMig = db.prepare('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)');

  for (const mig of migrations) {
    if (existing.has(mig.name)) continue;
    // Exactly one transaction per migration: body + schema_migrations row commit or roll back together.
    db.exec('BEGIN IMMEDIATE');
    try {
      mig.run(db);
      insertMig.run(mig.id, mig.name, new Date().toISOString());
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // transaction already closed
      }
      throw err;
    }
    newlyApplied.push(mig.name);
  }

  return newlyApplied;
}
