/**
 * The profile editor's frame: the dialog title's capitals and what a passed
 * probe says.
 */

import { passedText, titleCase } from '@/lib/ui/profiles/editor-frame'

describe('titleCase', () => {
  it('capitalises each word and leaves the rest of it alone', () => {
    expect(titleCase('Connection profile')).toBe('Connection Profile')
    expect(titleCase('new OpenAI image profile')).toBe('New OpenAI Image Profile')
  })
})

describe('passedText', () => {
  it("prefers the provider's own sentence", () => {
    expect(passedText({ message: 'All is well.', dimensions: 768 } as never)).toBe('All is well.')
  })

  it('gives the vector size when there is one', () => {
    expect(passedText({ dimensions: 768 } as never)).toBe('The provider answers the bell with 768-dimension vectors.')
  })

  it('otherwise says only that it answered', () => {
    expect(passedText({} as never)).toBe('The provider answers the bell.')
  })
})
