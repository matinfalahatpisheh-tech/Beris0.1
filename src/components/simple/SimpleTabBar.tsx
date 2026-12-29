import { motion, useReducedMotion } from 'motion/react';
import { motionFor } from '../../lib/motion.ts';
import { SIMPLE_TAB_META, type SimpleTabId } from './simpleHubModel.ts';
import './simple.css';

interface SimpleTabBarProps {
  tabs: readonly SimpleTabId[];
  active: SimpleTabId | null;
  isEn: boolean;
  onSelect: (tab: SimpleTabId) => void;
}

/** The five Simple sections, shown inside the island surface at every screen size. */
export function SimpleTabBar({ tabs, active, isEn, onSelect }: SimpleTabBarProps) {
  const reduced = useReducedMotion();
  return (
    <nav
      aria-label={isEn ? 'Main sections' : 'بخش‌های اصلی'}
      className="simple-tabbar"
      style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
    >
      {tabs.map((tab) => {
        const meta = SIMPLE_TAB_META[tab];
        const Icon = meta.icon;
        const isActive = tab === active;
        return (
          <button
            key={tab}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            onClick={() => onSelect(tab)}
            className={`simple-tab island-press no-press ${isActive ? 'is-active' : ''}`}
          >
            {isActive && (
              <motion.span
                layoutId="simple-tab-indicator"
                className="simple-tab-indicator"
                transition={motionFor(reduced, 'snappy')}
                aria-hidden="true"
              />
            )}
            <Icon className="simple-tab-icon" strokeWidth={isActive ? 2 : 1.75} aria-hidden="true" />
            <span className="simple-tab-label">{isEn ? meta.label.en : meta.label.fa}</span>
          </button>
        );
      })}
    </nav>
  );
}
