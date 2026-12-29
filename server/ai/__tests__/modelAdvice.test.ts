import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseNvidiaSmi, parseWindowsGpus, probeHardware, type Hardware } from '../hardware.ts';
import { recommendModels } from '../modelAdvice.ts';

const pc = (parts: Partial<Hardware> = {}): Hardware => ({ ramGb: 32, cpuCores: 8, freeDiskGb: 500, gpu: null, ...parts });
const gpu = (vramGb: number | null, name = 'NVIDIA GeForce RTX') => ({ name, vramGb });

const SHAPES: Array<[string, Hardware, string | null, string | null, string | null]> = [
  ['24 GB graphics card', pc({ ramGb: 63.8, cpuCores: 16, gpu: gpu(24) }), 'qwen3.8:27b', 'beris-hear-fa', 'beris-speak-fa'],
  ['12 GB graphics card', pc({ gpu: gpu(12) }), 'qwen3.5:9b', 'beris-hear-fa', 'beris-speak-fa'],
  ['8 GB graphics card', pc({ ramGb: 15.9, gpu: gpu(8) }), 'qwen3.5:4b', 'beris-hear-fa', 'beris-speak-fa'],
  ['strong processor, no graphics card', pc({ ramGb: 31.9, cpuCores: 12 }), 'qwen3.5:9b', 'beris-hear-fa', 'beris-speak-fa'],
  ['16 GB memory, graphics card that could not be read', pc({ ramGb: 15.9, gpu: gpu(null, 'Unknown') }), 'qwen3.5:4b', 'beris-hear-fa', 'beris-speak-fa'],
  ['8 GB memory and no graphics card', pc({ ramGb: 7.9, cpuCores: 4 }), null, null, 'beris-speak-fa'],
  ['a strong computer with a nearly full disk', pc({ ramGb: 64, gpu: gpu(24), freeDiskGb: 18 }), 'qwen3.5:9b', 'beris-hear-fa', 'beris-speak-fa'],
  ['no room at all', pc({ ramGb: 64, gpu: gpu(24), freeDiskGb: 8 }), null, null, null],
];

describe('which models suit this computer', () => {
  it.each(SHAPES)('%s', (_name, hardware, chat, hear, speak) => {
    const advice = recommendModels(hardware);
    expect([advice.chat.pick?.id ?? null, advice.hear.pick?.id ?? null, advice.speak.pick?.id ?? null]).toEqual([chat, hear, speak]);
    for (const part of [advice.chat, advice.hear, advice.speak]) expect(part.reasonFa.length).toBeGreaterThan(5);
  });

  it('says whether it is the memory or the disk that is short', () => {
    expect(recommendModels(pc({ ramGb: 7.9, cpuCores: 4 })).chat).toMatchObject({ pick: null, blockedBy: 'hardware' });
    const full = recommendModels(pc({ ramGb: 64, gpu: gpu(24), freeDiskGb: 8 }));
    expect(full.chat).toMatchObject({ pick: null, blockedBy: 'disk' });
    expect(full.chat.reasonFa).toContain('فضای');
    expect(recommendModels(pc({ ramGb: 64, gpu: gpu(24), freeDiskGb: 18 })).chat.reasonFa).toContain('فضای');
  });

  it('counts only what is not there yet, and needs no room for what is', () => {
    const strong = pc({ ramGb: 64, gpu: gpu(24) });
    expect(recommendModels(strong).downloadGb).toBeCloseTo(17.8 + 0.82 + 0.07, 2);
    const mostlyDone = recommendModels({ ...strong, freeDiskGb: 11 }, ['beris-qwen3.8:27b', 'beris-hear-fa']);
    expect(mostlyDone.chat.pick).toMatchObject({ id: 'qwen3.8:27b', installed: true });
    expect(mostlyDone.downloadGb).toBeCloseTo(0.07, 2);
  });

  it('still advises when the free space could not be read', () => {
    expect(recommendModels(pc({ gpu: gpu(12), freeDiskGb: null })).chat.pick?.id).toBe('qwen3.5:9b');
  });

  it.runIf(process.platform === 'win32')('the setup script gives the same answer from the same table', () => {
    const script = path.resolve('scripts/beris-ai/setup-beris-ai.ps1');
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-AdviseFor', Buffer.from(JSON.stringify(SHAPES.map(([, hardware]) => hardware))).toString('base64')],
      { encoding: 'utf8', timeout: 60_000 }
    );
    expect(JSON.parse(out)).toEqual(SHAPES.map(([, , chat, hear, speak]) => ({ chat, hear, speak })));
  }, 70_000);
});

describe('reading the hardware', () => {
  it('takes the largest NVIDIA card', () => {
    expect(parseNvidiaSmi('NVIDIA GeForce GTX 1650, 4096\r\nNVIDIA GeForce RTX 4090, 24564\r\n')).toEqual({ name: 'NVIDIA GeForce RTX 4090', vramGb: 24 });
    expect(parseNvidiaSmi('garbage')).toBeNull();
  });

  it('reads the Windows list, without trusting the memory size of a card the runner cannot use', () => {
    const list = JSON.stringify([{ name: 'Microsoft Basic Display Adapter', bytes: 0 }, { name: 'Intel(R) UHD Graphics 770', bytes: 2147483648 }, { name: 'AMD Radeon RX 7900 XTX', bytes: 25753026560 }]);
    expect(parseWindowsGpus(list)).toEqual({ name: 'AMD Radeon RX 7900 XTX', vramGb: 24 });
    expect(parseWindowsGpus(JSON.stringify({ name: 'Intel(R) HD Graphics 4600', bytes: 1073741824 }))).toEqual({ name: 'Intel(R) HD Graphics 4600', vramGb: null });
    expect(parseWindowsGpus('')).toBeNull();
  });

  it('never fails: what cannot be read stays unknown', async () => {
    const hardware = await probeHardware({
      run: async () => {
        throw new Error('no such program');
      },
      freeBytes: async () => {
        throw new Error('no such drive');
      },
    });
    expect(hardware.ramGb).toBeGreaterThan(0);
    expect(hardware.cpuCores).toBeGreaterThan(0);
    expect(hardware).toMatchObject({ gpu: null, freeDiskGb: null });
  });
});
