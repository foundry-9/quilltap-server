/** The terminal surface where there is no document: an empty theme. */

import { getTerminalTheme } from '@/lib/ui/terminal/surface'

describe('getTerminalTheme without a document', () => {
  it('is empty', () => {
    expect(getTerminalTheme()).toEqual({})
  })
})
