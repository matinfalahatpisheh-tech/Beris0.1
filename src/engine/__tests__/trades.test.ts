import { describe, expect, it } from 'vitest';
import {
  CAPABILITIES,
  CORE_CAPABILITIES,
  capabilitiesForTrade,
  normalizeTradeSettings,
  TRADE_GROUPS,
  TRADES,
  resolveCapabilities,
  searchTrades,
  setCapability,
  settingsPatchFor,
  tradeById,
} from '../trades.ts';

describe('trade list', () => {
  it('gives every trade a unique id, a known group and at least one way to earn', () => {
    const ids = new Set<string>();
    const groups = new Set(TRADE_GROUPS.map((group) => group.id));
    const known = new Set(CAPABILITIES.map((capability) => capability.id));
    for (const trade of TRADES) {
      expect(ids.has(trade.id), trade.id).toBe(false);
      ids.add(trade.id);
      expect(groups.has(trade.group), trade.id).toBe(true);
      expect(trade.capabilities.some((capability) => CORE_CAPABILITIES.includes(capability)), trade.id).toBe(true);
      for (const capability of trade.capabilities) expect(known.has(capability), `${trade.id}/${capability}`).toBe(true);
    }
  });

  it('never presets a capability without the ones it needs', () => {
    for (const trade of TRADES) {
      for (const id of trade.capabilities) {
        const needs = CAPABILITIES.find((capability) => capability.id === id)?.requires ?? [];
        for (const need of needs) expect(trade.capabilities, `${trade.id}: ${id} needs ${need}`).toContain(need);
      }
    }
  });

  it('covers shops, services, makers and contractors', () => {
    expect(tradeById('supermarket')?.capabilities).toEqual(expect.arrayContaining(['goods']));
    expect(tradeById('consulting')?.capabilities).toEqual(['services']);
    expect(tradeById('restaurant')?.capabilities).toEqual(expect.arrayContaining(['goods', 'production']));
    expect(tradeById('construction')?.capabilities).toEqual(expect.arrayContaining(['projects']));
    expect(tradeById('mobile_shop')?.capabilities).toEqual(expect.arrayContaining(['goods', 'serials']));
    expect(tradeById('nope')).toBeNull();
  });
});

describe('resolveCapabilities', () => {
  it('reads a business from before trades existed as goods plus its modules', () => {
    expect(resolveCapabilities({})).toEqual(['goods']);
    expect(resolveCapabilities({ enabledModules: ['hr_payroll'] })).toEqual(['goods', 'hr_payroll']);
  });

  it('leaves goods out for a business that chose to work without stock', () => {
    expect(resolveCapabilities({ trade: { id: 'consulting', withoutGoods: true }, enabledModules: ['services'] })).toEqual([
      'services',
    ]);
  });

  it('ignores values it does not know', () => {
    expect(resolveCapabilities({ enabledModules: ['hr_payroll', 'mystery'] as never })).toEqual(['goods', 'hr_payroll']);
  });
});

describe('settingsPatchFor', () => {
  it('turns a set of capabilities into the stored settings', () => {
    expect(settingsPatchFor('consulting', ['services'])).toEqual({
      trade: { id: 'consulting', withoutGoods: true },
      enabledModules: ['services'],
    });
    expect(settingsPatchFor('restaurant', ['goods', 'production', 'hr_payroll'])).toEqual({
      trade: { id: 'restaurant', withoutGoods: false },
      enabledModules: ['production', 'hr_payroll'],
    });
  });

  it('round-trips through resolveCapabilities', () => {
    for (const trade of TRADES) {
      const patch = settingsPatchFor(trade.id, trade.capabilities);
      expect(new Set(resolveCapabilities(patch)), trade.id).toEqual(new Set(trade.capabilities));
    }
  });
});

describe('setCapability', () => {
  it('switches on what a capability needs', () => {
    const result = setCapability(['services'], 'production', true);
    expect(new Set(result.capabilities)).toEqual(new Set(['services', 'production', 'goods']));
    expect(result.alsoChanged).toEqual(['goods']);
  });

  it('switches off what depended on a capability', () => {
    const result = setCapability(['goods', 'services', 'production', 'serials'], 'goods', false);
    expect(result.capabilities).toEqual(['services']);
    expect(new Set(result.alsoChanged)).toEqual(new Set(['production', 'serials']));
  });

  it('refuses to leave a business with nothing to sell', () => {
    const result = setCapability(['goods', 'hr_payroll'], 'goods', false);
    expect(result.refused).toBe('last_core');
    expect(result.capabilities).toEqual(['goods', 'hr_payroll']);
  });

  it('changes nothing when the capability is already as asked', () => {
    const result = setCapability(['goods'], 'goods', true);
    expect(result.capabilities).toEqual(['goods']);
    expect(result.alsoChanged).toEqual([]);
  });
});

