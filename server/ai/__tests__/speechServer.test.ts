import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { discoverLocalAi, type LocalAiAddress, resolveLocalAi } from '../localModels.ts';
import { cancelModelDownload, modelDownloadState, startModelDownload } from '../modelDownload.ts';
import { OpenAiCompatibleTransport } from '../openAiCompatible.ts';
import { startFakeModelServer, type FakeModelServer } from './fakeModelServer.ts';

const hasPython = spawnSync('python', ['--version']).status === 0;
const file = (size: number, fill: string) => Buffer.alloc(size, fill);
const HEAR = file(3_000_000, 'h');
const SPEAK = file(1_000, 's');
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** The real script with stand-ins for the two speech libraries: checks the HTTP side, not the voices. */
describe.runIf(hasPython)('the Beris speech server', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-speech-'));
  let source: FakeModelServer;
  let child: ChildProcess;
  let address: LocalAiAddress;
  let root = '';
  let broken = false;

  beforeAll(async () => {
    source = await startFakeModelServer((request) => {
      const whole = request.path.endsWith('/model.bin') ? HEAR : SPEAK;
      const from = Number(/bytes=(\d+)-/.exec(String(request.headers.range ?? ''))?.[1] ?? 0);
      const bytes = broken ? file(whole.length, 'x') : whole;
      return { status: from ? 206 : 200, bytes: bytes.subarray(from), type: 'application/octet-stream' };
    });
    fs.mkdirSync(path.join(dir, 'stubs'));
    fs.writeFileSync(
      path.join(dir, 'stubs', 'faster_whisper.py'),
      `class S:
    def __init__(self, text): self.text = text
class WhisperModel:
    def __init__(self, folder, **kwargs): pass
    def transcribe(self, audio, language=None, **kwargs):
        return iter([S(' سلام'), S(' ' + language + str(len(audio.read())))]), None
`
    );
    fs.writeFileSync(
      path.join(dir, 'stubs', 'piper_tts.py'),
      `class PiperVoice:
    @staticmethod
    def load(path): return PiperVoice()
    def synthesize_wav(self, text, wav):
        wav.setnchannels(1); wav.setsampwidth(2); wav.setframerate(22050); wav.writeframes(b'\\0\\0' * len(text))
`
    );
    const tier = (id: string, engine: string, name: string, bytes: Buffer) => ({ id, engine, repo: 'x/y', revision: 'r1', files: [{ path: name, size: bytes.length, sha256: sha(bytes) }] });
    fs.writeFileSync(path.join(dir, 'tiers.json'), JSON.stringify({ hear: [tier('hear-fa', 'faster-whisper', 'model.bin', HEAR)], speak: [tier('speak-fa', 'piper', 'fa/voice.onnx', SPEAK)] }));
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    child = spawn(
      'python',
      ['scripts/beris-ai/beris_speech_server.py', '--port', String(port), '--tiers', path.join(dir, 'tiers.json'), '--models', path.join(dir, 'models'), '--source', source.root],
      { env: { ...process.env, PYTHONPATH: path.join(dir, 'stubs'), PYTHONDONTWRITEBYTECODE: '1' }, stdio: 'ignore' }
    );
    root = `http://127.0.0.1:${port}`;
    address = { id: 'speech', label: 'Beris Speech', baseUrl: `${root}/v1`, apiKey: 'local' };
    await vi.waitFor(async () => expect((await fetch(`${root}/api/version`)).ok).toBe(true), { timeout: 20_000, interval: 200 });
  }, 30_000);

  afterAll(async () => {
    cancelModelDownload();
    const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.kill();
    await gone;
    await source.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const download = async (id: string, role: 'hear' | 'speak') => {
    expect(startModelDownload([{ role, id, sizeGb: 0.01, address }])).toBe(true);
    await vi.waitFor(() => expect(modelDownloadState().status).not.toBe('running'), { timeout: 15_000 });
    return modelDownloadState();
  };

  it('is recognised before it holds a model, and refuses names outside the table', async () => {
    const found = await discoverLocalAi({ addresses: [address] });
    expect(found).toMatchObject({ models: [], reachable: [{ id: 'speech', isOllama: false, isBerisSpeech: true }] });
    expect((await download('../../evil', 'hear')).status).toBe('failed');
    expect(source.seen).toHaveLength(0);
  });

  it('rejects a file that is not the expected one', async () => {
    broken = true;
    expect((await download('speak-fa', 'speak')).status).toBe('failed');
    broken = false;
    expect((await discoverLocalAi({ addresses: [address] })).models).toEqual([]);
  });

  it('downloads, continues a half-finished file, and then hears and speaks', async () => {
    fs.mkdirSync(path.join(dir, 'models', 'hear-fa'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'models', 'hear-fa', 'model.bin.part'), HEAR.subarray(0, 1_000_000));
    expect(await download('hear-fa', 'hear')).toMatchObject({ status: 'done', items: [{ completedBytes: 3_000_000 }] });
    expect(source.seen.at(-1)!.headers.range).toBe('bytes=1000000-');
    expect(source.seen.at(-1)!.path).toBe('/x/y/resolve/r1/model.bin');
    expect((await download('speak-fa', 'speak')).status).toBe('done');

    const found = await discoverLocalAi({ addresses: [address] });
    const { hear, speak } = resolveLocalAi(found, {});
    expect([hear?.model, speak?.model]).toEqual(['hear-fa', 'speak-fa']);
    const transport = new OpenAiCompatibleTransport({ label: 'x', chat: null, vision: null, hear, speak });
    expect(await transport.transcribe!(Buffer.from('12345').toString('base64'), 'audio/webm', 'fa')).toBe('سلام fa5');
    const wav = Buffer.from((await transport.speak!('سلام', 'fa'))!, 'base64');
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
  });

  it('answers this computer\'s programs only, not a web page', async () => {
    expect((await fetch(`${root}/v1/models`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    const status = await new Promise<number>((resolve, reject) => {
      http.get(`${root}/v1/models`, { headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject);
    });
    expect(status).toBe(403);
  });
});
