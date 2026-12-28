/**
 * One door for "which store does this reference mean": `matchStoreRef`
 * (`lib/mount-index/store-ref.ts`). A reference is a store's name, its id, or
 * a name it used to carry, and a hand-rolled `name === needle || id === ref`
 * knows only the first two — so whatever it guards breaks the day the store is
 * renamed. A dozen such copies were folded into the matcher; this keeps the
 * next one from appearing.
 *
 * And one door for renaming a store: `DocMountPointsRepository.renameStores`
 * (reached through `update`), which keeps each store's former names in step.
 * A raw `UPDATE doc_mount_points SET name` anywhere else renames a store
 * without leaving its old name behind.
 *
 * Shipped migrations are history and exempt. The CLI (`packages/quilltap/`)
 * runs the matcher itself, from its core bundle: `findStore` (`db-helpers.js`)
 * hands `matchStoreRef` the store rows, and every CLI lookup of a store by
 * name goes through `findStore`; it is checked below for doing so.
 */

import fs from 'fs'
import path from 'path'
import { listSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROOT = process.cwd()
const SCANNED_ROOTS = ['lib', 'server', 'web/src']
const EXEMPT_DIRS = ['migrations/scripts']

/**
 * Files that compare a store's CURRENT name on purpose, each for a reason the
 * matcher does not serve.
 */
const NAME_COMPARE_ALLOWED = new Set([
  // The matcher itself, and the rules it rests on.
  path.join('lib', 'mount-index', 'store-ref.ts'),
  path.join('lib', 'mount-index', 'store-names.ts'),
  // "Is this name free?" — the name namespace, current names only.
  path.join('lib', 'database', 'repositories', 'doc-mount-points.repository.ts'),
  path.join('lib', 'database', 'repositories', 'mount-index-case-repair.ts'),
  path.join('lib', 'mount-index', 'unique-mount-point-name.ts'),
  // Import: whether an archive's name collides with a name held here.
  path.join('lib', 'import', 'quilltap-import', 'import-document-stores.ts'),
  path.join('lib', 'import', 'quilltap-import', 'reconcile.ts'),
])

/** The only file allowed to write `doc_mount_points.name` after a store exists. */
const RENAME_ALLOWED = new Set([
  path.join('lib', 'database', 'repositories', 'doc-mount-points.repository.ts'),
  // The table-init collision repair: a loser's old name is still held by the
  // store it collided with, so it is nobody's former name and needs no record.
  path.join('lib', 'database', 'repositories', 'mount-index-case-repair.ts'),
])

/** Source with comments removed, so a docstring may name what it replaced. */
function code(rel: string): string {
  return stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'))
}

/**
 * A store's name compared against a caller's string beside a comparison of
 * its id: the shape every hand-rolled reference matcher had. `mp`, `m`,
 * `mount`, `mountPoint`, `store` and `s` are the names those copies used.
 */
const STORE_VAR = String.raw`(?:mp|m|mount|mountPoint|store|s|existing)`
const HAND_ROLLED_MATCHERS = [
  // mp.name.toLowerCase() === needle || mp.id === ref   (either order, === or !==)
  new RegExp(String.raw`\b${STORE_VAR}\.name(?:\.trim\(\))?\.toLowerCase\(\)\s*[!=]==[^;\n]*[|&]{2}\s*\b${STORE_VAR}\.id\s*[!=]==`),
  new RegExp(String.raw`\b${STORE_VAR}\.id\s*[!=]==[^;\n]*[|&]{2}[^;\n]*\b${STORE_VAR}\.name(?:\.trim\(\))?\.toLowerCase\(\)\s*[!=]==`),
]

describe('store reference chokepoint', () => {
  const files: string[] = []
  beforeAll(() => {
    files.push(...listSourceFiles({ roots: SCANNED_ROOTS, exclude: [...EXEMPT_DIRS, /(^|\/)dist\//] }))
  })

  it('scans the files it fences', () => {
    expect(files).toEqual(
      expect.arrayContaining([
        path.join('lib', 'mount-index', 'store-ref.ts'),
        path.join('lib', 'doc-edit', 'path-resolver.ts'),
        path.join('lib', 'tools', 'handlers', 'doc-edit', 'blob-handlers.ts'),
        path.join('lib', 'tools', 'handlers', 'doc-edit', 'text-handlers.ts'),
        path.join('lib', 'tools', 'handlers', 'doc-edit', 'shared.ts'),
        path.join('lib', 'tools', 'operator-form', 'resolve.ts'),
        path.join('lib', 'research', 'scope.ts'),
        path.join('lib', 'documents', 'core', 'move.ts'),
      ]),
    )
  })

  it('no hand-rolled name-or-id store matcher outside the matcher', () => {
    const offenders = files
      .filter((rel) => !NAME_COMPARE_ALLOWED.has(rel))
      .filter((rel) => {
        const text = code(rel)
        return HAND_ROLLED_MATCHERS.some((pattern) => pattern.test(text))
      })
    expect(offenders).toEqual([])
  })

  it('sees a matcher that stands between a glob in a string and a later comment', () => {
    const matcher = 'stores.find((mp) => mp.name.toLowerCase() === needle || mp.id === ref)'
    const caught = (text: string): boolean => HAND_ROLLED_MATCHERS.some((pattern) => pattern.test(stripComments(text)))
    expect(caught(`const TOOLS = 'Tools/*.tool.json'\n${matcher}\n/* a later comment */\n`)).toBe(true)
    expect(caught(`const TOOLS = 'Tools/*.tool.json'\n// ${matcher}\n`)).toBe(false)
  })

  it('every site that takes a store reference goes through the matcher', () => {
    const through = (rel: string): boolean => /\b(?:matchStoreRef|findStoreByRef|sameStoreRef|storeNameLookup)\b/.test(code(rel))
    for (const rel of [
      path.join('lib', 'doc-edit', 'path-resolver.ts'),
      path.join('lib', 'tools', 'handlers', 'doc-edit', 'blob-handlers.ts'),
      path.join('lib', 'tools', 'handlers', 'doc-edit', 'text-handlers.ts'),
      path.join('lib', 'tools', 'handlers', 'doc-edit', 'shared.ts'),
      path.join('lib', 'tools', 'handlers', 'doc-edit', 'document-ui-handlers.ts'),
      path.join('lib', 'tools', 'operator-form', 'resolve.ts'),
      path.join('lib', 'research', 'scope.ts'),
      path.join('lib', 'documents', 'core', 'move.ts'),
      path.join('lib', 'services', 'librarian-notifications', 'writer.ts'),
      path.join('lib', 'chat-documents', 'store-ref.ts'),
    ]) {
      expect({ rel, through: through(rel) }).toEqual({ rel, through: true })
    }
  })

  it('nothing but the repository renames a store', () => {
    const RAW_RENAME = /UPDATE\s+["'`]?(?:doc_mount_points|\$\{this\.collectionName\})["'`]?\s+SET\s+["'`]?name\b/i
    const offenders = files
      .filter((rel) => !RENAME_ALLOWED.has(rel))
      .filter((rel) => RAW_RENAME.test(code(rel)))
    expect(offenders).toEqual([])
    // The fence is real: the repository does hold the statement.
    expect(RAW_RENAME.test(code(path.join('lib', 'database', 'repositories', 'doc-mount-points.repository.ts')))).toBe(true)
  })

  it('the CLI looks a store up through matchStoreRef', () => {
    const helpers = fs.readFileSync(path.join(ROOT, 'packages', 'quilltap', 'lib', 'db-helpers.js'), 'utf8')
    expect(/\bmatchStoreRef\(spec, targets\)/.test(helpers)).toBe(true)
    for (const rel of [
      path.join('packages', 'quilltap', 'lib', 'docs-commands.js'),
      path.join('packages', 'quilltap', 'lib', 'sync-command.js'),
    ]) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      expect({ rel, throughMatcher: /\bfindStore\(db, spec\)/.test(text) }).toEqual({ rel, throughMatcher: true })
    }
  })
})
