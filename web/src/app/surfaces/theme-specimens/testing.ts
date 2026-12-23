import { signal, type Provider } from '@angular/core';

import { CLIENT_REGISTRY_VIEW, resolveTheme } from '@/lib/themes/engine/client';
import type { EditorBridge } from '@/lib/ui/theme-inspect/inspect-mode';
import { vi } from 'vitest';

import { ThemeService } from '../../theme/theme.service';

/** Helpers for this surface's specs. */

/** A theme a spec steers, in place of the service that reads the server. */
export function fakeTheme() {
  const theme = {
    resolvedColorMode: signal<'light' | 'dark'>('light'),
    themeRevision: signal(0),
    preview: signal<{ themeId: string } | null>(null),
    activeThemeId: signal<string | null>(null),
    availableThemes: signal<{ id: string; name: string }[]>([]),
  };
  const provider: Provider = { provide: ThemeService, useValue: theme };
  return { ...theme, provider };
}

/** A theme with nothing set: every token at its house default. */
export const RESOLVED = resolveTheme({ primitives: {}, tokens: {}, choices: {} }, CLIENT_REGISTRY_VIEW);

/** What an open theme editor would register, each of its functions a recorder. */
export function editorBridge(overrides: Partial<Pick<EditorBridge, 'draftName' | 'hasStylesheet'>> = {}) {
  return {
    draftName: 'Test Draft',
    resolved: RESOLVED,
    goToToken: vi.fn<EditorBridge['goToToken']>(() => true),
    hasStylesheet: true,
    writeCss: vi.fn<EditorBridge['writeCss']>(),
    beginStylesheet: vi.fn<EditorBridge['beginStylesheet']>(async () => true),
    openGallery: vi.fn<EditorBridge['openGallery']>(),
    askCalliope: vi.fn<EditorBridge['askCalliope']>(),
    ...overrides,
  };
}

/** Put a stylesheet in the document's head. */
export function addStyle(css: string): void {
  const el = document.createElement('style');
  el.textContent = css;
  document.head.appendChild(el);
}

/** The button under `root` whose name is exactly `name`. */
export function button(name: string, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name);
  if (!found) throw new Error(`No button named “${name}”`);
  return found;
}