describe('searchTrades', () => {
  it('finds a trade by part of its name or by a word people use for it', () => {
    expect(searchTrades('رستوران').map((trade) => trade.id)).toContain('restaurant');
    expect(searchTrades('ساندویچ').map((trade) => trade.id)).toContain('restaurant');
    expect(searchTrades('restaurant').map((trade) => trade.id)).toContain('restaurant');
  });

  it('reads Arabic letter forms and missing half-spaces the same way', () => {
    expect(searchTrades('لوازم يدكي').map((trade) => trade.id)).toContain('auto_parts');
    expect(searchTrades('لوازم‌یدکی').map((trade) => trade.id)).toContain('auto_parts');
  });

  it('returns everything for an empty search and nothing for nonsense', () => {
    expect(searchTrades('  ')).toHaveLength(TRADES.length);
    expect(searchTrades('qqqzzz')).toEqual([]);
  });
});

describe('capabilitiesForTrade', () => {
  it('takes the trade preset and keeps payroll and assets the business already uses', () => {
    expect(capabilitiesForTrade(['goods', 'hr_payroll', 'serials'], 'consulting')).toEqual(['services', 'hr_payroll']);
    expect(capabilitiesForTrade(['goods'], 'restaurant')).toEqual(['goods', 'production']);
  });

  it('leaves things as they are for a trade it does not know', () => {
    expect(capabilitiesForTrade(['goods', 'services'], 'nope')).toEqual(['goods', 'services']);
  });
});

describe('normalizeTradeSettings', () => {
  const before = { enabledModules: ['hr_payroll'] };

  it('leaves the stored values alone when the request says nothing about them', () => {
    expect(normalizeTradeSettings({}, before)).toEqual({ trade: undefined, enabledModules: ['hr_payroll'] });
    expect(normalizeTradeSettings({}, { trade: { id: 'cafe', withoutGoods: false }, enabledModules: ['production'] })).toEqual({
      trade: { id: 'cafe', withoutGoods: false },
      enabledModules: ['production'],
    });
  });

  it('stores a known trade and its modules in a fixed order', () => {
    expect(
      normalizeTradeSettings({ trade: { id: 'consulting', withoutGoods: true }, enabledModules: ['hr_payroll', 'services'] }, before)
    ).toEqual({ trade: { id: 'consulting', withoutGoods: true }, enabledModules: ['services', 'hr_payroll'] });
  });

  it('drops modules it does not know and a trade it does not know', () => {
    expect(normalizeTradeSettings({ trade: { id: '<script>' }, enabledModules: ['services', 'mystery', 'goods', 7] }, before)).toEqual({
      trade: undefined,
      enabledModules: ['services'],
    });
    expect(normalizeTradeSettings({ trade: { id: 'custom' }, enabledModules: [] }, before).trade).toEqual({
      id: 'custom',
      withoutGoods: false,
    });
  });

  it('keeps goods when something that needs goods is on', () => {
    expect(
      normalizeTradeSettings({ trade: { id: 'workshop', withoutGoods: true }, enabledModules: ['production'] }, before)
    ).toEqual({ trade: { id: 'workshop', withoutGoods: false }, enabledModules: ['production'] });
  });

  it('keeps goods when nothing else would be left to sell', () => {
    expect(normalizeTradeSettings({ trade: { id: 'custom', withoutGoods: true }, enabledModules: ['hr_payroll'] }, before)).toEqual({
      trade: { id: 'custom', withoutGoods: false },
      enabledModules: ['hr_payroll'],
    });
  });

  it('still accepts the older module switches on their own', () => {
    expect(normalizeTradeSettings({ enabledModules: ['medical_supplies', 'fixed_assets'] }, before)).toEqual({
      trade: undefined,
      enabledModules: ['medical_supplies', 'fixed_assets'],
    });
  });
});
