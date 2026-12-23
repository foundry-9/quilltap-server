/**
 * The Disguises' client data: one shelf's disguises and folders, and the
 * letters waiting for one, each a query under `queryKeys.disguises`, with the
 * writes as mutations. The port of `lib/hooks/use-disguises.ts`. (A
 * disguise's portraits are read by the shared pictures section; what the
 * Salon reads is in `wearing-data.ts`.)
 *
 * No polling: the lists and folders refetch on the `disguises` realtime
 * topic, which every disguise or folder write publishes. A write refreshes
 * what it changed itself only while the socket is down. Held mail has no topic
 * behind it, so discarding a letter refreshes its list unconditionally.
 *
 * Every write rejects with a `DisguiseRequestError` carrying the server's
 * refusal `code` (`NAME_TAKEN`, …), so a surface can say something readable.
 *
 * Every `inject…` function is called in an injection context, and follows the
 * signals its arguments read.
 */

import { computed, inject, type Signal } from '@angular/core';
import { injectMutation, injectQuery, QueryClient } from '@tanstack/angular-query';

import {
  disguiseActionUrl,
  disguiseCollectionUrl,
  disguiseItemUrl,
  encodeDisguiseContainer,
  type DisguiseContainer,
} from '@/lib/disguises/container';
import { disguiseRequest } from '@/lib/disguises/request';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { refreshUnlessRealtime } from '@/lib/query/refresh-unless-realtime';
import type { DisguiseCreateBody, DisguiseUpdateBody, DisguiseWithOrigin } from '@/lib/schemas/disguise.types';
import { disguiseHeldMailUrl, fetchHeldMail, type HeldLetter } from '@/lib/ui/disguises/held-mail';

import { readReactive, type Reactive } from '../../data/reactive';
import { injectItemFolderMutations, injectItemFolders, itemFolderRefreshKeys, type ItemFolders } from '../item-browser/item-folders';

const NO_DISGUISES: DisguiseWithOrigin[] = [];
const NO_LETTERS: HeldLetter[] = [];

export interface DisguiseList {
  readonly disguises: Signal<DisguiseWithOrigin[]>;
  readonly loading: Signal<boolean>;
}

/** One shelf's disguises. A null container skips the read. */
export function injectDisguiseList(
  container: Reactive<DisguiseContainer | null>,
  options: Reactive<{ includeArchived: boolean }>,
): DisguiseList {
  const query = injectQuery(() => {
    const at = readReactive(container);
    const { includeArchived } = readReactive(options);
    return {
      queryKey: queryKeys.disguises.list(at ? encodeDisguiseContainer(at) : 'none', { includeArchived }),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const url = `${disguiseCollectionUrl(at as DisguiseContainer)}${includeArchived ? '?includeArchived=true' : ''}`;
        const data = await apiFetch<{ disguises?: DisguiseWithOrigin[] }>(url, { signal });
        return data?.disguises ?? [];
      },
      enabled: at !== null,
    };
  });
  return { disguises: computed(() => query.data() ?? NO_DISGUISES), loading: query.isLoading };
}

/** One shelf's folder tree. */
export function injectDisguiseFolders(container: Reactive<DisguiseContainer | null>): ItemFolders {
  return injectItemFolders('disguises', container);
}

export interface HeldMail {
  readonly letters: Signal<HeldLetter[]>;
  readonly loading: Signal<boolean>;
}

/** The letters waiting for one disguise. A null container or id skips the read. */
export function injectDisguiseHeldMail(
  container: Reactive<DisguiseContainer | null>,
  disguiseId: Reactive<string | null>,
): HeldMail {
  const query = injectQuery(() => {
    const at = readReactive(container);
    const id = readReactive(disguiseId);
    // eslint-disable-next-line @tanstack/query/exhaustive-deps -- container is left out: a disguise id names one disguise on one shelf, so the id alone keys its letters
    return {
      queryKey: queryKeys.disguises.heldMail(id ?? 'none'),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchHeldMail(at as DisguiseContainer, id as string, signal),
      enabled: at !== null && id !== null,
    };
  });
  return { letters: computed(() => query.data() ?? NO_LETTERS), loading: query.isLoading };
}

/** Discard one, several or all of a disguise's waiting letters. */
export function injectDiscardHeldMail(container: () => DisguiseContainer, disguiseId: () => string) {
  const queryClient = inject(QueryClient);
  const mutation = injectMutation(() => {
    const at = container();
    const id = disguiseId();
    return {
      mutationFn: (ids: string[] | 'all') =>
        disguiseRequest<{ discarded?: number }>(disguiseHeldMailUrl(at, id, 'discard-held-mail'), 'POST', { ids }),
      onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.disguises.heldMail(id) }),
    };
  });
  return { discard: (ids: string[] | 'all') => mutation.mutateAsync(ids), pending: mutation.isPending };
}

interface DisguiseWrite {
  url: string;
  method: string;
  body?: unknown;
}

/** Every disguise and folder write, each against a container named per call. */
export function injectDisguiseMutations() {
  const queryClient = inject(QueryClient);
  const folders = injectItemFolderMutations('disguises');
  const mutation = injectMutation(() => ({
    mutationFn: ({ url, method, body }: DisguiseWrite) => disguiseRequest<Record<string, unknown>>(url, method, body),
    onSettled: () => refreshUnlessRealtime(queryClient, itemFolderRefreshKeys('disguises')),
  }));
  const run = (write: DisguiseWrite) => mutation.mutateAsync(write);
  const disguise = async (write: DisguiseWrite) => (await run(write))['disguise'] as DisguiseWithOrigin;

  return {
    pending: computed(() => mutation.isPending() || folders.pending()),
    create: (container: DisguiseContainer, body: DisguiseCreateBody) =>
      disguise({ url: disguiseCollectionUrl(container), method: 'POST', body }),
    update: (container: DisguiseContainer, disguiseId: string, body: DisguiseUpdateBody) =>
      disguise({ url: disguiseItemUrl(container, disguiseId), method: 'PUT', body }),
    remove: async (container: DisguiseContainer, disguiseId: string) => {
      const result = await run({ url: disguiseItemUrl(container, disguiseId), method: 'DELETE' });
      // The disguise's held mail went with it; that has no topic.
      queryClient.removeQueries({ queryKey: queryKeys.disguises.heldMail(disguiseId) });
      return result;
    },
    duplicate: (container: DisguiseContainer, disguiseId: string) =>
      disguise({ url: disguiseActionUrl(container, 'duplicate'), method: 'POST', body: { disguiseId } }),
    copyFromCharacter: (container: DisguiseContainer, body: { characterId: string; name?: string; folder?: string }) =>
      disguise({ url: disguiseActionUrl(container, 'copy-from-character'), method: 'POST', body }),
    createFolder: folders.createFolder,
    renameFolder: folders.renameFolder,
    deleteFolder: folders.deleteFolder,
    fileItems: folders.fileItems,
    transfer: ({ action, ...body }: { action: 'move' | 'copy'; disguiseId: string; from: DisguiseContainer; to: DisguiseContainer }) =>
      disguise({ url: `/api/v1/disguises?action=${action}-to-tier`, method: 'POST', body }),
  };
}

export type DisguiseMutations = ReturnType<typeof injectDisguiseMutations>;
