/**
 * `glyphDrawMode` (`lib/ui/glyph-draw-mode`).
 */

import { glyphDrawMode } from '@/lib/ui/glyph-draw-mode'

const MONO = '<svg viewBox="0 0 24 24"><path d="M0 0L4 4" stroke="currentColor" fill="none"/></svg>'
const COLOUR = '<svg viewBox="0 0 24 24"><circle r="4" fill="#c0ffee"/></svg>'

describe('Glyph', () => {

  it('says which way it draws', () => {
    expect(glyphDrawMode(MONO, null)).toBe('mask')
    expect(glyphDrawMode(COLOUR, null)).toBe('image')
    expect(glyphDrawMode(null, '🙂')).toBe('emoji')
  })
})
