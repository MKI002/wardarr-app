export type ThemePref = 'system' | 'dark' | 'light';

let media: MediaQueryList | null = null;
let listener: (() => void) | null = null;

/** Applies a theme preference; `system` follows the OS setting live. */
export function applyTheme(pref: ThemePref): void {
  try {
    localStorage.setItem('wardarr.theme', pref);
  } catch {
    // Storage may be unavailable.
  }
  media ??= matchMedia('(prefers-color-scheme: dark)');
  if (listener) media.removeEventListener('change', listener);
  const set = () => {
    const dark = pref === 'dark' || (pref === 'system' && media!.matches);
    const root = document.documentElement;
    const next = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0e0f16' : '#f6f6fb');
    if (root.dataset.theme === next) return;
    // Colours change at once: a transition on them would show dark text on a
    // dark ground (or light on light) for a moment. Transitions come back
    // after the new colours are painted.
    root.dataset.themeSwitch = '';
    root.dataset.theme = next;
    void root.offsetHeight;
    requestAnimationFrame(() => requestAnimationFrame(() => delete root.dataset.themeSwitch));
  };
  listener = pref === 'system' ? set : null;
  if (listener) media.addEventListener('change', listener);
  set();
}
