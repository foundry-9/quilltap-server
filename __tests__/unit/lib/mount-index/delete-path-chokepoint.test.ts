/**
 * One delete path for the mount index (Refactor 4.13). A link and everything
 * hanging from it — chunks, a hard-link group of one, the content row and its
 * document/blob payload — leave through `removeLinkTx` / `removeLinksTx` in
 * the links repository; a store is torn down by the store cascade, and its
 * contents replaced by the swap of an overwriting import (`swap-store.ts`);
 * the orphan reaper sweeps what an older build stranded. Raw SQL deletes from
 * `doc_mount_*` anywhere else are how five copies of the delete drifted apart
 * (#189: chunks left answering search; #191: shared content destroyed).
 *
 * The link rows themselves have a narrower fence still: only the links
 * repository deletes from `doc_mount_file_links`. The cascade, the swap and the
 * reaper reach it through `removeMountLinksTx`, so no link can leave without its
 * chunks going, its hard-link group being settled and its content collected.
 *
 * A link changes path only through `moveLink`, which re-derives its policy
 * flags from the destination (`Disguises/` is closed to characters by path).
 * A `docMountFileLinks.update(...)` that writes `relativePath` skips that, and
 * a folder moved into `Disguises/` left its files readable and embeddable.
 *
 * Two shipped migrations delete as well, and are named below. The CLI's
 * hand-written code is scanned, its generated bundles where their source lives.
 * One CLI file is allowed, `maintenance-commands.js`: the CLI cannot import the
 * repositories, and that file's sweep (`sweepOrphanedMountFiles`, `maintenance
 * run`) mirrors `gcOrphanedFileRow` in SQL, with a test of its own.
 */

import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

const LINKS_REPOSITORY = 'lib/database/repositories/doc-mount-file-links.repository.ts'
const COLLAPSE_ROLLS = 'migrations/scripts/collapse-duplicate-avatar-rolls-v1.ts'
const SHIPPED = 'a shipped migration, which is history'

const TREE = {
  roots: ['lib', 'server', 'scripts', 'migrations', 'plugins', 'packages/quilltap/bin', 'packages/quilltap/lib'],
  extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs'],
  exclude: [/^packages\/.*\.generated\.js$/],
  sees: [
    LINKS_REPOSITORY,
    'lib/database/repositories/doc-mount-blobs.repository.ts',
    'lib/mount-index/scanner.ts',
    'packages/quilltap/lib/docs-commands.js',
  ],
} as const

defineFence({
  ...TREE,
  name: 'rows of the mount index deleted in SQL',
  door: 'removeLinkTx or removeLinksTx (the links repository), or the store cascade for a whole store',
  find: /DELETE\s+FROM\s+["'`]?doc_mount_/i,
  allowed: {
    [LINKS_REPOSITORY]: 'the door itself, which removes a link and what hangs from it',
    'lib/mount-index/delete-store-cascade.ts': { reason: 'the delete of a whole store', matches: 2 },
    'lib/mount-index/orphan-store-reaper.ts': { reason: 'sweeps what an older build stranded', matches: 6 },
    'lib/mount-index/swap-store.ts': { reason: 'an overwriting import replaces the contents of a store', matches: 2 },
    // Until `maintenance run` asks the server (S16.P13).
    'packages/quilltap/lib/maintenance-commands.js': { reason: "the CLI's own sweep of files that no link names", matches: 1 },
    [COLLAPSE_ROLLS]: { reason: SHIPPED, matches: 2 },
    'migrations/scripts/add-doc-mount-link-groups.ts': { reason: SHIPPED, matches: 3 },
  },
  catches: ["db.exec('DELETE FROM doc_mount_chunks')", 'db.prepare(`DELETE FROM "doc_mount_files" WHERE id = ?`)'],
  passes: ["db.prepare('SELECT id FROM doc_mount_files')", "db.prepare('DELETE FROM chats WHERE id = ?')"],
})

defineFence({
  ...TREE,
  name: 'a link row deleted in SQL',
  door: 'removeLinkTx or removeLinksTx (the links repository); the cascade, the swap and the reaper call removeMountLinksTx',
  find: /DELETE\s+FROM\s+["'`]?doc_mount_file_links\b/i,
  allowed: {
    [LINKS_REPOSITORY]: { reason: 'the door itself, in its one remove', matches: 1 },
    [COLLAPSE_ROLLS]: { reason: SHIPPED, matches: 1 },
  },
  catches: ["db.prepare('DELETE FROM doc_mount_file_links WHERE id = ?').run(id)"],
  passes: ["db.prepare('DELETE FROM doc_mount_files WHERE id = ?').run(id)"],
})

// That the one remove does take them all is tested on a database, in doc-mount-remove-link.test.ts.
defineFence({
  ...TREE,
  name: 'what hangs from a link (its aliases, meta and subjects) deleted in SQL',
  door: 'removeLinkTx or removeLinksTx (the links repository), which removes them with their link',
  find: /DELETE\s+FROM\s+["'`]?doc_mount_link_(?:aliases|meta|subjects)\b/i,
  allowed: { [LINKS_REPOSITORY]: 'the door itself, and the changes of a link that stays' },
  catches: [
    "db.prepare('DELETE FROM doc_mount_link_aliases WHERE linkId = ?').run(id)",
    "db.prepare('DELETE FROM doc_mount_link_meta WHERE linkId = ?').run(id)",
    "db.prepare('DELETE FROM doc_mount_link_subjects WHERE linkId = ?').run(id)",
  ],
  passes: ["db.prepare('SELECT alias FROM doc_mount_link_aliases WHERE linkId = ?').all(id)"],
})

defineFence({
  name: 'a raw DELETE in another doc-mount repository, whose table may be a constant',
  door: 'removeLinkTx or removeLinksTx (the links repository)',
  roots: ['lib/database/repositories'],
  // The repositories of the mount index alone.
  exclude: [/^lib\/database\/repositories\/(?!doc-mount-[^/]*\.repository\.ts$)/],
  sees: [
    LINKS_REPOSITORY,
    'lib/database/repositories/doc-mount-blobs.repository.ts',
    'lib/database/repositories/doc-mount-documents.repository.ts',
    'lib/database/repositories/doc-mount-files.repository.ts',
  ],
  find: /DELETE\s+FROM\s/i,
  allowed: { [LINKS_REPOSITORY]: 'the door itself, which removes a link and what hangs from it' },
  catches: ['db.prepare(`DELETE FROM ${TABLE} WHERE id = ?`).run(id)'],
  passes: ['await this._delete(id)'],
})

/** Every `docMountFileLinks.update(` whose argument object names `relativePath`. */
function movesByUpdate(file: FenceFile): Hit[] {
  return [...file.code.matchAll(/docMountFileLinks\.update\(/g)]
    .filter((match) => {
      const rest = file.code.slice(match.index + match[0].length)
      const end = rest.indexOf('})')
      return /\brelativePath\b/.test(end === -1 ? rest : rest.slice(0, end))
    })
    .map((match) => hitAt(file, match.index, 120))
}

defineFence({
  ...TREE,
  name: 'a link moved by a raw update of its path',
  door: 'docMountFileLinks.moveLink, which derives its policy flags from the new path',
  find: movesByUpdate,
  catches: ['await repos.docMountFileLinks.update(id, { relativePath, fileName })'],
  passes: [
    'await repos.docMountFileLinks.moveLink(id, { relativePath })',
    'await repos.docMountFileLinks.update(id, { description })\nlogger.debug("done", { relativePath })',
  ],
})
