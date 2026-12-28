import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GeminiAiProvider,
  rankCandidatesByText,
  runAiTaskWithFallback,
  type AiProvider,
} from '../provider.ts';
import { clearAiRuntimeCooldown, getActiveFallbackCooldown } from '../config.ts';

const ctx = { parties: [], products: [] };

function providerWith(create: (...a: unknown[]) => unknown) {
  const p = new GeminiAiProvider('test-key');
  (p as unknown as { client: unknown }).client = { interactions: { create } };
  return p;
}

describe('OCR never invents missing values', () => {
  it('check: missing serial/bank/due date stay empty and are flagged for review', async () => {
    const create = vi.fn(async () => ({
      output_text: JSON.stringify({ partyName: 'علی', sayadId: '1234567890123456', amountRial: 1000 }),
    }));
    const res = await providerWith(create).extractCheckFromImage('AAAA', 'image/png', ctx);
    expect(res.serialNumber).toBe('');
    expect(res.bankName).toBe('');
    expect(res.dueDateIso).toBe('');
    expect(res.needsReview).toBe(true);
    expect(res.missingFields).toEqual(expect.arrayContaining(['serialNumber', 'bankName', 'dueDateIso']));
  });

  it('invoice: missing date stays empty with zero confidence and needsReview', async () => {
    const create = vi.fn(async () => ({
      output_text: JSON.stringify({
        partyName: 'علی',
        partyConfidence: 0.9,
        lines: [{ description: 'کالا', qty: 1, unitPriceRial: 10, confidence: 0.9 }],
      }),
    }));
    const res = await providerWith(create).extractInvoiceFromImage('AAAA', 'image/png', ctx);
    expect(res.issueDateIso).toBe('');
    expect(res.dateConfidence).toBe(0);
    const dateField = res.fields.find((f) => f.key === 'issueDateIso')!;
    expect(dateField.needsReview).toBe(true);
    expect(dateField.value).toBe('');
  });
});

describe('model failover', () => {
  it('does not try a second model after a 429', async () => {
    const create = vi.fn(async () => {
      throw Object.assign(new Error('429 quota'), { status: 429 });
    });
    await expect(providerWith(create).extractCheckFromImage('AAAA', 'image/png', ctx)).rejects.toThrow();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('still tries the second model after a transient 503', async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(new Error('503 unavailable'))
      .mockResolvedValueOnce({ output_text: JSON.stringify({ partyName: 'x', sayadId: '1', amountRial: 5 }) });
    await providerWith(create).extractCheckFromImage('AAAA', 'image/png', ctx);
    expect(create).toHaveBeenCalledTimes(2);
  });
});

describe('runAiTaskWithFallback', () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'unit-test-key';
    clearAiRuntimeCooldown();
  });
  afterEach(() => {
    delete process.env.GEMINI_API_KEY;
    clearAiRuntimeCooldown();
  });

  it('records the fallback and surfaces a clear error when both online and local fail', async () => {
    const task = vi.fn(async (_p: AiProvider) => {
      throw new Error('boom');
    });
    await expect(runAiTaskWithFallback(undefined, task)).rejects.toThrow(/boom/);
    expect(task).toHaveBeenCalledTimes(2);
    expect(getActiveFallbackCooldown()).not.toBeNull();
  });
});

describe('candidate ranking before cap', () => {
  it('keeps names that appear in the text even when beyond the cap', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ name: `کالای شماره ${i}` }));
    items.push({ name: 'شیر پاستوریزه' });
    const ranked = rankCandidatesByText(items, (x) => x.name, 'دو کارتن شیر پاستوریزه بفروش', 40);
    expect(ranked).toHaveLength(40);
    expect(ranked[0].name).toBe('شیر پاستوریزه');
  });
});
