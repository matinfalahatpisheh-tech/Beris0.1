import { ChevronLeft, ChevronRight, Info } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/index.tsx';
import { exitFast, motionFor } from '../../lib/motion.ts';
import { setPrimaryActionVisible } from './primaryVisibility.ts';
import type { SimpleAction, SimpleFact, SimpleHubModel, SimpleRow, SimpleRun } from './simpleHubModel.ts';
import './simple.css';

interface SimpleHubScreenProps {
  model: SimpleHubModel;
  /** +1 when the new tab sits after the previous one in reading order, -1 before, 0 on first show. */
  direction: number;
  onRun: (run: SimpleRun) => void;
}

function ActionButton({ action, primary, onRun }: { action: SimpleAction; primary?: boolean; onRun: (run: SimpleRun) => void }) {
  const Icon = action.icon;
  return (
    <button type="button" onClick={() => onRun(action.run)} className={primary ? 'simple-primary' : 'simple-secondary'}>
      <Icon className={primary ? 'w-5 h-5' : 'w-[18px] h-[18px]'} strokeWidth={2} aria-hidden="true" />
      <span>{action.label}</span>
    </button>
  );
}

/** A figure with its source: tapping the row shows the formula behind the number. */
function FactRow({ fact }: { fact: SimpleFact }) {
  const { t } = useI18n();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="simple-row is-interactive">
        <span className="simple-row-text">
          <span className="simple-row-title">{fact.label}</span>
          <span className="simple-row-detail">{fact.hint}</span>
        </span>
        {fact.value !== null && (
          <span className={`simple-row-value tabular-nums ${fact.tone === 'danger' ? 'is-danger' : fact.tone === 'warning' ? 'is-warning' : ''}`}>
            {fact.value}
          </span>
        )}
        <Info className="simple-row-affordance" strokeWidth={1.75} aria-hidden="true" />
        <span className="sr-only">{t('نمایش منبع این عدد', 'Show where this figure comes from')}</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.p
            className="simple-source"
            initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
            animate={reduced ? { opacity: 1 } : { opacity: 1, height: 'auto' }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0, transition: exitFast }}
            transition={motionFor(reduced, 'snappy')}
          >
            <span className="simple-source-inner">
              {t('منبع', 'Source')}: {fact.source}
            </span>
          </motion.p>
        )}
      </AnimatePresence>
    </li>
  );
}

function ListRow({ row, onRun, isEn }: { row: SimpleRow; onRun: (run: SimpleRun) => void; isEn: boolean }) {
  const Icon = row.icon;
  const Chevron = isEn ? ChevronRight : ChevronLeft;
  const body = (
    <>
      {Icon && (
        <span className="simple-icon-tile" aria-hidden="true">
          <Icon className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </span>
      )}
      <span className="simple-row-text">
        <span className="simple-row-title">{row.title}</span>
        {row.detail && <span className="simple-row-detail">{row.detail}</span>}
      </span>
      {row.value && (
        <span className={`simple-row-value tabular-nums ${row.tone === 'danger' ? 'is-danger' : row.tone === 'warning' ? 'is-warning' : ''}`}>
          {row.value}
        </span>
      )}
      {row.run && <Chevron className="simple-row-affordance" strokeWidth={1.75} aria-hidden="true" />}
    </>
  );
  return (
    <li>
      {row.run ? (
        <button type="button" onClick={() => onRun(row.run!)} className="simple-row is-interactive">
          {body}
        </button>
      ) : (
        <div className="simple-row">{body}</div>
      )}
    </li>
  );
}

/** One Simple screen: a title, the main action, a few figures, a short list, and everything else in the area. */
export function SimpleHubScreen({ model, direction, onRun }: SimpleHubScreenProps) {
  const { t, lang } = useI18n();
  const isEn = lang === 'en';
  const reduced = useReducedMotion();
  // In RTL a later tab sits to the left, so it enters from the left.
  const offset = reduced ? 0 : direction * (isEn ? 20 : -20);

  // Tell the island when the main action leaves the screen, so it can offer it instead.
  const actionsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = actionsRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setPrimaryActionVisible(entry.isIntersecting), {
      rootMargin: '-72px 0px 0px 0px',
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      setPrimaryActionVisible(true);
    };
  }, [model.id]);

  return (
    <motion.div
      data-testid={`simple-hub-${model.id}`}
      className="simple-screen"
      initial={{ opacity: 0, x: offset }}
      animate={{ opacity: 1, x: 0 }}
      transition={motionFor(reduced, 'default')}
    >
      <header className="simple-header">
        <h1 className="screen-title outline-none" tabIndex={-1} data-simple-title>
          {model.title}
        </h1>
        <p className="simple-lead">{model.lead}</p>
      </header>

      {(model.primary || model.actions.length > 0) && (
        <div className="simple-actions" ref={actionsRef}>
          {model.primary && <ActionButton action={model.primary} primary onRun={onRun} />}
          {model.actions.map((action) => (
            <ActionButton key={action.id} action={action} onRun={onRun} />
          ))}
        </div>
      )}

      {model.facts.length > 0 && (
        <section aria-label={t('وضعیت', 'Where things stand')}>
          <ul className="simple-group">
            {model.facts.map((fact) => (
              <FactRow key={fact.id} fact={fact} />
            ))}
          </ul>
        </section>
      )}

      {model.list && (
        <section aria-labelledby={`simple-list-${model.id}`}>
          <h2 id={`simple-list-${model.id}`} className="simple-section-label">
            {model.list.title}
          </h2>
          {model.list.rows.length > 0 ? (
            <ul className="simple-group">
              {model.list.rows.map((row) => (
                <ListRow key={row.id} row={row} onRun={onRun} isEn={isEn} />
              ))}
            </ul>
          ) : (
            <p className="simple-group simple-empty">{model.list.empty}</p>
          )}
        </section>
      )}

      {model.more.length > 0 && (
        <section aria-labelledby={`simple-more-${model.id}`}>
          <h2 id={`simple-more-${model.id}`} className="simple-section-label">
            {model.moreTitle}
          </h2>
          <ul className="simple-group">
            {model.more.map((row) => (
              <ListRow key={row.id} row={row} onRun={onRun} isEn={isEn} />
            ))}
          </ul>
        </section>
      )}
    </motion.div>
  );
}
