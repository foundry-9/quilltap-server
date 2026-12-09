/**
 * @jest-environment node
 */

/**
 * The two packages the plugin SDK replaced are gone
 * (refactor-4-17-plugin-contract.md §6 Phase 9, §7).
 *
 * `@quilltap/plugin-types` and `@quilltap/plugin-utils` were deleted from the
 * tree with the contract-0 loading path, the root dependency, the Jest and
 * TypeScript mappings and the lint rules that named them. Their names may
 * appear only where the history or the migration is written down:
 *
 * - `docs/` (the CHANGELOG, `docs/changes/`, `docs/releases/`, the specs and
 *   the developer guides that carry the migration table);
 * - `packages/plugin-sdk/README.md`, the published README's migration table;
 * - `.claude/release-checklist/ledgers/`, the record of past release walks.
 *
 * Anywhere else — code, tests, configuration, CI, the plugins and their
 * guides, the help pages — a mention is either a leftover or a new dependency
 * on a package that is deprecated on npm.
 */

import { readSourceFiles } from '../../helpers/source-tree'

const THIS_FILE = '__tests__/unit/plugins/legacy-packages-removed.test.ts'

const RETIRED = ['@quilltap/plugin-types', '@quilltap/plugin-utils']

/** Where the names may still be written, each a path prefix. */
const ALLOWED = ['docs/', 'packages/plugin-sdk/README.md', '.claude/release-checklist/ledgers/', THIS_FILE]

/** Files that are not text. */
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|icns|svgz|woff2?|ttf|otf|eot|zip|qtap-theme|gz|tgz|pdf|mp3|wav|msgpack|db|sqlite)$/i

describe('the retired plugin packages', () => {
  const files = readSourceFiles({ roots: ['.'], extensions: [''], includeTests: true, exclude: [BINARY] })

  it('scans the repository', () => {
    const scanned = files.map(({ rel }) => rel)
    expect(scanned.length).toBeGreaterThan(1000)
    expect(scanned).toEqual(expect.arrayContaining(['package.json', 'jest.config.ts', 'CLAUDE.md', THIS_FILE]))
  })

  it('are named nowhere outside docs/, the SDK README and the release ledgers', () => {
    const offenders = files
      .filter(({ rel }) => !ALLOWED.some((prefix) => rel.startsWith(prefix)))
      .flatMap(({ rel, text }) =>
        text
          .split('\n')
          .map((line, i) => ({ line, i }))
          .filter(({ line }) => RETIRED.some((name) => line.includes(name)))
          .map(({ i }) => `${rel}:${i + 1}`),
      )
    expect(offenders).toEqual([])
  })

  it('have no source left in packages/', () => {
    const left = files.filter(({ rel }) => rel.startsWith('packages/plugin-types/') || rel.startsWith('packages/plugin-utils/'))
    expect(left.map(({ rel }) => rel)).toEqual([])
  })
})
