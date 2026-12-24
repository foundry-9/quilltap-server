/**
 * The correction to Prism's CSS grammar: a brace inside a quoted string is no
 * longer punctuation, real selectors still are selectors, and a grammar that
 * is absent or not the expected one is left alone.
 */

import { tightenCssSelector } from '@/lib/editor/code-prism-css'

type Selector = { pattern: RegExp }
type PrismLike = {
  languages: { css?: { selector?: Selector } }
  tokenize: (text: string, grammar: unknown) => Array<string | { type: string; content: unknown }>
}

const scope = globalThis as unknown as { Prism?: PrismLike }
const Prism = require('prismjs') as PrismLike
const css = Prism.languages.css as { selector: Selector }
const stock = css.selector.pattern

function tokens(text: string): string[] {
  return Prism.tokenize(text, Prism.languages.css)
    .filter((t): t is { type: string; content: unknown } => typeof t !== 'string')
    .map((t) => `${t.type} ${String(t.content)}`)
}

describe('tightenCssSelector', () => {
  const original = scope.Prism

  beforeEach(() => {
    scope.Prism = Prism
    Prism.languages.css = css
    css.selector.pattern = stock
  })

  afterAll(() => {
    scope.Prism = original
  })

  it('stops a quoted brace being read as punctuation', () => {
    const source = 'a { content: "{"; }'
    const braces = () => tokens(source).filter((t) => t === 'punctuation {')
    expect(braces()).toHaveLength(2)

    tightenCssSelector()

    expect(braces()).toHaveLength(1)
    expect(tokens(source)).toContain('string "{"')
  })

  it('keeps ordinary selectors, a quoted attribute included', () => {
    tightenCssSelector()
    expect(tokens('a[href="x"] > .b { }')).toContain('selector a[href="x"] > .b')
    expect(tokens('p {\n}\nq {}').filter((t) => t.startsWith('selector'))).toEqual(['selector p', 'selector q'])
    expect(css.selector.pattern.flags).toBe(stock.flags)
  })

  it('corrects once only', () => {
    tightenCssSelector()
    const corrected = css.selector.pattern
    tightenCssSelector()
    expect(css.selector.pattern).toBe(corrected)
  })

  it('leaves a selector pattern of another shape alone', () => {
    const other = /[a-z]+(?=\s*\{)/
    css.selector.pattern = other
    tightenCssSelector()
    expect(css.selector.pattern).toBe(other)
  })

  it('does nothing without Prism, the CSS grammar or a selector pattern', () => {
    scope.Prism = undefined
    expect(() => tightenCssSelector()).not.toThrow()

    scope.Prism = Prism
    delete Prism.languages.css
    expect(() => tightenCssSelector()).not.toThrow()

    Prism.languages.css = {}
    expect(() => tightenCssSelector()).not.toThrow()
    expect(Prism.languages.css).toEqual({})
  })
})
