/**
 * The disguise editor's draft: the fields as they are typed, the checks a save
 * makes, and the body it sends. Shared by the React and the Angular Disguises.
 * Client-safe: pure.
 *
 * @module lib/ui/disguises/editor-draft
 */

import { PHYSICAL_PROMPT_LIMITS } from '@/lib/characters/physical-description-limits'
import {
  DISGUISE_AGE_MAX,
  normalizeDisguiseAliases,
  type DisguisePhysicalPrompts,
  type DisguiseWithOrigin,
} from '@/lib/schemas/disguise.types'
import type { PromptFieldHint } from '@/lib/ui/prompt-fields/field-hints'

/** The five image prompts, by their file keys, with their limits and labels. */
export const PROMPT_VARIANTS = [
  { key: 'headAndShoulders', label: 'Head and shoulders', limit: PHYSICAL_PROMPT_LIMITS.headAndShouldersPrompt },
  { key: 'short', label: 'Short', limit: PHYSICAL_PROMPT_LIMITS.shortPrompt },
  { key: 'medium', label: 'Medium', limit: PHYSICAL_PROMPT_LIMITS.mediumPrompt },
  { key: 'long', label: 'Long', limit: PHYSICAL_PROMPT_LIMITS.longPrompt },
  { key: 'complete', label: 'Complete', limit: PHYSICAL_PROMPT_LIMITS.completePrompt },
] as const satisfies ReadonlyArray<{ key: keyof DisguisePhysicalPrompts; label: string; limit: number }>

export type PromptKey = (typeof PROMPT_VARIANTS)[number]['key']

/** The notes for the wearer: the one field addressed to the wearer, read by nobody else. */
export const WEARER_NOTES_HINT: PromptFieldHint = {
  label: 'Notes for the wearer',
  helper:
    'How to carry the part — the accent, the limp, what never to mention. Addressed to whoever wears the disguise, and read by them alone.',
  example: 'You speak slowly, as if every word cost you a sovereign. You never take off your gloves.',
}

type DisguisePronouns = NonNullable<DisguiseWithOrigin['pronouns']>

export interface DisguiseDraft {
  name: string
  aliases: string[]
  pronouns: DisguisePronouns | null
  age: string
  identity: string
  description: string
  physicalDescription: string
  prompts: Record<PromptKey, string>
  humanoid: boolean
  outfit: string[]
  wearerNotes: string
  folder: string
  archived: boolean
}

/** The draft of `disguise`, or of a new one filed in `folder`. */
export function disguiseDraftOf(disguise: DisguiseWithOrigin | null, folder: string): DisguiseDraft {
  const prompts = disguise?.physicalPrompts ?? {}
  return {
    name: disguise?.name ?? '',
    aliases: disguise?.aliases ?? [],
    pronouns: disguise?.pronouns ?? null,
    age: disguise?.age === null || disguise?.age === undefined ? '' : String(disguise.age),
    identity: disguise?.identity ?? '',
    description: disguise?.description ?? '',
    physicalDescription: disguise?.physicalDescription ?? '',
    prompts: {
      headAndShoulders: prompts.headAndShoulders ?? '',
      short: prompts.short ?? '',
      medium: prompts.medium ?? '',
      long: prompts.long ?? '',
      complete: prompts.complete ?? '',
    },
    humanoid: disguise?.humanoid ?? true,
    outfit: disguise?.outfit ?? [],
    wearerNotes: disguise?.wearerNotes ?? '',
    folder: disguise?.folder ?? folder,
    archived: !!disguise?.archivedAt,
  }
}

const orNull = (value: string): string | null => (value.trim() ? value : null)

/** A whole, non-negative age, `null` for empty, or `undefined` when the text is no age at all. */
export function parseDisguiseAge(text: string): number | null | undefined {
  const trimmed = text.trim()
  if (!trimmed) return null
  if (!/^\d+$/.test(trimmed)) return undefined
  const age = Number(trimmed)
  return age <= DISGUISE_AGE_MAX ? age : undefined
}

/** Pronouns ready to send: `null` for none, `undefined` when a custom set is missing a part. */
export function cleanDisguisePronouns(pronouns: DisguisePronouns | null): DisguisePronouns | null | undefined {
  if (!pronouns) return null
  const clean = {
    subject: pronouns.subject.trim(),
    object: pronouns.object.trim(),
    possessive: pronouns.possessive.trim(),
  }
  if (!clean.subject && !clean.object && !clean.possessive) return null
  if (!clean.subject || !clean.object || !clean.possessive) return undefined
  return clean
}

/** What a save of `draft` sends, given the three fields the form has checked. */
export function disguiseFields(
  draft: DisguiseDraft,
  { name, age, pronouns }: { name: string; age: number | null; pronouns: DisguisePronouns | null },
) {
  return {
    name,
    // An alias that has since become the name is dropped (the server would too).
    aliases: normalizeDisguiseAliases(name, draft.aliases),
    pronouns,
    age,
    identity: orNull(draft.identity),
    description: orNull(draft.description),
    physicalDescription: orNull(draft.physicalDescription),
    physicalPrompts: Object.fromEntries(
      PROMPT_VARIANTS.flatMap(({ key }) => (draft.prompts[key].trim() ? [[key, draft.prompts[key]]] : [])),
    ) as DisguisePhysicalPrompts,
    humanoid: draft.humanoid,
    outfit: draft.outfit,
    wearerNotes: orNull(draft.wearerNotes),
    folder: draft.folder,
  }
}
