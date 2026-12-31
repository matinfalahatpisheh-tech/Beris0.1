import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { computeTrialBalance } from '../../../src/engine/accounting.ts';
import type { ReplyDocumentsPart, ReplyTablePart } from '../../../src/engine/assistantReply.ts';
import type { UserRole } from '../../../src/engine/types.ts';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';
import { db, initDatabase } from '../../db.ts';
import { computeInventoryLedgerPosition } from '../../services/inventoryAdjustmentService.ts';
import { getUserScopedWorkspaceSnapshot } from '../../services/workspaceScopeService.ts';
import { runBusinessAgent } from '../agent.ts';
import { ANALYSIS_TOOL_NAMES, analysisToolAllowed, runAnalysisTool } from '../analysisTools.ts';
import type { LocalAiEndpoint } from '../localModels.ts';
import { localAiFrom } from '../sources.ts';
import { chatAnswer, type FakeAnswer, type FakeModelServer, startFakeModelServer } from './fakeModelServer.ts';

const BIZ = 'biz_bahar';
const TODAY = '2026-12-31';
const people: Record<string, { userId: string; role: UserRole; name: string }> = {
  owner: { userId: 'usr_owner', role: 'owner', name: 'مالک' },
  accountant: { userId: 'usr_acc', role: 'accountant', name: 'حسابدار' },
  sales: { userId: 'usr_sales', role: 'salesperson', name: 'فروشنده' },
  warehouse: { userId: 'usr_wh', role: 'warehouse', name: 'انباردار' },
};
type Who = keyof typeof people;
const snapshotOf = (who: Who) => getUserScopedWorkspaceSnapshot(db, { ...people[who], businessId: BIZ }, { includeWorkTasks: true });
const run = (who: Who, tool: string, args: Record<string, unknown> = {}, snapshot = snapshotOf(who)) =>
  runAnalysisTool(tool, args, { db, snapshot, session: people[who], todayIso: TODAY });
const refused = (who: Who, tool: string) => {
  const out = run(who, tool);
  return (out.result as { unavailable?: boolean }).unavailable === true && out.parts.length === 0;
};
const tableOf = (parts: unknown[]) => parts.find((part) => (part as { kind: string }).kind === 'table') as ReplyTablePart | undefined;
const documentsOf = (parts: unknown[]) => parts.find((part) => (part as { kind: string }).kind === 'documents') as ReplyDocumentsPart | undefined;
const noAccess = { business: { id: BIZ, name: 'تست', tradeSegment: 'general', settings: {} }, authContext: { permissions: [] } } as unknown as WorkspaceSnapshot;

const servers: FakeModelServer[] = [];
async function aiAnswering(...turns: FakeAnswer[]) {
  let index = 0;
  const server = await startFakeModelServer(() => turns[Math.min(index++, turns.length - 1)]);
  servers.push(server);
  const chat: LocalAiEndpoint = { baseUrl: server.baseUrl, apiKey: 'local', model: 'qwen', isOllama: true, declared: true, tools: true };
  return { server, ai: localAiFrom({ chat, vision: null, hear: null, speak: null, missingChoices: [] })! };
}
const offered = (server: FakeModelServer) =>
  ((server.chats()[0].json!.tools ?? []) as Array<{ function: { name: string } }>).map((tool) => tool.function.name);

const cleanUp = () => {
  db.prepare("DELETE FROM goods_receipt_notes WHERE id IN ('grn_ai_main', 'grn_ai_cold')").run();
  db.prepare("DELETE FROM settlement_payments WHERE id = 'pay_ai_cheque'").run();
  db.prepare("DELETE FROM three_way_match_records WHERE id = '3wm_ai'").run();
  db.prepare("DELETE FROM parties WHERE id = 'pty_ai_dup'").run();
  db.prepare("UPDATE parties SET assigned_salesperson_id = NULL WHERE business_id = ? AND id = 'pty_rezaei'").run(BIZ);
};

