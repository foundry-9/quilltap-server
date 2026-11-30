/**
 * The opaque-anywhere rule: which body of a Staff message a model reads.
 * One statement, shared by the turn's context build and every other pass that
 * shows a model the conversation as a seat reads it.
 */

import { chatIsOpaqueAnywhere, modelFacingBody } from '@/lib/chat/context/opaque-anywhere'

const characters = new Map<string, { systemTransparency?: boolean | null }>([
  ['transparent', { systemTransparency: true }],
  ['opaque', { systemTransparency: false }],
  ['unset', {}],
])
const lookup = (id: string) => characters.get(id)

describe('chatIsOpaqueAnywhere', () => {
  it('is false when every model-played seat is transparent', () => {
    expect(chatIsOpaqueAnywhere([{ characterId: 'transparent', controlledBy: 'llm', status: 'active' }], lookup)).toBe(false)
  })

  it('is true when any model-played seat is not', () => {
    const seats = [
      { characterId: 'transparent', controlledBy: 'llm', status: 'active' },
      { characterId: 'opaque', controlledBy: 'llm', status: 'silent' },
    ]
    expect(chatIsOpaqueAnywhere(seats, lookup)).toBe(true)
  })

  it('treats an unset flag as opaque: transparency is opted into', () => {
    expect(chatIsOpaqueAnywhere([{ characterId: 'unset', controlledBy: 'llm', status: 'active' }], lookup)).toBe(true)
  })

  it('does not count the operator\'s own seat', () => {
    const seats = [
      { characterId: 'opaque', controlledBy: 'user', status: 'active' },
      { characterId: 'transparent', controlledBy: 'llm', status: 'active' },
    ]
    expect(chatIsOpaqueAnywhere(seats, lookup)).toBe(false)
  })

  it('does not count a removed seat', () => {
    const seats = [
      { characterId: 'opaque', controlledBy: 'llm', status: 'removed' },
      { characterId: 'transparent', controlledBy: 'llm', status: 'active' },
    ]
    expect(chatIsOpaqueAnywhere(seats, lookup)).toBe(false)
  })

  it('treats a character whose record cannot be read as opaque', () => {
    expect(chatIsOpaqueAnywhere([{ characterId: 'missing', controlledBy: 'llm', status: 'active' }], lookup)).toBe(true)
    expect(chatIsOpaqueAnywhere([{ characterId: null, controlledBy: 'llm', status: 'active' }], lookup)).toBe(true)
  })

  it('is false for a chat with no model-played seats', () => {
    expect(chatIsOpaqueAnywhere([], lookup)).toBe(false)
  })
})

describe('modelFacingBody', () => {
  const staff = { systemSender: 'host', content: 'The Host bows.', opaqueContent: 'A bow.' }

  it('swaps in the persona-free body of a Staff message in an opaque chat', () => {
    expect(modelFacingBody(staff, true)).toBe('A bow.')
    expect(modelFacingBody(staff, false)).toBe('The Host bows.')
  })

  it('falls through to the content when there is no rewrite', () => {
    expect(modelFacingBody({ systemSender: 'host', content: 'The Host bows.' }, true)).toBe('The Host bows.')
  })

  it('never swaps a participant\'s own message', () => {
    expect(modelFacingBody({ content: 'Hello.', opaqueContent: 'unused' }, true)).toBe('Hello.')
  })
})
