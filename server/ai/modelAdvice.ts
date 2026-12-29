import tiers from '../../scripts/beris-ai/model-tiers.json' with { type: 'json' };
import type { Hardware } from './hardware.ts';

/** The three downloads: one model talks and sees, one hears, one speaks. */
export type ModelPart = 'chat' | 'hear' | 'speak';
export const MODEL_PARTS: ModelPart[] = ['chat', 'hear', 'speak'];

interface Tier {
  id: string;
  sizeGb: number;
  gpu: { minVramGb: number; minRamGb: number } | null;
  cpu: { minRamGb: number; minCores: number } | null;
  noteFa: string;
  noteEn: string;
}

export interface PartAdvice {
  pick: { id: string; sizeGb: number; runsOn: 'gpu' | 'cpu'; installed: boolean } | null;
  blockedBy: 'hardware' | 'disk' | null;
  reasonFa: string;
  reasonEn: string;
}

export type ModelAdvice = Record<ModelPart, PartAdvice> & { downloadGb: number };

export const CONTEXT_TOKENS = tiers.contextTokens;
/** Chat models in the table, strongest first. */
export const CHAT_TIER_IDS = tiers.chat.map((tier) => tier.id);

/** The name of the copy that keeps a long text whole; the runner's own default cuts it short. */
export function berisModelName(id: string): string {
  return `beris-${id}`;
}

function runsOn(tier: Tier, hardware: Hardware): 'gpu' | 'cpu' | null {
  const vram = hardware.gpu?.vramGb ?? 0;
  if (tier.gpu && vram >= tier.gpu.minVramGb && hardware.ramGb >= tier.gpu.minRamGb) return 'gpu';
  if (tier.cpu && hardware.ramGb >= tier.cpu.minRamGb && hardware.cpuCores >= tier.cpu.minCores) return 'cpu';
  return null;
}

/**
 * The best model of each kind this computer can run and has room for. The same rules, on the same
 * table, are in setup-beris-ai.ps1; a test compares the two.
 */
export function recommendModels(hardware: Hardware, installedIds: string[] = []): ModelAdvice {
  let room = hardware.freeDiskGb === null ? Infinity : hardware.freeDiskGb - tiers.diskReserveGb;
  let downloadGb = 0;

  const advise = (part: ModelPart): PartAdvice => {
    let tooBig: Tier | null = null;
    for (const tier of tiers[part] as Tier[]) {
      const place = runsOn(tier, hardware);
      if (!place) continue;
      const installed = installedIds.includes(tier.id) || installedIds.includes(berisModelName(tier.id));
      if (!installed && tier.sizeGb > room) {
        tooBig ??= tier;
        continue;
      }
      if (!installed) {
        room -= tier.sizeGb;
        downloadGb += tier.sizeGb;
      }
      const slow = part === 'chat' && place === 'cpu';
      return {
        pick: { id: tier.id, sizeGb: tier.sizeGb, runsOn: place, installed },
        blockedBy: null,
        reasonFa: [
          tier.noteFa,
          slow ? 'روی پردازنده اجرا می‌شود و کند است؛ فایل‌های بزرگ شاید تمام نشود' : '',
          tooBig ? `فضای دیسک برای مدل قوی‌تر (${tooBig.id}) کافی نیست` : '',
        ].filter(Boolean).join('؛ '),
        reasonEn: [
          tier.noteEn,
          slow ? 'runs on the processor, so it is slow and large files may not finish' : '',
          tooBig ? `not enough disk space for the stronger ${tooBig.id}` : '',
        ].filter(Boolean).join('; '),
      };
    }
    if (tooBig) {
      const needed = Math.ceil(tooBig.sizeGb + tiers.diskReserveGb);
      return {
        pick: null,
        blockedBy: 'disk',
        reasonFa: `فضای دیسک کافی نیست؛ دست‌کم ${needed.toLocaleString('fa-IR')} گیگابایت جای خالی لازم است.`,
        reasonEn: `Not enough disk space; at least ${needed} GB free is needed.`,
      };
    }
    return {
      pick: null,
      blockedBy: 'hardware',
      reasonFa: 'این رایانه برای این مدل ضعیف است (حافظه یا پردازنده کم است).',
      reasonEn: 'This computer is too weak for this model (memory or processor).',
    };
  };

  const chat = advise('chat');
  const hear = advise('hear');
  const speak = advise('speak');
  return { chat, hear, speak, downloadGb: Math.round(downloadGb * 100) / 100 };
}
