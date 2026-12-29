import { useMemo } from 'react';
import { useWorkspaceContext } from '../../contexts/WorkspaceContext.tsx';
import { useI18n } from '../../i18n/index.tsx';
import { applyTeamShapeToNavGroups, getVisibleNavigationGroupsForContext } from '../../navigation/navigationRegistry.ts';
import { useExperienceData } from './ExperienceData.tsx';
import { buildSimpleHub, SIMPLE_TAB_IDS, type SimpleHubInput, type SimpleTabId } from './simpleHubModel.ts';

/** Everything a Simple screen is built from: the person's permitted places, figures and formatters. */
export function useSimpleHubInput(): SimpleHubInput {
  const ctx = useWorkspaceContext();
  const data = useExperienceData();
  const { lang, formatMoney, formatDate } = useI18n();
  const allowedPillars = ctx.activeWorkspaceDef?.allowedPillars;

  const navItems = useMemo(
    () =>
      applyTeamShapeToNavGroups(
        getVisibleNavigationGroupsForContext(ctx.activeRoleId, ctx.permissions, ctx.enabledModules, allowedPillars),
        ctx.teamShape
      ).flatMap((group) => group.items),
    [ctx.activeRoleId, ctx.permissions, ctx.enabledModules, allowedPillars, ctx.teamShape]
  );

  return useMemo(
    () => ({
      kpis: data.kpis,
      checks: data.checks,
      navItems,
      permissions: ctx.permissions,
      isEn: lang === 'en',
      todayIso: data.todayIso,
      formatMoney: (rial: number) => formatMoney(rial),
      formatDate: (iso: string) => formatDate(iso),
    }),
    [data, navItems, ctx.permissions, lang, formatMoney, formatDate]
  );
}

/** The tabs that have something for this person; Today is always there. */
export function visibleSimpleTabs(input: SimpleHubInput): SimpleTabId[] {
  return SIMPLE_TAB_IDS.filter((tab) => {
    if (tab === 'today') return true;
    const hub = buildSimpleHub(tab, input);
    return Boolean(hub.primary) || hub.facts.length > 0 || hub.more.length > 0;
  });
}
