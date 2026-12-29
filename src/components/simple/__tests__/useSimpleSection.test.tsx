// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { useSimpleSection } from '../useSimpleSection.ts';

/** The app's place and the section state together, as App holds them. */
function useApp(start = 'home') {
  const [at, goTo] = useState(start);
  return { ...useSimpleSection(at), goTo };
}

describe('useSimpleSection', () => {
  it("starts on Today's own screen", () => {
    const { result } = renderHook(() => useApp());
    expect(result.current.tab).toBe('today');
    expect(result.current.hubOpen).toBe(true);
  });

  it('shows the screen underneath as soon as the app goes anywhere else, however it got there', () => {
    const { result } = renderHook(() => useApp());
    act(() => result.current.goTo('business/ocr')); // e.g. after photographing an invoice
    expect(result.current.hubOpen).toBe(false);
  });

  it("opens a section's own screen at the place the app moves to for it", () => {
    const { result } = renderHook(() => useApp());
    act(() => {
      result.current.goTo('business/sales');
      result.current.openTab('sales');
    });
    expect(result.current.tab).toBe('sales');
    expect(result.current.hubOpen).toBe(true);
    act(() => result.current.goTo('business/parties'));
    expect(result.current.hubOpen).toBe(false);
  });

  it('opens a full view that lives at the same place as the section, and the section again', () => {
    const { result } = renderHook(() => useApp('finance/checks'));
    act(() => result.current.closeHub());
    expect(result.current.hubOpen).toBe(false);
    act(() => {
      result.current.closeHub(); // navigation by name closes first, as the app does
      result.current.openTab('money');
    });
    expect(result.current.hubOpen).toBe(true);
  });
});
