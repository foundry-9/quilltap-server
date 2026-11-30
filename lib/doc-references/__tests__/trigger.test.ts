/**
 * Where `#` opens the document menu, and where it must not.
 *
 * The rule: `#` opens a word and is followed directly by a file-name character.
 * A Markdown heading, a bare `#` and a `#` inside a word all type as they
 * always have.
 */

import { findDocReferenceTrigger } from '@/lib/doc-references/trigger'

describe('findDocReferenceTrigger', () => {
  it.each([
    ['#scen', 0, 'scen'],
    ['see #scen', 4, 'scen'],
    ['(#notes', 1, 'notes'],
    ['#scenes/01-open', 0, 'scenes/01-open'],
    ['#01', 0, '01'],
    ['#Opening.md', 0, 'Opening.md'],
    ['read #résumé', 5, 'résumé'],
    ['#my_file-v2', 0, 'my_file-v2'],
  ])('opens on %j', (text, start, query) => {
    const match = findDocReferenceTrigger(text)
    expect(match).not.toBeNull()
    expect(match?.start).toBe(start)
    expect(match?.end).toBe(text.length)
    expect(match?.query).toBe(query)
  })

  it('keeps the query as typed, case included', () => {
    expect(findDocReferenceTrigger('#Scen')?.query).toBe('Scen')
  })

  it.each([
    ['a bare #', '#'],
    ['a Markdown heading', '# Title'],
    ['a heading being typed', '# '],
    ['a deeper heading', '## Section'],
    ['a doubled #', '##scen'],
    ['a # inside a word', 'C#'],
    ['a # glued to a word', 'issue#4'],
    ['a query a space has ended', '#scen '],
    ['a query followed by more prose', '#scen and then'],
    ['a # before punctuation', '#!'],
    ['plain prose', 'no trigger here'],
  ])('stays shut for %s', (_label, text) => {
    expect(findDocReferenceTrigger(text)).toBeNull()
  })

  it('gives up on a query too long to be a file fragment', () => {
    expect(findDocReferenceTrigger(`#${'a'.repeat(64)}`)).not.toBeNull()
    expect(findDocReferenceTrigger(`#${'a'.repeat(65)}`)).toBeNull()
  })
})
