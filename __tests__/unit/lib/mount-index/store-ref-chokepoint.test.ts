/**
 * Three fences for document-store references and renames over `lib`, `server`,
 * `web/src`, `scripts` and `packages/quilltap/lib` (released `migrations` stay
 * out of scope because they are history):
 *
 * 1. No hand-rolled name-or-id store matcher outside `matchStoreRef` /
 *    `findStoreByRef` (`lib/mount-index/store-ref.ts`). A reference is a
 *    store's name, its id, or a former name; hand-written matchers know only
 *    the first two and break when a store is renamed.
 * 2. No `docMountPoints.findByName…` outside `findAdoptableVault`
 *    (`lib/mount-index/character-vault.ts`), because `findByName` knows only
 *    current names and misses former names.
 * 3. No raw `UPDATE doc_mount_points SET name` outside
 *    `DocMountPointsRepository.renameStores` (and the table-init collision
 *    repair in `mount-index-case-repair.ts`), so former names stay in step.
 */

import { defineFence } from '../../../helpers/fence'

const TREE = {
  roots: ['lib', 'server', 'web/src', 'scripts', 'packages/quilltap/lib'],
  extensions: ['.ts', '.mts', '.js', '.mjs'],
  exclude: [/(^|\/)dist\//, /\.generated\.js$/],
  sees: [
    'lib/mount-index/store-ref.ts',
    'lib/doc-edit/path-resolver.ts',
    'packages/quilltap/lib/db-helpers.js',
    'scripts/sync-wiki.ts',
  ],
} as const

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

defineFence({
  ...TREE,
  name: 'hand-rolled store matchers',
  door: 'matchStoreRef or findStoreByRef (lib/mount-index/store-ref.ts)',
  find: HAND_ROLLED_MATCHERS,
  catches: [
    'stores.find((mp) => mp.name.toLowerCase() === needle || mp.id === ref)',
    'stores.find((store) => store.id === ref || store.name.trim().toLowerCase() === needle)',
    'stores.filter((s) => s.name.toLowerCase() !== needle && s.id !== ref)',
  ],
  passes: [
    'const match = matchStoreRef(ref, stores)',
    'stores.find((store) => store.id === id)',
  ],
})

defineFence({
  ...TREE,
  name: 'stores looked up by name',
  door: 'matchStoreRef or findStoreByRef (lib/mount-index/store-ref.ts), handed the stores the caller may reach (findByName does not know former names)',
  find: /\bdocMountPoints\s*[?!]?\s*\.\s*findByName\w*/,
  allowed: {
    'lib/mount-index/character-vault.ts#findAdoptableVault': {
      reason: 'looks for a leftover vault under the exact name a new one would get',
      matches: 1,
    },
  },
  catches: [
    'const stores = await repos.docMountPoints.findByName(name)',
    'await getRepositories().docMountPoints\n  .findByNameOrThrow(name)',
  ],
  passes: [
    'const store = findStoreByRef(ref, await repos.docMountPoints.findEnabled())',
    'const tag = await repos.tags.findByName(name)',
  ],
})

defineFence({
  ...TREE,
  name: 'store renames',
  door: 'DocMountPointsRepository.update or renameStores, which keep the former names in step',
  find: /UPDATE\s+["'`]?(?:doc_mount_points|\$\{this\.collectionName\})["'`]?\s+SET\s+["'`]?name\b/i,
  allowed: {
    'lib/database/repositories/doc-mount-points.repository.ts': {
      reason: 'the door itself, renameStores',
      matches: 1,
    },
    'lib/database/repositories/mount-index-case-repair.ts': {
      reason: 'a store that loses a name collision gives up a name that another store still holds, so there is no former name to record',
      matches: 1,
    },
  },
  catches: [
    "db.prepare('UPDATE doc_mount_points SET name = ? WHERE id = ?')",
    'db.prepare(`UPDATE "${this.collectionName}" SET "name" = ?`)',
  ],
  passes: ["db.prepare('UPDATE doc_mount_points SET enabled = ? WHERE id = ?')"],
})
