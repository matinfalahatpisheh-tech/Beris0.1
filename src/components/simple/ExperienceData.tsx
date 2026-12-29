import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { useWorkspaceContext } from '../../contexts/WorkspaceContext.tsx';
import { todayIsoDate } from '../../engine/jalali.ts';
import type { RoleId } from '../../engine/osContracts.ts';
import type { CheckRecord } from '../../engine/types.ts';
import { buildHomeDataBundle, type HomeKpiItem } from '../../services/homeAggregation.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { composeExperienceKpis } from './experienceKpis.ts';

/**
 * The figures the Simple screens and the island's page strip show. They are the same deterministic
 * KPI items the home dashboard uses (for an owner or accountant in Simple mode, across areas), limited to what this person may see,
 * computed once per workspace change; nothing here invents a number.
 */
export interface ExperienceData {
  kpis: HomeKpiItem[];
  checks: CheckRecord[];
  todayIso: string;
}

const EMPTY: ExperienceData = { kpis: [], checks: [], todayIso: '' };

const ExperienceDataContext = createContext<ExperienceData>(EMPTY);

export function ExperienceDataProvider({
  workspace,
  roleId,
  children,
}: {
  workspace: WorkspaceSnapshot;
  roleId: RoleId;
  children: ReactNode;
}) {
  const { activeWarehouseId, permissions, uiMode } = useWorkspaceContext();
  // The other areas' figures are only shown by the Simple screens; Pro pays for one pass.
  const includeOtherAreas = uiMode === 'simple';
  const value = useMemo<ExperienceData>(() => {
    const todayIso = todayIsoDate();
    const kpis = composeExperienceKpis(
      (lens) => buildHomeDataBundle(workspace, lens, activeWarehouseId, todayIso).kpis,
      roleId,
      permissions,
      includeOtherAreas
    );
    return { kpis, checks: workspace.checks, todayIso };
  }, [workspace, roleId, activeWarehouseId, permissions, includeOtherAreas]);
  return <ExperienceDataContext.Provider value={value}>{children}</ExperienceDataContext.Provider>;
}

export function useExperienceData(): ExperienceData {
  return useContext(ExperienceDataContext);
}
