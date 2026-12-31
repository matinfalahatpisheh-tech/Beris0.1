import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../migrations.ts';
import { seedMultiBusinessDatasetFromDatabase } from '../seedMultiBusiness.ts';

function createSourceDb(): DatabaseSync {
  const source = new DatabaseSync(':memory:');
  source.exec(\`
    CREATE TABLE businesses (business_id TEXT, name TEXT, industry TEXT, model TEXT, city TEXT, created_on TEXT);
    CREATE TABLE users (user_id TEXT, business_id TEXT, name TEXT, role TEXT, login TEXT, password TEXT, active TEXT);
    CREATE TABLE warehouses (warehouse_id TEXT, business_id TEXT, name TEXT, code TEXT, is_default TEXT);
    CREATE TABLE products (product_id TEXT, business_id TEXT, sku TEXT, name TEXT, category TEXT, unit TEXT, cost_price_rial TEXT, sale_price_rial TEXT, reorder_point TEXT, stockable TEXT, track_batches TEXT, active TEXT, metal TEXT, karat TEXT, purity_bps TEXT);
    CREATE TABLE product_variants (variant_id TEXT, product_id TEXT, size TEXT, color TEXT, barcode TEXT);
    CREATE TABLE parties (party_id TEXT, business_id TEXT, name TEXT, type TEXT, city TEXT, credit_limit_rial TEXT, payment_terms_days TEXT, is_active TEXT);
    CREATE TABLE employees (employee_id TEXT, business_id TEXT, name TEXT, role TEXT, monthly_salary_rial TEXT, hire_date TEXT, active TEXT);
    CREATE TABLE contracts (contract_id TEXT, business_id TEXT, party_id TEXT, title TEXT, start_date TEXT, end_date TEXT, payment_terms_days TEXT, status TEXT);
    CREATE TABLE documents (document_id TEXT, business_id TEXT, document_no TEXT, document_type TEXT, status TEXT, party_id TEXT, warehouse_id TEXT, issue_date TEXT, due_date TEXT, subtotal_rial TEXT, discount_rial TEXT, tax_rial TEXT, total_rial TEXT, paid_rial TEXT, remaining_rial TEXT, notes TEXT, created_by TEXT);
    CREATE TABLE document_lines (line_id TEXT, document_id TEXT, business_id TEXT, line_no TEXT, product_id TEXT, variant_id TEXT, description TEXT, qty TEXT, unit TEXT, unit_price_rial TEXT, discount_rial TEXT, tax_rial TEXT, line_total_rial TEXT, special_detail_json TEXT);
    CREATE TABLE payments (payment_id TEXT, business_id TEXT, date TEXT, party_id TEXT, direction TEXT, method TEXT, amount_rial TEXT, status TEXT, reference_document_id TEXT, bank_account_id TEXT);
    CREATE TABLE settlement_allocations (allocation_id TEXT, business_id TEXT, payment_id TEXT, document_id TEXT, allocated_rial TEXT);
    CREATE TABLE inventory_movements (movement_id TEXT, business_id TEXT, date TEXT, product_id TEXT, warehouse_id TEXT, movement_type TEXT, qty_delta TEXT, unit_cost_rial TEXT, reference_id TEXT, notes TEXT, reference_type TEXT, line_id TEXT);
    CREATE TABLE stock_batches (batch_id TEXT, business_id TEXT, product_id TEXT, warehouse_id TEXT, lot_number TEXT, mfg_date TEXT, expiry_date TEXT, qty_opening TEXT, qty_on_hand TEXT, unit_cost_rial TEXT, supplier_id TEXT, status TEXT);
    CREATE TABLE expenses (expense_id TEXT, business_id TEXT, date TEXT, category TEXT, description TEXT, amount_rial TEXT, payment_method TEXT, status TEXT, cost_center TEXT, reference TEXT);
    CREATE TABLE journal_entries (journal_id TEXT, business_id TEXT, date TEXT, reference_type TEXT, reference_id TEXT, description TEXT, status TEXT, is_reversal TEXT, debit_total_rial TEXT, credit_total_rial TEXT);
    CREATE TABLE journal_lines (journal_line_id TEXT, journal_id TEXT, business_id TEXT, account_code TEXT, account_name TEXT, debit_rial TEXT, credit_rial TEXT);
    CREATE TABLE bank_transactions (bank_transaction_id TEXT, business_id TEXT, date TEXT, account_id TEXT, description TEXT, amount_rial TEXT, tracking_code TEXT, match_status TEXT, matched_reference TEXT);
    CREATE TABLE work_items (work_item_id TEXT, business_id TEXT, title TEXT, assignee_id TEXT, created_date TEXT, due_date TEXT, status TEXT, priority TEXT, source TEXT);
  \`);

  const insertBusiness = source.prepare(
    'INSERT INTO businesses VALUES (?, ?, ?, ?, ?, ?)'
  );
  const ids = [
    ['biz_cafe_001', 'کافه رُستا', 'cafe_restaurant'],
    ['biz_market_001', 'سوپرمارکت هفت‌چنار', 'supermarket'],
    ['biz_wholesale_001', 'پخش مواد غذایی آریا', 'wholesale_food'],
    ['biz_apparel_001', 'پوشاک آوید', 'apparel_retail'],
    ['biz_gold_001', 'گالری طلای مانا', 'gold_jewelry'],
    ['biz_medical_001', 'توزیع تجهیزات پزشکی سپهر', 'medical_distribution'],
    ['biz_services_001', 'راهکاران داده‌پرداز', 'professional_services'],
  ] as const;
  for (const [id, name, industry] of ids) {
    insertBusiness.run(id, name, industry, name, 'تهران', '2024-01-01');
    source.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      id + '_u01', id, 'مالک ' + name, 'owner', 'demo_' + id, 'TEST-ONLY', 'true'
    );
  }
  source.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_u02', 'biz_cafe_001', 'صندوقدار نمونه', 'cashier', 'demo_cashier', 'TEST-ONLY', 'true'
  );

  source.prepare('INSERT INTO warehouses VALUES (?, ?, ?, ?, ?)').run(
    'biz_cafe_001_wh01', 'biz_cafe_001', 'انبار مرکزی', 'WH-01', 'true'
  );
  source.prepare('INSERT INTO parties VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_pty01', 'biz_cafe_001', 'مشتری نمونه', 'customer', 'تهران', '5000000', '30', 'true'
  );
  source.prepare('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_prd01', 'biz_cafe_001', 'CAF-01', 'قهوه اسپرسو', 'مواد اولیه', 'کیلو',
    '700', '1000', '5', 'true', 'false', 'true', null, null, null
  );
  source.prepare('INSERT INTO product_variants VALUES (?, ?, ?, ?, ?)').run(
    'biz_cafe_001_var01', 'biz_cafe_001_prd01', 'متوسط', 'قهوه‌ای', 'BC-01'
  );
  source.prepare('INSERT INTO employees VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_emp01', 'biz_cafe_001', 'کارمند نمونه', 'barista', '12000000', '2024-01-01', 'true'
  );
  source.prepare('INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_doc01', 'biz_cafe_001', 'CAF-202401-000001', 'pos_sale', 'paid',
    'biz_cafe_001_pty01', 'biz_cafe_001_wh01', '2024-01-10', '2024-01-10',
    '1000', '0', '0', '1000', '1000', '0', 'فروش نمونه', 'biz_cafe_001_u01'
  );
  source.prepare('INSERT INTO document_lines VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_doc01_L1', 'biz_cafe_001_doc01', 'biz_cafe_001', '1',
    'biz_cafe_001_prd01', 'biz_cafe_001_var01', 'قهوه اسپرسو', '1', 'کیلو',
    '1000', '0', '0', '1000', '{}'
  );
  source.prepare('INSERT INTO payments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_pay01', 'biz_cafe_001', '2024-01-10', 'biz_cafe_001_pty01',
    'in', 'bank_transfer', '1000', 'cleared', 'biz_cafe_001_doc01', null
  );
  source.prepare('INSERT INTO settlement_allocations VALUES (?, ?, ?, ?, ?)').run(
    'biz_cafe_001_alloc01', 'biz_cafe_001', 'biz_cafe_001_pay01', 'biz_cafe_001_doc01', '1000'
  );
  source.prepare('INSERT INTO inventory_movements VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_mov01', 'biz_cafe_001', '2024-01-01', 'biz_cafe_001_prd01',
    'biz_cafe_001_wh01', 'opening_balance', '20', '700', 'OPENING', 'موجودی افتتاحیه', null, null
  );
  source.prepare('INSERT INTO journal_entries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_je01', 'biz_cafe_001', '2024-01-10', 'document',
    'biz_cafe_001_doc01', 'ثبت فروش', 'posted', 'false', '1000', '1000'
  );
  source.prepare('INSERT INTO journal_lines VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_je01_L1', 'biz_cafe_001_je01', 'biz_cafe_001', '1100-AR-CASH', 'نقد/دریافتنی', '1000', '0'
  );
  source.prepare('INSERT INTO journal_lines VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_je01_L2', 'biz_cafe_001_je01', 'biz_cafe_001', '4100-SALES', 'درآمد فروش', '0', '1000'
  );
  source.prepare('INSERT INTO work_items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'biz_cafe_001_wrk01', 'biz_cafe_001', 'بستن صندوق', 'biz_cafe_001_u01',
    '2024-01-10', '2024-01-11', 'done', 'critical', 'synthetic_demo'
  );
  return source;
}

describe('seven-business synthetic fixture importer', () => {
  let source: DatabaseSync | null = null;
  let target: DatabaseSync | null = null;

  afterEach(() => {
    source?.close();
    target?.close();
    source = null;
    target = null;
  });

  it('imports isolated tenant data, mappings, balances and work items atomically', () => {
    source = createSourceDb();
    target = new DatabaseSync(':memory:');
    runMigrations(target);

    const counts = seedMultiBusinessDatasetFromDatabase(target, source);
    expect(counts.businessCount).toBe(7);
    expect(counts.documentCount).toBe(1);
    expect(counts.documentLineCount).toBe(1);
    expect(counts.journalEntryCount).toBe(1);

    const businesses = target.prepare('SELECT id, demo_unlocked FROM businesses ORDER BY id').all() as Array<{ id: string; demo_unlocked: number }>;
    expect(businesses).toHaveLength(7);
    expect(businesses.every((row) => row.demo_unlocked === 1)).toBe(true);

    const product = target.prepare(
      "SELECT stock_qty, kind, variants_json FROM products WHERE id = 'biz_cafe_001_prd01'"
    ).get() as { stock_qty: number; kind: string; variants_json: string };
    expect(product.stock_qty).toBe(20);
    expect(product.kind).toBe('goods');
    expect(JSON.parse(product.variants_json)).toHaveLength(1);

    const invoice = target.prepare(
      "SELECT status, data_json FROM invoices WHERE id = 'biz_cafe_001_doc01'"
    ).get() as { status: string; data_json: string };
    expect(invoice.status).toBe('confirmed');
    expect(JSON.parse(invoice.data_json).grandTotalRial).toBe(1000);

    const settlement = target.prepare(
      "SELECT status, allocated_amount_rial FROM settlement_payments WHERE id = 'biz_cafe_001_pay01'"
    ).get() as { status: string; allocated_amount_rial: number };
    expect(settlement).toEqual({ status: 'posted', allocated_amount_rial: 1000 });
    expect(target.prepare(
      "SELECT status FROM settlement_allocations WHERE id = 'biz_cafe_001_alloc01'"
    ).get()).toEqual({ status: 'active' });

    const journal = target.prepare(
      "SELECT reference_type, lines_json FROM journal_entries WHERE id = 'biz_cafe_001_je01'"
    ).get() as { reference_type: string; lines_json: string };
    expect(journal.reference_type).toBe('invoice');
    expect(JSON.parse(journal.lines_json)).toHaveLength(2);

    const task = target.prepare(
      "SELECT kind, stage FROM pod_handoff_items WHERE id = 'biz_cafe_001_wrk01'"
    ).get();
    expect(task).toEqual({ kind: 'task', stage: 'posted' });

    const policyRole = target.prepare(
      "SELECT role FROM users WHERE id = 'biz_cafe_001_u02'"
    ).get();
    expect(policyRole).toEqual({ role: 'salesperson' });
    expect(target.isTransaction).toBe(false);
    expect(target.prepare('SELECT COUNT(*) AS count FROM demo_dataset_imports').get()).toEqual({ count: 1 });
  });
});
