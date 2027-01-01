/**
 * Every reader of a store's bytes asks the read door (`storeMayBeRead`,
 * `capabilities.ts`): a store that is out of sight gives no path into its folder and
 * lists nothing of it (refactor 5.1, S9.P33). The bytes come from a path that is made
 * of the store's `basePath`, or from a blob in the database, so the two fences hold
 * whoever makes such a path and whoever reads such a blob. `resolveFsAbsolute` asks
 * the door itself, and a path from there is not looked at again.
 *
 * What the fences cannot see: a place that is on a list and changes what it does with
 * the path, `basePath` or a blob reader taken off under another name (`const { basePath:
 * root }` is seen, `const root = pick(store)` is not), a document's text
 * (`doc_mount_documents`: a database store's, and what an earlier version or an import
 * left for a folder store), and what the index holds of a file (its extracted text and
 * chunks). `stores-out-of-sight.integration.test.ts` records every call on the disk
 * instead, whatever the code is called.
 */

import { defineFence, enclosingFunction, hitAt } from '../../../helpers/fence'

const INDEXING = 'keeps the index in step with the folder, which a store that is switched off does not do'
const PLACE = 'answers where a path leads or which entry it is, and asks storeMayBeRead before it looks; it reads a file only to compare its hash with an entry\'s'
const NAMES = 'compares the names of a file in the stores that may be read; for a change to a file with several names it also lists a store that is out of sight, opens nothing there, and says only that the store has the file'
const POLICY = 'whether a file is closed to characters: asks storeMayBeRead first, and answers a rule, never the text'
const WRITES = 'a write, or a conversion, which the guard has let through: a store that is switched off takes neither'
const ASKED = 'the store was asked for through the door by the caller'
const SETTING = 'the setting itself: shown, compared, saved, exported or logged, and not made into a path'

