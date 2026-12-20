import { Check, ChevronDown, Layers } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useWorkspaceContext } from '../../contexts/WorkspaceContext.tsx';
import { getAccentSwatch } from '../../lib/workspaceTheme.ts';
import type { ShellPillarId } from '../../navigation/navigationRegistry.ts';

interface WorkspaceSwitcherProps {
  collapsed?: boolean;
  darkMode?: boolean;
  isEn?: boolean;
  onSelectWorkspace?: (pillar: ShellPillarId, subTarget?: string) => void;
}

/**
 * Real BERIS 3.0 Workspace Switcher.
 * Lists ONLY workspaces authorized by the server-verified EffectivePermissionContext.
 * Switching updates navigation focus, accent identity, and AI context without ever
 * expanding underlying server permissions.
 */
export function WorkspaceSwitcher({
  collapsed = false,
  darkMode = false,
  isEn = false,
  onSelectWorkspace,
}: WorkspaceSwitcherProps) {
  const ctx = useWorkspaceContext();
  const [open, setOpen] = useState(false);

  const authorized = ctx.authorizedWorkspaces;
  const active = ctx.activeWorkspaceDef;

  const grouped = useMemo(() => {
    const map = new Map<string, typeof authorized>();
    for (const ws of authorized) {
      const dept = isEn ? ws.departmentEn : ws.departmentFa;
      const list = map.get(dept) ?? [];
      list.push(ws);
      map.set(dept, list);
    }
    return [...map.entries()];
  }, [authorized, isEn]);

  if (!active || authorized.length === 0) return null;

  const swatchColor = getAccentSwatch(active.accentSwatch, darkMode);

  const handlePick = (wsId: typeof active.id) => {
    const picked = authorized.find((w) => w.id === wsId);
    if (!picked) return;
    ctx.setActiveWorkspaceId(picked.id);
    setOpen(false);
    if (onSelectWorkspace) {
      onSelectWorkspace(picked.defaultPillar, picked.defaultSubTarget);
    }
  };

  if (collapsed) {
    return (
      <div className="relative flex justify-center">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label={isEn ? 'Switch workspace' : 'تغییر فضای کاری'}
          title={isEn ? active.labelEn : active.labelFa}
          className="w-10 h-10 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] hover:bg-[var(--bg-surface-muted)] flex items-center justify-center cursor-pointer transition-colors"
        >
          <Layers className="w-4 h-4" style={{ color: swatchColor }} />
        </button>

        {open && (
          <div
            role="menu"
            aria-label={isEn ? 'Authorized workspaces' : 'فضاهای کاری مجاز'}
            className={`absolute top-12 z-50 w-64 max-h-80 overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] p-1.5 shadow-lg ${
              isEn ? 'left-0' : 'right-0'
            }`}
          >
            {grouped.map(([dept, items]) => (
              <div key={dept} className="mb-1.5 last:mb-0">
                <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)]">
                  {dept}
                </div>
                {items.map((ws) => {
                  const isActive = ws.id === active.id;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      role="menuitem"
                      onClick={() => handlePick(ws.id)}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-start transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[var(--bg-surface-muted)] font-semibold text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span className="truncate">{isEn ? ws.labelEn : ws.labelFa}</span>
                      {isActive && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: getAccentSwatch(ws.accentSwatch, darkMode) }} />}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => authorized.length > 1 && setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={authorized.length <= 1}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] hover:bg-[var(--bg-surface-muted)] transition-colors text-start cursor-pointer disabled:cursor-default disabled:hover:bg-[var(--bg-surface-solid)]"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Layers className="w-3.5 h-3.5 shrink-0" style={{ color: swatchColor }} />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[var(--text-primary)] truncate leading-tight">
              {isEn ? active.labelEn : active.labelFa}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] truncate leading-tight">
              {isEn ? active.departmentEn : active.departmentFa}
            </div>
          </div>
        </div>
        {authorized.length > 1 && (
          <ChevronDown
            className={`w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0 transition-transform duration-150 ${
              open ? 'rotate-180' : ''
            }`}
          />
        )}
      </button>

      {open && authorized.length > 1 && (
        <div
          role="menu"
          aria-label={isEn ? 'Authorized workspaces' : 'فضاهای کاری مجاز'}
          className="absolute inset-x-0 top-full mt-1.5 z-50 max-h-80 overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] p-1.5 shadow-lg"
        >
          <div className="px-2.5 py-1 text-[11px] text-[var(--text-secondary)] border-b border-[var(--border-hairline)] mb-1 flex items-center justify-between">
            <span>{isEn ? 'Authorized workspaces' : 'فضاهای کاری مجاز'}</span>
            <span className="tabular-nums">{authorized.length}</span>
          </div>
          {grouped.map(([dept, items]) => (
            <div key={dept} className="mb-1.5 last:mb-0">
              <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)]">
                {dept}
              </div>
              {items.map((ws) => {
                const isActive = ws.id === active.id;
                return (
                  <button
                    key={ws.id}
                    type="button"
                    role="menuitem"
                    onClick={() => handlePick(ws.id)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-start transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[var(--bg-surface-muted)] font-semibold text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="truncate">{isEn ? ws.labelEn : ws.labelFa}</span>
                    {isActive && (
                      <Check
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: getAccentSwatch(ws.accentSwatch, darkMode) }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
