/**
 * Fragment linking: tie an episodic memory to the holder's per-turn fragments
 * from the messages it was drawn from. Shared by the automatic episode pass
 * (`passes/episode-fold.ts`) and a scene close's `scene-close` pass
 * (`lib/scene-close/pass.ts`). Links are written only through `linkBothWays`.
 *
 * @module memory/extraction/fragments
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { linkBothWays } from '../admission'

/** Cap on fragment links attached to one episode (per character). */
export const MAX_FRAGMENT_LINKS = 8

/**
 * Link a character's per-turn fragments from the stretch to its episode. Links
 * are deltas against the rows at commit (bug 231); only pairs not already
 * linked on both sides are written. The admitted row's `relatedMemoryIds` is
 * the post-link row, so links admission made are kept (bug 26). Episodes this
 * run wrote (or a close's other memories) are siblings, not fragments
 * (finding 10): pass them in `writtenEpisodeIds`.
 */
export async function linkFragments(
  characterId: string,
  episodeId: string,
  episodeLinks: readonly string[],
  windowMessageIds: string[],
  writtenEpisodeIds: ReadonlySet<string>,
): Promise<number> {
  const found = await getRepositories().memories.findByCharacterAndSourceMessageIds(characterId, windowMessageIds)
  const fragments = found.filter(f => !writtenEpisodeIds.has(f.id) && f.id !== episodeId).slice(0, MAX_FRAGMENT_LINKS)
  if (fragments.length === 0) return 0
  const existing = new Set(episodeLinks)
  const newlyLinked = fragments.filter(f => !(f.relatedMemoryIds ?? []).includes(episodeId))
  const linkTo = fragments
    .map(f => f.id)
    .filter(id => !existing.has(id) || newlyLinked.some(f => f.id === id))
  if (linkTo.length > 0) await linkBothWays(characterId, episodeId, linkTo)
  logger.debug('[Memory] Episode fragments linked', {
    characterId,
    episodeId,
    fragments: fragments.length,
    newlyLinked: newlyLinked.length,
  })
  return newlyLinked.length
}
