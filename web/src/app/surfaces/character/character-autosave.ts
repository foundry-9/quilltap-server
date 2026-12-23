import { DestroyRef, computed, effect, inject, signal, untracked, type Signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import type { CharacterResponse } from '@/lib/api/contract/responses/characters';
import { AutosaveEngine, type AutosaveStatus } from '@/lib/autosave/autosave-engine';
import { getErrorMessage } from '@/lib/error-utils';
import { queryKeys } from '@/lib/query/keys';
import { LIST_FIELDS, buildCharacterPatch, characterFieldLabel, validateCharacterDraft } from '@/lib/ui/character/autosave-fields';
import type { Character } from '@/lib/ui/character/types';

import { ToastService } from '../../ui/toast.service';
import { injectWorkspaceTabVisible } from '../../workspace/workspace-tab';
import { characterRequest } from './character-request';

/** One field's draft, failure and validation state. */
export interface AutosaveFieldState {
  hasDraft: boolean;
  draft: unknown;
  failed: boolean;
  /** Why the draft is held back, or null. */
  invalid: string | null;
}

/** The character page's save model: every control saves itself through one of these. */
export interface CharacterAutosave {
  engine: AutosaveEngine;
  /** The page-wide save status, for the header's chip. */
  status: Signal<AutosaveStatus>;
  /** One field's state. Reads signals. */
  field: (key: string) => AutosaveFieldState;
  /**
   * An immediate control's one-field (or few-field) save: optimistic, reverted
   * and toasted on failure. Resolves true when it landed.
   */
  saveNow: (patch: Partial<Character>, failureMessage: string) => Promise<boolean>;
  /**
   * Run any other write (an action route, a sub-resource) under the shared
   * status. An error is toasted in its own words, else in `failureMessage`,
   * and swallowed; resolves the result, or undefined on failure.
   */
  run: <T>(write: () => Promise<T>, failureMessage: string) => Promise<T | undefined>;
  /** Merge a server-confirmed change into the cached row. */
  patchCache: (patch: Partial<Character>) => void;
  /**
   * Re-read the character lists if `patch` touches a field they carry. For a
   * write made outside `saveNow` and the engine, call it after the write lands.
   */
  refreshListsFor: (patch: Partial<Character>) => void;
  /** Send every pending draft now (before a generator writes, say). */
  flush: () => Promise<void>;
}

const CHARACTER_SAVE_FAILURE = 'The character could not be saved.';

/**
 * The character page's save model: a control saves itself, a modal has a Save
 * button, nothing else does. The port of `useCharacterAutosave`
 * (`components/characters/hooks/useCharacterAutosave.ts`) over the same engine
 * (`lib/autosave/autosave-engine.ts`).
 *
 * One engine per page holds the drafts of the text and prose fields and sends
 * them as partial `PUT /api/v1/characters/[id]` bodies; the immediate controls
 * (selects, toggles, stars) go through `saveNow` and `run`, which write the
 * cache at once and put it back on failure. Both feed the one status.
 *
 * Pending drafts are sent when the workspace tab is hidden, when the document
 * is hidden, on unload (with `keepalive`) and when the page goes, so nothing
 * typed is left behind. Call it in an injection context.
 */
export function injectCharacterAutosave(characterId: () => string): CharacterAutosave {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);
  const tabVisible = injectWorkspaceTabVisible();
  const detailKey = () => queryKeys.characters.detail(untracked(characterId));

  const patchCache = (patch: Partial<Character>): void => {
    // The patch is in the page's shape (a physical description without the id
    // the server mints, say); the refetch replaces the optimistic copy.
    queryClient.setQueryData<CharacterResponse>(detailKey(), (previous) =>
      previous
        ? { ...previous, character: { ...previous.character, ...(patch as Partial<CharacterResponse['character']>) } }
        : previous,
    );
  };

  // Called once a write has landed: a re-read sent before it would cache the
  // old value for the lists' whole stale window.
  const refreshListsFor = (patch: Partial<Character>): void => {
    if (Object.keys(patch).some((key) => LIST_FIELDS.has(key))) {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.all,
        predicate: (query) => query.queryKey[1] === 'list',
      });
    }
  };

  const put = (body: Record<string, unknown>, keepalive = false) =>
    characterRequest(`/api/v1/characters/${untracked(characterId)}`, { method: 'PUT', body, keepalive }, CHARACTER_SAVE_FAILURE);

  const engine = new AutosaveEngine({
    labelFor: characterFieldLabel,
    validate: validateCharacterDraft,
    save: async (drafts, { keepalive }) => {
      // The cache, not what the page last drew: a save that just landed has
      // already been folded in there.
      const stored = queryClient.getQueryData<CharacterResponse>(detailKey())?.character ?? null;
      const { body, cachePatch } = buildCharacterPatch(drafts, stored);
      try {
        await put(body, keepalive);
      } catch (error) {
        console.warn('[CharacterPage] autosave failed', { fields: Object.keys(body), error: getErrorMessage(error) });
        throw error;
      }
      patchCache(cachePatch);
      refreshListsFor(cachePatch);
    },
  });

  // The engine tells of a change; the signals read it afresh.
  const changes = signal(0);
  const unsubscribe = engine.subscribe(() => changes.update((n) => n + 1));

  const toastFailure = (error: unknown, failureMessage: string): void => {
    toasts.error(error instanceof Error && error.message ? error.message : failureMessage);
    console.warn('[CharacterPage] save failed', { error: getErrorMessage(error) });
  };

  // Leaving the page in any way sends what is pending.
  effect(() => {
    if (!tabVisible()) untracked(() => void engine.flush());
  });
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') void engine.flush({ keepalive: true });
  };
  const onPageHide = () => void engine.flush({ keepalive: true });
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);
  inject(DestroyRef).onDestroy(() => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
    unsubscribe();
    void engine.flush();
  });

  return {
    engine,
    status: computed(() => {
      changes();
      return engine.getStatus();
    }),
    field: (key) => {
      changes();
      return {
        hasDraft: engine.hasDraft(key),
        draft: engine.draftOf(key),
        failed: engine.hasFailed(key),
        invalid: engine.invalidReason(key),
      };
    },
    saveNow: async (patch, failureMessage) => {
      const key = detailKey();
      const previous = queryClient.getQueryData<CharacterResponse>(key);
      patchCache(patch);
      try {
        await engine.runImmediate(() => put(patch as Record<string, unknown>));
        refreshListsFor(patch);
        return true;
      } catch (error) {
        if (previous) queryClient.setQueryData(key, previous);
        void queryClient.invalidateQueries({ queryKey: key });
        toastFailure(error, failureMessage);
        return false;
      }
    },
    run: async (write, failureMessage) => {
      try {
        return await engine.runImmediate(write);
      } catch (error) {
        toastFailure(error, failureMessage);
        return undefined;
      }
    },
    patchCache,
    refreshListsFor,
    flush: () => engine.flush(),
  };
}
