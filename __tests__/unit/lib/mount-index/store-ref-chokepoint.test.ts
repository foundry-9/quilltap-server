/**
 * @jest-environment node
 *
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
 * cannot import the repositories and mirrors the matcher in SQL
 * (`findMountByFormerName`); it is checked below for doing so.
 */

import fs from 'fs'
import path from 'path'

const ROOT = process.cwd()
const SCANNED_ROOTS = ['lib', 'app', 'components']
const EXEMPT_DIRS = [path.join('migrations', 'scripts')]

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

function walk(dir: string, out: string[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    const rel = path.relative(ROOT, full)
    if (EXEMPT_DIRS.some((d) => rel === d || rel.startsWith(d + path.sep))) continue
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(rel)
  }
}

/** Source with comments removed, so a docstring may name what it replaced. */
function code(rel: string): string {
  return fs
    .readFileSync(path.join(ROOT, rel), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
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
    for (const root of SCANNED_ROOTS) walk(path.join(ROOT, root), files)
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

  it('the CLI falls back to a former name where it looks a store up by name', () => {
    for (const rel of [
      path.join('packages', 'quilltap', 'lib', 'docs-commands.js'),
      path.join('packages', 'quilltap', 'lib', 'sync-command.js'),
    ]) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      expect({ rel, fallsBack: /findMountByFormerName\(db, spec\)/.test(text) }).toEqual({ rel, fallsBack: true })
    }
  })
})
