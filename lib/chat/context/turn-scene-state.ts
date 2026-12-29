/**
 * Turn phase: the `## Current State` section of the Commonplace Book whisper.
 *
 * Reads the chat's stored scene, corrects each character's clothing line
 * against the live wardrobe where it has drifted, and collapses any character
 * the recipient was already shown unchanged. The time line appears only when
 * the Host is announcing time this turn.
 *
 * The emission cache (`chats.commonplaceSceneCache`) keys per recipient — the
 * responding participant in a multi-character chat, `__public__` otherwise
 * (those whispers are untargeted). When a recipient sees the same character
 * with the same action and clothing twice running, the character's block
 * collapses to `### Name — _unchanged_`, so the whisper does not re-establish
 * hundreds of tokens of unchanged wardrobe prose every turn. The cache is
 * written only once the whisper carrying the section has been posted
 * (`commit`): a section nobody was shown must not mark itself seen.
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { readOr } from '@/lib/database/repositories/read-or'
import { publicErrorMessage } from '@/lib/public-error-text'
import { parseStoredSceneState, type SceneState } from '@/lib/schemas/chat.types'
import { hashEquippedSlots, hasEquippedItems } from '@/lib/wardrobe/outfit-hash'
import { describeEquippedOutfitTitleOnly } from '@/lib/wardrobe/resolve-equipped'
import { formatCurrentSceneState, type SceneStateEmissionEntry } from './scene-state'
import { loadOutwardCast, ROOM_VIEWER } from '@/lib/characters/outward'
import { pickPhysicalDescription } from '@/lib/characters/physical-description'
import type { Wearing } from '@/lib/disguises/ledger'
import type { TierMounts } from '@/lib/mount-index/unread-tier'
import type { Character } from '@/lib/schemas/character.types'
import type { ChatMetadataBase, Provider } from '@/lib/schemas/types'

/** The cache key of an untargeted (single-character) recipient. */
const PUBLIC_RECIPIENT_KEY = '__public__'

type SceneCache = Record<string, Record<string, SceneStateEmissionEntry>>

export interface TurnSceneStateInput {
  chat: ChatMetadataBase
  provider: Provider
  /** The whisper scope: the responding participant, or null when untargeted. */
  targetParticipantId: string | null
  /** The Host's announced time, when time is announced this turn. */
  sceneTime: string | null
  /** The turn's project stores, for resolving wardrobe titles. */
  projectTier: () => Promise<TierMounts>
  warnings: string[]
}

export interface TurnSceneState {
  content: string
  tokens: number
  /** Record what this section showed its recipient. Never throws. */
  commit: () => Promise<void>
}

export async function buildTurnSceneState(input: TurnSceneStateInput): Promise<TurnSceneState> {
  const { chat } = input
  const cacheKey = input.targetParticipantId ?? PUBLIC_RECIPIENT_KEY
  const priorCache = (chat.commonplaceSceneCache ?? null) as SceneCache | null
  const empty: TurnSceneState = { content: '', tokens: 0, commit: async () => {} }

  try {
    const scene = await outwardSceneOverlay(chat, parseStoredSceneState(chat.sceneState))
    const liveClothing = await liveClothingOverrides(chat.id, scene, input.projectTier)
    const formatted = formatCurrentSceneState(
      scene,
      input.sceneTime,
      input.provider,
      liveClothing,
      new Map(Object.entries(priorCache?.[cacheKey] ?? {})),
    )
    const emitted = formatted.emittedByCharacter
    return {
      content: formatted.content,
      tokens: formatted.tokenCount,
      commit: async () => {
        if (emitted.size === 0) return
        try {
          const nextCache: SceneCache = { ...(priorCache ?? {}), [cacheKey]: Object.fromEntries(emitted) }
          await getRepositories().chats.update(chat.id, { commonplaceSceneCache: nextCache })
        } catch (error) {
          // Benign: the next whisper re-emits in full and resets the cache.
          logger.warn('[CommonplaceWhisper] Failed to persist scene-state cache', {
            chatId: chat.id,
            targetKey: cacheKey,
            error: getErrorMessage(error),
          })
        }
      },
    }
  } catch (error) {
    logger.warn('[CommonplaceWhisper] Failed to format the scene state', { error: getErrorMessage(error) })
    input.warnings.push(`Failed to format current scene state: ${publicErrorMessage(error)}`)
    return empty
  }
}

/**
 * The scene as the room sees it now. The tracker wrote each character's name
 * and appearance as the room saw them when it last ran. Where the seat's face
 * has changed since — a disguise put on, taken off or changed after the scene
 * was written — the entry is re-dressed from the cast and its old action is
 * dropped, so a change shows on the next turn without a second writer of
 * `sceneState`. Where the face is the one the scene was written under, an
 * entry whose stored name or body differs from the cast's is re-dressed and
 * its action stands; otherwise the stored entry stands untouched. A disguised
 * seat needs only the ledger for that, not its character. Never throws: when
 * the room cannot be read the scene is left out (null), because the stored one
 * may name a seat by the face it has since hidden.
 */
