/**
 * Smoke test of a running Beris test build on a brand-new, empty installation.
 *
 *   node scripts/exe-smoke.mjs http://localhost:3001
 *
 * Start Beris.exe in an empty folder first (BERIS_NO_BROWSER=1 keeps the browser shut). The script registers a
 * business of its own with a random password, so run it only against an installation made for the test, and
 * delete that installation's "data" folder afterwards. It checks that a new business starts empty, that one
 * purchase and one sale move stock, the books, the supplier's account, the change mark and the assistant's
 * answer, and that nothing is answered without a session.
 */
import crypto from 'node:crypto';
const base = process.argv[2];
const call = async (token, method, path, body) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, body: json };
};
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`); };

const password = crypto.randomBytes(9).toString('base64url');
const reg = await call(null, 'POST', '/api/auth/register-business', {
  businessName: 'کارگاه آزمایشی', tradeSegment: 'general', ownerName: 'آزمایشگر', phoneOrEmail: '09120000000', password,
});
check('a new business registers on an empty installation', reg.status === 200 && Boolean(reg.body?.token), `status ${reg.status}`);
const owner = reg.body?.token;

const ws0 = (await call(owner, 'GET', '/api/workspace')).body;
check('the new business starts empty: no demo goods, parties or documents', ws0.products.length === 0 && ws0.invoices.length === 0 && ws0.parties.length === 0,
  `products ${ws0.products.length}, invoices ${ws0.invoices.length}, parties ${ws0.parties.length}`);
check('the workspace carries a change mark', typeof ws0.changeMark === 'string' && ws0.changeMark.length > 3);

const sup = await call(owner, 'POST', '/api/parties', { name: 'تأمین‌کنندهٔ آزمایشی', type: 'supplier', phone: '02100000001' });
const cus = await call(owner, 'POST', '/api/parties', { name: 'مشتری آزمایشی', type: 'customer', phone: '02100000002' });
const prd = await call(owner, 'POST', '/api/products', { name: 'کالای آزمایشی', unit: 'عدد', unitPriceRial: 1_000_000, costPriceRial: 700_000, stockQty: 0 });
check('a supplier, a customer and an item are created', sup.status === 200 && cus.status === 200 && prd.status === 200, `${sup.status} ${cus.status} ${prd.status}`);

const mark1 = (await call(owner, 'GET', '/api/workspace/pulse')).body.mark;
const buy = await call(owner, 'POST', '/api/invoices', {
  type: 'purchase', partyId: sup.body.id, confirmNow: true, idempotencyKey: 'smoke-buy-1',
  lines: [{ productId: prd.body.id, description: 'کالای آزمایشی', qty: 40, unit: 'عدد', unitPriceRial: 700_000 }],
});
check('a purchase of 40 units posts', buy.status === 200 && buy.body?.invoice?.status === 'confirmed', `status ${buy.status}, total ${buy.body?.invoice?.grandTotalRial}`);
const mark2 = (await call(owner, 'GET', '/api/workspace/pulse')).body.mark;
check('the change mark moved after the purchase', mark1 !== mark2);

const ws1 = (await call(owner, 'GET', '/api/workspace')).body;
const stock1 = ws1.products.find((p) => p.id === prd.body.id).stockQty;
check('stock rose by 40', stock1 === 40, `stock ${stock1}`);
const entries = ws1.journalEntries ?? ws1.ledgerEntries ?? [];
const lines = entries.flatMap((e) => e.lines ?? []);
const debit = lines.reduce((sum, l) => sum + (l.debitRial ?? 0), 0);
const credit = lines.reduce((sum, l) => sum + (l.creditRial ?? 0), 0);
check('the books got balanced entries for it', lines.length > 0 && debit === credit && debit >= 28_000_000, `entries ${entries.length}, debit ${debit}, credit ${credit}`);
const bought = ws1.invoices.find((inv) => inv.id === buy.body.invoice.id);
const unpaid = bought.grandTotalRial - (bought.paidCashRial ?? 0) - (bought.paidBankRial ?? 0) - (bought.paidCheckRial ?? 0);
check('the supplier is owed the purchase: the invoice is in their name and unpaid', bought.partyId === sup.body.id && unpaid === 28_000_000, `unpaid ${unpaid}`);

const sell = await call(owner, 'POST', '/api/invoices', {
  type: 'sale', partyId: cus.body.id, confirmNow: true, idempotencyKey: 'smoke-sell-1',
  lines: [{ productId: prd.body.id, description: 'کالای آزمایشی', qty: 5, unit: 'عدد', unitPriceRial: 1_000_000 }],
});
check('a sale of 5 units posts', sell.status === 200 && sell.body?.invoice?.status === 'confirmed', `status ${sell.status}`);
const ws2 = (await call(owner, 'GET', '/api/workspace')).body;
check('stock fell to 35', ws2.products.find((p) => p.id === prd.body.id).stockQty === 35);

const oversell = await call(owner, 'POST', '/api/invoices', {
  type: 'sale', partyId: cus.body.id, confirmNow: true, idempotencyKey: 'smoke-sell-2',
  lines: [{ productId: prd.body.id, description: 'کالای آزمایشی', qty: 500, unit: 'عدد', unitPriceRial: 1_000_000 }],
});
check('selling more than the stock is refused', oversell.status >= 400, `status ${oversell.status}`);

const ask = await call(owner, 'POST', '/api/ai/advisor', { providerMode: 'local', question: 'فروش به تفکیک مشتری', requestId: 'smoke-' + Date.now() });
const reply = ask.body?.answer?.reply ?? '';
check('the assistant answers from this business\'s own documents', ask.status === 200 && reply.includes('مشتری آزمایشی'), `tools ${(ask.body?.toolsUsed ?? []).join(',')}`);

const nobody = await call(null, 'GET', '/api/workspace/pulse');
check('nothing is answered without a session', nobody.status === 401);
const out = await call(owner, 'POST', '/api/auth/logout');
const after = await call(owner, 'GET', '/api/workspace');
check('after sign-out the old session is refused', out.status === 200 && after.status === 401, `${out.status} ${after.status}`);

console.log(`\n${results.filter(Boolean).length} of ${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
