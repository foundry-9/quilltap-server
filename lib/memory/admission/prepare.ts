/**
 * The safety nets a candidate row passes before it is embedded and decided.
 *
 *  - **Name presence.** An extracted (AUTO) row that claims to be about
 *    someone other than its holder, when that someone is never named in the
 *    text, was almost certainly mis-attributed by the model: the claim
 *    collapses to the holder. Hand-written rows keep their stated subject.
 *    The source chat's other characters are read too, so a name that is
 *    theirs ("Marie Red Cloud") is not taken for the subject's ("Marie"),
 *    and a disguise the subject wore that the holder was in on counts as
 *    the subject's name (extraction calls them "P (W in disguise)").
 *  - **Episodic fallback anchors.** When the extractor left out `entities` or
 *    `occurredAt`, the deterministic date and proper-noun regexes recover them
 *    from the text (a date phrase resolves against the source message's time on
 *    the instance calendar). Fills gaps only; hand-written rows pass untouched.
 *
 * Reads only (characters, the source chat), so it runs in whichever process
 * admits — the job child included — before the embedding is made.
 *
 * @module memory/admission/prepare
 */

import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { resolveAboutCharacterId } from '../about-character-resolution'
import { resolveWhenPhrase } from '../time/clock'
import { extractNovelDetails } from './novel-details'
import { disguiseNamesKnownTo } from '@/lib/disguises/memory-names'
import type { AdmissionRow } from './types'
import { getErrorMessage } from '@/lib/error-utils'
import { isReadFailure } from '@/lib/database/repository-errors'

/** Cap on regex-derived fallback entities so noise can't flood the column. */
const FALLBACK_ANCHOR_MAX_ENTITIES = 6

type SourceChat = { id: string; participants: Array<{ id: string; characterId?: string | null }> }

/**
 * The source chat, or null when there is none. One that cannot be read throws:
 * the text may name the subject by a disguise worn there.
 */
async function sourceChatOf(row: AdmissionRow): Promise<SourceChat | null> {
  if (!row.chatId) return null
  const chat = await getRepositories().chats.findById(row.chatId)
  return chat ? { id: chat.id, participants: chat.participants ?? [] } : null
}

/**
 * The source chat's characters other than the holder and the proposed
 * subject: the further people the text may name. Empty when there is no chat.
 * One character that cannot be read is left out; a database that does not
 * answer throws.
 */
async function otherCharactersOfChat(
  chat: SourceChat | null,
  exclude: ReadonlySet<string>,
): Promise<Array<{ name: string; aliases: string[] }>> {
  if (!chat) return []
  const repos = getRepositories()
  const ids = Array.from(
    new Set(
      chat.participants
        .map(p => p.characterId)
        .filter((id): id is string => !!id && !exclude.has(id)),
    ),
  )
  const characters = await Promise.all(ids.map(async id => {
    try {
      return await repos.characters.findById(id)
    } catch (error) {
      if (isReadFailure(error)) throw error
      logger.debug('[Admission] A character of the source chat cannot be read; left out of the name-presence check', {
        chatId: chat.id,
        characterId: id,
        error: getErrorMessage(error),
      })
      return null
    }
  }))
  return characters
    .filter((c): c is NonNullable<typeof c> => !!c)
    .map(c => ({ name: c.name, aliases: c.aliases ?? [] }))
}

/**
 * The names the subject went by in disguise that the holder was in on: the
 * extractor calls a disguised subject by the disguise's name ("P (W in
 * disguise)"), so those names name the subject too.
 */
async function subjectDisguiseNames(chat: SourceChat | null, subjectId: string, holderId: string): Promise<string[]> {
  if (!chat) return []
  return disguiseNamesKnownTo(chat, subjectId, holderId)
}

/** Collapse a mis-attributed AUTO subject to the holder. Never throws. */
export async function applyNamePresenceCheck(row: AdmissionRow, notes: string[] = []): Promise<AdmissionRow> {
  const proposed = row.aboutCharacterId
  if (!proposed || proposed === row.characterId) return row
  // Only second-guess AUTO-extracted attributions; MANUAL memories carry the
  // user's deliberate choice of about-target.
  if (row.source && row.source !== 'AUTO') return row
  try {
    const repos = getRepositories()
    const chat = await sourceChatOf(row)
    const [aboutChar, holderChar, others, disguiseNames] = await Promise.all([
      repos.characters.findById(proposed),
      repos.characters.findById(row.characterId),
      otherCharactersOfChat(chat, new Set([proposed, row.characterId])),
      subjectDisguiseNames(chat, proposed, row.characterId),
    ])
    if (disguiseNames.length > 0) {
      logger.debug('[Admission] Counting the subject\'s disguise names the holder knew', {
        holderCharacterId: row.characterId,
        proposedAboutCharacterId: proposed,
        names: disguiseNames.length,
      })
    }
    const resolution = resolveAboutCharacterId({
      holderCharacterId: row.characterId,
      holderCharacter: holderChar ? { name: holderChar.name, aliases: holderChar.aliases } : null,
      proposedAboutCharacterId: proposed,
      proposedAboutCharacter: aboutChar
        ? {
            name: aboutChar.name,
            aliases: [...(aboutChar.aliases ?? []), ...disguiseNames],
            controlledBy: aboutChar.controlledBy,
          }
        : null,
      others,
      text: `${row.summary || ''}\n${row.content || ''}`,
    })
    if (resolution.flipped) {
      notes.push(`subject ${proposed} not named in the text; recorded as a self memory`)
      logger.debug('[Admission] Name-presence check collapsed the subject to the holder', {
        holderCharacterId: row.characterId,
        proposedAboutCharacterId: proposed,
        othersConsidered: others.length,
        reason: resolution.reason ?? 'not-named',
      })
      return { ...row, aboutCharacterId: row.characterId }
    }
    return row
  } catch (error) {
    // Never block a memory write on the safety-net lookup.
    logger.warn('[Admission] Name-presence check failed; using proposed aboutCharacterId unchanged', {
      holderCharacterId: row.characterId,
      proposedAboutCharacterId: proposed,
      error: getErrorMessage(error),
    })
    return row
  }
}

/** Fill a missing `entities` / `occurredAt` on an AUTO row from its text. Never throws. */
export function applyEpisodicFallbackAnchors(row: AdmissionRow, timeZone: string): AdmissionRow {
  if (row.source && row.source !== 'AUTO') return row
  const needEntities = !row.entities || row.entities.length === 0
  const needOccurredAt = !row.occurredAt
  if (!needEntities && !needOccurredAt) return row

  try {
    const details = extractNovelDetails(row.content || '', '')
    const next = { ...row }

    if (needOccurredAt) {
      const anchorIso = row.sourceMessageTimestamp ?? new Date().toISOString()
      for (const detail of details) {
        const resolved = resolveWhenPhrase(detail, anchorIso, timeZone)
        if (resolved) {
          next.occurredAt = resolved
          break
        }
      }
    }

    if (needEntities) {
      // Proper-noun-shaped details only (skip the date/number/measure captures).
      const entities = details
        .filter(d => /^[A-Z]/.test(d) && !/\d/.test(d))
        .slice(0, FALLBACK_ANCHOR_MAX_ENTITIES)
      if (entities.length > 0) next.entities = entities
    }

    return next
  } catch {
    // Deterministic fallback must never block a write.
    return row
  }
}
