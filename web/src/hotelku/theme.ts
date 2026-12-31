import { useSyncExternalStore } from 'react';

// Pilihan pengguna diingat per peramban. Sebelum ada pilihan, ikut mode perangkat.
type Theme = 'light' | 'dark';
const KEY = 'tema';
const device = matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();
function current(): Theme {
  const saved = localStorage.getItem(KEY);
  return saved === 'light' || saved === 'dark' ? saved : device.matches ? 'dark' : 'light';
}
function apply(): void {
  const theme = current();
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'dark' ? '#0b2033' : '#f3eadd');
  for (const l of listeners) l();
}
device.addEventListener('change', apply);
window.addEventListener('storage', (e) => { if (e.key === KEY) apply(); });
apply();

export function useTheme(): { theme: Theme; toggle: () => void } {
  const theme = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, current);
  return { theme, toggle: () => { localStorage.setItem(KEY, theme === 'dark' ? 'light' : 'dark'); apply(); } };
}
