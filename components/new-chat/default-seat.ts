/**
 * The default seat rule of the New Chat dialog: who the operator chats as
 * when they have not said. Asked only in *Chat as* mode, with no seat played,
 * and never for a continuation (which brings its own seats). In order:
 *
 * 1. Cast members with "You play this character" on are ticked.
 * 2. Otherwise, a cast of exactly one character with a default partner: the
 *    partner joins the cast, ticked.
 * 3. Otherwise, the instance's only "You play this character" character (the
 *    roster leaves archived ones out) joins the cast, ticked.
 * 4. Otherwise nothing: the operator chooses.
 *
 * The partner and the flag are read from the live roster, not the seat's
 * snapshot, so a seed taken from a stale cached row is corrected when the
 * roster refreshes (#466). A character the operator removed from the cast
 * (`dismissed`) is never added back.
 *
 * Pure and client-safe.
 *
 * @module components/new-chat/default-seat
 */

import type { Character, SelectedCharacter } from './types'

export type DefaultSeatPlan =
  | { kind: 'tick'; characterIds: string[] }
  | { kind: 'add'; character: Character }
  | null

export function defaultSeatPlan(
  cast: readonly SelectedCharacter[],
  roster: readonly Character[],
  dismissed: ReadonlySet<string> = new Set(),
): DefaultSeatPlan {
  if (cast.length === 0) return null
  const live = (c: Character) => roster.find((r) => r.id === c.id) ?? c
  const inCast = new Set(cast.map((sc) => sc.character.id))

  const personas = cast.filter((sc) => live(sc.character).controlledBy === 'user')
  if (personas.length > 0) return { kind: 'tick', characterIds: personas.map((sc) => sc.character.id) }

  if (cast.length === 1) {
    const partnerId = live(cast[0].character).defaultPartnerId
    const partner = partnerId ? roster.find((c) => c.id === partnerId) : undefined
    if (partner && !inCast.has(partner.id) && !dismissed.has(partner.id)) return { kind: 'add', character: partner }
  }

  const sole = roster.filter((c) => c.controlledBy === 'user')
  if (sole.length === 1 && !inCast.has(sole[0].id) && !dismissed.has(sole[0].id)) return { kind: 'add', character: sole[0] }

  return null
}
