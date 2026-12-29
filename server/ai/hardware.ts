import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** What decides which model a computer can run. Anything that could not be read is null. */
export interface Hardware {
  ramGb: number;
  /** Logical processors. */
  cpuCores: number;
  /** Free space on the drive the models are kept on. */
  freeDiskGb: number | null;
  /** The card with the most memory; `vramGb` is null for one the model runner cannot use or that hid its memory. */
  gpu: { name: string; vramGb: number | null } | null;
}

type Run = (file: string, args: string[]) => Promise<string>;

const GIB = 1024 ** 3;
const oneDecimal = (value: number) => Math.round(value * 10) / 10;

/** Windows looks in the current folder first for a bare name, so its own programs are named in full. */
export function windowsProgram(...parts: string[]): string {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...parts);
}
export const POWERSHELL = () => windowsProgram('WindowsPowerShell', 'v1.0', 'powershell.exe');

// The registry value holds the real size; Win32_VideoController stops counting at 4 GB.
const WINDOWS_GPU_SCRIPT = `
$cards = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue |
  Where-Object { $_.DriverDesc } | ForEach-Object { @{ name = [string]$_.DriverDesc; bytes = [long]$_.'HardwareInformation.qwMemorySize' } }
if (-not $cards) { $cards = Get-CimInstance Win32_VideoController | ForEach-Object { @{ name = [string]$_.Name; bytes = 0 } } }
ConvertTo-Json -Compress @($cards)
`;

export function parseNvidiaSmi(output: string): { name: string; vramGb: number } | null {
  const cards = output
    .split(/\r?\n/)
    .map((line) => /^(.+),\s*(\d+)\s*$/.exec(line.trim()))
    .filter((match) => match !== null)
    .map((match) => ({ name: match[1].trim(), vramGb: oneDecimal(Number(match[2]) / 1024) }));
  return cards.sort((a, b) => b.vramGb - a.vramGb)[0] ?? null;
}

export function parseWindowsGpus(output: string): { name: string; vramGb: number | null } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return null;
  }
  const cards = (Array.isArray(parsed) ? parsed : [parsed])
    .filter((card): card is { name: string; bytes?: number } => Boolean(card) && typeof card.name === 'string')
    // Windows' stand-in drivers are not a card.
    .filter((card) => !/^microsoft /i.test(card.name))
    .map((card) => ({
      name: card.name,
      // Built-in graphics report shared memory, which does not make a model any faster.
      vramGb: /nvidia|geforce|radeon rx|radeon pro/i.test(card.name) && Number(card.bytes) > 0 ? oneDecimal(Number(card.bytes) / GIB) : null,
    }));
  return cards.sort((a, b) => (b.vramGb ?? -1) - (a.vramGb ?? -1))[0] ?? null;
}

const run: Run = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 15_000, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });

/** Where Ollama keeps its models unless it was told otherwise. */
export function modelFolder(): string {
  return process.env.OLLAMA_MODELS?.trim() || path.join(os.homedir(), '.ollama', 'models');
}

/** Free bytes on the drive of a folder that may not exist yet. */
async function freeBytesAt(folder: string): Promise<number> {
  for (let at = folder; ; at = path.dirname(at)) {
    try {
      const stats = await fs.statfs(at);
      return stats.bavail * stats.bsize;
    } catch (err) {
      if (path.dirname(at) === at) throw err;
    }
  }
}

async function readGpu(runner: Run): Promise<Hardware['gpu']> {
  const windows = process.platform === 'win32';
  try {
    const nvidia = parseNvidiaSmi(
      await runner(windows ? windowsProgram('nvidia-smi.exe') : 'nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'])
    );
    if (nvidia) return nvidia;
  } catch {
    // No NVIDIA driver here.
  }
  if (!windows) return null;
  try {
    return parseWindowsGpus(
      await runner(POWERSHELL(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_GPU_SCRIPT, 'utf16le').toString('base64')])
    );
  } catch {
    return null;
  }
}

let knownGpu: Promise<Hardware['gpu']> | null = null;

export async function probeHardware(options: { run?: Run; freeBytes?: (folder: string) => Promise<number> } = {}): Promise<Hardware> {
  const gpu = options.run ? readGpu(options.run) : (knownGpu ??= readGpu(run));
  return {
    ramGb: oneDecimal(os.totalmem() / GIB),
    cpuCores: os.cpus().length || 1,
    freeDiskGb: await (options.freeBytes ?? freeBytesAt)(modelFolder()).then((bytes) => oneDecimal(bytes / GIB), () => null),
    gpu: await gpu,
  };
}
