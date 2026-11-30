/**
 * The Markdown form of a `#` document reference: `#[path](qtap://Store/path)`.
 *
 * The composer's chip writes it, the transformer reads it back, and the Salon
 * turn pulls the pairs out of the operator's message. What this suite pins is
 * that every string the parser accepts is one the formatter would have written
 * — a round trip is byte-for-byte — and that near-misses are left as prose.
 */

import {
  docReferencePattern,
  encodeDocReferenceUri,
  escapeDocReferenceDisplay,
  formatDocReference,
  normalizeDocReferenceDisplay,
  parseDocReferences,
  unescapeDocReferenceDisplay,
} from '@/lib/chat/parse-doc-references'
import { parseQtapUri } from '@/lib/doc-edit/qtap-uri'

describe('parseDocReferences', () => {
  it('pulls the address and the display text out of a message', () => {
    const text = 'Have a look at #[scenes/01-opening.md](qtap://Novel%20Drafts/scenes/01-opening.md) before you answer.'
    expect(parseDocReferences(text)).toEqual([
      { uri: 'qtap://Novel%20Drafts/scenes/01-opening.md', displayName: 'scenes/01-opening.md' },
    ])
  })

  it('finds several references, in order', () => {
    const text = '#[a.md](qtap://S/a.md) and #[b.md](qtap://S/b.md)'
    expect(parseDocReferences(text).map((r) => r.displayName)).toEqual(['a.md', 'b.md'])
  })

  it('keeps one entry per address; the first display text wins', () => {
    const text = '#[first](qtap://S/a.md) then #[second](qtap://S/a.md)'
    expect(parseDocReferences(text)).toEqual([{ uri: 'qtap://S/a.md', displayName: 'first' }])
  })

  it('unescapes a closing bracket and a backslash in the display text', () => {
    // `[` needs no escape; only `]` and `\` do.
    expect(parseDocReferences(String.raw`#[notes [draft\].md](qtap://S/x.md)`)[0].displayName).toBe('notes [draft].md')
    expect(parseDocReferences(String.raw`#[a\\b.md](qtap://S/y.md)`)[0].displayName).toBe(String.raw`a\b.md`)
  })

  it.each([
    ['an ordinary link', '[scenes](qtap://S/a.md)'],
    ['a web address', '#[site](https://example.com/a.md)'],
    ['a heading', '# [Title](qtap://S/a.md)'],
    ['an empty display', '#[](qtap://S/a.md)'],
    ['a lone backslash in the display', String.raw`#[a\b](qtap://S/a.md)`],
    ['a display broken across lines', '#[a\nb](qtap://S/a.md)'],
    ['whitespace in the address', '#[a](qtap://S/a b.md)'],
  ])('leaves %s alone', (_label, text) => {
    expect(parseDocReferences(text)).toEqual([])
  })

  it('answers nothing for empty input', () => {
    expect(parseDocReferences('')).toEqual([])
    expect(parseDocReferences(null)).toEqual([])
    expect(parseDocReferences(undefined)).toEqual([])
  })
})

describe('formatDocReference', () => {
  it('writes the form the parser reads', () => {
    const reference = { uri: 'qtap://Novel%20Drafts/scenes/01-opening.md', displayName: 'scenes/01-opening.md' }
    expect(formatDocReference(reference)).toBe('#[scenes/01-opening.md](qtap://Novel%20Drafts/scenes/01-opening.md)')
  })

  it.each([
    'plain.md',
    'notes [draft].md',
    String.raw`back\slash.md`,
    'under_score_.md',
    '*starred*.md',
    'Ünïcödé — notes.md',
  ])('round-trips the display text %j', (displayName) => {
    const reference = { uri: 'qtap://S/x.md', displayName }
    expect(parseDocReferences(formatDocReference(reference))).toEqual([reference])
  })

  it('round-trips every string the parser accepts, byte for byte', () => {
    const sources = [
      '#[a.md](qtap://S/a.md)',
      String.raw`#[a\]b\\c](qtap://S/a.md)`,
      '#[a(b).md](qtap://S/a%28b%29.md)',
      '#[x](qtap://3f2b8c1e-0000-4000-8000-000000000000/deep/path/x.md#Heading:2)',
    ]
    for (const source of sources) {
      const [reference] = parseDocReferences(source)
      expect(formatDocReference(reference)).toBe(source)
    }
  })

  it('escapes and unescapes as inverses', () => {
    const raw = String.raw`a]b\c]]\\`
    expect(unescapeDocReferenceDisplay(escapeDocReferenceDisplay(raw))).toBe(raw)
  })
})

describe('encodeDocReferenceUri', () => {
  it('percent-encodes parentheses so the address cannot end the link early', () => {
    const encoded = encodeDocReferenceUri('qtap://Store/notes (old)/a(1).md')
    expect(encoded).toBe('qtap://Store/notes%20%28old%29/a%281%29.md')
    expect(docReferencePattern().test(`#[x](${encoded})`)).toBe(true)
  })

  it('leaves an address without them unchanged, and is idempotent', () => {
    const uri = 'qtap://Novel%20Drafts/scenes/01-opening.md'
    expect(encodeDocReferenceUri(uri)).toBe(uri)
    const once = encodeDocReferenceUri('qtap://S/a(b).md')
    expect(encodeDocReferenceUri(once)).toBe(once)
  })

  it('decodes to the same path through the qtap codec', () => {
    const parts = parseQtapUri(encodeDocReferenceUri('qtap://Store/a(b).md'))
    expect(parts.mountPoint).toBe('Store')
    expect(parts.path).toBe('a(b).md')
  })
})

describe('normalizeDocReferenceDisplay', () => {
  it('flattens line breaks and falls back to the address', () => {
    expect(normalizeDocReferenceDisplay('a\n b', 'qtap://S/a.md')).toBe('a b')
    expect(normalizeDocReferenceDisplay('   ', 'qtap://S/a.md')).toBe('qtap://S/a.md')
  })
})