/** Whether two readings of a seat's wearing are the same face (both none, or the same wearing). */
function sameWearing(a: Wearing | null, b: Wearing | null): boolean {
  if (!a || !b) return a === b
  return a.disguiseId === b.disguiseId && a.from === b.from
}

async function outwardSceneOverlay(
  chat: ChatMetadataBase,
  scene: SceneState | null,
): Promise<SceneState | null> {
  if (!scene || scene.characters.length === 0) return scene
  try {
    const wanted = [...new Set(scene.characters.map(c => c.characterId).filter((id): id is string => !!id))]
    if (wanted.length === 0) return scene
    const rows: Character[] = await readOr([], () => getRepositories().characters.findByIds(wanted), 'the scene names a disguised seat from the ledger alone')
    const real = new Map(rows.map(c => [c.id, c]))
    const cast = await loadOutwardCast(chat, ROOM_VIEWER, { characters: real, charactersOnly: true })
    const ledger = cast.ledger
    const seats = cast.seated().filter(s => !!s.participant.characterId)
    const outwardByCharacterId = new Map(seats.map(s => [s.participant.characterId as string, s.outward] as const))
    const seatIdByCharacterId = new Map(seats.map(s => [s.participant.characterId as string, s.participant.id] as const))
    let overlaid = 0
    let faceChanged = 0
    const characters = scene.characters.map(entry => {
      const character = real.get(entry.characterId)
      const outward = outwardByCharacterId.get(entry.characterId)
      if (!outward) return entry
      const outwardAppearance = pickPhysicalDescription(outward.physicalDescription, 'scene')
      const seatId = seatIdByCharacterId.get(entry.characterId)
      if (seatId && !sameWearing(ledger.wearingAt(seatId, scene.updatedAt), ledger.currentWearing(seatId))) {
        // The scene was written under another face. Its action is that face's,
        // told under that face's name; to the room the face it sees now has
        // done nothing yet, so the old telling is dropped (rule 2).
        overlaid++
        faceChanged++
        return { ...entry, characterName: outward.name, appearance: outwardAppearance || null, action: '' }
      }
      const next = { ...entry }
      let changed = false
      if (outward.name !== (character?.name ?? entry.characterName)) {
        next.characterName = outward.name
        changed = true
      }
      if (outwardAppearance !== (character ? pickPhysicalDescription(character.physicalDescription, 'scene') : entry.appearance)) {
        next.appearance = outwardAppearance || null
        changed = true
      }
      if (!changed) return entry
      overlaid++
      return next
    })
    logger.debug('[CommonplaceWhisper] Scene-state outward overlay', {
      chatId: chat.id,
      entries: scene.characters.length,
      overlaid,
      faceChanged,
    })
    return overlaid > 0 ? { ...scene, characters } : scene
  } catch (error) {
    logger.warn('[CommonplaceWhisper] Failed to overlay the room cast on the scene state; the scene is left out', {
      chatId: chat.id,
      error: getErrorMessage(error),
    })
    return null
  }
}

/**
 * Clothing lines that must override the scene's cached ones.
 *
 * The scene-state tracker keeps a concise clothing summary per character
 * (`c.clothing`), keyed by the equipped-outfit hash it was derived from
 * (`c.clothingHash`). It runs only at turn boundaries, so the summary can lag
 * a mid-turn wardrobe edit or `wardrobe_*` call. Where the live hash differs,
 * the override is a concise title-only description — never the verbose
 * per-item prose; where it matches, or nothing is equipped, the cached summary
 * stands.
 */
async function liveClothingOverrides(
  chatId: string,
  scene: SceneState | null,
  projectTier: () => Promise<TierMounts>,
): Promise<Map<string, string>> {
  const overrides = new Map<string, string>()
  if (!scene || scene.characters.length === 0) return overrides

  const repos = getRepositories()
  await Promise.all(scene.characters.map(async c => {
    if (!c.characterId) return
    try {
      const equippedSlots = await repos.chats.getEquippedOutfitForCharacter(chatId, c.characterId)
      if (!equippedSlots || !hasEquippedItems(equippedSlots)) return
      if (hashEquippedSlots(equippedSlots) === (c.clothingHash ?? null)) return
      // Group stores follow each character's own memberships, so only the
      // project tier can come from the turn's pool.
      const description = await describeEquippedOutfitTitleOnly(
        repos,
        c.characterId,
        equippedSlots,
        await projectTier(),
      )
      if (description) overrides.set(c.characterId, description)
    } catch (error) {
      logger.warn('Failed to read live wardrobe for scene-state clothing override', {
        chatId,
        characterId: c.characterId,
        error: getErrorMessage(error),
      })
    }
  }))
  return overrides
}
