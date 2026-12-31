import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let owner = '';
let sales = '';

beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }, { id: 'u_sales', role: 'sales' }]);
  owner = await srv.login('u_owner');
  sales = await srv.login('u_sales');
}, 60_000);
afterAll(async () => {
  await srv?.stop();
});

const ask = (token: string, body: Record<string, unknown>) => srv.call(token, 'POST', '/api/ai/advisor', { providerMode: 'local', ...body });

it('the evidence of an answer reaches the screen, is kept with the stored message and comes back when the request is repeated', async () => {
  const first = await ask(owner, { question: 'خلاصه مالی را بگو', requestId: 'req_evidence_1' });
  expect(first.status).toBe(200);
  expect(first.body.toolsUsed).toEqual(['get_financial_snapshot']);
  const table = first.body.evidence.find((part: { kind: string }) => part.kind === 'table');
  expect(table.title).toBe('خلاصهٔ مالی');
  expect(table.rows.map((row: { label: string }) => row.label)).toContain('سود عملیاتی');

  const again = await ask(owner, { question: 'خلاصه مالی را بگو', requestId: 'req_evidence_1', conversationId: first.body.conversationId });
  expect(again.body.replayed).toBe(true);
  expect(again.body.evidence).toEqual(first.body.evidence);

  const stored = await srv.call(owner, 'GET', '/api/ai/advisor/conversation/latest');
  const answer = stored.body.conversation.messages.filter((message: { role: string }) => message.role === 'assistant').at(-1);
  expect(answer.responseMetadata.evidence).toEqual(first.body.evidence);
}, 60_000);

it('a person who may not see the figures gets the refusal and no evidence, live or stored', async () => {
  const res = await ask(sales, { question: 'خلاصه مالی را بگو', requestId: 'req_evidence_2' });
  expect(res.status).toBe(200);
  expect(res.body.answer.reply).toContain('مجاز نیست');
  expect(res.body.evidence ?? []).toEqual([]);
  const row = srv.db.prepare("SELECT response_metadata_json AS json FROM ai_assistant_messages WHERE request_id = 'req_evidence_2' AND role = 'assistant'").get() as { json: string };
  expect(JSON.parse(row.json).evidence ?? []).toEqual([]);
}, 60_000);
