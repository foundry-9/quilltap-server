/**
 * Every writer into a document store asks the writers' guard first (#424).
 *
 * `deriveMountCapabilities` says a store that is being converted, or is
 * disabled, takes no write; `assertStoreWritable` (`capabilities.ts`) turns
 * that into a `FileOpError('CONFLICT')`, and server code asks it through
 * `guardStoreWrite` / `guardStoreWriteById` (`store-write-guard.ts`). The
 * flags were once read only by the UI, and every writer listed here accepted
 * the write the UI had greyed out.
 *
 * This test fails when a listed writer loses its call, when a new file claims
 * the right to write to a disabled store, and when the conversion code starts
 * calling a guarded door (it would then refuse its own store).
 *
 * `linkBlobContent` puts a file's bytes in a store and asks nothing itself, so a
 * fence at the end finds whoever calls it: with the guard asked in the same
 * function, or on a list with the reason it is not (S8.P9, L171).
 */

import fs from 'fs'
import path from 'path'
import { defineFence, enclosingFunction, hitAt, outermostFunction } from '../../../helpers/fence'
import { readSourceFiles, stripComments as code } from '../../../helpers/source-tree'

const ROOT = process.cwd()

// Comments are stripped (`code`), so a docstring may name what it replaced.
function read(rel: string): string {
  return code(fs.readFileSync(path.join(ROOT, rel), 'utf8'))
}

/** The body of a top-level function: from its name to the closing brace in column 0. */
function bodyOf(source: string, name: string): string {
  const start = source.search(new RegExp(`\\bfunction ${name}\\b`))
  if (start < 0) throw new Error(`no function ${name}`)
  const end = source.indexOf('\n}\n', start)
  return source.slice(start, end < 0 ? undefined : end)
}

