/**
 * The words the Atlas shows for a refused write: a taken name is explained,
 * any other coded refusal keeps the server's sentence, and anything else is
 * read as a plain error or the caller's fallback.
 */

import { describeAtlasRefusal } from '@/lib/atlas/refusal'
import { AtlasRequestError } from '@/lib/atlas/request'

const refusal = (code: string, details: Record<string, unknown> = {}) =>
  new AtlasRequestError('The shape of the entry is wrong', 422, code, details)

describe('describeAtlasRefusal', () => {
  it('names the entry that already holds the name and offers an alias', () => {
    const words = describeAtlasRefusal(refusal('NAME_TAKEN', { name: 'Marrowfen' }), 'fallback')
    expect(words).toBe(
      'An entry called "Marrowfen" is already filed in this atlas. Choose another name, or give the newcomer the name as an alias instead.',
    )
  })

  it('says "that name" when the refusal does not say which', () => {
    expect(describeAtlasRefusal(refusal('NAME_TAKEN', { name: 7 }), 'fallback')).toContain('An entry called "that name"')
  })

  it("keeps the server's sentence for any other code", () => {
    expect(describeAtlasRefusal(refusal('INVALID_SHAPE'), 'fallback')).toBe('The shape of the entry is wrong')
  })

  it("keeps an ordinary error's message, and falls back for a non-error", () => {
    expect(describeAtlasRefusal(new Error('the wire went dead'), 'fallback')).toBe('the wire went dead')
    expect(describeAtlasRefusal(undefined, 'The entry would not be filed')).toBe('The entry would not be filed')
  })
})
