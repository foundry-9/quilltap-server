/**
 * The Atlas entry editor's draft: what a new or existing entry opens with, the
 * body a save sends, and which overlap notices are still about the page.
 */

import { atlasDraftOf, atlasEntryBody, overlapsOnPage, type AtlasEntryDraft } from '@/lib/atlas/entry-draft'
import type { AtlasEntryWithOrigin, AtlasOverlap } from '@/lib/schemas/atlas.types'

const entry = {
  id: 'e-1',
  name: 'Convertible',
  aliases: ['lander'],
  graphicPrompt: 'a red roadster',
  knowledge: 'It has two seats.',
  alwaysOn: true,
  folder: 'Vehicles',
  emoji: 'X',
  svg: '<svg/>',
} as unknown as AtlasEntryWithOrigin

const prefill = {
  name: 'Lighthouse',
  aliases: ['the lamp'],
  graphicPrompt: 'a white tower',
  knowledge: 'It stands on a cape.',
}

const draft: AtlasEntryDraft = {
  name: 'Convertible',
  aliases: ['lander'],
  graphicPrompt: 'a red roadster',
  knowledge: 'It has two seats.',
  alwaysOn: false,
  folder: 'Vehicles',
  emoji: '',
  svg: '',
}

describe('atlasDraftOf', () => {
  it('opens a blank new entry in the folder being browsed', () => {
    expect(atlasDraftOf(null, 'Places')).toEqual({
      name: '',
      aliases: [],
      graphicPrompt: '',
      knowledge: '',
      alwaysOn: false,
      folder: 'Places',
      emoji: '',
      svg: '',
    })
  })

  it('fills a new entry from the lore draft', () => {
    expect(atlasDraftOf(null, 'Places', prefill as never)).toEqual({
      ...prefill,
      alwaysOn: false,
      folder: 'Places',
      emoji: '',
      svg: '',
    })
  })

  it('takes an existing entry over any lore draft, and keeps its own folder', () => {
    expect(atlasDraftOf(entry, 'Places', prefill as never)).toEqual({
      name: 'Convertible',
      aliases: ['lander'],
      graphicPrompt: 'a red roadster',
      knowledge: 'It has two seats.',
      alwaysOn: true,
      folder: 'Vehicles',
      emoji: 'X',
      svg: '<svg/>',
    })
  })

  it('keeps an entry filed at the root at the root', () => {
    expect(atlasDraftOf({ ...entry, folder: '' }, 'Places').folder).toBe('')
  })

  it('reads the null text fields of an entry as empty', () => {
    const bare = { ...entry, graphicPrompt: null, knowledge: null, emoji: null, svg: null } as unknown as AtlasEntryWithOrigin
    expect(atlasDraftOf(bare, '')).toMatchObject({ graphicPrompt: '', knowledge: '', emoji: '', svg: '' })
  })
})

describe('atlasEntryBody', () => {
  it('sends the fields as typed under the given name', () => {
    expect(atlasEntryBody({ ...draft, alwaysOn: true, emoji: ' X ', svg: ' <svg/> ' }, 'Roadster')).toEqual({
      name: 'Roadster',
      aliases: ['lander'],
      graphicPrompt: 'a red roadster',
      knowledge: 'It has two seats.',
      alwaysOn: true,
      folder: 'Vehicles',
      emoji: 'X',
      svg: '<svg/>',
    })
  })

  it('sends null for blank text', () => {
    expect(
      atlasEntryBody({ ...draft, graphicPrompt: '  ', knowledge: '', emoji: '  ', svg: '\n' }, 'Convertible'),
    ).toMatchObject({ graphicPrompt: null, knowledge: null, emoji: null, svg: null })
  })

  it('drops an alias that is now the name, and repeats', () => {
    expect(atlasEntryBody({ ...draft, aliases: ['Lander', 'car', 'CAR', ' '] }, 'lander').aliases).toEqual(['car'])
  })
})

describe('overlapsOnPage', () => {
  const overlap = (entryId: string, term: string) => ({ entryId, term }) as unknown as AtlasOverlap
  const overlaps = [
    overlap('e-1', 'CONVERTIBLE'),
    overlap('e-1', 'Lander'),
    overlap('e-1', 'dinghy'),
    overlap('e-2', 'lander'),
  ]

  it('keeps this entry’s notices for the name and aliases, however capitalised', () => {
    expect(overlapsOnPage(overlaps, 'e-1', draft)).toEqual([overlaps[0], overlaps[1]])
  })

  it('drops a notice once its term has left the page', () => {
    expect(overlapsOnPage(overlaps, 'e-1', { name: 'Convertible', aliases: [] })).toEqual([overlaps[0]])
  })
})
