'use client'

/**
 * Unified character wardrobe loader.
 *
 * A character's wearable garments across every wardrobe tier, as one read of
 * the server's merge: `GET /api/v1/characters/[id]/wardrobe?shared=true`,
 * which answers exactly what `loadWearablePool` (`lib/wardrobe/pool.ts`) gives
 * the character —
 *   1. the character's personal vault items
 *   2. the shared wardrobe of every group the character belongs to
 *   3. the project's stores, official first then every linked store (when a
 *      `projectId` or `chatId` is given; the server resolves the chat's)
 *   4. the Quilltap General shared library
 *
 * Precedence is **character > group > project > general**. Without
 * `includeArchived`, archived items leave each tier before the shadowing, so
 * an archived personal copy never hides a live shared item with the same id.
 * With it, the full per-tier lists are shadowed as they stand. Both rules are
 * the pool's; nothing is merged here.
 *
 * The key is `queryKeys.wardrobe.pool(...)`, under `queryKeys.wardrobe.lists`,
 * so mutations' prefix invalidation and the `wardrobe` realtime topic refresh
 * it with every other wardrobe list.
 *
 * Used by the wardrobe dialog's character view, the chat-start outfit
 * composer (`OutfitSelector`), the item editor's component candidates, the
 * Workbench's character vantage and the Aurora Appearance card.
 *
 * @module lib/hooks/use-character-wardrobe-items
 */

import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { apiFetch } from '@/lib/query/fetcher'
import { characterWardrobePoolUrl } from '@/lib/wardrobe/wardrobe-container'
import type { TierItem } from '@/lib/hooks/use-wardrobe-tier'

export interface UseCharacterWardrobeItemsResult {
  /**
   * The merged pool. Each item carries the `origin` of the tier the server
   * found it in (the winning copy's) and its `wear` tally.
   */
  items: TierItem[]
  /** True while the first read for the current character is in flight. */
  loading: boolean
  /**
   * True once the read has settled for the current character — even when it
   * resolved to nothing. Lets callers tell "no items yet because we haven't
   * looked" apart from "looked, found none".
   */
  fetched: boolean
  /**
   * The project tier the server folded in (an explicit `projectId`, or the
   * one it resolved from `chatId`), or null when there is none.
   */
  projectId: string | null
}

export interface UseCharacterWardrobeItemsOptions {
  /** Project whose stores should be folded in (the project tier). */
  projectId?: string | null
  /** Chat whose project the server folds in when `projectId` isn't known directly. */
  chatId?: string | null
  /**
   * Fold archived garments into the result, flagged rather than hidden.
   * Default false.
   */
  includeArchived?: boolean
}

interface CharacterPoolResponse {
  projectId?: string | null
  wardrobeItems?: TierItem[]
}

const EMPTY: TierItem[] = []

export function useCharacterWardrobeItems(
  characterId: string | null | undefined,
  opts?: UseCharacterWardrobeItemsOptions,
): UseCharacterWardrobeItemsResult {
  const projectId = opts?.projectId ?? null
  // An explicit project wins; the chat is only sent when there is none.
  const chatId = projectId ? null : (opts?.chatId ?? null)
  const includeArchived = opts?.includeArchived === true
  const enabled = Boolean(characterId)

  const query = useQuery({
    queryKey: queryKeys.wardrobe.pool(characterId ?? 'none', { projectId, chatId, includeArchived }),
    queryFn: async ({ signal }) => {
      const url = characterWardrobePoolUrl(characterId as string, { projectId, chatId, includeArchived })
      const data = await apiFetch<CharacterPoolResponse>(url, { signal })
      return { projectId: data?.projectId ?? null, items: data?.wardrobeItems ?? EMPTY }
    },
    enabled,
  })

  const error = query.error
  useEffect(() => {
    if (error) console.warn('[useCharacterWardrobeItems] Failed to load the character wardrobe', { characterId, error })
  }, [error, characterId])

  return {
    items: enabled ? (query.data?.items ?? EMPTY) : EMPTY,
    loading: enabled && query.isLoading,
    fetched: enabled && query.isFetched,
    projectId: enabled ? (query.data?.projectId ?? projectId) : projectId,
  }
}
