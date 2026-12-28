/**
 * The gate over the gates. A test that reads source is only as good as what it
 * can see of it.
 *
 * Rule 1: no test removes comments by itself. `stripComments` (code) and
 * `stripCssComments` (stylesheets) in `__tests__/helpers/source-tree.ts` are the
 * two ways. A private expression takes the `/*` in a string such as
 * `'Tools/*.tool.json'`, or in a line comment, for the start of a comment and
 * blanks the code after it up to the next real end of one. A filter that drops
 * lines by how they begin loses code that follows a comment on its line, and
 * keeps a comment that follows code.
 */

import { readSourceFiles, stripComments } from '../../helpers/source-tree'

const SELF = '__tests__/unit/architecture/gate-hygiene.test.ts'

/** What a private stripper looks like, read in the test's own source with its comments removed. */
const PRIVATE_STRIPPER: readonly RegExp[] = [
  // An expression for a whole block comment: /\/\*[\s\S]*?\*\//
  /\\\/\\\*[^\n]{1,40}?\\\*\\\//,
  // A replace of a line comment to the end of its line: .replace(/\/\/.*$/gm, …)
  /\.replace(?:All)?\(\s*\/[^\n]{0,30}?\\\/\\\/(?:\.|\[\^\\n\])\*/,
  // A test of how a line begins: /^\s*(\*|\/\/|\/\*)/
  /\^\\s\*\((?:\?:)?[^)\n]*\\\/(?:\\\/|\\\*)[^)\n]*\)/,
  // The same with startsWith: line.startsWith('//') or line.startsWith('/*')
  /\.startsWith\(\s*(['"`])\/[/*]\1/,
]

const stripsByItself = (text: string): boolean => {
  const code = stripComments(text)
  return PRIVATE_STRIPPER.some((pattern) => pattern.test(code))
}

/** Tests that match and may, and why. */
const STRIPPER_ALLOWED: Readonly<Record<string, string>> = {
  [SELF]: 'holds the samples below',
  '__tests__/unit/config/child-bundle-import-meta.test.ts': 'reads the built bundle, where a comment names the module that follows',
}

describe('a test removes comments through source-tree.ts', () => {
  const tests = readSourceFiles({
    roots: ['.'],
    extensions: ['.ts', '.tsx', '.js', '.mjs'],
    includeTests: true,
    exclude: ['web', '__tests__/helpers/source-tree.ts'],
  }).filter(({ rel }) => /\.test\.[cm]?[jt]sx?$/.test(rel) || rel.startsWith('__tests__/helpers/'))
  const found = tests.filter(({ text }) => stripsByItself(text)).map(({ rel }) => rel)

  it('reads the tests of the server, the packages and the shared helpers', () => {
    expect(tests.length).toBeGreaterThan(2000)
    expect(tests.map(({ rel }) => rel)).toEqual(expect.arrayContaining([
      SELF,
      '__tests__/helpers/web-source-gates.ts',
      'packages/quilltap/lib/__tests__/child-process-env.test.js',
    ]))
  })

  it('no test has a comment stripper of its own', () => {
    expect(found.filter((rel) => !(rel in STRIPPER_ALLOWED))).toEqual([])
  })

  it('every allowed test still needs its place', () => {
    expect(Object.keys(STRIPPER_ALLOWED).filter((rel) => !found.includes(rel))).toEqual([])
  })

  it.each([
    ['a block comment', String.raw`const code = text.replace(/\/\*[\s\S]*?\*\//g, '')`],
    ['a block comment, spelled another way', String.raw`const code = text.replace(/\/\*(?:.|\n)*?\*\//g, '')`],
    ['a line comment', String.raw`const code = text.replace(/(^|[^:])\/\/.*$/gm, '$1')`],
    ['a line comment, spelled another way', String.raw`const code = text.replace(/\/\/[^\n]*/g, '')`],
    ['a filter of lines', String.raw`lines.filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))`],
    ['a filter of lines by startsWith', `lines.filter((line) => !line.trim().startsWith('//'))`],
  ])('catches %s', (_what, source) => {
    expect(stripsByItself(source)).toBe(true)
  })

  it.each([
    ['the shared stripper', "const code = stripComments(text)"],
    ['an expression quoted in a comment', String.raw`// not .replace(/\/\*[\s\S]*?\*\//g, '')`],
    ['a glob in an expression', String.raw`expect(sh).toMatch(/rm -rf plugins\/dist\/\*\/node_modules/)`],
    ['an address', String.raw`url.replace(/^https?:\/\//, '')`],
    ['a path that starts at the root', "rel.startsWith('/')"],
  ])('passes %s', (_what, source) => {
    expect(stripsByItself(source)).toBe(false)
  })
})
