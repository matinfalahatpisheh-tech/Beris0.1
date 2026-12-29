import { afterEach, describe, expect, it, vi } from 'vitest';
import { pdfToPageImages } from '../pdfPages.ts';
import type { LocalAiEndpoint, ResolvedLocalAi } from '../localModels.ts';
import { describeAiFailure, localAiFrom, NO_MODEL_FA, runAiTask, readWithAi } from '../sources.ts';
import { chatAnswer, type FakeModelServer, startFakeModelServer } from './fakeModelServer.ts';

const servers: FakeModelServer[] = [];
async function fake(...args: Parameters<typeof startFakeModelServer>) {
  const server = await startFakeModelServer(...args);
  servers.push(server);
  return server;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const endpoint = (server: FakeModelServer, model: string, extra: Partial<LocalAiEndpoint> = {}): LocalAiEndpoint => ({
  baseUrl: server.baseUrl, apiKey: 'local', model, isOllama: false, declared: true, tools: true, ...extra,
});
const resolved = (parts: Partial<ResolvedLocalAi>): ResolvedLocalAi => ({ chat: null, vision: null, hear: null, speak: null, missingChoices: [], ...parts });
const PNG = 'iVBORw0KGgo=';

/** A one-line PDF per page, enough for a real renderer. */
function smallPdf(pages: number): string {
  const objects: string[] = ['<< /Type /Catalog /Pages 2 0 R >>'];
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (let i = 0; i < pages; i++) {
    const text = `BT /F1 24 Tf 20 100 Td (Page ${i + 1}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1').toString('base64');
}

describe('asking the local model', () => {
  it('sends a typed command to the chat model with the answer schema, without the thinking stage on Ollama', async () => {
    const server = await fake(() => chatAnswer('{"action":"clarify","clarifyingQuestion":"کدام مشتری؟","confidence":0.6}'));
    const ai = localAiFrom(resolved({ chat: endpoint(server, 'chat-m', { isOllama: true }) }))!;
    const { result, aiStatus } = await runAiTask(undefined, (p) => p.parseCommand('یه فروش بزن', { parties: [], products: [] }), ai);
    expect(result.clarifyingQuestion).toBe('کدام مشتری؟');
    expect(aiStatus).toMatchObject({ mode: 'online', source: 'server_local', fallbackUsed: false });
    expect(aiStatus.model).toContain('chat-m');
    const sent = server.chats()[0].json!;
    expect(sent).toMatchObject({ model: 'chat-m', reasoning_effort: 'none', temperature: 0, response_format: { type: 'json_schema' } });
    // Length limits blow up the grammar local servers build from a schema; the answer is cut here instead.
    expect(JSON.stringify(sent.response_format)).not.toContain('maxLength');
  });

  it('asks again without the schema when the server does not support one', async () => {
    const server = await fake((request) =>
      request.json?.response_format ? { status: 400, json: { error: { message: 'response_format unsupported' } } } : chatAnswer('```json\n{"action":"clarify","confidence":0.5}\n```')
    );
    const ai = localAiFrom(resolved({ chat: endpoint(server, 'm') }))!;
    const { result } = await runAiTask(undefined, (p) => p.parseCommand('سلام', { parties: [], products: [] }), ai);
    expect(result.action).toBe('clarify');
    expect(server.chats()).toHaveLength(2);
    expect(server.chats()[0].json).not.toHaveProperty('reasoning_effort');
  });

  it('ends on the built-in rules when the model fails, and says why', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const server = await fake(() => ({ status: 500, json: { error: 'out of memory' } }));
    const ai = localAiFrom(resolved({ chat: endpoint(server, 'm') }))!;
    const { aiStatus } = await runAiTask(undefined, (p) => p.parseCommand('سلام', { parties: [], products: [] }), ai);
    expect(aiStatus).toMatchObject({ mode: 'local', fallbackUsed: true });
    expect(aiStatus.reason).toContain('هوش مصنوعی بریس');
  });

  it('does not accept an answer that was cut off, because rows would be missing without a sign', async () => {
    const server = await fake(() => ({ json: { choices: [{ finish_reason: 'length', message: { content: '{"partyName":"علی","lines":[' } }] } }));
    const ai = localAiFrom(resolved({ vision: endpoint(server, 'm') }))!;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      readWithAi(undefined, (p) => p.extractInvoiceFromImage('iVBORw0KGgo=', 'image/png', { parties: [], products: [] }), ai)
    ).rejects.toThrow(/نیمه‌تمام/);
  });

  it('does not ask the model when the person chose the built-in rules', async () => {
    const server = await fake(() => chatAnswer('{}'));
    const ai = localAiFrom(resolved({ chat: endpoint(server, 'm') }))!;
    const { aiStatus } = await runAiTask('local', (p) => p.parseCommand('سلام', { parties: [], products: [] }), ai);
    expect(aiStatus.mode).toBe('local');
    expect(server.seen).toHaveLength(0);
  });
});

describe('pictures and PDF files', () => {
  const check = '{"partyName":"رضایی","sayadId":"1234567890123456","amountRial":5000}';

  it('gives a photo to the vision model', async () => {
    const server = await fake(() => chatAnswer(check));
    const ai = localAiFrom(resolved({ chat: endpoint(server, 'chat-m'), vision: endpoint(server, 'eye-m') }))!;
    const { result } = await readWithAi(undefined, (p) => p.extractCheckFromImage(PNG, 'image/png', { parties: [], products: [] }), ai);
    expect(result.amountRial).toBe(5000);
    expect(server.chats()[0].json!.model).toBe('eye-m');
    expect(JSON.stringify(server.chats()[0].json)).toContain(`data:image/png;base64,${PNG}`);
  });

  it('says what is missing instead of guessing', async () => {
    const server = await fake(() => chatAnswer(check));
    const read = (ai: ReturnType<typeof localAiFrom>) => readWithAi(undefined, (p) => p.extractCheckFromImage(PNG, 'image/png', { parties: [], products: [] }), ai);
    await expect(read(null)).rejects.toThrow(NO_MODEL_FA);
    await expect(read(localAiFrom(resolved({ chat: endpoint(server, 'chat-m') })))).rejects.toThrow(/عکس/);
    expect(server.seen).toHaveLength(0);
  });

  const historical = JSON.stringify({
    documentKind: 'party_list', title: 't', summary: 's', overallConfidence: 0.9, hasMoreRecords: false, warnings: [],
    records: [{ rowIndex: 1, recordType: 'party', name: 'علی', confidence: 0.9 }],
  });

  it('turns a PDF into page pictures and never calls a cut document complete', async () => {
    const server = await fake(() => chatAnswer(historical));
    const vision = resolved({ vision: endpoint(server, 'eye-m') });
    const read = (total: number) =>
      readWithAi(
        undefined,
        (p) => p.analyzeHistoricalDocument('JVBERg==', 'application/pdf', 'old.pdf'),
        localAiFrom(vision, { renderPdf: async () => ({ pages: [PNG, PNG], totalPages: total }) })
      );
    const whole = await read(2);
    expect(whole.result.mayBeTruncated).toBe(false);
    expect(JSON.stringify(server.chats()[0].json).match(/data:image\/png/g)).toHaveLength(2);
    const cut = await read(40);
    expect(cut.result.mayBeTruncated).toBe(true);
    expect(cut.result.warnings.join(' ')).toContain('۲ صفحه');
  });

  it('refuses an invoice PDF with more pages than it can read', async () => {
    const server = await fake(() => chatAnswer('{}'));
    const ai = localAiFrom(resolved({ vision: endpoint(server, 'eye-m') }), { renderPdf: async () => ({ pages: [PNG], totalPages: 9 }) })!;
    await expect(readWithAi(undefined, (p) => p.extractInvoiceFromImage('JVBERg==', 'application/pdf', { parties: [], products: [] }), ai)).rejects.toThrow(/صفحه/);
    expect(server.seen).toHaveLength(0);
  });

  it.runIf(process.platform === 'win32')('renders real pages with what Windows already has', async () => {
    const { pages, totalPages } = await pdfToPageImages(smallPdf(3), 2);
    expect(totalPages).toBe(3);
    expect(pages).toHaveLength(2);
    for (const page of pages) expect(Buffer.from(page, 'base64').subarray(1, 4).toString()).toBe('PNG');
    await expect(pdfToPageImages(Buffer.from('not a pdf').toString('base64'), 2)).rejects.toThrow(/PDF/);
  }, 60_000);
});

describe('voice', () => {
  it('hears and speaks through the speech server', async () => {
    const server = await fake((request) =>
      request.path === '/v1/audio/transcriptions' ? { json: { text: ' فروش به علی ' } } : request.path === '/v1/audio/speech' ? { bytes: Buffer.from('RIFFdata'), type: 'audio/wav' } : undefined
    );
    const ai = localAiFrom(resolved({ hear: endpoint(server, 'ear'), speak: endpoint(server, 'mouth') }))!;
    expect(await ai.transport.transcribe!(Buffer.from('abc').toString('base64'), 'audio/wav', 'fa')).toBe('فروش به علی');
    const form = server.seen[0].body.toString('latin1');
    expect(form).toContain('ear');
    expect(form).toContain('name="language"');
    expect(Buffer.from((await ai.transport.speak!('سلام', 'fa'))!, 'base64').toString()).toBe('RIFFdata');
    expect(server.seen[1].json).toMatchObject({ model: 'mouth', input: 'سلام', response_format: 'wav' });
  });

  it('has no voice when no speech model is there', async () => {
    const server = await fake(() => undefined);
    const ai = localAiFrom(resolved({ chat: endpoint(server, 'm') }))!;
    expect(ai.transport.transcribe).toBeUndefined();
    expect(ai.transport.speak).toBeUndefined();
  });
});

describe('what a person is told', () => {
  it('names the problem, never the service\'s own words', () => {
    expect(describeAiFailure(Object.assign(new Error('x secret'), { status: 404 }))).toContain('مدل');
    expect(describeAiFailure(new Error('TIMEOUT_x'))).toContain('به‌موقع');
    expect(describeAiFailure(new Error('boom secret'))).not.toContain('secret');
  });
});
