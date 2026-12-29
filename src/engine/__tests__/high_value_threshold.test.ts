import { describe, expect, it } from 'vitest';
import { HIGH_VALUE_DOCUMENT_RIAL, isHighValueDocument } from '../riskThresholds.ts';
import { DEFAULT_SOD_POLICIES } from '../segregationOfDuties.ts';

describe('one threshold for a high-value document', () => {
  it('is 5 million toman, the same amount the invoice separation-of-duties rule uses', () => {
    expect(HIGH_VALUE_DOCUMENT_RIAL).toBe(50_000_000);
    expect(DEFAULT_SOD_POLICIES['sales.invoice.confirm'].thresholdRial).toBe(HIGH_VALUE_DOCUMENT_RIAL);
  });

  it('counts the threshold itself as high value and anything under it as ordinary', () => {
    expect(isHighValueDocument(50_000_000)).toBe(true);
    expect(isHighValueDocument(49_999_999)).toBe(false);
    expect(isHighValueDocument(20_000_000)).toBe(false);
  });
});
