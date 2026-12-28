import { useCallback, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { animate, type MotionValue } from 'motion/react';
import { projectMomentum, rubberband, spring } from '../../lib/motion.ts';

interface SampledPoint {
  y: number;
  t: number;
}

/**
 * Bottom-sheet drag for the island panel on touch screens:
 * - 1:1 tracking with pointer capture,
 * - rubber-band resistance when pulled up past the resting position,
 * - on release the pointer velocity is projected (Apple's deceleration) to decide dismiss vs snap back,
 *   and handed to the spring so there is no seam between finger and animation.
 */
export function useSheetDrag(y: MotionValue<number>, getHeight: () => number, onDismiss: () => void, enabled: boolean) {
  const startRef = useRef<{ pointerY: number; base: number } | null>(null);
  const samplesRef = useRef<SampledPoint[]>([]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || (event.pointerType === 'mouse' && event.button !== 0)) return;
      y.stop();
      startRef.current = { pointerY: event.clientY, base: y.get() };
      samplesRef.current = [{ y: event.clientY, t: event.timeStamp }];
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    [enabled, y]
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const start = startRef.current;
      if (!start) return;
      const raw = start.base + (event.clientY - start.pointerY);
      y.set(raw >= 0 ? raw : -rubberband(-raw, getHeight()));
      const samples = samplesRef.current;
      samples.push({ y: event.clientY, t: event.timeStamp });
      if (samples.length > 5) samples.shift();
    },
    [getHeight, y]
  );

  const finish = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const start = startRef.current;
      if (!start) return;
      startRef.current = null;
      event.currentTarget.releasePointerCapture?.(event.pointerId);
      const samples = samplesRef.current;
      const first = samples[0];
      const last = samples[samples.length - 1];
      const dt = last && first ? Math.max(1, last.t - first.t) : 1;
      const velocity = last && first ? ((last.y - first.y) / dt) * 1000 : 0; // px/s
      const current = y.get();
      const height = Math.max(1, getHeight());
      const projected = current + projectMomentum(velocity);
      if (projected > height * 0.35 && current > 0) {
        animate(y, height, { ...spring.momentum, velocity }).then(() => {
          onDismiss();
          y.set(0);
        });
      } else {
        animate(y, 0, { ...spring.momentum, velocity });
      }
    },
    [getHeight, onDismiss, y]
  );

  return { onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish };
}
