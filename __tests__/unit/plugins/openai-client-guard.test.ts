/**
 * @jest-environment node
 *
 * `new OpenAI(` is written in one place: `openAIClient` in the SDK's
 * `/openai-compatible` entry (refactor-4-17-first-party-plugins.md §5.7, §7
 * Phase 9). Every plugin that talks to an OpenAI-style API gets its client
 * there, with the call's budget, its retries and the Quilltap User-Agent, and
 * imports `openai` for types only, so the host lends one copy of the SDK.
 *
 * This reads the SDK's sources, the host's, and every bundled plugin's with
 * the TypeScript parser. The two plugins still on the legacy SDK that build
 * their own clients (OpenAI and Grok) are an allowance that spec Phase 10
 * empties; a further case fails when an allowed file no longer needs it. The
 * frozen `packages/plugin-utils` is not read: it is deleted with the legacy
 * build (spec 1 Phase 9).
 */

import ts from 'typescript'
import { MOVED_BUNDLED_PLUGINS } from '../../helpers/moved-bundled-plugins'
import { readSourceFiles } from '../../helpers/source-tree'

/** The one file that may construct an OpenAI client. */
const THE_DOOR = 'packages/plugin-sdk/src/openai-compatible.ts'

/** Removed in spec Phase 10, when OpenAI and Grok move onto `openAIClient`. */
const UNTIL_PHASE_10: readonly string[] = [
  'plugins/dist/qtap-plugin-grok/image-provider.ts',
  'plugins/dist/qtap-plugin-grok/provider.ts',
  'plugins/dist/qtap-plugin-openai/image-provider.ts',
  'plugins/dist/qtap-plugin-openai/provider.ts',
]

/** Lines of a source that construct an OpenAI client. */
function openAIConstructions(rel: string, text: string): string[] {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'OpenAI') {
      found.push(`${rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

describe('one OpenAI client', () => {
  const files = readSourceFiles({
    roots: ['packages/plugin-sdk/src', 'plugins/dist', 'lib', 'app', 'components'],
    extensions: ['.ts', '.tsx'],
  })
  const constructions = files.map((f) => ({ rel: f.rel, found: openAIConstructions(f.rel, f.text) }))

  it('reads the sources', () => {
    expect(files.map((f) => f.rel)).toContain(THE_DOOR)
    expect(files.map((f) => f.rel)).toContain('plugins/dist/qtap-plugin-deepseek/provider.ts')
  })

  it('openAIClient constructs it, once', () => {
    expect(constructions.find((c) => c.rel === THE_DOOR)?.found).toHaveLength(1)
  })

  it('nothing else does, beyond the plugins Phase 10 moves', () => {
    const elsewhere = constructions
      .filter((c) => c.rel !== THE_DOOR && !UNTIL_PHASE_10.includes(c.rel))
      .flatMap((c) => c.found)
    expect(elsewhere).toEqual([])
  })

  it('no moved plugin is in the allowance', () => {
    expect(UNTIL_PHASE_10.filter((rel) => MOVED_BUNDLED_PLUGINS.includes(rel.split('/')[2]))).toEqual([])
  })

  it('the allowance names only files that still need it', () => {
    const stale = UNTIL_PHASE_10.filter((rel) => (constructions.find((c) => c.rel === rel)?.found.length ?? 0) === 0)
    expect(stale).toEqual([])
  })

  it('catches the forms it is meant to', () => {
    expect(openAIConstructions('a.ts', 'const c = new OpenAI({ apiKey })')).toEqual(['a.ts:1'])
    expect(openAIConstructions('a.ts', 'const c = openAIClient({ apiKey, call: "image" })')).toEqual([])
    expect(openAIConstructions('a.ts', 'const c = new OpenAIEmbeddings()')).toEqual([])
  })
})