// Not global: `test` on a global expression remembers where it stopped.
const GUARD = /\bguard(StoreWrite|StoreWriteById|DatabaseStoreWrite|DocumentWrite)\s*\(/

/** Asks only that the store is there: for a folder made beneath a guarded door, or for a store in use by a conversion. */
const STORE_IS_THERE = /\bloadStoreForWrite\s*\(/

/** file → the functions in it that change a store and must ask first. */
const GUARDED: Record<string, string[]> = {
  'lib/mount-index/file-ops.ts': [
    'writeFileUnpublished',
    'copyFileUnpublished',
    'planMove', // the first thing moveFileUnpublished and moveFilesBetweenStorage do
    'linkFileUnpublished',
    'deleteFileUnpublished',
  ],
  'lib/mount-index/store-file.ts': ['storeMountFile'],
  'lib/mount-index/folder-ops.ts': ['createFolder', 'deleteFolder', 'moveFolderWithinMount', 'planFolderTransfer'],
  'lib/mount-index/database-store.ts': [
    'writeDatabaseDocument',
    'deleteDatabaseDocument',
    'moveDatabaseFile',
    'copyDatabaseFile',
    'createDatabaseFolder',
    'deleteDatabaseFolder',
    'moveDatabaseFolder',
  ],
  'lib/documents/core/write.ts': ['writeDocument', 'createDocument', 'ensureDocument'],
  'lib/documents/core/move.ts': ['renameDocument'],
  'lib/documents/core/delete.ts': ['deleteDocument'],
  'lib/mount-index/link-groups.ts': ['unlinkFileFromGroup'],
  'lib/tools/handlers/doc-edit/blob-handlers.ts': ['handleWriteBlob'],
  // When a sync starts, its preview included, and again before its first change.
  'lib/mount-index/sync/index.ts': ['assertSyncable'],
}

/** Routes that write without passing through one of the functions above. */
const GUARDED_ROUTES = [
  'server/routes/v1/mount-points/[id]/folders/route.ts',
  'server/routes/v1/mount-points/[id]/blobs/[...path]/route.ts',
  'server/routes/v1/mount-points/[id]/files/[...path]/route.ts',
]

/**
 * The only files that may write to a store although it is disabled: the
 * database store's own doors (beneath every vault, scenario and summary
 * writer), and the bridges and vault writers that keep Quilltap's own records.
 * A conversion in flight refuses these too. Adding a file here is a decision
 * about what a disabled store means; it is never a way round a refusal an
 * operator or a character met.
 */
const MAY_WRITE_WHEN_DISABLED = [
  'lib/characters/vault/items.ts',
  'lib/console-engine/attachments.ts',
  'lib/file-storage/character-vault-bridge.ts',
  'lib/file-storage/lantern-store-bridge.ts',
  'lib/file-storage/user-uploads-bridge.ts',
  'lib/file-storage/wardrobe-image-bridge.ts',
  // An import's uploads go into a store that is switched off, as a restore's do (S14.P9).
  'lib/import/quilltap-import/kept-store-contents.ts',
  'lib/mount-index/database-store.ts',
  // Re-stores the older .svg blobs as documents, disabled stores included (#768, #1002).
  'lib/mount-index/svg-blob-conversion.ts',
  // The album in a character's vault and My Photos in Quilltap Uploads: the other writers
  // of these two stores (the two bridges above) keep Quilltap's own records there as well.
  'lib/photos/character-gallery-service.ts',
  'lib/photos/user-gallery-service.ts',
]

describe('the writers\' guard', () => {
  it.each(
    Object.entries(GUARDED).flatMap(([file, names]) => names.map(name => [file, name] as const)),
  )('%s: %s asks before it changes anything', (file, name) => {
    expect(bodyOf(read(file), name)).toMatch(GUARD)
  })

  it.each(GUARDED_ROUTES)('%s asks before it changes anything', (file) => {
    expect(read(file)).toMatch(GUARD)
  })

  it('a folder is made only in a store that is there', () => {
    expect(bodyOf(read('lib/mount-index/folder-paths.ts'), 'ensureFolder')).toMatch(STORE_IS_THERE)
  })

  it('the published file operations are the guarded ones and nothing else', () => {
    const source = read('lib/mount-index/file-ops.ts')
    for (const name of ['writeFile', 'copyFile', 'moveFile', 'linkFile', 'deleteFile']) {
      expect(bodyOf(source, name)).toMatch(new RegExp(`\\b${name}Unpublished\\s*\\(`))
    }
  })

  it('the folder operations reach their guard', () => {
    const source = read('lib/mount-index/folder-ops.ts')
    expect(bodyOf(source, 'copyFolder')).toMatch(/planFolderTransfer\(input, 'copy'\)/)
    const move = bodyOf(source, 'moveFolder')
    expect(move).toMatch(/moveFolderWithinMount\(/)
    expect(move).toMatch(/planFolderTransfer\(input, 'move'\)/)
  })

  it('a sync asks when it starts, and again before its first change', () => {
    const source = read('lib/mount-index/sync/index.ts')
    expect(bodyOf(source, 'syncMountPoint')).toMatch(/await assertSyncable\(mountPoint\)/)
    expect(bodyOf(source, 'runSync')).toMatch(/loadStoreForWrite\([^)]*\);\s*if \(now\) await assertSyncable\(now\);\s*await applyPlan\(/)
    const plan = bodyOf(source, 'applyPlan')
    for (const change of ['applyStoreAction(', 'applyDiskAction(']) {
      expect(source.split(change)).toHaveLength(plan.split(change).length)
    }
    // A run that has begun finishes: stopped between the two halves of one change, it loses text.
    expect(plan).not.toMatch(GUARD)
    // Nor through a helper of the sync's own: the store's row is not read there at all.
    expect(plan).not.toMatch(/\b(assertSyncable|loadStoreForWrite|refusalNow|docMountPoints\.find\w*)\s*\(/)
  })

  it('moveDatabaseDocument is moveDatabaseFile', () => {
    expect(bodyOf(read('lib/mount-index/database-store.ts'), 'moveDatabaseDocument')).toMatch(/\bmoveDatabaseFile\s*\(/)
  })

  it('only the sanctioned writers may write to a disabled store', () => {
    const files = readSourceFiles({ roots: ['lib', 'server', 'migrations'] })
    expect(files.length).toBeGreaterThan(100)

    const claimants = files
      .filter(({ text }) => /\ballowDisabled(Store)?\s*:\s*true\b/.test(code(text)))
      .map(({ rel }) => rel)
      .sort()

    expect(claimants).toEqual(MAY_WRITE_WHEN_DISABLED)
  })

  it('no route passes the bypass at all', () => {
    const offenders = readSourceFiles({ roots: ['server'] })
      .filter(({ text }) => /\ballowDisabled(Store)?\b/.test(code(text)))
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
  })

  it('the conversions stay beneath the guarded doors', () => {
    // A conversion runs while its store is marked as converting, so a guarded
    // door would refuse it. It writes through the link repository instead.
    const source = read('lib/mount-index/conversion.ts')
    for (const door of ['./file-ops', './folder-ops', './store-file', './database-store', '@/lib/documents/core', './store-write-guard']) {
      expect(source).not.toContain(`'${door}'`)
    }
    // The scan a deconversion ends with indexes; it writes no file into the store.
    const scanner = read('lib/mount-index/scanner.ts')
    expect(scanner).not.toMatch(/store-write-guard|from '\.\/file-ops'|from '\.\/folder-ops'|from '\.\/store-file'/)
  })
})

/** The guard itself, or the door that asks it for the three album saves. */
const ASKS_FIRST = [GUARD, /\brunAlbumSave\s*\(/]

defineFence({
  name: 'an upload is linked into a store only once the guard was asked',
  door: 'storeMountFile, or runAlbumSave for a picture in an album; a writer of its own asks guardStoreWriteById first',
  roots: ['lib', 'server', 'migrations', 'scripts', 'packages/quilltap/lib'],
  extensions: ['.ts', '.tsx', '.js', '.mjs'],
  exclude: [/(^|\/)dist\//, /\.generated\.js$/],
  sees: [
    'lib/mount-index/store-file.ts',
    'lib/photos/save-image-to-album.ts',
    'lib/photos/user-gallery-service.ts',
    'lib/photos/character-gallery-service.ts',
  ],
  // `docMountBlobs.create` is the same write by its older name.
  // A call, a method handed on, or one taken out of its repository; not a name in a string.
  find: (file) => [...file.code.matchAll(/\.linkBlobContent\b(?!['"`])|\bdocMountBlobs\s*\.\s*create\b(?!['"`])|\{[^{}]*\blinkBlobContent\b[^{}]*\}\s*=(?!=|>)/g)]
    .filter((match) => !ASKS_FIRST.some((asks) => asks.test(outermostFunction(file, match.index))))
    .map((match) => ({ ...hitAt(file, match.index, match[0].length), within: enclosingFunction(file, match.index) })),
  allowed: {
    'lib/database/repositories/doc-mount-blobs.repository.ts': {
      reason: 'docMountBlobs.create itself; whoever calls that is asked about here too',
      matches: 1,
    },
    'lib/database/repositories/doc-mount-file-links.repository.ts#writeTextIntoPicture': {
      reason: 'linkDocumentContent over a picture with an album record; its caller is the one to ask',
      matches: 2,
    },
    'lib/file-storage/character-vault-bridge.ts#writeCharacterAvatarToVault': {
      reason: 'the main portrait (kind main), written only for a character just created, and for the built-in ones at start-up and by Reset Built-in Characters; the pictures of kind history go through writeStoreBlob, with the bypass',
      matches: 1,
    },
    'lib/import/quilltap-import/import-document-stores.ts': {
      reason: 'into a store it has just made: an overwritten one is built in a store of its own, and the swap refuses it while a conversion or a scan holds it (swapStoreContents)',
      matches: 1,
    },
    'lib/mount-index/conversion.ts': {
      reason: 'the conversion itself, whose store is marked as converting',
      matches: 1,
    },
    'lib/mount-index/sync/apply-store.ts#writeStoreFile': {
      reason: 'a sync asks the guard when it starts and again before its first change (assertSyncable, sync/index.ts)',
      matches: 1,
    },
  },
  catches: [
    'async function save() { await repos.docMountFileLinks.linkBlobContent(input) }',
    'async function asks() { await guardStoreWriteById(id, "write", ctx) }\nasync function other() { await links.linkBlobContent(input) }',
    'const write = repos.docMountFileLinks.linkBlobContent.bind(repos.docMountFileLinks)',
    'const { linkBlobContent } = repos.docMountFileLinks',
    'async function save() { await repos.docMountBlobs.create(input) }',
  ],
  passes: [
    'async function save() { await guardStoreWriteById(id, "write", ctx); await links.linkBlobContent(input) }',
    'async function save() { return runAlbumSave(id, ctx, async () => links.linkBlobContent(input)) }',
    "const LINK_BLOB_CONTENT = 'docMountFileLinks.linkBlobContent'",
  ],
})
