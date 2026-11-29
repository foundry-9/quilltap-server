'use client'

/**
 * One wardrobe container's own collection, read through TanStack Query.
 *
 * A single-container read: a character's vault, Quilltap General, a project's
 * store or a group's store, exactly as its `Wardrobe/` folder holds it. The
 * key is `queryKeys.wardrobe.list(encodeWardrobeContainer(container), {
 * includeArchived })`, so every list sits under `queryKeys.wardrobe.all` and
 * one prefix invalidation after a mutation reaches them all. Each item carries
 * the `origin` (and `wear`) the server attached; nothing is merged here. A
 * character's merged view is the server's (`useCharacterWardrobeItems`).
 *
 * No polling: every write through a wardrobe location publishes the
 * `wardrobe` realtime topic, which refreshes these lists
 * (`lib/realtime/topic-map.ts`); they also refresh on invalidation after this
 * client's own mutations and on remount.
 *
 * @module lib/hooks/use-wardrobe-tier
 */

import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { apiFetch } from '@/lib/query/fetcher'
import {
  encodeWardrobeContainer,
  wardrobeCollectionUrl,
  type WardrobeContainer,
  type WardrobeItemWithOrigin,
} from '@/lib/wardrobe/wardrobe-container'
import type { WearAnnotated } from '@/lib/wardrobe/wear-display'

/** An item as a wardrobe collection read returns it. */
export type TierItem = WardrobeItemWithOrigin & WearAnnotated

export interface UseWardrobeTierOptions {
  /** Ask the server for archived items too (flagged, not hidden). */
  includeArchived?: boolean
  /** Skip the read entirely (the tier isn't needed yet). */
  enabled?: boolean
}

export interface UseWardrobeTierResult {
  /** The tier's items, or undefined until the read lands (or when it failed / is disabled). */
  items: TierItem[] | undefined
  /** True while the first read for this key is in flight. */
  loading: boolean
  /** True once a read for this key has settled, successfully or not. */
  fetched: boolean
  refetch: () => Promise<unknown>
}

export function useWardrobeTier(
  container: WardrobeContainer | null,
  opts?: UseWardrobeTierOptions,
): UseWardrobeTierResult {
  const includeArchived = opts?.includeArchived === true
  const enabled = container !== null && opts?.enabled !== false
  const containerKey = container ? encodeWardrobeContainer(container) : 'none'
  const url = container ? wardrobeCollectionUrl(container, { includeArchived }) : ''

  // `url` is a pure function of `containerKey` + `includeArchived`, both in the key.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- url is left out: it is a pure function of containerKey and includeArchived, both in the key
  const query = useQuery({
    queryKey: queryKeys.wardrobe.list(containerKey, { includeArchived }),
    queryFn: async ({ signal }) => {
      const data = await apiFetch<{ wardrobeItems?: TierItem[] }>(url, { signal })
      return data?.wardrobeItems ?? []
    },
    enabled,
  })

  const error = query.error
  useEffect(() => {
    if (error) console.warn('[useWardrobeTier] Failed to load wardrobe tier', { containerKey, error })
  }, [error, containerKey])

  return {
    items: query.data,
    loading: enabled && query.isLoading,
    fetched: enabled && query.isFetched,
    refetch: query.refetch,
  }
}
