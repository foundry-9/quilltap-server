/**
 * The glyph SVG library: the sanitiser every stored glyph passes through, the
 * monochrome test `<Glyph>` draws by, and the read-side cap.
 */

import {
  GlyphSvgError,
  glyphSvgDataUri,
  glyphSvgForRead,
  glyphSvgIsMonochrome,
  sanitizeGlyphSvg,
} from '@/lib/glyph/svg'
import { GLYPH_SVG_MAX_BYTES } from '@/lib/schemas/glyph.types'

describe('sanitizeGlyphSvg', () => {
  it('keeps a plain drawing', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 2L22 22" stroke="black"/></svg>'
    expect(sanitizeGlyphSvg(svg)).toBe(svg)
  })

  it('treats empty input as no glyph', () => {
    expect(sanitizeGlyphSvg('   ')).toBeNull()
    expect(sanitizeGlyphSvg(null)).toBeNull()
  })

  it('drops script, foreignObject and style elements with their contents', () => {
    const out = sanitizeGlyphSvg(
      '<svg><script>alert(1)</script><foreignObject><div>x</div></foreignObject><style>*{}</style><circle r="2"/></svg>',
    )!
    expect(out).toBe('<svg><circle r="2"/></svg>')
  })

  it('drops event handlers, external hrefs and javascript URLs; keeps fragment refs', () => {
    const out = sanitizeGlyphSvg(
      '<svg onload="alert(1)"><use href="https://evil.example/x.svg#a"/><use xlink:href="#ok"/><a href="javascript:alert(1)"><rect/></a></svg>',
    )!
    expect(out).not.toMatch(/onload|evil|javascript/i)
    expect(out).toContain('<use xlink:href="#ok"/>')
  })

  it('drops a style carrying url( and a paint url that leaves the glyph', () => {
    const out = sanitizeGlyphSvg(
      '<svg><rect style="fill:url(https://x/y)" fill="url(http://x)"/><rect fill="url(#grad)"/></svg>',
    )!
    expect(out).toBe('<svg><rect/><rect fill="url(#grad)"/></svg>')
  })

  it('drops comments, processing instructions and DOCTYPE entity declarations', () => {
    const out = sanitizeGlyphSvg(
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "boom">]><!-- hi --><svg><g/></svg>',
    )
    expect(out).toBe('<svg><g/></svg>')
  })

  it('refuses a document that is not an SVG, and one over the size cap', () => {
    expect(() => sanitizeGlyphSvg('<div>hi</div>')).toThrow(GlyphSvgError)
    const big = `<svg>${'<g></g>'.repeat(GLYPH_SVG_MAX_BYTES / 4)}</svg>`
    expect(() => sanitizeGlyphSvg(big)).toThrow(GlyphSvgError)
  })

  it('closes what it leaves open', () => {
    expect(sanitizeGlyphSvg('<svg><g><circle r="1"/>')).toBe('<svg><g><circle r="1"/></g></svg>')
  })
})

describe('glyphSvgIsMonochrome', () => {
  it('is true for currentColor only', () => {
    expect(glyphSvgIsMonochrome('<svg><path d="M0 0" fill="currentColor"/></svg>')).toBe(true)
  })

  it('is true with no paint at all', () => {
    expect(glyphSvgIsMonochrome('<svg viewBox="0 0 24 24"><path d="M0 0L4 4"/></svg>')).toBe(true)
  })

  it('is true for fill="none" with a currentColor stroke', () => {
    expect(glyphSvgIsMonochrome('<svg fill="none" stroke="currentColor"><path d="M0 0"/></svg>')).toBe(true)
  })

  it('is false for one hex fill', () => {
    expect(glyphSvgIsMonochrome('<svg><path fill="currentColor"/><circle fill="#ff0000"/></svg>')).toBe(false)
  })

  it('reads colours inside a style attribute', () => {
    expect(glyphSvgIsMonochrome('<svg><path style="stroke-width:2;fill:red"/></svg>')).toBe(false)
    expect(glyphSvgIsMonochrome('<svg><path style="stroke-width:2;fill:currentColor"/></svg>')).toBe(true)
  })

  it('is false for a gradient or a pattern', () => {
    expect(glyphSvgIsMonochrome('<svg><defs><linearGradient id="g"/></defs><path fill="currentColor"/></svg>')).toBe(false)
    expect(glyphSvgIsMonochrome('<svg><pattern id="p"/></svg>')).toBe(false)
  })

  it('is case-insensitive', () => {
    expect(glyphSvgIsMonochrome('<svg><path FILL="CURRENTCOLOR" Stroke="None"/></svg>')).toBe(true)
    expect(glyphSvgIsMonochrome('<svg><path stop-color="#FFF"/></svg>')).toBe(false)
  })

  it('does not mistake stroke-width or flood-color for paint', () => {
    expect(glyphSvgIsMonochrome('<svg><path stroke-width="2" stroke="currentColor"/></svg>')).toBe(true)
  })
})

describe('glyphSvgForRead', () => {
  it('treats absent and empty as no glyph', () => {
    expect(glyphSvgForRead(null)).toBeNull()
    expect(glyphSvgForRead(undefined)).toBeNull()
    expect(glyphSvgForRead('  ')).toBeNull()
  })

  it('treats a hand-written over-cap SVG as absent', () => {
    const big = `<svg>${'<path d="M0 0"/>'.repeat(GLYPH_SVG_MAX_BYTES / 10)}</svg>`
    expect(glyphSvgForRead(big)).toBeNull()
    expect(glyphSvgForRead('<svg/>')).toBe('<svg/>')
  })
})

describe('glyphSvgDataUri', () => {
  it('encodes the markup into an image data URI', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>'
    expect(glyphSvgDataUri(svg)).toBe(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`)
  })

  it('adds the SVG namespace a pasted icon left off, which an image needs to draw', () => {
    const uri = decodeURIComponent(glyphSvgDataUri('<svg viewBox="0 0 24 24"><circle r="2"/></svg>').split(',')[1])
    expect(uri).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle r="2"/></svg>')
  })
})
