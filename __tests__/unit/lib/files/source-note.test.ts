/**
 * What the person is told of a source file that was not read whole: the one
 * place that decides it and words it.
 */

import { MAX_EXTRACTED_CHARS, sourceNoteFor } from '@/lib/files/source-note'

const EMPTY = 'The file holds not a single word.'

describe('sourceNoteFor', () => {
  it('has nothing to say of a file that was read whole', () => {
    expect(sourceNoteFor('whole.txt', { success: true, content: 'Ada keeps bees.' })).toBeNull()
    expect(sourceNoteFor('whole.txt', { success: true, content: 'Ada keeps bees.', truncated: false })).toBeNull()
  })

  it('says how much of a long file was read', () => {
    expect(MAX_EXTRACTED_CHARS).toBe(50_000)
    expect(sourceNoteFor('long.txt', { success: true, content: 'Ada keeps bees.', truncated: true })).toEqual({
      filename: 'long.txt',
      kind: 'cut',
      detail: 'Only the first 50,000 characters were read; the rest never left the valise.',
    })
  })

  it('gives the reason the reader gave for a file it could not read', () => {
    expect(sourceNoteFor('torn.pdf', { success: false, error: 'Failed to extract PDF content (no text found)' })).toEqual({
      filename: 'torn.pdf',
      kind: 'skipped',
      detail: 'Failed to extract PDF content (no text found)',
    })
  })

  it.each([
    ['no text', { success: true, content: '' }],
    ['only blanks', { success: true, content: ' \n\t\n' }],
    ['only blanks, and was cut', { success: true, content: ' \n', truncated: true }],
    ['a failure without a reason', { success: false }],
  ])('counts a file with %s as left out', (_what, read) => {
    expect(sourceNoteFor('blank.txt', read)).toEqual({ filename: 'blank.txt', kind: 'skipped', detail: EMPTY })
  })
})
