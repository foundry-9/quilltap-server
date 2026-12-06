/**
 * A disguise's outward facts — what everyone but the wearer meets while a
 * disguise is worn.
 *
 * A disguise replaces every outward fact: its facts are the snapshot's and
 * nothing else. Age is its stated age, there are no public progressions, the
 * portrait is its own, and a field it leaves empty is empty — no pronouns
 * means none are stated, no physical description means none is given to a
 * model or an image prompt. `humanoid: false` makes the wearer, to every image
 * pipeline, a thing with no body to draw as one.
 *
 * @module characters/outward/disguised
 */

import type { PhysicalDescription } from '@/lib/schemas/character.types'
import type { DisguiseSnapshot } from '@/lib/schemas/disguise.types'
import { brandOutward } from './brand'
import type { OutwardCharacter } from './types'

function nonEmpty(text: string | null | undefined): string | null {
  return typeof text === 'string' && text.trim().length > 0 ? text : null
}

/** The snapshot's physical description in the character shape the image pipelines read, or null. */
export function disguisePhysicalDescription(snapshot: DisguiseSnapshot): PhysicalDescription | null {
  const p = snapshot.physicalPrompts ?? {}
  const full = nonEmpty(snapshot.physicalDescription)
  const prompts = {
    headAndShouldersPrompt: nonEmpty(p.headAndShoulders),
    shortPrompt: nonEmpty(p.short),
    mediumPrompt: nonEmpty(p.medium),
    longPrompt: nonEmpty(p.long),
    completePrompt: nonEmpty(p.complete),
  }
  const anything = full || Object.values(prompts).some(Boolean)
  if (!anything && snapshot.humanoid !== false) return null
  return {
    id: snapshot.disguiseId,
    ...prompts,
    fullDescription: full,
    ...(snapshot.humanoid === false ? { humanoid: false } : {}),
    createdAt: snapshot.takenAt,
    updatedAt: snapshot.takenAt,
  }
}

/**
 * The disguise as a viewer meets it. `knownCharacterId` is the wearer's id
 * for someone in on it (and the operator), null for everyone else; `title` is
 * the wearer's, given only alongside it (a disguise has no title of its own).
 */
export function outwardOfDisguise(
  snapshot: DisguiseSnapshot,
  knownCharacterId: string | null,
  controlledBy: 'llm' | 'user',
  title: string | null = null,
): OutwardCharacter {
  return brandOutward({
    knownCharacterId,
    name: snapshot.name,
    title: knownCharacterId ? nonEmpty(title) : null,
    aliases: [...(snapshot.aliases ?? [])],
    pronouns: snapshot.pronouns ?? null,
    age: snapshot.age ?? null,
    publicProgressions: [],
    identity: nonEmpty(snapshot.identity),
    description: nonEmpty(snapshot.description),
    physicalDescription: disguisePhysicalDescription(snapshot),
    portraitImageId: snapshot.portraitImageId ?? null,
    controlledBy,
  })
}
