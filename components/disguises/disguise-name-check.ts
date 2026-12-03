/**
 * The change-of-face dialog's name check, made before anything is sent: a
 * seat present who answers to the disguise's name (the server refuses it),
 * else characters elsewhere in the instance who do (the wearer becomes an
 * impostor). Pure.
 *
 * @module components/disguises/disguise-name-check
 */

import type { ReachableDisguise } from '@/lib/hooks/use-reachable-disguises'

/** Lower-cased, trimmed: how two names are compared. */
export function foldName(name: string): string {
  return name.trim().toLocaleLowerCase()
}

/** Every name a disguise answers to, folded. */
export function disguiseNames(disguise: Pick<ReachableDisguise, 'name' | 'aliases'>): Set<string> {
  return new Set([disguise.name, ...disguise.aliases].map(foldName).filter(Boolean))
}

/** A seat as the check reads it. */
export interface NameCheckSeat {
  participantId: string
  characterId: string
  name: string
}

/** A workspace character, as the impostor check reads it. */
export interface NameCheckCharacter {
  id: string
  name: string
  aliases?: string[] | null
}

export interface DisguiseNameCheck {
  /** The name a seat present already answers to, or null. */
  inRoom: string | null
  /** Characters not seated here who answer to the disguise's names. */
  impostorOf: string[]
}

export function checkDisguiseName(
  disguise: Pick<ReachableDisguise, 'name' | 'aliases'> | null,
  {
    seat,
    otherSeats,
    nameAt,
    characters,
  }: {
    /** The seat whose face changes. */
    seat: Pick<NameCheckSeat, 'characterId'>
    /** The other seats present. */
    otherSeats: readonly NameCheckSeat[]
    /** The disguise name a seat goes by now, or null. */
    nameAt: (participantId: string) => string | null
    characters: readonly NameCheckCharacter[]
  },
): DisguiseNameCheck {
  if (!disguise) return { inRoom: null, impostorOf: [] }
  const names = disguiseNames(disguise)
  const seatedIds = new Set([seat.characterId, ...otherSeats.map((s) => s.characterId)])
  for (const other of otherSeats) {
    const otherNames = [other.name, nameAt(other.participantId)].filter((n): n is string => !!n)
    const clash = otherNames.find((n) => names.has(foldName(n)))
    if (clash) return { inRoom: clash, impostorOf: [] }
  }
  const impostorOf = characters
    .filter((c) => !seatedIds.has(c.id))
    .filter((c) => [c.name, ...(c.aliases ?? [])].some((n) => names.has(foldName(n))))
    .map((c) => c.name)
  return { inRoom: null, impostorOf }
}
