/**
 * Loads the distributor's Excel workbook into a new business.
 *
 *   npm run import:workbook -- "<file.xlsx>" --business "<name>" --owner "<name>" --phone 0912... --password "..."
 *
 * Stop the app first. The password can also come from BERIS_OWNER_PASSWORD. See --help for the rest.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const HELP = `
npm run import:workbook -- "<file.xlsx>" --business "<name>" --owner "<name>" --phone <number> [options]

  --password <text>         the owner's first password, 6 characters or more (or BERIS_OWNER_PASSWORD)
  --trade <text>            the trade shown for the business
  --db <file>               the database to load into (default: data/business.db)
  --report <file.html>      where to write the differences report (default: beside the database)
  --dry-run                 load into a temporary database that is deleted afterwards

  Rows that cannot be posted as they stand are left out and listed. These change that:
  --round-fractions         post an amount with a fraction of a rial as the nearest rial
  --advance-stock           lend a sale the goods of the next purchase of that product, labelled, and take them back that day
  --undated-as-opening      post money rows dated 0 as opening entries, the day before the first dated row
  --same-party "A=B"        count name A as party B (repeat for more names)
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    business: { type: 'string' }, owner: { type: 'string' }, phone: { type: 'string' }, password: { type: 'string' }, trade: { type: 'string' },
    db: { type: 'string' }, report: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'round-fractions': { type: 'boolean' },
    'advance-stock': { type: 'boolean' }, 'undated-as-opening': { type: 'boolean' }, 'same-party': { type: 'string', multiple: true }, help: { type: 'boolean' },
  },
});

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

if (values.help) {
  console.log(HELP);
  process.exit(0);
}
const [file] = positionals;
const password = values.password ?? process.env.BERIS_OWNER_PASSWORD ?? '';
const owner = { businessName: values.business?.trim() ?? '', ownerName: values.owner?.trim() ?? '', phone: values.phone?.trim() ?? '', password, tradeSegment: values.trade };
if (!file || !owner.businessName || !owner.ownerName || !owner.phone || password.length < 6) stop(HELP);
if (!fs.existsSync(file)) stop(`No such file: ${file}`);
const aliases = Object.fromEntries((values['same-party'] ?? []).map((pair) => {
  const [a, b] = pair.split('=').map((s) => s.trim());
  return a && b ? [a, b] : stop(`--same-party needs "A=B", not: ${pair}`);
}));

const temporary = values['dry-run'] ? fs.mkdtempSync(path.join(os.tmpdir(), 'beris-import-')) : null;
const dbPath = path.resolve(temporary ? path.join(temporary, 'business.db') : values.db ?? path.join('data', 'business.db'));
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const reportPath = path.resolve(values.report ?? path.join(temporary ? '.' : path.dirname(dbPath), `import-differences-${stamp}.html`));

// server/db.ts opens its file on import, so the target has to be set before anything loads it.
process.env.BERIS_DB_PATH = dbPath;
const { db, initDatabase } = await import('../server/db.ts');
const { importWorkbook } = await import('../server/import/workbookImporter.ts');
const { compareWithWorkbook, renderDifferencesReport } = await import('../server/import/differencesReport.ts');

try {
  initDatabase();
  const started = Date.now();
  const result = importWorkbook(db, fs.readFileSync(file), owner, {
    roundFractions: values['round-fractions'], advanceStock: values['advance-stock'], undatedAsOpening: values['undated-as-opening'], aliases,
  });
  const seconds = Math.round((Date.now() - started) / 1000);
  const differences = compareWithWorkbook(db, result);
  fs.writeFileSync(reportPath, renderDifferencesReport(result, differences));

  const tally = (list: string[]) => Object.fromEntries([...new Set(list)].map((k) => [k, list.filter((x) => x === k).length]));
  // Counts and totals only: names stay in the report file.
  console.log(`${temporary ? 'Dry run' : 'Imported'} in ${seconds} s`);
  console.table(result.sheets);
  console.log('Documents', result.documents);
  console.log('Left out', tally(result.leftOut.map((l) => `${l.sheet}: ${l.reason}`)));
  console.log('Treated', tally(result.treated.map((t) => `${t.sheet}: ${t.treatment}`)));
  console.table(differences.totals.map((t) => ({ total: t.label, app: t.appRial / 10, workbook: Math.round(t.workbookRial / 10), difference: Math.round((t.appRial - t.workbookRial) / 10) })));
  const gaps = differences.parties.filter((p) => Math.abs(p.differenceRial) >= 10);
  const stock = differences.stock.filter((s) => s.difference !== 0);
  console.log(`Party balances: ${differences.parties.length - gaps.length} of ${differences.parties.length} equal DebitCredit, ${gaps.filter((p) => Math.abs(p.unexplainedRial) >= 10).length} gaps unexplained`);
  console.log(`Stock: ${differences.stock.length - stock.length} of ${differences.stock.length} equal Stock Level, ${stock.filter((s) => s.unexplained !== 0).length} gaps unexplained`);
  console.log(`Cash and bank: gap unexplained ${Math.round(differences.cash.unexplainedRial / 10)} toman`);
  console.log(`Report: ${reportPath}`);
} catch (err) {
  console.error(`Nothing was imported: ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
} finally {
  db.close();
  if (temporary) fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
