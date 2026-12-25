/**
 * @jest-environment jsdom
 *
 * applyThemeToDom: mode, theme id, and the app-owned feature attributes
 * (Calliope Live, Spec A Stage 2.3).
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { applyThemeToDom, THEME_SWITCHING_ATTRIBUTE } from '@/lib/ui/theme/theme-client';
import { THEME_FEATURE_ATTRIBUTES } from '@/lib/themes/feature-attributes';

describe('applyThemeToDom', () => {
  const root = document.documentElement;

  afterEach(() => {
    for (const attribute of Object.values(THEME_FEATURE_ATTRIBUTES)) root.removeAttribute(attribute);
  });

  it('sets mode class, theme id and colour mode', () => {
    applyThemeToDom('dark', 'art-deco');
    expect(root.classList.contains('dark')).toBe(true);
    expect(root.classList.contains('light')).toBe(false);
    expect(root.getAttribute('data-theme')).toBe('art-deco');
    expect(root.getAttribute('data-color-mode')).toBe('dark');
  });

  it('falls back to the default theme id', () => {
    applyThemeToDom('light', null);
    expect(root.getAttribute('data-theme')).toBe('default');
    expect(root.classList.contains('light')).toBe(true);
  });

  it('switches on only the features asked for', () => {
    applyThemeToDom('light', 'v2', { pageBackground: true, focusRing: true });
    expect(root.hasAttribute('data-qt-page-background')).toBe(true);
    expect(root.hasAttribute('data-qt-focus-ring')).toBe(true);
    expect(root.hasAttribute('data-qt-scrollbar')).toBe(false);
  });

  it('clears features a later theme does not ask for', () => {
    applyThemeToDom('light', 'v2', { pageBackground: true, focusRing: true, scrollbar: true });
    applyThemeToDom('light', 'art-deco');
    for (const attribute of Object.values(THEME_FEATURE_ATTRIBUTES)) expect(root.hasAttribute(attribute)).toBe(false);
  });
});

describe('applyThemeToDom, on a change of colour mode (#984)', () => {
  const root = document.documentElement;
  /** What <html> carried each time the browser was made to compute the page. */
  let flushes: Array<{ switching: boolean; mode: string | null; dark: boolean; density: string | null }>;

  beforeEach(() => {
    flushes = [];
    root.removeAttribute('data-color-mode');
    Object.defineProperty(document.body, 'offsetHeight', {
      configurable: true,
      get() {
        flushes.push({
          switching: root.hasAttribute(THEME_SWITCHING_ATTRIBUTE),
          mode: root.getAttribute('data-color-mode'),
          dark: root.classList.contains('dark'),
          density: root.getAttribute('data-qt-density'),
        });
        return 0;
      },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(document.body, 'offsetHeight');
    root.removeAttribute('data-qt-density');
  });

  it('computes the whole new state with transitions off, then turns them on again', () => {
    applyThemeToDom('light', 'art-deco');
    applyThemeToDom('dark', 'art-deco', {}, { density: 'comfortable' });

    expect(flushes).toEqual([{ switching: true, mode: 'dark', dark: true, density: 'comfortable' }]);
    expect(root.hasAttribute(THEME_SWITCHING_ATTRIBUTE)).toBe(false);
  });

  it('does so for every switch, however quickly one follows another', () => {
    applyThemeToDom('light', null);
    applyThemeToDom('dark', null);
    applyThemeToDom('light', null);

    expect(flushes.map(({ switching, mode }) => [switching, mode])).toEqual([[true, 'dark'], [true, 'light']]);
    expect(root.hasAttribute(THEME_SWITCHING_ATTRIBUTE)).toBe(false);
  });

  it('leaves the first application, and one that keeps the mode, alone', () => {
    applyThemeToDom('dark', null);
    applyThemeToDom('dark', null, { focusRing: true });

    expect(flushes).toEqual([]);
    expect(root.hasAttribute(THEME_SWITCHING_ATTRIBUTE)).toBe(false);
  });

  it('has a stylesheet rule that turns transitions off for the page and everything in it', () => {
    const css = readFileSync(path.join(process.cwd(), 'web/src/styles/_app-rules.css'), 'utf8');
    const rule = new RegExp(`([^{}*/]*\\[${THEME_SWITCHING_ATTRIBUTE}\\][^{}]*)\\{([^}]*)\\}`).exec(css);

    expect(rule?.[1].split(',').map((selector) => selector.trim())).toEqual([
      `[${THEME_SWITCHING_ATTRIBUTE}]`,
      `[${THEME_SWITCHING_ATTRIBUTE}] *`,
      `[${THEME_SWITCHING_ATTRIBUTE}] *::before`,
      `[${THEME_SWITCHING_ATTRIBUTE}] *::after`,
    ]);
    expect(rule?.[2].trim()).toBe('transition: none !important;');
  });
});
