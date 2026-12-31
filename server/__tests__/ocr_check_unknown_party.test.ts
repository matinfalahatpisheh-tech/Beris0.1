import { afterAll, beforeAll, expect, it } from 'vitest';
import { chatAnswer, type FakeModelServer, ollamaAnswers, startFakeModelServer } from '../ai/__tests__/fakeModelServer.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let model: FakeModelServer;
let owner = '';
/** What the model says it read on the cheque in front of it. */
let onTheCheque: Record<string, unknown> = {};

beforeAll(async () => {
  const known = ollamaAnswers({ 'sees:9b': { capabilities: ['completion', 'tools', 'vision'] } });
  model = await startFakeModelServer((request) =>
    request.path === '/v1/chat/completions' ? chatAnswer(JSON.stringify(onTheCheque)) : known(request)
  );
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }], { LOCAL_AI_BASE_URL: model.baseUrl, LOCAL_AI_DISCOVERY: 'off' });
  owner = await srv.login('u_owner');
}, 60_000);
afterAll(async () => {
  await srv?.stop();
  await model?.close();
});

const readCheque = async (partyName: string) => {
  onTheCheque = {
    partyName, partyConfidence: 0.9, sayadId: '4059123456789012', sayadConfidence: 0.95,
    serialNumber: '876543', bankName: 'ملت', amountRial: 50_000_000, amountConfidence: 0.95,
    dueDateIso: '2027-01-20', dateConfidence: 0.95,
  };
  const res = await srv.call(owner, 'POST', '/api/ai/ocr-check', { imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=' });
  expect(res.status).toBe(200);
  return res.body.extracted as { partyId: string; partyName: string };
};

it('a cheque photo whose name matches nobody comes back with no party, not with the first customer', async () => {
  const extracted = await readCheque('حسین ناشناس');
  expect(extracted.partyId).toBe('');
  expect(extracted.partyName).toBe('حسین ناشناس');
});

it('a name that fits two parties is not settled by picking one', async () => {
  expect((await readCheque('مشتری')).partyId).toBe('');
});

it('a name that fits exactly one party is offered as that party', async () => {
  expect((await readCheque('مشتری دیگری')).partyId).toBe('pty_other');
});
