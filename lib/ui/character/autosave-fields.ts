/**
 * The pure half of the character page's save model: the draft keys, their
 * labels, what may be sent, and how drafts become one PUT body.
 *
 * Draft keys are the PUT's own field names, except the physical description's
 * text fields, which are `physicalDescription.<field>`: that record is sent
 * whole, merged over the stored one (its id is the server's).
 *
 * @module lib/ui/character/autosave-fields
 */

import { BirthdaySchema } from '@/lib/characters/birthday'
import { PHYSICAL_PROMPT_LIMITS } from '@/lib/characters/physical-description-limits'

import type { Pronouns } from './prose-fields'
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

/** The longest name, and the longest single pronoun, the server takes. */
const NAME_LIMIT = 100
const PRONOUN_LIMIT = 20

const count = (n: number): string => n.toLocaleString('en-US')

const tooLong = (what: string, max: number, length: number): string =>
  `${what} may run to ${count(max)} characters, and this one runs to ${count(length)}. It will be saved once it has been trimmed.`

function pronounsReason(pronouns: Pronouns): string | null {
  const parts = ['subject', 'object', 'possessive'] as const
  const blank = parts.filter((part) => !pronouns[part])
  if (blank.length > 0) {
    const named = blank.length > 1 ? `${blank.slice(0, -1).join(', ')} and ${blank[blank.length - 1]}` : blank[0]
    return `Custom pronouns come as a set of three: the ${named} still ${blank.length > 1 ? 'want' : 'wants'} filling in before they can be saved.`
  }
  const long = parts.find((part) => pronouns[part].length > PRONOUN_LIMIT)
  return long ? tooLong('A pronoun', PRONOUN_LIMIT, pronouns[long].length) : null
}

/**
 * Why a draft may not be sent yet, or null.
 *
 * All pending drafts travel in one PUT, and the server refuses the whole body
 * for one bad value. So everything `updateCharacterSchema` refuses about an
 * autosaved field must be caught here, where it holds back that field alone.
 */
export function validateCharacterDraft(key: string, value: unknown): string | null {
  if (key === 'name') {
    const name = typeof value === 'string' ? value.trim() : ''
    if (name === '') return 'A character must have a name.'
    return name.length > NAME_LIMIT ? tooLong('A name', NAME_LIMIT, name.length) : null
  }
  if (key === 'pronouns') return value ? pronounsReason(value as Pronouns) : null
  if (key === 'birthday') {
    return value === null || BirthdaySchema.safeParse(value).success ? null : 'No almanac knows that date. A birthday wants a real one, with a year of four figures.'
  }
  if (key.startsWith(PHYSICAL_KEY_PREFIX) && typeof value === 'string') {
    const max = (PHYSICAL_PROMPT_LIMITS as Record<string, number>)[key.slice(PHYSICAL_KEY_PREFIX.length)]
    if (max !== undefined && value.length > max) return tooLong('This prompt', max, value.length)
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
