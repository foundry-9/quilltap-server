/**
 * The Atlas's client data: one tier's entries and folders, the overlap
 * notices the editor shows, a card's lorebook and the profile Brahma drafts
 * with, each a query under `queryKeys.atlas`, with the writes as mutations.
 * The port of `lib/hooks/use-atlas.ts`. (An entry's pictures are read by the
 * shared pictures section.)
 *
 * No polling: the lists, folders and overlaps refetch on the `atlas` realtime
 * topic, which every entry or folder write publishes. A write refreshes what
 * it changed itself only while the socket is down.
 *
 * Every write rejects with an `AtlasRequestError` carrying the server's
 * refusal `code` (`NAME_TAKEN`, …), so a surface can say something readable.
 *
 * Every `inject…` function is called in an injection context, and follows the
 * signals its arguments read.
 */

import { computed, inject, type Signal } from '@angular/core';
import { injectMutation, injectQuery, QueryClient } from '@tanstack/angular-query';

import {
  GENERAL_ATLAS_CONTAINER,
  atlasActionUrl,
  atlasCollectionUrl,
  atlasEntryUrl,
  encodeAtlasContainer,
  type AtlasContainer,
} from '@/lib/atlas/container';
import type { AtlasEntryBody } from '@/lib/atlas/entry-draft';
import { atlasRequest } from '@/lib/atlas/request';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { refreshUnlessRealtime } from '@/lib/query/refresh-unless-realtime';
import type { AtlasEntryWithOrigin, AtlasOverlap } from '@/lib/schemas/atlas.types';
import type { CardLorebookSummary, LorebookImportResult, WorldInfoFile } from '@/lib/sillytavern/lorebook';

import { readReactive, type Reactive } from '../../data/reactive';
import { injectItemFolderMutations, injectItemFolders, itemFolderRefreshKeys, type ItemFolders } from '../item-browser/item-folders';

export type { AtlasEntryBody } from '@/lib/atlas/entry-draft';

/** The tier key a container's reads are cached under. */
const tierKeyOf = (container: AtlasContainer | null): string => (container ? encodeAtlasContainer(container) : 'none');

const NO_ENTRIES: AtlasEntryWithOrigin[] = [];
const NO_OVERLAPS: AtlasOverlap[] = [];

export interface AtlasList {
  readonly entries: Signal<AtlasEntryWithOrigin[]>;
  readonly loading: Signal<boolean>;
}

/** One tier's entries. A null container skips the read. */
export function injectAtlasList(
  container: Reactive<AtlasContainer | null>,
  options: Reactive<{ includeArchived: boolean }>,
): AtlasList {
  const query = injectQuery(() => {
    const at = readReactive(container);
    const { includeArchived } = readReactive(options);
    return {
      queryKey: queryKeys.atlas.list(tierKeyOf(at), { includeArchived }),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const url = `${atlasCollectionUrl(at as AtlasContainer)}${includeArchived ? '?includeArchived=true' : ''}`;
        const data = await apiFetch<{ entries?: AtlasEntryWithOrigin[] }>(url, { signal });
        return data?.entries ?? [];
      },
      enabled: at !== null,
    };
  });
  return { entries: computed(() => query.data() ?? NO_ENTRIES), loading: query.isLoading };
}

/** One tier's folder tree. */
export function injectAtlasFolders(container: Reactive<AtlasContainer | null>): ItemFolders {
  return injectItemFolders('atlas', container);
}

/**
 * The terms a tier's entries share with other reachable entries or with a
 * character's name or alias: the editor's non-blocking notices.
 */
export function injectAtlasOverlaps(container: Reactive<AtlasContainer | null>): Signal<AtlasOverlap[]> {
  const query = injectQuery(() => {
    const at = readReactive(container);
    return {
      queryKey: queryKeys.atlas.overlaps(tierKeyOf(at)),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const data = await apiFetch<{ overlaps?: AtlasOverlap[] }>(atlasActionUrl(at as AtlasContainer, 'overlaps'), { signal });
        return data?.overlaps ?? [];
      },
      enabled: at !== null,
    };
  });
  return computed(() => query.data() ?? NO_OVERLAPS);
}

/**
 * Whether a character's imported SillyTavern card carried a lorebook, and how
 * many of its entries are not yet in the character's tier. A null id (any
 * tier but a character's) skips the read.
 */
