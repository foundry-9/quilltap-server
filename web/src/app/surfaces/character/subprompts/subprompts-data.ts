import { computed, inject, type Signal } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { subpromptUrl, subpromptsUrl, type SubpromptInput, type SubpromptRecord } from '@/lib/ui/character/subprompts';

import { readReactive, type Reactive } from '../../../data/reactive';
import { RealtimeService } from '../../../data/realtime.service';

const NO_SUBPROMPTS: SubpromptRecord[] = [];
const FALLBACK_POLL_MS = 60_000;

/** A character's subprompts, as a list. */
export interface SubpromptList {
  subprompts: Signal<SubpromptRecord[]>;
  isLoading: Signal<boolean>;
}

/**
 * A character's `Subprompts/` folder: the reading half of
 * `useCharacterSubprompts` (`components/subprompts/useCharacterSubprompts.ts`).
 * The New Chat picker, the Salon's participants and the character page share
 * its one cache entry. Idle without a character, or while `enabled` is false.
 */
export function injectCharacterSubprompts(
  characterId: () => string | null | undefined,
  options?: Reactive<{ enabled?: boolean }>,
): SubpromptList {
  const realtime = inject(RealtimeService);
  const query = injectQuery(() => {
    const id = characterId();
    return {
      queryKey: queryKeys.characters.subprompts(id ?? ''),
      queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<{ subprompts: SubpromptRecord[] }>(subpromptsUrl(id ?? ''), { signal }),
      enabled: !!id && (readReactive(options)?.enabled ?? true),
      refetchInterval: realtime.refetchInterval(FALLBACK_POLL_MS),
    };
  });
  return {
    subprompts: computed(() => query.data()?.subprompts ?? NO_SUBPROMPTS),
    isLoading: query.isLoading,
  };
}

/** The writing half: each write reads the list again. */
export function injectSubpromptMutations(characterId: () => string) {
  const queryClient = inject(QueryClient);
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: queryKeys.characters.subprompts(characterId()) });
  const write = (url: string, method: 'POST' | 'PUT', body: Partial<SubpromptInput>) =>
    apiFetch<{ subprompt: SubpromptRecord }>(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  return {
    create: injectMutation(() => ({
      mutationFn: (input: SubpromptInput) => write(subpromptsUrl(characterId()), 'POST', input),
      onSuccess,
    })),
    update: injectMutation(() => ({
      mutationFn: ({ id, ...patch }: Partial<SubpromptInput> & { id: string }) => write(subpromptUrl(characterId(), id), 'PUT', patch),
      onSuccess,
    })),
    remove: injectMutation(() => ({
      mutationFn: (id: string) => apiFetch<{ success: boolean }>(subpromptUrl(characterId(), id), { method: 'DELETE' }),
      onSuccess,
    })),
  };
}
