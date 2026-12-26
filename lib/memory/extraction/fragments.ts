/**
 * Fragment linking: tie an episodic memory to the holder's per-turn fragments
 * from the messages it was drawn from. Shared by the automatic episode pass
 * (`passes/episode-fold.ts`) and a scene close's `scene-close` pass
 * (`lib/scene-close/pass.ts`). Links are written only through `linkBothWays`,
 * in the parent and at once, as the episode itself was: the episode's stretch
 * is not read again, so links dropped with a failed job would never be made
 * (#1119).
 *
 * @module memory/extraction/fragments
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { isJobChild } from '@/lib/process/runtime'
import { askMemoryHost, linkBothWays, withAdmissionLock } from '../admission'

/** Cap on fragment links attached to one episode (per character). */
export const MAX_FRAGMENT_LINKS = 8

/** What to link. Plain data: it may cross the host-RPC wire. */
export interface LinkFragmentsRequest {
  characterId: string
  episodeId: string
  /** The episode row's `relatedMemoryIds` as admission left it. */
  episodeLinks: string[]
  windowMessageIds: string[]
  writtenEpisodeIds: string[]
}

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
  const request: LinkFragmentsRequest = {
    characterId,
    episodeId,
    episodeLinks: [...episodeLinks],
    windowMessageIds,
    writtenEpisodeIds: [...writtenEpisodeIds],
  }
  if (!isJobChild()) return linkFragmentsOnHost(request)
  logger.debug('[Memory] Job child: asking the parent to link an episode to its fragments', { characterId, episodeId })
  return askMemoryHost<number>('linkFragments', request)
}

/** The parent's half of {@link linkFragments} (the host-RPC entry point), under admission's per-character lock. */
export function linkFragmentsOnHost(request: LinkFragmentsRequest): Promise<number> {
  return withAdmissionLock(request.characterId, () => linkFragmentRows(request))
}

async function linkFragmentRows(request: LinkFragmentsRequest): Promise<number> {
  const { characterId, episodeId, episodeLinks, windowMessageIds } = request
  const siblings = new Set([...request.writtenEpisodeIds, episodeId])
  const found = await getRepositories().memories.findByCharacterAndSourceMessageIds(characterId, windowMessageIds)
  const fragments = found.filter(f => !siblings.has(f.id)).slice(0, MAX_FRAGMENT_LINKS)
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