export function injectCardLorebook(characterId: Reactive<string | null>): Signal<CardLorebookSummary | null> {
  const query = injectQuery(() => {
    const id = readReactive(characterId);
    return {
      queryKey: queryKeys.atlas.cardLorebook(id ?? 'none'),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const data = await apiFetch<{ lorebook: CardLorebookSummary | null }>(
          atlasActionUrl({ scope: 'character', id: id as string }, 'card-lorebook'),
          { signal },
        );
        return data?.lorebook ?? null;
      },
      enabled: id !== null,
    };
  });
  return computed(() => query.data() ?? null);
}

/** The connection profile Brahma would draft with for a tier, or null. */
export function injectBrahmaProfileId(container: Reactive<AtlasContainer>): Signal<string | null> {
  const query = injectQuery(() => {
    const at = readReactive(container);
    return {
      queryKey: queryKeys.atlas.loreDefaults(tierKeyOf(at)),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ brahmaProfileId: string | null }>(
          atlasActionUrl(GENERAL_ATLAS_CONTAINER, 'lore-defaults', { scope: at.scope, id: at.id ?? null }),
          { signal },
        ),
    };
  });
  return computed(() => query.data()?.brahmaProfileId ?? null);
}

/** A tier's entries (one folder and those under it, when named) as a SillyTavern World Info file. */
export function fetchAtlasLorebookExport(container: AtlasContainer, folder: string | null) {
  return apiFetch<{ fileName: string; lorebook: WorldInfoFile; count: number }>(
    atlasActionUrl(container, 'export-lorebook', { folder: folder || null }),
  );
}

interface AtlasWrite {
  url: string;
  method: string;
  body?: unknown;
}

/** Every entry and folder write, each against a container named per call. */
export function injectAtlasMutations() {
  const queryClient = inject(QueryClient);
  const folders = injectItemFolderMutations('atlas');
  const mutation = injectMutation(() => ({
    mutationFn: ({ url, method, body }: AtlasWrite) => atlasRequest<Record<string, unknown>>(url, method, body),
    onSettled: () => refreshUnlessRealtime(queryClient, itemFolderRefreshKeys('atlas')),
  }));
  const run = (write: AtlasWrite) => mutation.mutateAsync(write);
  const entry = async (write: AtlasWrite) => (await run(write))['entry'] as AtlasEntryWithOrigin;
  const imported = async (write: AtlasWrite) => (await run(write))['result'] as LorebookImportResult;

  return {
    pending: computed(() => mutation.isPending() || folders.pending()),
    create: (container: AtlasContainer, body: AtlasEntryBody) =>
      entry({ url: atlasCollectionUrl(container), method: 'POST', body }),
    update: (container: AtlasContainer, entryId: string, body: AtlasEntryBody) =>
      entry({ url: atlasEntryUrl(container, entryId), method: 'PUT', body }),
    remove: (container: AtlasContainer, entryId: string) => run({ url: atlasEntryUrl(container, entryId), method: 'DELETE' }),
    duplicate: (container: AtlasContainer, entryId: string) =>
      entry({ url: atlasActionUrl(container, 'duplicate'), method: 'POST', body: { entryId } }),
    createFolder: folders.createFolder,
    renameFolder: folders.renameFolder,
    deleteFolder: folders.deleteFolder,
    fileItems: folders.fileItems,
    /** File a World Info file or character book (parsed JSON) in a tier. */
    importLorebook: (container: AtlasContainer, body: { lorebook: unknown; name?: string | null; folder?: string | null }) =>
      imported({ url: atlasActionUrl(container, 'import-lorebook'), method: 'POST', body }),
    /** File a character's imported card's own lorebook in that character's tier. */
    importCardLorebook: (characterId: string, body: { folder?: string | null }) =>
      imported({ url: atlasActionUrl({ scope: 'character', id: characterId }, 'import-card-lorebook'), method: 'POST', body }),
    transfer: ({ action, ...body }: { action: 'move' | 'copy'; entryId: string; from: AtlasContainer; to: AtlasContainer }) =>
      entry({ url: `/api/v1/atlas?action=${action}-to-tier`, method: 'POST', body }),
  };
}

export type AtlasMutations = ReturnType<typeof injectAtlasMutations>;
