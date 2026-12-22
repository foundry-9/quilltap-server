/// <reference path="../../../../types/quilltap-bridge.d.ts" />
import { Injectable, effect, inject } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { tokenizeNames } from '@/lib/spellcheck/tokenize-names';

import { injectCharactersList } from '../data/characters-list';
import { WorkspaceSession } from './session';

/**
 * The desktop shell's bridge: the one reader of `window.quilltap` in the
 * Angular app (a source gate holds that). In a plain browser the bridge is
 * absent and every method here says so or does nothing.
 *
 * What the workspace shell asks of it:
 *
 * - {@link onNavigate}: the shell's native menu sends a navigation item id;
 *   the rail runs the same activator a click would
 *   (`components/layout/left-sidebar/nav-rail-context.tsx`).
 * - {@link openPath}: the footer's data-directory path opens in the file
 *   browser (`components/footer-wrapper.tsx`).
 * - {@link feedDictionary}: the characters' names go to the shell's
 *   spell-checker, again whenever the list changes
 *   (`lib/spellcheck/useDictionaryFeed.ts`).
 *
 * Sharing, saving a file and copying an image go through their own `lib/`
 * doors (`share-utils.ts`, `clipboard-utils.ts`), which both UIs call.
 */
@Injectable({ providedIn: 'root' })
export class ShellBridgeService {
  private get bridge() {
    return typeof window === 'undefined' ? undefined : window.quilltap;
  }

  /** Whether the shell can open a folder in the file browser. */
  get canOpenPath(): boolean {
    return typeof this.bridge?.openPath === 'function';
  }

  /** Open a folder in the file browser. Does nothing in a plain browser. */
  openPath(path: string): void {
    void this.bridge?.openPath?.(path);
  }

  /**
   * Hear the native menu's choices. Returns the function that stops
   * listening; a shell without the bridge method simply never calls back.
   */
  onNavigate(handler: (itemId: string) => void): () => void {
    const register = this.bridge?.onNavigate;
    if (!register) return () => {};
    const unsubscribe = register(handler);
    return typeof unsubscribe === 'function' ? unsubscribe : () => {};
  }

  /**
   * Keep the shell's spell-checker dictionary fed with the characters' names.
   * Call it once, in an injection context, where the app is known to be open
   * (the workspace shell does). Outside the desktop shell it asks for nothing.
   */
  feedDictionary(): void {
    const setWords = this.bridge?.setDictionaryWords;
    if (typeof setWords !== 'function') return;
    const session = inject(WorkspaceSession);
    const characters = injectCharactersList<{ id: string; name?: string | null }>(undefined, () => ({
      enabled: session.status() === 'authenticated',
    }));
    effect(() => {
      const data = characters.data();
      if (!data) return;
      const names = data.map((c) => c?.name).filter((n): n is string => typeof n === 'string' && n.length > 0);
      setWords(tokenizeNames(names)).catch((err: unknown) => {
        console.error('[spellcheck-feed] push failed', { error: getErrorMessage(err) });
      });
    });
  }
}
