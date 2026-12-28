/**
 * Regression: `node:crypto` must stay out of the browser bundle.
 *
 * `lib/services/character-field-semantics.ts` once imported its vault path
 * constants from `lib/characters/vault/layout.ts`, which pulls the layout's
 * parsers, and through them `lib/utils/stable-uuid.ts` (`node:crypto`), into
 * the new-character page's browser bundle, and the release build failed. The
 * constants now live in client-safe `lib/characters/vault/paths.ts`.
 *
 * This walks the static (value) import graph from each shared entry and fails
 * if any module on it imports a `node:` specifier. The whole Angular app is
 * held to the wider rule by `__tests__/unit/web-gates/source-gates.test.ts`.
 */

import fs from 'fs'
import path from 'path'
import { stripComments } from '../../../helpers/source-tree'

const ROOT = process.cwd()

/** Entries that must be browser-safe end to end. */
const CLIENT_SAFE_ENTRIES = [
  'lib/characters/vault/paths.ts',
  'lib/services/character-field-semantics.ts',
]

const EXTENSIONS = ['.ts', '.js', '.mjs', '/index.ts', '/index.js']

function resolveLocal(spec: string, fromFile: string): string | null {
  let base: string
  if (spec.startsWith('@/')) base = path.join(ROOT, spec.slice(2))
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(fromFile), spec)
  else return null
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base
  for (const ext of EXTENSIONS) {
    if (fs.existsSync(base + ext)) return base + ext
  }
  return null
}

/** Value import / re-export specifiers in a source file (type-only excluded). */
function valueSpecifiers(source: string): string[] {
  const stripped = stripComments(source)
  const specs: string[] = []
  const re = /^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(stripped))) {
    if (m[2]) continue // `import type` / `export type`
    const clause = m[3]
    // `import { type A, type B } from` — every binding type-only
    const braces = clause.match(/^\{([\s\S]*)\}$/)
    if (braces) {
      const names = braces[1].split(',').map((s) => s.trim()).filter(Boolean)
      if (names.length > 0 && names.every((n) => n.startsWith('type '))) continue
    }
    specs.push(m[4])
  }
  const bare = /^\s*import\s+['"]([^'"]+)['"]/gm
  while ((m = bare.exec(stripped))) specs.push(m[1])
  return specs
}

/** Returns the chain from `entry` to the first `node:` import, or null. */
function findBuiltinChain(entry: string): string[] | null {
  const start = path.join(ROOT, entry)
  const seen = new Set<string>()
  const queue: Array<{ file: string; chain: string[] }> = [{ file: start, chain: [entry] }]
  while (queue.length) {
    const { file, chain } = queue.shift()!
    if (seen.has(file)) continue
    seen.add(file)
    const source = fs.readFileSync(file, 'utf8')
    for (const spec of valueSpecifiers(source)) {
      if (spec.startsWith('node:')) return [...chain, spec]
      const next = resolveLocal(spec, file)
      if (next && !seen.has(next)) {
        queue.push({ file: next, chain: [...chain, path.relative(ROOT, next)] })
      }
    }
  }
  return null
}

describe('client-safe vault paths', () => {
  it('paths.ts imports nothing at all', () => {
    const source = fs.readFileSync(path.join(ROOT, 'lib/characters/vault/paths.ts'), 'utf8')
    expect(valueSpecifiers(source)).toEqual([])
  })

  it('character-field-semantics takes its vault paths from paths.ts, not layout.ts', () => {
    const source = fs.readFileSync(
      path.join(ROOT, 'lib/services/character-field-semantics.ts'),
      'utf8'
    )
    const specs = valueSpecifiers(source)
    expect(specs).toContain('@/lib/characters/vault/paths')
    expect(specs).not.toContain('@/lib/characters/vault/layout')
  })

  it('layout.ts re-exports the same constants paths.ts defines', async () => {
    const paths = await import('@/lib/characters/vault/paths')
    const layout = await import('@/lib/characters/vault/layout')
    for (const [name, value] of Object.entries(paths)) {
      expect((layout as Record<string, unknown>)[name]).toBe(value)
    }
  })

  it.each(CLIENT_SAFE_ENTRIES)('%s reaches no node: import through value imports', (entry) => {
    expect(findBuiltinChain(entry)).toBeNull()
  })

  it('the walker does catch the original chain through layout.ts', () => {
    // Guard the guard: layout.ts is server-side and must be reported.
    const chain = findBuiltinChain('lib/characters/vault/layout.ts')
    expect(chain).not.toBeNull()
    expect(chain![chain!.length - 1]).toBe('node:crypto')
  })
})
