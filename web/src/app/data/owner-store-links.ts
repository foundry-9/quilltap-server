/**
 * The document stores linked to a project or a group, and the writes that
 * link and unlink them. The port of `lib/hooks/use-owner-store-links.ts`.
 *
 * Both owners answer from one server route factory, so the client has one
 * function: `injectOwnerStores` is the one read of
 * `/api/v1/{projects|groups}/{id}/mount-points` (keyed `projects.stores(id)` /
 * `groups.stores(id)`), and `injectOwnerStoreLinks` adds the store list for
 * the picker and the two writes. A link or unlink refreshes the owner's list
 * and the store's own reads (the Scriptorium shows where a store is linked).
 */

import { computed, inject, type Signal } from '@angular/core';
import { injectMutation, injectQuery, QueryClient } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import {
  ownerStoresKey,
  ownerStoresUrl,
  type OwnerStoresResponse,
  type StoreOwner,
  type StoreOwnerKind,
} from '@/lib/query/entity-lists';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectDocumentStores } from './document-stores';
import { readReactive, type Reactive } from './reactive';

export type { OwnerStoresResponse, StoreOwner, StoreOwnerKind } from '@/lib/query/entity-lists';

/** The owner's linked stores, envelope and all. Gated off while `owner.id` is empty. */
export function injectOwnerStores<S = { id: string; name: string }>(owner: Reactive<StoreOwner>) {
  return injectQuery(() => {
    const current = readReactive(owner);
    return {
      queryKey: ownerStoresKey(current),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<OwnerStoresResponse<S>>(ownerStoresUrl(current), { signal }),
      enabled: !!current.id,
    };
  });
}

export interface OwnerStoreLinks<S> {
  /** Stores linked to the owner. */
  linkedStores: Signal<S[]>;
  /** Every store, for the picker. */
  allStores: Signal<S[]>;
  loading: Signal<boolean>;
  /** Link a store; resolves false (and logs) on failure. */
  linkStore: (mountPointId: string) => Promise<boolean>;
  /** Unlink a store; resolves false (and logs) on failure. */
  unlinkStore: (mountPointId: string) => Promise<boolean>;
}

const NO_STORES: never[] = [];

export function injectOwnerStoreLinks<S = { id: string; name: string }>(
  kind: Reactive<StoreOwnerKind>,
  id: Reactive<string>,
): OwnerStoreLinks<S> {
  const owner = computed<StoreOwner>(() => ({ kind: readReactive(kind), id: readReactive(id) }));
  const queryClient = inject(QueryClient);
  const linked = injectOwnerStores<S>(owner);
  const all = injectDocumentStores<S>();

  // The owner as of the write, so a refresh lands on the list that was written.
  const settle = (written: StoreOwner, mountPointId: string) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ownerStoresKey(written) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.store(mountPointId) }),
    ]);

  const link = injectMutation(() => ({
    mutationFn: ({ owner: target, mountPointId }: { owner: StoreOwner; mountPointId: string }) =>
      apiFetch(ownerStoresUrl(target), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mountPointId }),
      }),
    onSuccess: (_data: unknown, { owner: target, mountPointId }: { owner: StoreOwner; mountPointId: string }) =>
      settle(target, mountPointId),
  }));

  const unlink = injectMutation(() => ({
    mutationFn: ({ owner: target, mountPointId }: { owner: StoreOwner; mountPointId: string }) =>
      apiFetch(`${ownerStoresUrl(target)}?mountPointId=${encodeURIComponent(mountPointId)}`, { method: 'DELETE' }),
    onSuccess: (_data: unknown, { owner: target, mountPointId }: { owner: StoreOwner; mountPointId: string }) =>
      settle(target, mountPointId),
  }));

  const run = async (
    write: (variables: { owner: StoreOwner; mountPointId: string }) => Promise<unknown>,
    verb: string,
    mountPointId: string,
  ): Promise<boolean> => {
    const target = owner();
    try {
      await write({ owner: target, mountPointId });
      return true;
    } catch (err) {
      console.error(`injectOwnerStoreLinks: ${verb} error`, {
        owner: target.kind,
        ownerId: target.id,
        mountPointId,
        error: getErrorMessage(err),
      });
      return false;
    }
  };

  return {
    linkedStores: computed(() => linked.data()?.mountPoints ?? NO_STORES),
    allStores: computed(() => all.data() ?? NO_STORES),
    loading: computed(() => linked.isLoading() || all.isLoading()),
    linkStore: (mountPointId) => run(link.mutateAsync, 'link', mountPointId),
    unlinkStore: (mountPointId) => run(unlink.mutateAsync, 'unlink', mountPointId),
  };
}
