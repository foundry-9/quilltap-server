/**
 * A yes-or-no setting as text in storage and back.
 */

import { booleanCodec } from '@/lib/ui/persistent-state'

describe('booleanCodec', () => {
  it('writes and reads both answers', () => {
    expect(booleanCodec.serialize(true)).toBe('true')
    expect(booleanCodec.serialize(false)).toBe('false')
    expect(booleanCodec.parse('true')).toBe(true)
    expect(booleanCodec.parse('false')).toBe(false)
  })
})
