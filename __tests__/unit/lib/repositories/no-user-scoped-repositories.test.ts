/**
 * @jest-environment node
 *
 * No per-user scoped repository layer (refactor-4-17-data-model-leftovers
 * §5.7 U2, Phase 8). Quilltap has one user, and Phase 7 moved every row saved
 * under another owner id to that user, so the scoped container that filtered
 * reads by owner and stamped writes with one was a second door beside
 * `getRepositories()`. Its guarantees live in the repositories now: a create
 * stamps the single user's id and an update never changes the owner
 * (`withSingleOwner` / `withoutOwner`, `lib/database/repositories/base.repository.ts`).
 *
 * Nothing anywhere in the repository (production code, tests, scripts, the
 * CLI) may name the scoped factory or its container type, or import or mock a
 * module at `repositories/user-scoped`.
 */

import { readSourceFiles } from '../../../helpers/source-tree'

const SELF = '__tests__/unit/lib/repositories/no-user-scoped-repositories.test.ts'
const PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['the scoped factory', /\bgetUserRepositories\b/],
  ['the scoped container type', /\bUserScopedRepositoryContainer\b/],
  ['the scoped module', /['"][^'"]*repositories\/user-scoped['"]/],
]

describe('no user-scoped repository layer', () => {
  const files = readSourceFiles({
    roots: ['.'],
    extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs'],
    includeTests: true,
    exclude: [SELF],
  })

  it('scans the whole tree, tests included', () => {
    expect(files.length).toBeGreaterThan(1000)
    expect(files.some((f) => f.rel.startsWith('__tests__/'))).toBe(true)
  })

  it('names neither the scoped factory, its container type nor its module', () => {
    const offenders: string[] = []
    for (const { rel, text } of files) {
      text.split('\n').forEach((line, i) => {
        for (const [what, pattern] of PATTERNS) {
          if (pattern.test(line)) offenders.push(`${rel}:${i + 1} (${what}): ${line.trim()}`)
        }
      })
    }
    expect(offenders).toEqual([])
  })
})
