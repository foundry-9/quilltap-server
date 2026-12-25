/**
 * Draft → PUT body for the character page's autosave: the physical
 * description travels whole, merged over the stored record, with a name.
 */

import { AutosaveEngine } from '@/lib/autosave/autosave-engine'
import { PHYSICAL_PROMPT_LIMITS } from '@/lib/characters/physical-description-limits'
import { updateCharacterSchema } from '@/lib/characters/api-schemas'
import { buildCharacterPatch, characterFieldLabel, mergePhysicalDescription, validateCharacterDraft } from '@/lib/ui/character/autosave-fields'
import type { Character } from '@/lib/ui/character/types'

const stored: Character = {
  id: 'c1',
  name: 'Ada',
  physicalDescription: { id: 'pd1', shortPrompt: 'tall', mediumPrompt: 'tall, dark', humanoid: false },
}

describe('buildCharacterPatch', () => {
  it('passes plain fields through and trims name and title', () => {
    expect(buildCharacterPatch({ name: ' Ada ', title: ' the rival ', personality: 'Brave ' }, stored).body).toEqual({
      name: 'Ada',
      title: 'the rival',
      personality: 'Brave ',
    })
  })

  it('sends the physical description whole, with only the drafted fields changed', () => {
    const { body } = buildCharacterPatch({ 'physicalDescription.shortPrompt': 'very tall' }, stored)
    expect(body.physicalDescription).not.toHaveProperty('id') // the server owns it
    expect(body.physicalDescription).toMatchObject({
      shortPrompt: 'very tall',
      mediumPrompt: 'tall, dark',
      humanoid: false,
    })
  })

  it('builds a new physical description with no name or usage context', () => {
    const pd = mergePhysicalDescription(null, { longPrompt: 'x' })
    expect(pd).not.toHaveProperty('name')
    expect(pd).not.toHaveProperty('usageContext')
    expect(pd).not.toHaveProperty('id')
    expect(pd.humanoid).toBe(true)
    expect(pd.longPrompt).toBe('x')
    expect(pd.shortPrompt).toBeNull()
  })
})

describe('validateCharacterDraft', () => {
  it('refuses a blank name, and not a blank title', () => {
    expect(validateCharacterDraft('name', '  ')).toMatch(/name/)
    expect(validateCharacterDraft('name', 'Ada')).toBeNull()
    expect(validateCharacterDraft('title', '')).toBeNull()
  })

  const refused: Array<[string, string, unknown, RegExp]> = [
    ['a name of 101 characters', 'name', 'n'.repeat(101), /100.*101/],
    ['custom pronouns not filled in', 'pronouns', { subject: '', object: '', possessive: '' }, /subject, object and possessive/],
    ['custom pronouns half filled in', 'pronouns', { subject: 'ze', object: '', possessive: '' }, /object and possessive/],
    ['a pronoun of 21 characters', 'pronouns', { subject: 'z'.repeat(21), object: 'zir', possessive: 'zir' }, /20/],
    ['a birthday with a five-figure year', 'birthday', '12026-01-01', /date/],
    ...Object.entries(PHYSICAL_PROMPT_LIMITS).map(([field, max]): [string, string, unknown, RegExp] => [
      `a ${field} one over its limit`,
      `physicalDescription.${field}`,
      'x'.repeat(max + 1),
      new RegExp(`${max.toLocaleString('en-US')}.*${(max + 1).toLocaleString('en-US')}`),
    ]),
  ]

  it.each(refused)('refuses %s, as the server does, and says why', (_what, key, value, reason) => {
    expect(validateCharacterDraft(key, value)).toMatch(reason)
    expect(updateCharacterSchema.safeParse(buildCharacterPatch({ [key]: value }, null).body).success).toBe(false)
  })

  it.each<[string, unknown]>([
    ['name', ` ${'n'.repeat(100)} `],
    ['pronouns', null],
    ['pronouns', { subject: 'ze', object: 'zir', possessive: 'zirs' }],
    ['birthday', null],
    ['birthday', '1899-05-01'],
    ['physicalDescription.fullDescription', 'x'.repeat(5000)],
    ...Object.entries(PHYSICAL_PROMPT_LIMITS).map(([field, max]): [string, unknown] => [`physicalDescription.${field}`, 'x'.repeat(max)]),
  ])('passes what the server takes (%s)', (key, value) => {
    expect(validateCharacterDraft(key, value)).toBeNull()
    expect(updateCharacterSchema.safeParse(buildCharacterPatch({ [key]: value }, null).body).success).toBe(true)
  })

  it.each(refused)('%s does not keep another field from being saved', async (_what, key, value) => {
    const landed: unknown[] = []
    const engine = new AutosaveEngine({
      labelFor: characterFieldLabel,
      validate: validateCharacterDraft,
      save: async (drafts) => {
        landed.push(updateCharacterSchema.parse(buildCharacterPatch(drafts, null).body))
      },
    })
    engine.setDraft(key, value)
    engine.setDraft('personality', 'an hour of prose')
    await engine.flush()
    expect(landed).toEqual([{ personality: 'an hour of prose' }])
    expect(engine.draftOf(key)).toEqual(value)
    expect(engine.getStatus()).toEqual({ state: 'held', label: characterFieldLabel(key) })
    engine.dispose()
  })
})
