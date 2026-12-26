/**
 * The reserved keywords that say how an extracted memory came to be, and what
 * they decide: which rows stay when the line they are stamped with is
 * rewritten.
 *
 * A turn's own memories, an automatic episode and a memory drawn from a longer
 * stretch are all AUTO rows stamped with one message. Only a word in the
 * `keywords` list tells them apart, so no column is needed. The same list is
 * ordinary text a person, a character or a search and replace may rewrite, so
 * every edit puts the row's own marker back ({@link keepOriginKeywords}, called
 * by `updateMemory`), and the memory editor does not show it.
 *
 * Other words Quilltap writes into the list are not markers of origin and stay
 * editable: the targeting tags, `STATED_PARTICULARS_KEYWORD`, and the
 * `resolved` consolidation adds, which only lowers a row's rank. Losing one of
 * those never removes a memory, and a person may well want it gone.
 *
 * Pure and client-safe.
 *
 * @module memory/origin-keywords
 */

import type { Memory } from '@/lib/schemas/types'

/**
 * The reserved keyword every memory of the `other-fold` pass is stored with.
 * Such a row is drawn from a whole stretch and only stamped with its
 * observer's last line there, and nothing else on it tells it from a turn
 * memory. Written only by the pass (`lib/memory/extraction/passes/other-fold.ts`);
 * read by {@link isFoldMemory}, so editing that line does not retire it. Not a
 * targeting tag, and left out of recalled lines (`humanKeywords`). Fold
 * memories stored before 5.0.1 do not have it. Neither does a turn memory that
 * took in a fold candidate's details before 5.0.2; since then such a candidate
 * gets a row of its own (`decideAdmission`, `line-bound`).
 */
export const FOLD_MEMORY_KEYWORD = 'from a stretch'

/**
 * The reserved keyword every automatic episode (the `episode-fold` pass) is
 * stored with. Nothing else on the row tells an episode from a per-turn EVENT
 * memory — both are `kind: 'episodic'`, `source: 'AUTO'` — and a scene close
 * retires the episodes inside its stretch, never the events
 * (`episodesInsideStretch`, `lib/scene-close/pass.ts`).
 */
export const AUTOMATIC_EPISODE_KEYWORD = 'automatic episode'

const ORIGIN_KEYWORDS: ReadonlySet<string> = new Set([FOLD_MEMORY_KEYWORD, AUTOMATIC_EPISODE_KEYWORD])

const normalized = (word: string): string => word.trim().toLowerCase()

/** Is this keyword a marker of origin, however it is spaced or capitalized? */
export function isOriginKeyword(word: string): boolean {
  return ORIGIN_KEYWORDS.has(normalized(word))
}

/** A keyword list as a person edits it: the markers of origin left out. */
export function withoutOriginKeywords(keywords: readonly string[] | null | undefined): string[] {
  return (keywords ?? []).filter((word) => !isOriginKeyword(word))
}

/**
 * The keywords an edit may store: `next`, with exactly the markers of origin
 * the row already has. One `next` leaves out is added at the end, one the row
 * lacks is dropped, and one repeated or respelled is stored once as it was.
 */
export function keepOriginKeywords(
  existing: readonly string[] | null | undefined,
  next: readonly string[],
): string[] {
  const owed = new Map<string, string>()
  for (const word of existing ?? []) {
    if (isOriginKeyword(word) && !owed.has(normalized(word))) owed.set(normalized(word), word)
  }
  const kept: string[] = []
  for (const word of next) {
    if (!isOriginKeyword(word)) {
      kept.push(word)
      continue
    }
    const stored = owed.get(normalized(word))
    if (stored === undefined) continue
    kept.push(stored)
    owed.delete(normalized(word))
  }
  return [...kept, ...owed.values()]
}

/** What the questions below read, of a stored row or of a candidate on its way in. */
type OriginFields = Partial<Pick<Memory, 'kind' | 'source' | 'sceneCloseId'>> & { keywords?: readonly string[] | null }

/** Whether a row was formed by the `other-fold` pass and carries its marker (rows older than 5.0.1 do not). */
export function isFoldMemory(memory: Pick<OriginFields, 'source' | 'keywords'>): boolean {
  return memory.source === 'AUTO' && (memory.keywords ?? []).includes(FOLD_MEMORY_KEYWORD)
}

/** Whether a row is an automatic episode (the `episode-fold` pass), not a per-turn EVENT memory. */
export function isAutomaticEpisode(memory: OriginFields): boolean {
  return memory.kind === 'episodic' && memory.source === 'AUTO' && !memory.sceneCloseId
    && (memory.keywords ?? []).includes(AUTOMATIC_EPISODE_KEYWORD)
}

/**
 * Whether a memory stamped with a line stays when that line is rewritten.
 * Extracting the turn again forms none of these anew, so retiring one would
 * lose it for good:
 *  - what a person settled: a keystone, or a memory of a closed scene (the
 *    operator confirmed its text, and it is stamped with the scene's last line);
 *  - an automatic episode, written from a whole stretch and only stamped with
 *    its last line;
 *  - a fold memory of another character, drawn from a stretch in the same way.
 */
export function outlivesItsLine(
  memory: OriginFields & Partial<Pick<Memory, 'keystone'>>,
): boolean {
  return memory.keystone === true || !!memory.sceneCloseId || isAutomaticEpisode(memory) || isFoldMemory(memory)
}

/**
 * Whether rewriting the line a row is stamped with retires the row: an
 * extracted memory of that line and nothing more. Whatever is folded into such
 * a row goes with it.
 */
export function isLineBound(
  memory: OriginFields & Partial<Pick<Memory, 'sourceMessageId' | 'keystone'>>,
): boolean {
  return memory.source === 'AUTO' && !!memory.sourceMessageId && !outlivesItsLine(memory)
}