defineFence({
  name: 'a path is made from a store\'s folder',
  door: 'resolveFsAbsolute (lib/mount-index/resolve-fs-absolute.ts), or assertStoreMayBeRead before the path is made',
  roots: ['lib', 'server', 'packages/quilltap/lib'],
  extensions: ['.ts', '.js'],
  exclude: [/(^|\/)dist\//, /\.generated\.js$/, 'lib/file-storage/backends/', 'lib/file-storage/scanner.ts', 'lib/file-storage/manager.ts', 'lib/backup/restore/json-stream.ts'],
  sees: ['lib/mount-index/resolve-fs-absolute.ts', 'lib/pascal/custom-tools.ts', 'packages/quilltap/lib/docs-commands.js', 'server/routes/v1/mount-points/[id]/files/route.ts'],
  find: (file) => [...file.code.matchAll(/(?<!\bbasePath:\s*\w+)\??\.basePath\b|\[['"]basePath['"]\]|(?<=[{,]\s*)\bbasePath\b(?=(?:\s*:\s*\w+)?[^{}:;]*\}\s*=[^=>])|(?<=\(\s*\{[^{}()]*)\bbasePath\b(?=[^{}:]*\}\s*(?::[^)]*)?[),][^\n]*(?:=>|\{\s*$))/gm)]
    .map((match) => ({ ...hitAt(file, Math.max(0, match.index - 30), 80), within: enclosingFunction(file, match.index) })),
  allowed: {
    'lib/api/contract/schemas/mount-points.ts': { reason: SETTING, matches: 3 },
    'lib/backup/restore/restore.ts': { reason: SETTING, matches: 1 },
    'lib/console-engine/attachments.ts': { reason: PLACE, matches: 1 },
    'lib/database/repositories/doc-mount-points.repository.ts': { reason: SETTING, matches: 4 },
    'lib/doc-edit/path-resolver.ts': { reason: 'the tools\' own way to a path: the store was asked about where it was named (storeOutOfSight), and a write asks whether the folder is there', matches: 4 },
    'lib/documents/core/move.ts': { reason: 'where the open documents of a file that has just been moved or deleted are now; no bytes', matches: 2 },
    'lib/files/stray-files.ts': { reason: 'whether a store\'s folder lies under the files directory, so that its files are not taken for stray ones', matches: 2 },
    'lib/import/quilltap-import/import-document-stores.ts': { reason: SETTING, matches: 4 },
    'lib/import/quilltap-import/kept-store-contents.ts': { reason: PLACE, matches: 1 },
    'lib/library/document-stores.ts': { reason: SETTING, matches: 4 },
    'lib/mount-index/base-path-availability.ts': { reason: SETTING, matches: 1 },
    'lib/mount-index/chunks-to-embed.ts': { reason: INDEXING, matches: 1 },
    'lib/mount-index/conversion.ts': { reason: WRITES, matches: 4 },
    'lib/mount-index/converted-entries.ts': { reason: INDEXING, matches: 1 },
    'lib/mount-index/file-ops.ts': { reason: WRITES, matches: 4 },
    'lib/mount-index/folder-members.ts': { reason: PLACE, matches: 3 },
    'lib/mount-index/folder-ops.ts': { reason: 'a folder\'s tree, which asks the door first, and a new folder, which the guard has let through', matches: 2 },
    'lib/mount-index/folder-store-index.ts': { reason: INDEXING, matches: 2 },
    'lib/mount-index/hard-link-names.ts': { reason: NAMES, matches: 8 },
    'lib/mount-index/indexed-place.ts': { reason: PLACE, matches: 17 },
    'lib/mount-index/link-groups.ts': { reason: INDEXING, matches: 1 },
    'lib/mount-index/resolve-fs-absolute.ts': { reason: 'the door itself, and whether a store\'s folder is there', matches: 4 },
    'lib/mount-index/scanner.ts': { reason: INDEXING, matches: 10 },
    'lib/mount-index/store-admin.ts': { reason: SETTING, matches: 2 },
    'lib/mount-index/sync/index.ts': { reason: SETTING, matches: 1 },
    'lib/mount-index/unindexed-file-policy.ts': { reason: POLICY, matches: 8 },
    'lib/mount-index/watcher.ts': { reason: INDEXING, matches: 10 },
    'lib/mount-index/write-leftovers.ts': { reason: SETTING, matches: 1 },
    'lib/pascal/custom-tools.ts': { reason: 'asks assertStoreMayBeRead on the line before', matches: 1 },
    'lib/photos/album-places.ts': { reason: PLACE, matches: 2 },
    'lib/themes/drafts/location.ts': { reason: PLACE, matches: 1 },
    'lib/tools/handlers/doc-edit/text-handlers.ts': { reason: ASKED, matches: 6 },
    'packages/quilltap/lib/docker-mounts.js': { reason: 'the folders a container needs, of the stores that may be read (storeMayBeRead)', matches: 3 },
    'packages/quilltap/lib/docs-commands.js': { reason: 'pathOnDisk, which asks the door first, and the line that shows the setting', matches: 2 },
    'packages/quilltap/lib/sync-command.js': { reason: SETTING, matches: 2 },
    'server/routes/v1/mount-points/[id]/files/route.ts': { reason: 'the folder listing, made only when the store may be read', matches: 2 },
    'server/routes/v1/mount-points/[id]/folders/route.ts': { reason: WRITES, matches: 1 },
    'server/routes/v1/mount-points/[id]/route.ts': { reason: SETTING, matches: 2 },
  },
  catches: [
    'const file = path.join(mount.basePath, rel)',
    'const { basePath } = await load(id)',
    'const names = await fs.readdir(store?.basePath)',
    "const file = path.join(mp['basePath'], rel)",
    'const { basePath: root } = await load(id)',
    'const list = async ({ basePath }: DocMountPoint) => walk(basePath)',
  ],
  // A copy of the setting into another record is no path; whoever uses the record is seen.
  passes: ['const file = resolveFsAbsolute(mount, rel)', 'log({ basePath: store.basePath })', 'create({ name, basePath: \'\' })'],
})

defineFence({
  name: 'the bytes of a stored blob are read',
  door: 'readStoredFileBytes (lib/files/stored-file-ref.ts) or readMountFileBytes (lib/mount-index/read-file.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/mount-index/read-file.ts', 'server/routes/v1/mount-points/[id]/blobs/[...path]/route.ts'],
  find: (file) => [...file.code.matchAll(/\.readData(?:ByFileId)?(?:\?\.)?\(|\{[^{};]*\breadData(?:ByFileId)?\b[^{};]*\}\s*=[^=>]/g)]
    .map((match) => ({ ...hitAt(file, match.index, match[0].length), within: enclosingFunction(file, match.index) })),
  allowed: {
    'lib/backup/restore/restore.ts': { reason: WRITES, matches: 1 },
    'lib/chat-files.ts': { reason: 'an upload the database holds, named by the link that a chat has', matches: 1 },
    'lib/doc-edit/reindex-file.ts': { reason: INDEXING, matches: 1 },
    'lib/export/ndjson-writer.ts': { reason: 'an export of the store, of what the database holds', matches: 1 },
    'lib/mount-index/backfill-upload-blob-text.ts': { reason: INDEXING, matches: 1 },
    'lib/mount-index/conversion.ts': { reason: WRITES, matches: 1 },
    'lib/mount-index/database-store.ts': { reason: 'the readers of a database store, and an upload a folder store keeps there; no folder is read', matches: 3 },
    'lib/mount-index/file-ops.ts': { reason: 'the source of a copy or a move, which sourceExistsOrThrow has asked about', matches: 1 },
    'lib/mount-index/read-file.ts': { reason: 'the door for a file by its path', matches: 1 },
    'lib/mount-index/reindex.ts': { reason: INDEXING, matches: 1 },
    'lib/mount-index/svg-blob-conversion.ts': { reason: WRITES, matches: 1 },
    'lib/mount-index/sync/apply-store.ts': { reason: 'a sync, which refuses a store that is being built (assertSyncable)', matches: 1 },
    'lib/tools/handlers/doc-edit/blob-handlers.ts': { reason: ASKED, matches: 1 },
    'server/routes/v1/chats/[id]/files/route.ts': { reason: 'an upload the database holds; a file in a folder goes through readStoredFileBytes', matches: 1 },
    'server/routes/v1/mount-points/[id]/blobs/[...path]/route.ts': { reason: 'an upload the database holds; a store that is being built is refused first', matches: 1 },
  },
  catches: ['const data = await repos.docMountBlobs.readData(blob.id)', 'const data = await docMountBlobs.readDataByFileId(link.fileId)',
    'const data = await blobs.readData?.(blob.id)', 'const { readData } = repos.docMountBlobs'],
  passes: ['const bytes = await readStoredFileBytes(link)', 'async readData(id: string) {}'],
})

defineFence({
  name: 'a file is read at the place an index helper answered',
  door: 'readMountFileBytes (lib/mount-index/read-file.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/mount-index/file-ops.ts', 'lib/tools/handlers/doc-edit/text-handlers.ts'],
  find: (file) => [...file.code.matchAll(/\bindexedPlaceOf\(/g)]
    .map((match) => ({ ...hitAt(file, match.index, 60), within: enclosingFunction(file, match.index) }))
    .filter((hit) => hit.within !== 'indexedPlaceOf'),
  allowed: {
    'lib/mount-index/file-ops.ts': { reason: WRITES, matches: 1 },
    'lib/mount-index/folder-ops.ts': { reason: WRITES, matches: 1 },
    'lib/mount-index/folder-store-index.ts': { reason: INDEXING, matches: 1 },
    'lib/tools/handlers/doc-edit/text-handlers.ts': { reason: ASKED, matches: 1 },
  },
  catches: ['const bytes = await load((await indexedPlaceOf(store, rel)).absolutePath)'],
  passes: ['const { bytes } = await readMountFileBytes(id, rel)'],
})
