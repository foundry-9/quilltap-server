import { DestroyRef, computed, inject, signal, type Signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { CharacterSystemPrompt, PromptFormData } from '@/lib/ui/character/system-prompts';

import { characterRequest } from '../character-request';

interface PromptsResponse {
  prompts: CharacterSystemPrompt[];
}

const NO_PROMPTS: CharacterSystemPrompt[] = [];
/** How long a success is told above the list. */
const SUCCESS_MS = 3000;

export interface SystemPrompts {
  prompts: Signal<CharacterSystemPrompt[]>;
  loading: Signal<boolean>;
  saving: Signal<boolean>;
  /** The last failure, until the next write. */
  error: Signal<string | null>;
  /** The last success, for a moment. */
  success: Signal<string | null>;
  /** Save the form over `editing`, or as a new prompt; `onSaved` runs as it lands. Never rejects. */
  save: (form: PromptFormData, editing: CharacterSystemPrompt | null, onSaved: () => void) => Promise<void>;
  remove: (promptId: string, onRemoved: () => void) => Promise<void>;
  setDefault: (promptId: string) => Promise<void>;
}

/**
 * A character's named system prompts and their writes: the port of
 * `useSystemPrompts`
 * (`components/characters/system-prompts-editor/hooks/useSystemPrompts.ts`),
 * without the dialogs' own state, which the editor component keeps. Each
 * write goes to the prompt's own route, which settles which one is the
 * default; the list is read again and `onUpdate` lets the page re-read the
 * row. Call it in an injection context.
 */
export function injectSystemPrompts(characterId: () => string, onUpdate: () => void): SystemPrompts {
  const queryClient = inject(QueryClient);
  const promptsUrl = () => `/api/v1/characters/${characterId()}/prompts`;
  const promptUrl = (promptId: string) => `/api/v1/characters/${characterId()}/prompts/${promptId}`;
  const query = injectQuery(() => {
    const url = promptsUrl();
    return { queryKey: queryKeys.characters.prompts(characterId()), queryFn: ({ signal: abort }: { signal: AbortSignal }) => apiFetch<PromptsResponse>(url, { signal: abort }) };
  });

  const saving = signal(false);
  const error = signal<string | null>(null);
  const success = signal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  inject(DestroyRef).onDestroy(stopTimer);

  const write = async (send: () => Promise<unknown>, done: string, onDone?: () => void): Promise<boolean> => {
    saving.set(true);
    error.set(null);
    try {
      await send();
      stopTimer();
      success.set(done);
      onDone?.();
      await query.refetch();
      onUpdate();
      timer = setTimeout(() => success.set(null), SUCCESS_MS);
      return true;
    } catch (failure) {
      error.set(getErrorMessage(failure, 'An error occurred'));
      return false;
    } finally {
      saving.set(false);
    }
  };

  return {
    prompts: computed(() => query.data()?.prompts ?? NO_PROMPTS),
    loading: query.isLoading,
    saving: saving.asReadonly(),
    error: error.asReadonly(),
    success: success.asReadonly(),
    save: async (form, editing, onSaved) => {
      await write(
        () =>
          editing
            ? characterRequest(promptUrl(editing.id), { method: 'PUT', body: form }, 'Failed to update prompt')
            : characterRequest(promptsUrl(), { method: 'POST', body: form }, 'Failed to create prompt'),
        editing ? 'Prompt updated successfully' : 'Prompt created successfully',
        onSaved,
      );
    },
    remove: async (promptId, onRemoved) => {
      await write(
        () => characterRequest(promptUrl(promptId), { method: 'DELETE' }, 'Failed to delete prompt'),
        'Prompt deleted successfully',
        onRemoved,
      );
    },
    setDefault: async (promptId) => {
      // Move the badge before the round trip, so the star reads as a switch
      // rather than a request; a failure puts it back.
      const key = queryKeys.characters.prompts(characterId());
      const previous = queryClient.getQueryData<PromptsResponse>(key);
      queryClient.setQueryData<PromptsResponse>(queryKeys.characters.prompts(characterId()), (current) =>
        current ? { prompts: current.prompts.map((one) => ({ ...one, isDefault: one.id === promptId })) } : current,
      );
      const written = await write(
        () => characterRequest(promptUrl(promptId), { method: 'PUT', body: { isDefault: true } }, 'Failed to set default'),
        'Default prompt updated',
      );
      if (written) return;
      if (previous) queryClient.setQueryData(key, previous);
      await query.refetch();
    },
  };
}
