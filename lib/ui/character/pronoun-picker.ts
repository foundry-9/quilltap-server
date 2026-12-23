/**
 * The pronoun picker's choices: the standard sets, *Not set* and *Custom*,
 * and which one a set of pronouns is. Moved as it was from
 * `components/characters/fields/PronounsField.tsx` (5.0 port, L11), which
 * re-exports it; shared by both UIs.
 *
 * @module lib/ui/character/pronoun-picker
 */

import { STANDARD_PRONOUNS } from '@/lib/characters/pronoun-presets'

import type { Pronouns } from './prose-fields'

export const PRONOUN_PRESETS = [
  { label: 'Not set', value: null },
  ...STANDARD_PRONOUNS,
  { label: 'Custom', value: 'custom' as const },
] as const

/** The picker label for a set of pronouns: a preset's, *Not set* or *Custom*. */
export function pronounPresetLabel(pronouns: Pronouns | null): string {
  if (!pronouns) return 'Not set'
  for (const preset of PRONOUN_PRESETS) {
    if (
      preset.value &&
      preset.value !== 'custom' &&
      preset.value.subject === pronouns.subject &&
      preset.value.object === pronouns.object &&
      preset.value.possessive === pronouns.possessive
    ) {
      return preset.label
    }
  }
  return 'Custom'
}
