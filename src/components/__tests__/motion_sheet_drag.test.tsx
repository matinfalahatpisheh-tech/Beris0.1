// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { GlassSheet } from '../os/GlassPrimitives.tsx';

// Controllable (min-width) / reduced-motion media queries. motion reads the reduced-motion query once
// and then follows its change listener, so the test flips it by firing that listener.
const reducedQuery = { matches: false, listeners: [] as Array<() => void> };

beforeAll(() => {
  if (typeof window.PointerEvent === 'undefined') {
    class PointerEventPolyfill extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    }
    Object.defineProperty(window, 'PointerEvent', { writable: true, value: PointerEventPolyfill });
  }
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => {
      const isReduced = query.includes('prefers-reduced-motion');
      return {
        get matches() {
          return isReduced ? reducedQuery.matches : false;
        },
        media: query,
        onchange: null,
        addListener: (fn: () => void) => isReduced && reducedQuery.listeners.push(fn),
        removeListener: () => undefined,
        addEventListener: (_type: string, fn: () => void) => {
          if (isReduced) reducedQuery.listeners.push(fn);
        },
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      };
    },
  });
});

let clock = 0;
beforeEach(() => {
  clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(onClose = vi.fn()) {
  render(
    <GlassSheet open title="جزئیات" onClose={onClose}>
      <p>محتوا</p>
    </GlassSheet>
  );
  const dialog = screen.getByRole('dialog');
  const zone = dialog.querySelector('[data-sheet-drag-zone]') as HTMLElement;
  expect(zone).toBeTruthy();
  return { dialog, zone, onClose };
}

function pointer(zone: HTMLElement, type: 'pointerDown' | 'pointerMove' | 'pointerUp', t: number, y: number) {
  clock = t;
  fireEvent[type](zone, { pointerId: 1, clientY: y, clientX: 50 });
}

describe('GlassSheet touch drag-to-dismiss', () => {
  it('dismisses when dragged down past the threshold', () => {
    const { zone, onClose } = setup();
    pointer(zone, 'pointerDown', 0, 100);
    pointer(zone, 'pointerMove', 500, 300);
    pointer(zone, 'pointerMove', 1000, 500);
    pointer(zone, 'pointerUp', 1000, 500);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('snaps back after a short, slow drag', () => {
    const { zone, onClose } = setup();
    pointer(zone, 'pointerDown', 0, 100);
    pointer(zone, 'pointerMove', 1000, 130);
    pointer(zone, 'pointerUp', 1000, 130);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('dismisses on a fast flick even when the drag is short', () => {
    const { zone, onClose } = setup();
    pointer(zone, 'pointerDown', 0, 100);
    pointer(zone, 'pointerMove', 30, 130);
    pointer(zone, 'pointerUp', 30, 130);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not dismiss when flicked upward (rubber-band then snap back)', () => {
    const { zone, onClose } = setup();
    pointer(zone, 'pointerDown', 0, 300);
    pointer(zone, 'pointerMove', 30, 200);
    pointer(zone, 'pointerUp', 30, 200);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('still closes with Escape', () => {
    const { dialog, onClose } = setup();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders without transforms when reduced motion is requested', () => {
    reducedQuery.matches = true;
    reducedQuery.listeners.forEach((fn) => fn());
    const { dialog, zone, onClose } = setup();
    expect(dialog.style.transform === '' || dialog.style.transform === 'none').toBe(true);
    // A drag release still works, and leaves no residual offset behind.
    pointer(zone, 'pointerDown', 0, 100);
    pointer(zone, 'pointerMove', 1000, 130);
    pointer(zone, 'pointerUp', 1000, 130);
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog.style.transform === '' || dialog.style.transform === 'none').toBe(true);
    reducedQuery.matches = false;
  });
});
