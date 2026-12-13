/**
 * @jest-environment node
 *
 * Every module-level `AsyncLocalStorage` is held through `processSingleton`
 * (#643; "Process-wide state" in docs/developer/rules/platform.md).
 *
 * Next may evaluate one server module several times in a single process (the
 * instrumentation bundle and each route bundle). A bare top-level
 * `new AsyncLocalStorage()` is then one store per copy, and a scope entered
 * with `run()` through one copy is invisible to `getStore()` in another: the
 * reader sees no dry-run scope, no round, no job. The module-state gate does
 * not count an `AsyncLocalStorage` (it is neither a collection nor a project
 * class), so this gate covers it: a `new AsyncLocalStorage` outside any
 * function must sit inside a `processSingleton(…)` call.
 */

import ts from 'typescript'

import { readSourceFiles } from '../../helpers/source-tree'

const SCAN = {
  roots: ['lib', 'app', 'components', 'hooks', 'instrumentation.ts', 'first-startup'],
}
const RULES = 'docs/developer/rules/platform.md, "Process-wide state"'

/** `file:line` of each module-level `new AsyncLocalStorage` not inside a processSingleton call. */
function bareStores(rel: string, text: string): string[] {
  if (!text.includes('AsyncLocalStorage')) return []
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const hits: string[] = []

  const isHeld = (node: ts.Node): boolean => {
    for (let p = node.parent; p; p = p.parent) {
      // Made per call, not per module copy: not this gate's concern.
      if (ts.isFunctionLike(p)) return true
      if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === 'processSingleton') return true
    }
    return false
  }

  const visit = (node: ts.Node): void => {
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'AsyncLocalStorage' &&
      !isHeld(node)
    ) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
      hits.push(`${rel}:${line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return hits
}

describe('AsyncLocalStorage is process-wide (#643)', () => {
  it('the detector tells a bare store from a held one', () => {
    expect(bareStores('a.ts', 'const s = new AsyncLocalStorage<string>()')).toEqual(['a.ts:1'])
    expect(bareStores('b.ts', "const s = processSingleton('x.y', () => new AsyncLocalStorage<string>())")).toEqual([])
    expect(
      bareStores('c.ts', "const state = processSingleton('x.z', () => ({\n  m: new Map(),\n  als: new AsyncLocalStorage(),\n}))"),
    ).toEqual([])
    expect(bareStores('d.ts', 'export const box = { als: new AsyncLocalStorage() }')).toEqual(['d.ts:1'])
    expect(bareStores('e.ts', 'function make() { return new AsyncLocalStorage() }')).toEqual([])
  })

  it('no server module holds a bare module-level AsyncLocalStorage', () => {
    const files = readSourceFiles(SCAN)
    expect(files.length).toBeGreaterThan(100)
    const hits = files.flatMap((f) => bareStores(f.rel, f.text))
    if (hits.length > 0) {
      throw new Error(
        `[async-local-storage] A module-level AsyncLocalStorage is one store per bundle copy, so a scope ` +
          `entered through one copy is invisible to another. Hold it through ` +
          `processSingleton('<area>.<name>', () => new AsyncLocalStorage()) (lib/utils/process-singleton.ts).\n` +
          hits.map((h) => `  ${h}`).join('\n') +
          `\n\nSee ${RULES}.`,
      )
    }
  })
})
