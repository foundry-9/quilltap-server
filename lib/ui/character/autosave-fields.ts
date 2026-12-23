/**
 * The pure half of the character page's save model: the draft keys, their
 * labels, what may be sent, and how drafts become one PUT body. Moved as it
 * was from `components/characters/hooks/useCharacterAutosave.ts` (5.0 port,
 * L11), which re-exports it; shared by both UIs.
 *
 * Draft keys are the PUT's own field names, except the physical description's
 * text fields, which are `physicalDescription.<field>`: that record is sent
 * whole, merged over the stored one (its id is the server's).
 *
 * @module lib/ui/character/autosave-fields
 */

import type { Character, CharacterPhysicalDescription } from './types'

/** Prefix of the physical description's draft keys. */
export const PHYSICAL_KEY_PREFIX = 'physicalDescription.'

/** The physical description's autosaved text fields. */
export const PHYSICAL_TEXT_FIELDS = [
  'headAndShouldersPrompt',
  'shortPrompt',
  'mediumPrompt',
  'longPrompt',
  'completePrompt',
  'fullDescription',
] as const
export type PhysicalTextField = (typeof PHYSICAL_TEXT_FIELDS)[number]

const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  title: 'Title',
  identity: 'Identity',
  description: 'Description',
  manifesto: 'Manifesto',
  personality: 'Personality',
  firstMessage: 'First message',
  exampleDialogues: 'Example dialogues',
  pronouns: 'Pronouns',
  birthday: 'Birthday',
  'physicalDescription.headAndShouldersPrompt': 'Head & shoulders prompt',
  'physicalDescription.shortPrompt': 'Short prompt',
  'physicalDescription.mediumPrompt': 'Medium prompt',
  'physicalDescription.longPrompt': 'Long prompt',
  'physicalDescription.completePrompt': 'Complete prompt',
  'physicalDescription.fullDescription': 'Full description',
}

export function characterFieldLabel(key: string): string {
  return FIELD_LABELS[key] ?? key
}

/** Why a draft may not be sent yet, or null. */
export function validateCharacterDraft(key: string, value: unknown): string | null {
  if (key === 'name' && (typeof value !== 'string' || value.trim() === '')) {
    return 'A character must have a name.'
  }
  return null
}

/**
 * Turn engine drafts into the PUT body plus the patch to fold into the cached
 * row. Pure, for tests.
 */
export function buildCharacterPatch(
  drafts: Record<string, unknown>,
  stored: Character | null,
): { body: Record<string, unknown>; cachePatch: Partial<Character> } {
  const body: Record<string, unknown> = {}
  const physical: Partial<Record<PhysicalTextField, string>> = {}
  let touchesPhysical = false
  for (const [key, value] of Object.entries(drafts)) {
    if (key.startsWith(PHYSICAL_KEY_PREFIX)) {
      physical[key.slice(PHYSICAL_KEY_PREFIX.length) as PhysicalTextField] = value as string
      touchesPhysical = true
    } else if (key === 'name' || key === 'title') {
      body[key] = typeof value === 'string' ? value.trim() : value
    } else {
      body[key] = value
    }
  }
  if (touchesPhysical) {
    body.physicalDescription = mergePhysicalDescription(stored?.physicalDescription ?? null, physical)
  }
  return { body, cachePatch: body as Partial<Character> }
}

/**
 * The whole physical description as a write sends it: every text field, with
 * `changes` laid over the stored one. No id and no timestamps — the server owns
 * them.
 */
export function mergePhysicalDescription(
  stored: CharacterPhysicalDescription | null,
  changes: Partial<Record<PhysicalTextField, string>> & { humanoid?: boolean },
): CharacterPhysicalDescription {
  const pick = (field: PhysicalTextField): string | null => {
    const value = field in changes ? changes[field] : stored?.[field]
    return value ? value : null
  }
  return {
    headAndShouldersPrompt: pick('headAndShouldersPrompt'),
    shortPrompt: pick('shortPrompt'),
    mediumPrompt: pick('mediumPrompt'),
    longPrompt: pick('longPrompt'),
    completePrompt: pick('completePrompt'),
    fullDescription: pick('fullDescription'),
    humanoid: changes.humanoid ?? stored?.humanoid !== false,
  }
}

// Fields the character lists carry, so a change to one re-reads them. The
// New Chat dialog seats the cast from the list (`controlledBy`,
// `defaultPartnerId`), so those two must be fresh when it opens.
export const LIST_FIELDS = new Set(['name', 'title', 'aliases', 'npc', 'controlledBy', 'defaultPartnerId', 'isFavorite', 'kind', 'tags'])
