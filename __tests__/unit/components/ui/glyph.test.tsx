/**
 * `<Glyph>` — the one renderer for a thing's glyph: a mask in the text colour
 * for a monochrome SVG, an `<img>` for any other, else the emoji, else the
 * fallback. The SVG is never inlined.
 */

import React from 'react'
import { render } from '@testing-library/react'
import { Glyph, glyphDrawMode } from '@/components/ui/glyph'
import { GLYPH_SVG_MAX_BYTES } from '@/lib/schemas/glyph.types'

const MONO = '<svg viewBox="0 0 24 24"><path d="M0 0L4 4" stroke="currentColor" fill="none"/></svg>'
const COLOUR = '<svg viewBox="0 0 24 24"><circle r="4" fill="#c0ffee"/></svg>'

describe('Glyph', () => {
  it('draws a monochrome SVG as a mask span, never as markup', () => {
    const { container } = render(<Glyph svg={MONO} emoji="🙂" />)
    const span = container.querySelector('[data-glyph="mask"]') as HTMLElement
    expect(span).not.toBeNull()
    expect(span.className).toContain('qt-glyph-mask')
    expect(span.style.getPropertyValue('--qt-glyph-mask')).toContain('data:image/svg+xml')
    expect(container.querySelector('svg')).toBeNull()
    expect(span).toHaveAttribute('aria-hidden', 'true')
  })

  it('draws any other SVG through an <img>', () => {
    const { container } = render(<Glyph svg={COLOUR} emoji="🙂" />)
    const img = container.querySelector('img') as HTMLImageElement
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/)
    expect(img).toHaveAttribute('alt', '')
    expect(container.querySelector('svg')).toBeNull()
  })

  it('draws the emoji when there is no SVG', () => {
    const { container } = render(<Glyph emoji="🗝️" />)
    expect(container.querySelector('[data-glyph="emoji"]')?.textContent).toBe('🗝️')
  })

  it('draws the fallback with neither, and nothing without one', () => {
    const { container, rerender } = render(<Glyph fallback={<i data-testid="fb" />} />)
    expect(container.querySelector('[data-glyph="fallback"] [data-testid="fb"]')).not.toBeNull()
    rerender(<Glyph />)
    expect(container.innerHTML).toBe('')
  })

  it('treats an over-cap SVG as absent', () => {
    const big = `<svg>${' '.repeat(GLYPH_SVG_MAX_BYTES)}</svg>`
    const { container } = render(<Glyph svg={big} emoji="🙂" />)
    expect(container.querySelector('[data-glyph="emoji"]')).not.toBeNull()
    expect(glyphDrawMode(big, null)).toBe('fallback')
  })

  it('says which way it draws', () => {
    expect(glyphDrawMode(MONO, null)).toBe('mask')
    expect(glyphDrawMode(COLOUR, null)).toBe('image')
    expect(glyphDrawMode(null, '🙂')).toBe('emoji')
  })
})
