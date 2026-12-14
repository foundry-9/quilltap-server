/**
 * The outward door's types — pure and client-safe.
 *
 * An {@link OutwardCharacter} is one character as one viewer may know them
 * from outside: name, aliases, pronouns, age, public progressions, identity,
 * description, physical description and portrait. It is branded, and only the
 * door makes one (`brand.ts`), so the compiler refuses a hydrated `Character`
 * anywhere a reader is meant to take the outward view. It carries no vault
 * pointer: a reader that used to follow the character into the vault cannot do
 * it by accident.
 *
 * Design of record: `docs/developer/features/complete/disguises.md` (Phase 0).
 *
 * @module characters/outward/types
 */

import type { PhysicalDescription, Pronouns } from '@/lib/schemas/character.types'

declare const outward: unique symbol

/** One character as one viewer may know them from outside. Only the door makes one. */
export interface OutwardCharacter {
  readonly [outward]: true
  /** The character this is known to be, to this viewer. Null for someone they cannot place. */
  knownCharacterId: string | null
  name: string
  /**
   * The character's title, for a viewer who knows who this is. A disguise has
   * none of its own: one the viewer is in on shows the wearer's, one it is not
   * shows none.
   */
  title: string | null
  aliases: string[]
  pronouns: Pronouns | null
  /** Already computed on the instance calendar. */
  age: number | null
  /** Already rendered, third person. */
  publicProgressions: string[]
  identity: string | null
  description: string | null
  physicalDescription: PhysicalDescription | null
  portraitImageId: string | null
  controlledBy: 'llm' | 'user'
}

/** The fields of an {@link OutwardCharacter}, before the door brands them. */
export type OutwardFields = Omit<OutwardCharacter, typeof outward>

/** Who is looking. Every reader names one; today every viewer gets every outward fact. */
export type OutwardViewer =
  /** One character's own context. */
  | { kind: 'seat'; participantId: string }
  /** Anything the room shares: summary, title, scene, backdrop, archive. */
  | { kind: 'room' }
  /** The Salon UI and operator-only surfaces. */
  | { kind: 'operator' }

export const ROOM_VIEWER: OutwardViewer = { kind: 'room' }
export const OPERATOR_VIEWER: OutwardViewer = { kind: 'operator' }

export function seatViewer(participantId: string): OutwardViewer {
  return { kind: 'seat', participantId }
}
