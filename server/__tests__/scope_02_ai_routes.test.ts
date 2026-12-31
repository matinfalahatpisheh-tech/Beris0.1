import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { chatAnswer, type FakeModelServer, ollamaAnswers, startFakeModelServer } from '../ai/__tests__/fakeModelServer.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const OTHER_CUSTOMER = 'مشتری دیگری';

let srv: LiveServer;
let model: FakeModelServer;
let modelSays: Record<string, unknown> = {};

beforeAll(async () => {
  const models = ollamaAnswers({ 'eye-m': { capabilities: ['completion', 'vision', 'tools'] } });
  model = await startFakeModelServer((request) =>
    request.path === '/v1/chat/completions' ? chatAnswer(JSON.stringify(modelSays)) : models(request)
  );
  srv = await startLiveServer(
    [
      { id: 'u_owner', role: 'admin' },
      { id: 'u_sales', role: 'sales' },
      { id: 'u_broken', role: 'sales' },
      { id: 'u_keeper', role: 'warehouse' },
      { id: 'u_buyer', role: 'buyer' },
      { id: 'u_hr', role: 'hr' },
    ],
    { LOCAL_AI_BASE_URL: model.baseUrl, LOCAL_AI_DISCOVERY: 'off' }
  );
}, 60_000);
afterAll(async () => {
  await srv?.stop();
  await model?.close();
});
beforeEach(() => {
  model.seen.length = 0;
});

const post = async (who: string, url: string, body: object) => srv.call(await srv.login(who), 'POST', url, body);
const queued = () => (srv.db.prepare('SELECT COUNT(*) AS c FROM review_queue').get() as { c: number }).c;
const toldTheModel = () => JSON.stringify(model.chats().map((chat) => chat.json));
/** The built-in rules name the party they recognise in the text. */
const askAbout = (who: string, url: string, name: string) =>
  post(who, url, { [url.endsWith('transcribe-command') ? 'transcript' : 'text']: `مانده حساب ${name}`, providerMode: 'local' });

it('finding 2.2: a spoken command only recognises the parties the person works with', async () => {
  const url = '/api/ai/transcribe-command';
  for (const who of ['u_sales', 'u_keeper', 'u_hr']) {
    const res = await askAbout(who, url, OTHER_CUSTOMER);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('pty_other');
  }
  expect((await askAbout('u_sales', url, 'مشتری من')).body.parsed.partyId).toBe('pty_mine');
  expect((await askAbout('u_owner', url, OTHER_CUSTOMER)).body.parsed.partyId).toBe('pty_other');
});

it('finding 2.2: a typed command falls back to nothing, not to every party, when the scope cannot be read', async () => {
  const token = await srv.login('u_broken');
  const shift = (srv.db.prepare("SELECT shift_json AS j FROM user_policies WHERE user_id = 'u_broken'").get() as { j: string }).j;
  const setShift = srv.db.prepare("UPDATE user_policies SET shift_json = ? WHERE user_id = 'u_broken'");
  // One unreadable row is enough to make the whole scoped view of the business fail.
  setShift.run('not json');
  try {
    const res = await srv.call(token, 'POST', '/api/ai/command', { text: `مانده حساب ${OTHER_CUSTOMER}`, providerMode: 'local' });
    expect(JSON.stringify(res.body)).not.toContain('pty_other');
  } finally {
    setShift.run(shift);
  }
});

it('finding 2.2: a scanned invoice is refused for a role that could not see it in the review queue', async () => {
  modelSays = { invoiceType: 'purchase', partyName: 'تأمین‌کننده', partyConfidence: 0.95, lines: [{ description: 'کالا', qty: 1, unitPriceRial: 1000, confidence: 0.9 }] };
  const scan = (who: string) => post(who, '/api/ai/ocr-invoice', { imageDataUrl: PNG, title: 'فاکتور' });

  expect((await scan('u_hr')).status).toBe(403);
  expect(model.chats()).toHaveLength(0);
  expect((await scan('u_sales')).status).toBe(403);
  expect(queued()).toBe(0);

  const bought = await scan('u_buyer');
  expect(bought.status).toBe(200);
  expect(bought.body.reviewItem.partyId).toBe('pty_sup');
  expect(queued()).toBe(1);
});

it('finding 2.2: reading a photo neither tells the model about, nor matches, a party outside the person’s scope', async () => {
  modelSays = { invoiceType: 'sale', partyName: OTHER_CUSTOMER, partyConfidence: 0.95, lines: [{ description: 'کالا', qty: 1, unitPriceRial: 1000, confidence: 0.9 }] };
  const sold = await post('u_sales', '/api/ai/ocr-invoice', { imageDataUrl: PNG, title: 'فاکتور' });
  expect(sold.status).toBe(200);
  expect(sold.body.reviewItem.partyId).toBeUndefined();
  expect(toldTheModel()).toContain('مشتری من');
  expect(toldTheModel()).not.toContain(OTHER_CUSTOMER);

  model.seen.length = 0;
  modelSays = { partyName: OTHER_CUSTOMER, sayadId: '1234567890123456', amountRial: 5000 };
  const cheque = await post('u_sales', '/api/ai/ocr-check', { imageDataUrl: PNG });
  expect(cheque.status).toBe(200);
  expect(cheque.body.extracted.partyId).not.toBe('pty_other');
  expect(toldTheModel()).not.toContain(OTHER_CUSTOMER);

  expect((await post('u_owner', '/api/ai/ocr-check', { imageDataUrl: PNG })).body.extracted.partyId).toBe('pty_other');
});

it('finding 2.2: a cheque photo is read only for roles that work with cheques', async () => {
  modelSays = { partyName: 'مشتری من', sayadId: '1234567890123456', amountRial: 5000 };
  for (const who of ['u_keeper', 'u_buyer', 'u_hr']) {
    expect((await post(who, '/api/ai/ocr-check', { imageDataUrl: PNG })).status).toBe(403);
  }
  expect(model.chats()).toHaveLength(0);
});
