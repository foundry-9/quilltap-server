/**
 * `outwardOf` — one character's outward facts, outside any chat, or as the
 * door's base projection inside one.
 *
 * The age and the public progression lines come from `publicIdentityFacts`,
 * so they move with the wall clock exactly as the public identity always has.
 *
 * @module characters/outward/outward-of
 */

import type { Character } from '@/lib/schemas/character.types'
import { publicIdentityFacts, type PublicIdentityOptions } from '@/lib/characters/public-identity'
import { brandOutward } from './brand'
import type { OutwardCharacter, OutwardViewer } from './types'

/** The fields of a character the door reads. A structural subset of `Character`. */
export type OutwardSubject = Pick<
  Character,
  'id' | 'name' | 'aliases' | 'pronouns' | 'birthday' | 'metadata' | 'identity' | 'description' | 'physicalDescription'
> &
  Partial<Pick<Character, 'defaultImageId' | 'controlledBy' | 'title'>>

export interface OutwardOfOptions extends PublicIdentityOptions {
  /** The portrait in force where the character is being seen (a chat's avatar). Defaults to their own. */
  portraitImageId?: string | null
}

function nonEmpty(text: string | null | undefined): string | null {
  return typeof text === 'string' && text.length > 0 ? text : null
}

/**
 * The character's own outward facts. Every viewer is given every fact today:
 * the viewer is taken so that a later feature can make a stranger know less
 * than a friend without touching a reader.
 */
export function outwardOf(
  character: OutwardSubject,
  _viewer: OutwardViewer,
  opts: OutwardOfOptions = {},
): OutwardCharacter {
  const facts = publicIdentityFacts(character, opts)
  return brandOutward({
    knownCharacterId: character.id,
    name: character.name,
    title: nonEmpty(character.title),
    aliases: [...(character.aliases ?? [])],
    pronouns: character.pronouns ?? null,
    age: facts.age,
    publicProgressions: facts.progressions,
    identity: nonEmpty(character.identity),
    description: nonEmpty(character.description),
    physicalDescription: character.physicalDescription ?? null,
    portraitImageId: opts.portraitImageId !== undefined ? opts.portraitImageId : (character.defaultImageId ?? null),
    controlledBy: character.controlledBy === 'user' ? 'user' : 'llm',
  })
}
