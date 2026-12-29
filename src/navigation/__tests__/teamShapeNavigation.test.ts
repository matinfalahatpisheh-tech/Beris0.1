import { describe, expect, it } from 'vitest';
import {
  applyTeamShapeToNavGroups,
  getVisibleNavigationGroups,
  NAVIGATION_REGISTRY,
} from '../navigationRegistry.ts';

const itemIds = (groups: ReturnType<typeof getVisibleNavigationGroups>) =>
  groups.flatMap((group) => group.items.map((item) => item.id));

describe('applyTeamShapeToNavGroups', () => {
  it('returns a team’s navigation unchanged', () => {
    const groups = getVisibleNavigationGroups('admin');
    expect(applyTeamShapeToNavGroups(groups, 'team')).toBe(groups);
  });

  it('removes team-only destinations for a one-person business', () => {
    const groups = getVisibleNavigationGroups('admin');
    const ids = itemIds(applyTeamShapeToNavGroups(groups, 'solo'));

    expect(ids).not.toContain('wc_pods');
    expect(ids).not.toContain('wc_my_desk');
    expect(ids).toContain('wc_unified');
    expect(ids).toContain('wc_approvals');
    expect(ids).toContain('wc_ocr_review');
    // Everything outside the work center is untouched.
    const outsideWorkCenter = (list: string[]) => list.filter((id) => !id.startsWith('wc_'));
    expect(outsideWorkCenter(ids)).toEqual(outsideWorkCenter(itemIds(groups)));
  });

  it('renames what stays so it reads as the person’s own work', () => {
    const solo = applyTeamShapeToNavGroups(getVisibleNavigationGroups('admin'), 'solo');
    const items = solo.flatMap((group) => group.items);
    const unified = items.find((item) => item.id === 'wc_unified');
    const approvals = items.find((item) => item.id === 'wc_approvals');

    expect(unified?.labelFa).toBe('کارهای من');
    expect(unified?.labelEn).toBe('My work');
    expect(approvals?.labelFa).toBe('منتظر تأیید شما');
    expect(approvals?.labelEn).toBe('Waiting for you');
  });

  it('never mutates the registry', () => {
    applyTeamShapeToNavGroups(getVisibleNavigationGroups('admin'), 'solo');
    expect(NAVIGATION_REGISTRY.find((item) => item.id === 'wc_unified')?.labelFa).toBe('مرکز کار یکپارچه');
    expect(NAVIGATION_REGISTRY.find((item) => item.id === 'wc_approvals')?.labelFa).toBe('صندوق تأییدها');
  });

  it('drops a group that is left with nothing', () => {
    const onlyPods = getVisibleNavigationGroups('admin')
      .filter((group) => group.id === 'work_center')
      .map((group) => ({ ...group, items: group.items.filter((item) => item.id === 'wc_pods') }));
    expect(applyTeamShapeToNavGroups(onlyPods, 'solo')).toEqual([]);
  });
});
