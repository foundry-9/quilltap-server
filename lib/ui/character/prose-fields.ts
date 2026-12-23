/**
 * The character page's prose fields: the Dossier's six, the physical
 * description's prompts, and the placeholder an empty one shows. Moved as it
 * was from `components/characters/fields/` and
 * `app/aurora/[id]/cards/PhysicalDescriptionCard.tsx` (5.0 port, L11), which
 * import it; shared by both UIs.
 *
 * @module lib/ui/character/prose-fields
 */

import type { PromptFieldHint } from '@/lib/ui/prompt-fields/field-hints'

export type Pronouns = { subject: string; object: string; possessive: string }

/** The six prose fields of the Dossier, in the glossary's vantage-point order. */
export const DOSSIER_FIELDS = [
  'identity',
  'description',
  'manifesto',
  'personality',
  'firstMessage',
  'exampleDialogues',
] as const
export type DossierField = (typeof DOSSIER_FIELDS)[number]

/** Each Dossier editor's least height. */
export const DOSSIER_MIN_HEIGHTS: Record<DossierField, string> = {
  identity: '6rem',
  description: '8rem',
  manifesto: '8rem',
  personality: '8rem',
  firstMessage: '6rem',
  exampleDialogues: '12rem',
}

/** One of the physical description's texts. */
export interface PromptVariant {
  field: 'headAndShouldersPrompt' | 'shortPrompt' | 'mediumPrompt' | 'longPrompt' | 'completePrompt' | 'fullDescription'
  label: string
  helper: string
  max?: number
  minHeight: string
}

export const PHYSICAL_PROMPT_VARIANTS: PromptVariant[] = [
  {
    field: 'headAndShouldersPrompt',
    label: 'Head & Shoulders',
    helper: 'Used for avatar generation — describe only the head, face, hair, expression and neckline; nothing below the shoulders.',
    max: 500,
    minHeight: '4rem',
  },
  { field: 'shortPrompt', label: 'Short Prompt', helper: 'Brief description for small prompts.', max: 350, minHeight: '4rem' },
  { field: 'mediumPrompt', label: 'Medium Prompt', helper: 'More detailed description.', max: 500, minHeight: '6rem' },
  { field: 'longPrompt', label: 'Long Prompt', helper: 'Extended description with more detail.', max: 750, minHeight: '8rem' },
  {
    field: 'completePrompt',
    label: 'Complete Prompt',
    helper: 'Full detailed description for maximum context.',
    max: 1000,
    minHeight: '10rem',
  },
  {
    field: 'fullDescription',
    label: 'Full Description',
    helper: 'Complete freeform description. Use it to write the shorter prompts above.',
    minHeight: '10rem',
  },
]

export function placeholderFromHint(hint: PromptFieldHint): string {
  return hint.example ? `For instance: ${hint.example}` : hint.helper
}
