/** Light or dark is remembered on this device; until someone chooses, it follows the computer. */
const STORAGE_KEY = 'beris.dark_mode';

export function loadDarkMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved === 'dark';
  } catch {
    // Storage can be blocked; the computer's own preference still applies.
  }
  return typeof window.matchMedia === 'function' && Boolean(window.matchMedia('(prefers-color-scheme: dark)')?.matches);
}

export function saveDarkMode(dark: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, dark ? 'dark' : 'light');
  } catch {
    // Not remembered, but still applied for this visit.
  }
}