beforeAll(() => {
  initDatabase();
  cleanUp();
  const product = db.prepare('SELECT id, name FROM products WHERE business_id = ? ORDER BY id LIMIT 1').get(BIZ) as { id: string; name: string };
  const receipt = db.prepare(
    `INSERT INTO goods_receipt_notes (id, business_id, number, po_id, supplier_id, supplier_name, warehouse_id, received_date_iso, status,
       lines_json, total_received_value_rial, notes, received_by_user_id, created_at_iso, updated_at_iso)
     VALUES (?, ?, ?, NULL, 'pty_pegah', 'شرکت پخش لبنیات پارس‌دشت', ?, '2026-12-20', 'posted', ?, ?, '', 'usr_wh', '2026-12-20', '2026-12-20')`
  );
  const line = (qty: number) => JSON.stringify([{ productId: product.id, productName: product.name, acceptedQty: qty, quarantinedQty: 0, damagedQty: 0, unitCostRial: 500_000 }]);
  receipt.run('grn_ai_main', BIZ, 'GRN-AI-1', 'wh_bahar_main', line(10), 5_000_000);
  receipt.run('grn_ai_cold', BIZ, 'GRN-AI-2', 'wh_bahar_cold', line(4), 2_000_000);
  db.prepare(
    `INSERT INTO settlement_payments (id, business_id, direction, party_id, party_name, date_iso, method, total_amount_rial, allocated_amount_rial,
       unallocated_amount_rial, reference_number, bank_account_label, instruments_json, status, notes, created_by_user_id, created_at_iso, updated_at_iso)
     VALUES ('pay_ai_cheque', ?, 'receive', 'pty_sepehr', 'فروشگاه زنجیره‌ای سپهر', '2026-12-15', 'cheque', 77000000, 0, 77000000, '', '',
       '[{"kind":"cheque","amountRial":77000000}]', 'posted', '', 'usr_acc', '2026-12-15', '2026-12-15')`
  ).run(BIZ);
  db.prepare(
    `INSERT INTO three_way_match_records (id, business_id, po_id, grn_id, invoice_id, status, tolerance_bps, discrepancy_json, summary_json, matched_by_user_id, created_at_iso)
     VALUES ('3wm_ai', ?, 'po_x', 'grn_x', 'inv_1004', 'discrepancy', 100, ?, ?, 'usr_acc', '2026-12-22')`
  ).run(
    BIZ,
    JSON.stringify([{ productId: product.id, kind: 'invoice_price_above_order', detailFa: 'بهای فاکتور از سفارش بالاتر است.', poVal: 1, grnVal: 1, invVal: 2 }]),
    JSON.stringify({ poNumber: 'PO-AI-1', grnNumber: 'GRN-AI-9', invoiceNumber: 'INV-AI-4', discrepancyCount: 1 })
  );
  db.prepare(
    `INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, customer_group, assigned_salesperson_id, created_at)
     VALUES ('pty_ai_dup', ?, 'خانم محمدی', 'customer', '', '', 0, 'retail', NULL, '2026-12-01')`
  ).run(BIZ);
  db.prepare("UPDATE parties SET assigned_salesperson_id = 'usr_sales' WHERE business_id = ? AND id = 'pty_rezaei'").run(BIZ);
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
afterAll(cleanUp);

describe('each analysis tool answers from stored documents, for the people who may see them', () => {
  it('compares stock with the ledger, and refuses roles that do not see the whole ledger', () => {
    const position = computeInventoryLedgerPosition(db, BIZ);
    const out = run('accountant', 'reconcile_stock_with_ledger');
    expect(out.result).toMatchObject({ gapRial: position.gapRial, ledgerInventoryRial: position.ledgerInventoryRial, stockValueRial: position.layerValueRial });
    expect(tableOf(out.parts)!.rows.some((row) => Object.values(row).includes(position.ledgerInventoryRial))).toBe(true);
    expect(refused('sales', 'reconcile_stock_with_ledger')).toBe(true);
    expect(refused('warehouse', 'reconcile_stock_with_ledger')).toBe(true);
  });

  it('lists receipts without an invoice: values only with the cost permission, and only for the warehouses the person works in', () => {
    const forOwner = run('owner', 'find_uninvoiced_receipts');
    expect(forOwner.result).toMatchObject({ uninvoicedReceiptCount: 2, uninvoicedValueRial: 7_000_000 });
    expect(documentsOf(forOwner.parts)!.documents.map((d) => d.number).sort()).toEqual(['GRN-AI-1', 'GRN-AI-2']);
    expect(documentsOf(forOwner.parts)!.documents[0]).toMatchObject({ kind: 'goods_receipt', dateIso: '2026-12-20' });

    const forWarehouse = run('warehouse', 'find_uninvoiced_receipts');
    expect(forWarehouse.result).toMatchObject({ uninvoicedReceiptCount: 2, uninvoicedValueRial: null });
    expect(JSON.stringify(forWarehouse)).not.toContain('5000000');
    expect(JSON.stringify(forWarehouse)).not.toContain('500000');

    const coldOnly = { ...snapshotOf('warehouse'), warehouses: snapshotOf('warehouse').warehouses.filter((w) => w.id === 'wh_bahar_cold') };
    expect(run('warehouse', 'find_uninvoiced_receipts', {}, coldOnly).result).toMatchObject({ uninvoicedReceiptCount: 1 });
    expect(JSON.stringify(run('warehouse', 'find_uninvoiced_receipts', {}, coldOnly))).not.toContain('GRN-AI-1');

    expect(refused('sales', 'find_uninvoiced_receipts')).toBe(true);
  });

  it('finds cheque payments that have no cheque record, for the owner and the accountant only', () => {
    const out = run('accountant', 'find_cheque_payments_without_cheque');
    const gaps = (out.result as { gaps: Array<{ partyName: string; amountRial: number }> }).gaps;
    expect(gaps).toContainEqual(expect.objectContaining({ partyName: 'فروشگاه زنجیره‌ای سپهر', amountRial: 77_000_000 }));
    expect(documentsOf(out.parts)!.documents).toContainEqual(expect.objectContaining({ kind: 'payment', id: 'pay_ai_cheque', amountRial: 77_000_000 }));
    // The salesperson holds the cheque-read permission, but only for their own customers.
    expect(refused('sales', 'find_cheque_payments_without_cheque')).toBe(true);
    expect(refused('warehouse', 'find_cheque_payments_without_cheque')).toBe(true);
  });

  it('reports order, receipt and invoice checks that did not agree', () => {
    const out = run('accountant', 'review_purchase_matching');
    expect(out.result).toMatchObject({ checkedCount: 1, discrepancyCount: 1 });
    expect(JSON.stringify(out.result)).toContain('بهای فاکتور از سفارش بالاتر است.');
    expect(documentsOf(out.parts)!.documents).toContainEqual(expect.objectContaining({ kind: 'invoice', id: 'inv_1004' }));
    expect(refused('warehouse', 'review_purchase_matching')).toBe(true);
    expect(refused('sales', 'review_purchase_matching')).toBe(true);
  });

  it('points at likely duplicate parties without showing a phone number, inside the person\'s own parties', () => {
    const out = run('owner', 'find_duplicate_parties');
    const pairs = (out.result as { pairs: Array<{ firstName: string; secondName: string }> }).pairs;
    expect(pairs.some((pair) => [pair.firstName, pair.secondName].every((name) => name.includes('محمدی')))).toBe(true);
    expect(JSON.stringify(out)).not.toMatch(/09\d{9}/);
    // The salesperson's only customer is «رضایی»: the duplicate of somebody else's customer is not theirs to learn.
    const forSales = run('sales', 'find_duplicate_parties');
    expect(forSales.result).toMatchObject({ pairCount: 0 });
    expect(JSON.stringify(forSales)).not.toContain('محمدی');
    expect((run('owner', 'find_duplicate_parties', {}, noAccess).result as { unavailable?: boolean }).unavailable).toBe(true);
  });

  it('gives the trial balance to the finance permission only', () => {
    const snapshot = snapshotOf('accountant');
    const rows = computeTrialBalance(snapshot.journalEntries);
    const out = run('accountant', 'get_trial_balance');
    expect(out.result).toMatchObject({
      accountCount: rows.length,
      totalDebitRial: rows.reduce((sum, row) => sum + row.debitTotalRial, 0),
      totalCreditRial: rows.reduce((sum, row) => sum + row.creditTotalRial, 0),
      balanced: true,
    });
    expect(tableOf(out.parts)!.columns.map((column) => column.label)).toEqual(['حساب', 'بدهکار', 'بستانکار', 'مانده']);
    expect(refused('sales', 'get_trial_balance')).toBe(true);
    expect(refused('warehouse', 'get_trial_balance')).toBe(true);
  });

  it('ranks customers by what they bought: all of them for the owner, their own for a salesperson', () => {
    const forOwner = run('owner', 'analyze_customer_value');
    const names = (forOwner.result as { customers: Array<{ name: string; netSalesRial: number }> }).customers.map((c) => c.name);
    expect(names.length).toBeGreaterThanOrEqual(3);
    expect(forOwner.parts.map((part) => part.kind)).toEqual(expect.arrayContaining(['table', 'series', 'documents']));

    const forSales = run('sales', 'analyze_customer_value');
    const own = (forSales.result as { customers: Array<{ name: string }> }).customers;
    expect(own.map((c) => c.name)).toEqual(['آقای رضایی (سوپرمارکت نگین)']);
    expect(JSON.stringify(forSales)).not.toContain('سپهر');
    expect(refused('warehouse', 'analyze_customer_value')).toBe(true);
  });

  it('classes stock items by sales, and keeps the value of stock from people without the cost permission', () => {
    const forOwner = run('owner', 'analyze_stock_abc');
    const items = (forOwner.result as { items: Array<{ name: string; class: string; stockValueRial: number | null }> }).items;
    expect(items.some((item) => item.class === 'A')).toBe(true);
    expect(items.some((item) => (item.stockValueRial ?? 0) > 0)).toBe(true);
    const forSales = run('sales', 'analyze_stock_abc');
    expect((forSales.result as { items: Array<{ stockValueRial: number | null }> }).items.every((item) => item.stockValueRial === null)).toBe(true);
    expect((run('owner', 'analyze_stock_abc', {}, noAccess).result as { unavailable?: boolean }).unavailable).toBe(true);
  });

  it('refuses every tool when the person holds no permission at all, and offers none of them', () => {
    for (const tool of ANALYSIS_TOOL_NAMES) {
      const out = run('owner', tool, {}, noAccess);
      expect((out.result as { unavailable?: boolean }).unavailable, tool).toBe(true);
      expect(out.parts, tool).toEqual([]);
      expect(analysisToolAllowed(tool, noAccess), tool).toBe(false);
    }
  });

  it('writes nothing', () => {
    const count = () => ['invoices', 'journal_entries', 'checks', 'settlement_payments', 'bank_statements', 'goods_receipt_notes', 'three_way_match_records', 'parties', 'products', 'audit_logs']
      .map((table) => (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
    const before = count();
    for (const tool of ANALYSIS_TOOL_NAMES) for (const who of Object.keys(people)) run(who, tool);
    expect(count()).toEqual(before);
  });
});

describe('the reconciliation overview', () => {
  it('runs every check the person may see and puts what is out of line first, worst first', () => {
    const out = run('owner', 'reconciliation_overview');
    const findings = (out.result as { findings: Array<{ check: string; outOfLine: boolean; severity: string; count: number; amountRial: number | null }> }).findings;
    const checks = findings.map((finding) => finding.check);
    expect(checks).toEqual(expect.arrayContaining(['cheque_payments', 'uninvoiced_receipts', 'purchase_matching', 'duplicate_parties', 'trial_balance', 'stock_ledger']));
    const firstInLine = findings.findIndex((finding) => !finding.outOfLine);
    expect(findings.slice(firstInLine === -1 ? findings.length : firstInLine).every((finding) => !finding.outOfLine)).toBe(true);
    const rank = { high: 0, medium: 1, low: 2 } as Record<string, number>;
    const outOfLine = findings.filter((finding) => finding.outOfLine);
    expect(outOfLine.map((f) => rank[f.severity])).toEqual([...outOfLine.map((f) => rank[f.severity])].sort((a, b) => a - b));
    expect(findings.find((f) => f.check === 'cheque_payments')).toMatchObject({ outOfLine: true, severity: 'high', amountRial: 77_000_000 });
    expect(findings.find((f) => f.check === 'uninvoiced_receipts')).toMatchObject({ outOfLine: true, count: 2, amountRial: 7_000_000 });
    expect(findings.find((f) => f.check === 'duplicate_parties')).toMatchObject({ outOfLine: true, severity: 'low' });
    expect(findings.find((f) => f.check === 'trial_balance')).toMatchObject({ outOfLine: false });
    expect((out.result as { notInAccessCount: number }).notInAccessCount).toBe(0);
    expect(tableOf(out.parts)!.rows.length).toBeGreaterThan(0);
    expect(documentsOf(out.parts)!.documents.map((d) => d.id)).toContain('pay_ai_cheque');
  });

  it('shows the warehouse role its receipts only, with no amount, and says the rest is outside its access', () => {
    const out = run('warehouse', 'reconciliation_overview');
    const result = out.result as { findings: Array<{ check: string; amountRial: number | null }>; notInAccessCount: number };
    expect(result.findings.map((finding) => finding.check).sort()).toEqual(['duplicate_parties', 'uninvoiced_receipts']);
    expect(result.findings.every((finding) => finding.amountRial === null)).toBe(true);
    expect(result.notInAccessCount).toBeGreaterThan(0);
    expect(JSON.stringify(out)).not.toContain('77000000');
    expect(JSON.stringify(out)).not.toContain('سپهر');
  });

  it('is refused when none of its checks is the person\'s to see', () => {
    expect((run('owner', 'reconciliation_overview', {}, noAccess).result as { unavailable?: boolean }).unavailable).toBe(true);
  });

  it('says so when a check had nothing recorded to compare, instead of calling it in agreement', () => {
    const out = run('owner', 'reconciliation_overview');
    const findings = (out.result as { findings: Array<{ check: string; outOfLine: boolean; nothingRecordedToCompare: boolean }> }).findings;
    // No bank statement was ever imported for the demo business.
    expect(findings.find((finding) => finding.check === 'bank')).toMatchObject({ outOfLine: false, nothingRecordedToCompare: true });
    expect(findings.find((finding) => finding.check === 'trial_balance')).toMatchObject({ outOfLine: false, nothingRecordedToCompare: false });
    const states = Object.fromEntries(tableOf(out.parts)!.rows.map((row) => [row.title, row.state]));
    expect(states['صورت‌حساب بانک']).toBe('چیزی برای مقایسه ثبت نشده');
    expect(states['تراز دفتر']).toBe('می‌خواند');
    expect(states['پرداخت چکی بدون برگ چک']).toBe('نمی‌خواند');
  });

  it('points the person at the screen of the worst finding', () => {
    const owner = run('owner', 'reconciliation_overview');
    expect((owner.result as { findings: Array<{ check: string }> }).findings[0].check).toBe('stock_ledger');
    expect(owner.navigationTarget).toBeTruthy();
    expect(owner.navigationTarget).toEqual(run('owner', 'reconcile_stock_with_ledger').navigationTarget);
    const warehouse = run('warehouse', 'reconciliation_overview');
    expect((warehouse.result as { findings: Array<{ check: string }> }).findings[0].check).toBe('uninvoiced_receipts');
    expect(warehouse.navigationTarget).toEqual(run('warehouse', 'find_uninvoiced_receipts').navigationTarget);
  });
});

describe('the assistant uses the tools', () => {
  it('sends «مغایرت»، «تطبیق» and «مغایرت‌گیری» to the overview on the rules path, and keeps the bank question with the bank', async () => {
    for (const question of ['مغایرت‌گیری کن', 'مغایرت دارم؟', 'تطبیق حساب‌ها را بررسی کن']) {
      const res = await runBusinessAgent({ question, snapshot: snapshotOf('owner'), session: people.owner, ai: null });
      expect(res.toolsUsed, question).toEqual(['reconciliation_overview']);
      expect(res.reply, question).toContain('چک');
      expect(res.reply, question).toContain('رسید');
      expect(res.reply, question).not.toContain('سود عملیاتی');
      // What is out of line comes with its evidence.
      expect(res.evidence?.some((part) => part.kind === 'table'), question).toBe(true);
      expect(res.evidence?.some((part) => part.kind === 'documents'), question).toBe(true);
    }
    const bank = await runBusinessAgent({ question: 'مغایرت‌گیری بانکی را انجام بده', snapshot: snapshotOf('owner'), session: people.owner, ai: null });
    expect(bank.toolsUsed).toEqual(['preview_bank_reconciliation']);
    const none = await runBusinessAgent({ question: 'مغایرت‌گیری کن', snapshot: noAccess, session: people.sales, ai: null });
    expect(none.reply).toContain('مجاز نیست');
    expect(none.evidence ?? []).toEqual([]);
  });

  it('answers the analysis questions on the rules path with the matching tool', async () => {
    const cases: Array<[string, string]> = [
      ['تراز آزمایشی را نشان بده', 'get_trial_balance'],
      ['باارزش‌ترین مشتری‌های من کدام‌اند؟', 'analyze_customer_value'],
      ['تحلیل ABC کالاها', 'analyze_stock_abc'],
      ['طرف‌حساب تکراری داریم؟', 'find_duplicate_parties'],
      ['رسیدهای بدون فاکتور را بگو', 'find_uninvoiced_receipts'],
      ['مغایرت انبار با دفتر چقدر است؟', 'reconcile_stock_with_ledger'],
      ['کنترل سه‌طرفه خرید چه مغایرتی دارد؟', 'review_purchase_matching'],
    ];
    for (const [question, tool] of cases) {
      const res = await runBusinessAgent({ question, snapshot: snapshotOf('owner'), session: people.owner, ai: null });
      expect(res.toolsUsed, question).toEqual([tool]);
      expect(res.evidence?.length ?? 0, question).toBeGreaterThan(0);
      const refusedReply = await runBusinessAgent({ question, snapshot: noAccess, session: people.sales, ai: null });
      expect(refusedReply.reply, question).toContain('مجاز نیست');
    }
  });

  it('offers a model only the tools this person may use, and refuses one it calls anyway', async () => {
    const forOwner = await aiAnswering(chatAnswer('باشد.'));
    await runBusinessAgent({ question: 'سلام', snapshot: snapshotOf('owner'), session: people.owner, ai: forOwner.ai });
    expect(offered(forOwner.server)).toEqual(expect.arrayContaining([...ANALYSIS_TOOL_NAMES]));

    const forSales = await aiAnswering(chatAnswer('', [{ id: 'c1', name: 'reconcile_stock_with_ledger', args: {} }]), chatAnswer('دسترسی ندارید.'));
    const res = await runBusinessAgent({ question: 'مغایرت انبار', snapshot: snapshotOf('sales'), session: people.sales, ai: forSales.ai });
    const names = offered(forSales.server);
    for (const tool of ['reconcile_stock_with_ledger', 'find_uninvoiced_receipts', 'find_cheque_payments_without_cheque', 'review_purchase_matching', 'get_trial_balance']) {
      expect(names, tool).not.toContain(tool);
    }
    const messages = forSales.server.chats()[1].json!.messages as Array<{ role: string; content: string }>;
    expect(messages.find((message) => message.role === 'tool')!.content).toContain('unavailable');
    expect(res.evidence ?? []).toEqual([]);
  });

  it('attaches the evidence of the tools a model called, never anything from the model\'s own text', async () => {
    const { ai } = await aiAnswering(
      chatAnswer('', [{ id: 'c1', name: 'find_cheque_payments_without_cheque', args: {} }]),
      chatAnswer('یک پرداخت چکی بدون برگ چک هست. | مشتری | مبلغ |\n|---|---|\n| ساختگی | ۱ |')
    );
    const res = await runBusinessAgent({ question: 'پرداخت چکی بدون چک داریم؟', snapshot: snapshotOf('owner'), session: people.owner, ai });
    const documents = documentsOf(res.evidence ?? []);
    expect(documents!.documents).toContainEqual(expect.objectContaining({ id: 'pay_ai_cheque', amountRial: 77_000_000 }));
    expect(JSON.stringify(res.evidence)).not.toContain('ساختگی');
  });
});
