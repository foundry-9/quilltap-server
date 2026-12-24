/**
 * `glyphSvgRefusal` (`lib/glyph/editor`); `ApiFetchError`
 * (`lib/query/fetcher`).
 */

import { glyphSvgRefusal } from '@/lib/glyph/editor'
import { ApiFetchError } from '@/lib/query/fetcher'

describe('glyphSvgRefusal', () => {
  it('reads an INVALID_SVG 400 from apiFetch and from an item request error', () => {
    const fetchError = new ApiFetchError('Request failed', 400, {
      error: 'An SVG glyph may be at most 16 KB',
      details: { code: 'INVALID_SVG' },
    })
    expect(glyphSvgRefusal(fetchError)).toBe('An SVG glyph may be at most 16 KB')
    const itemError = Object.assign(new Error('An SVG glyph must start with an <svg> element'), { code: 'INVALID_SVG' })
    expect(glyphSvgRefusal(itemError)).toBe('An SVG glyph must start with an <svg> element')
    expect(glyphSvgRefusal(new ApiFetchError('x', 400, { error: 'other' }))).toBeNull()
    expect(glyphSvgRefusal(new Error('nope'))).toBeNull()
  })
})
