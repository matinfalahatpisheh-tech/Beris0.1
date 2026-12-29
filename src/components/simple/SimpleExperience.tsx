import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import { useWorkspaceContext } from '../../contexts/WorkspaceContext.tsx';
import { SimpleHubScreen } from './SimpleHubScreen.tsx';
import { buildSimpleHub, SIMPLE_TAB_IDS, type SimpleRun, type SimpleTabId } from './simpleHubModel.ts';
import { useSimpleHubInput } from './useSimpleHubInput.ts';

interface SimpleExperienceProps {
  /** The Simple section the person is in. */
  tab: SimpleTabId;
  /** True while they are on the section's own screen; false once they opened a full view from it. */
  hubOpen: boolean;
  onRun: (run: SimpleRun) => void;
  /** The existing screens. Shown as they are in Pro, and as the full view in Simple. */
  children: ReactNode;
}

/**
 * Chooses what the content area shows. Pro: the existing screens. Simple: the section's own screen,
 * or, after the person opened a destination from it, that existing screen (the shell's back control
 * returns to the section). A display lens only: both paths use the same data, permissions and actions.
 */
export function SimpleExperience({ tab, hubOpen, onRun, children }: SimpleExperienceProps) {
  const ctx = useWorkspaceContext();
  const input = useSimpleHubInput();
  const showHub = ctx.uiMode === 'simple' && hubOpen;

  const model = useMemo(() => (showHub ? buildSimpleHub(tab, input) : null), [showHub, tab, input]);

  // A section, and a full view opened from it, each start at the top.
  const isSimple = ctx.uiMode === 'simple';
  useEffect(() => {
    if (isSimple && typeof window !== 'undefined' && window.scrollY > 0) window.scrollTo({ top: 0 });
  }, [isSimple, hubOpen, tab]);

  // Direction of travel between sections, for the one directional transition.
  const index = SIMPLE_TAB_IDS.indexOf(tab);
  const lastIndex = useRef(index);
  const direction = Math.sign(index - lastIndex.current);
  useEffect(() => {
    lastIndex.current = index;
  }, [index]);

  // Moving between a section and a full view replaces the pressed control; put focus on what replaced it.
  // The first screen after load is left alone.
  const fullRef = useRef<HTMLDivElement>(null);
  const settled = useRef(false);
  useEffect(() => {
    if (!isSimple) return;
    if (!settled.current) {
      settled.current = true;
      return;
    }
    const target = showHub ? document.querySelector<HTMLElement>('[data-simple-title]') : fullRef.current;
    target?.focus({ preventScroll: true });
  }, [isSimple, showHub, tab]);

  if (model) return <SimpleHubScreen key={model.id} model={model} direction={direction} onRun={onRun} />;
  if (!isSimple) return <>{children}</>;
  return (
    <div ref={fullRef} tabIndex={-1} className="outline-none">
      {children}
    </div>
  );
}
