/**
 * Draft → PUT body for the character page's autosave: the physical
 * description travels whole, merged over the stored record, with a name.
 */

import {
  buildCharacterPatch,
  mergePhysicalDescription,
  validateCharacterDraft,
} from '@/components/characters/hooks/useCharacterAutosave'
import type { Character } from '@/components/characters/types'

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
  it('refuses a blank name only', () => {
    expect(validateCharacterDraft('name', '  ')).toMatch(/name/)
    expect(validateCharacterDraft('name', 'Ada')).toBeNull()
    expect(validateCharacterDraft('title', '')).toBeNull()
  })
})
