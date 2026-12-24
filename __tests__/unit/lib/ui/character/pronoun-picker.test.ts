/** What the pronoun menu calls a character's stored pronouns. */

import { PRONOUN_PRESETS, pronounPresetLabel } from '@/lib/ui/character/pronoun-picker'

it('says Not set for none', () => {
  expect(pronounPresetLabel(null)).toBe('Not set')
})

it('names each standard set by its own row', () => {
  const rows = PRONOUN_PRESETS.filter((row) => row.value && row.value !== 'custom')
  expect(rows.length).toBeGreaterThanOrEqual(3)
  for (const row of rows) expect(pronounPresetLabel({ ...(row.value as { subject: string; object: string; possessive: string }) })).toBe(row.label)
})

it.each([
  { subject: 'xe', object: 'xem', possessive: 'xyr' },
  { subject: 'she', object: 'her', possessive: 'their' },
  { subject: 'she', object: 'them', possessive: 'her' },
  { subject: 'they', object: 'her', possessive: 'her' },
])('calls $subject/$object/$possessive Custom: all three words must match', (pronouns) => {
  expect(pronounPresetLabel(pronouns)).toBe('Custom')
})
