/**
 * The Metadata card's text: the keys it edits, what it accepts as typed, and
 * the patch a save sends.
 */

import { editableMetadata, metadataPatchForSave, parseMetadataDraft } from '@/lib/ui/character/metadata-draft'

describe('editableMetadata', () => {
  it('keeps every key but the progressions', () => {
    expect(editableMetadata({ rank: 'bosun', progressions: [{ id: 'x' }] })).toEqual({ rank: 'bosun' })
  })

  it('is empty for anything that is not an object', () => {
    for (const value of [null, undefined, 'text', 7, ['a']]) expect(editableMetadata(value)).toEqual({})
  })
})

describe('parseMetadataDraft', () => {
  it('reads an object, and a blank box as an empty one', () => {
    expect(parseMetadataDraft(' { "rank": "bosun" } ')).toEqual({ value: { rank: 'bosun' } })
    expect(parseMetadataDraft('  \n ')).toEqual({ value: {} })
  })

  it('says why the text is not JSON', () => {
    const result = parseMetadataDraft('{ rank:') as { error: string }
    expect(result.error).toMatch(/^That is not valid JSON: .+/)
  })

  it.each(['[1]', '"a"', '7', 'null'])('refuses %s', (text) => {
    expect(parseMetadataDraft(text)).toEqual({ error: 'metadata.json must be a JSON object — { "key": value, … }.' })
  })

  it('refuses the reserved key', () => {
    expect(parseMetadataDraft('{ "progressions": [] }')).toEqual({
      error: '"progressions" is reserved; edit progressions on the Progressions card.',
    })
  })
})

describe('metadataPatchForSave', () => {
  it('sets every edited key and unsets those opened and since removed', () => {
    const edited = { rank: 'mate', berth: 3 }
    const patch = metadataPatchForSave(edited, ['rank', 'ship'])
    expect(patch).toEqual({ set: { rank: 'mate', berth: 3 }, unset: ['ship'] })
    expect(patch.set).not.toBe(edited)
  })
})
