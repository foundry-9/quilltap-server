/**
 * A disguise's outfit: the wardrobe references it carries, and the pieces the
 * picker offers. Shared by the React and the Angular Disguises. Client-safe:
 * pure.
 *
 * @module lib/ui/disguises/outfit
 */

import { DISGUISE_OUTFIT_MAX } from '@/lib/schemas/disguise.types'
import { foldName as fold } from '@/lib/utils/fold-name'
import { compareTitles } from '@/lib/utils/title-sort'

/** Append `ref` unless it is empty, already present (any case) or past the cap. */
export function addOutfitRef(refs: readonly string[], ref: string): string[] {
  const term = ref.trim()
  if (!term || refs.length >= DISGUISE_OUTFIT_MAX || refs.some((r) => fold(r) === fold(term))) return [...refs]
  return [...refs, term]
}

/** A wardrobe's pieces on offer: the live ones, by title. */
export function liveSorted<T extends { title: string; archivedAt?: string | null }>(items: readonly T[] | undefined): T[] {
  return (items ?? []).filter((item) => !item.archivedAt).sort((a, b) => compareTitles(a.title, b.title))
}
