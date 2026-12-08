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
 * the TypeScript parser. Since spec Phase 10 no file but the door constructs
 * a client, and every `openai` import in a plugin source is type-only
 * (`import type`, or every named binding marked `type`), so no plugin bundles
 * the package. The frozen `packages/plugin-utils` is not read: it is deleted
 * with the legacy packages (spec 1 Phase 9).
 */

import ts from 'typescript'
import { MOVED_BUNDLED_PLUGINS } from '../../helpers/moved-bundled-plugins'
import { readSourceFiles } from '../../helpers/source-tree'

/** The one file that may construct an OpenAI client. */
const THE_DOOR = 'packages/plugin-sdk/src/openai-compatible.ts'

/** Imports of `openai` (or a subpath) in a source that bring a value in, not only types. */
function valueImportsOfOpenAI(rel: string, text: string): string[] {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const found: string[] = []
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue
    const spec = statement.moduleSpecifier
    if (!spec || !ts.isStringLiteral(spec) || !/^openai(?:\/|$)/.test(spec.text)) continue
    const line = `${rel}:${sf.getLineAndCharacterOfPosition(statement.getStart(sf)).line + 1}`
    if (ts.isExportDeclaration(statement)) {
      if (!statement.isTypeOnly) found.push(line)
      continue
    }
    const clause = statement.importClause
    if (!clause) {
      found.push(line) // a side-effect import
      continue
    }
    if (clause.isTypeOnly) continue
    const bindings = clause.namedBindings
    const valueNamed =
      bindings !== undefined &&
      (ts.isNamespaceImport(bindings) || bindings.elements.some((element) => !element.isTypeOnly))
    if (clause.name !== undefined || valueNamed) found.push(line)
  }
  return found
}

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

  it('nothing else does', () => {
    const elsewhere = constructions.filter((c) => c.rel !== THE_DOOR).flatMap((c) => c.found)
    expect(elsewhere).toEqual([])
  })

  it('every bundled plugin imports openai for types only', () => {
    const plugins = files.filter((f) => f.rel.startsWith('plugins/dist/'))
    expect(new Set(plugins.map((f) => f.rel.split('/')[2]))).toEqual(new Set(MOVED_BUNDLED_PLUGINS))
    expect(plugins.flatMap((f) => valueImportsOfOpenAI(f.rel, f.text))).toEqual([])
  })

  it('tells a type-only import from a value import', () => {
    expect(valueImportsOfOpenAI('a.ts', "import type OpenAI from 'openai'")).toEqual([])
    expect(valueImportsOfOpenAI('a.ts', "import type { Images } from 'openai/resources'")).toEqual([])
    expect(valueImportsOfOpenAI('a.ts', "import { type Images } from 'openai/resources'")).toEqual([])
    expect(valueImportsOfOpenAI('a.ts', "import OpenAI from 'openai'")).toEqual(['a.ts:1'])
    expect(valueImportsOfOpenAI('a.ts', "import { toFile } from 'openai'")).toEqual(['a.ts:1'])
    expect(valueImportsOfOpenAI('a.ts', "import * as sdk from 'openai'")).toEqual(['a.ts:1'])
    expect(valueImportsOfOpenAI('a.ts', "import 'openai/shims/node'")).toEqual(['a.ts:1'])
    expect(valueImportsOfOpenAI('a.ts', "export { toFile } from 'openai'")).toEqual(['a.ts:1'])
    expect(valueImportsOfOpenAI('a.ts', "import type { X } from 'openai-like'")).toEqual([])
  })

  it('catches the forms it is meant to', () => {
    expect(openAIConstructions('a.ts', 'const c = new OpenAI({ apiKey })')).toEqual(['a.ts:1'])
    expect(openAIConstructions('a.ts', 'const c = openAIClient({ apiKey, call: "image" })')).toEqual([])
    expect(openAIConstructions('a.ts', 'const c = new OpenAIEmbeddings()')).toEqual([])
  })
})
