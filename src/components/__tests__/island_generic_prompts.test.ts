import { describe, expect, it } from 'vitest';
import { getContextualPrompts } from '../island/islandModel.ts';

describe('fixed island suggestions', () => {
  it('carry no made-up people, companies, goods or amounts', () => {
    const places = [undefined, 'sales', 'inventory', 'accountant', 'purchases'];
    const all = places.flatMap((sub) => getContextualPrompts(sub && 'business_space', sub));
    for (const p of all) {
      expect(`${p.promptFa} ${p.promptEn}`).not.toMatch(/رضایی|پارس|دستکش|سرم|Rezaei|Pars|gloves|saline|[0-9۰-۹]/);
    }
  });
});
