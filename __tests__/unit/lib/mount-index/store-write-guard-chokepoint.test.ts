/**
 * Every writer into a document store asks the writers' guard first (#424).
 *
 * `deriveMountCapabilities` says a store that is being converted, or is
 * disabled, takes no write, and that an archived character's vault takes nothing
 * new (S10.P8); `assertStoreWritable` (`capabilities.ts`) turns
 * that into a `FileOpError('CONFLICT')`, and server code asks it through
 * `guardStoreWrite` / `guardStoreWriteById` (`store-write-guard.ts`). The
 * flags were once read only by the UI, and every writer listed here accepted
 * the write the UI had greyed out.
 *
 * This test fails when a listed writer loses its call, when `database-store.ts`
 * exports a writer that is not listed, when a new file lets its work into a store
 * that is switched off or into an archived character's vault, when a call of the
 * guard is not awaited (it then refuses nothing), and when the conversion code starts
 * calling a guarded door (it would then refuse its own store).
 *
 * The repositories ask nothing themselves, so the fences at the end find whoever
 * writes through them: with the guard asked in the same function, or on a list with
 * the reason it is not (S8.P9, L171). One is for the bytes of an upload, one for
 * the rows of files and folders, one for a file's tags, subjects and record, and
 * one for SQL of one's own.
 *
 * What the fences cannot see: a repository handed on under another name as an
 * argument or a field (`write(repos.docMountFileLinks)`); a method or a table
 * named by a computed string (`repo[name]`, SQL put together from parts);
 * `import()` of a path that is not written out; and whether the guard that a
 * function asks is asked for the right store, or before the write and not after.
 */

import fs from 'fs'
import path from 'path'
import { defineFence, enclosingFunction, hitAt, outermostFunction, type FenceFile, type Hit } from '../../../helpers/fence'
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
const GUARD = /\b(guard(StoreWrite|StoreWriteById|DatabaseStoreWrite|DocumentWrites?|LinkStore|Vault)|storeTakesWrites|linkStoreTakesWrites|refuseWhenShut)\s*\(/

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
  // What a cut-off save left: a person's removal of it, or its keeping as a file.
  'lib/mount-index/store-leftovers.ts': ['removeLeftover', 'keepLeftover'],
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
  // A folder made on the way to a file: it asks when one is missing.
  'lib/mount-index/folder-paths.ts': ['makeMissingFolders'],
  // A caption, which is written on a link and on its bytes without any door above.
  'lib/mount-index/link-caption.ts': ['writeCaption'],
  'lib/file-storage/character-vault-bridge.ts': ['writeCharacterAvatarToVault', 'guardCharacterVault'],
  'lib/file-storage/lantern-store-bridge.ts': ['guardLanternStore'],
  'lib/file-storage/wardrobe-image-bridge.ts': ['deleteWardrobeItemImageLink'],
  'lib/mount-index/reindex.ts': ['reindexLinks', 'reindexLink'],
  'lib/characters/archive-service.ts': ['archiveCharacter', 'rehydrateCharacter', 'pruneVault'],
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
 * The only files that let their work into a store that takes no write: one that is
 * switched off, or the vault of an archived character (`writingThrough`,
 * `write-through.ts`), and why. No route is among them. There are four reasons that
 * open both: a restore or an import into a store it is itself building, a
 * conversion's own writes, a migration, and the delete of a whole store. Work on several
 * files that has begun is brought to an end, forwards (a sync) or back (a move or copy
 * that failed). The wake of a character opens that character's own vault and no frozen store. The
 * conversions and the delete of a store write beneath the guarded doors, so they
 * enter no scope and are not in this list. Adding a file here is a decision about
 * what a switched-off store means; it is never a way round a refusal that a
 * person, a character or Quilltap itself met.
 */
const MAY_WRITE_WHEN_DISABLED: Record<string, { reason: string; entries: number }> = {
  'lib/characters/archive-service.ts': { reason: 'wake', entries: 1 },
  'lib/backup/restore/restore.ts': { reason: 'restore', entries: 10 },
  'lib/import/quilltap-import/execute.ts': { reason: 'import', entries: 1 },
  // A move or copy of several files that failed takes back what it had done; left so, the files are in two stores (S10.P8).
  'lib/mount-index/file-ops.ts': { reason: 'putting-back', entries: 1 },
  'lib/mount-index/folder-ops.ts': { reason: 'putting-back', entries: 2 },
  // A sync that asked before its first change finishes; one stopped half way through a change loses text (S9.P31).
  'lib/mount-index/sync/apply-store.ts': { reason: 'begun-sync', entries: 2 },
  'migrations/index.ts': { reason: 'migration', entries: 1 },
}

/** The files that may name `writingThrough`: those above, and where it is made. */
const NAMES_THE_SCOPE = ['lib/mount-index/write-through.ts', ...Object.keys(MAY_WRITE_WHEN_DISABLED)]

defineFence({
  name: 'work let into a store that is switched off',
  door: 'nothing: the guard has refused, and the refusal stands. Another reason is a decision (MAY_WRITE_WHEN_DISABLED, in this test)',
  roots: ['lib', 'server', 'migrations', 'scripts', 'packages/quilltap/lib'],
  extensions: ['.ts', '.tsx', '.js', '.mjs'],
  exclude: [/(^|\/)dist\//, /\.generated\.js$/],
  sees: ['lib/mount-index/store-write-guard.ts', 'lib/mount-index/sync/apply-store.ts'],
  // By the module as well as by the name, so that no local name hides it; and in
  // the files that may, no second name and no export from there.
  find: (file) => [...file.code.matchAll(NAMES_THE_SCOPE.includes(file.rel)
    ? /\bwritingThrough\s+as\b|\bexport\s*(?:type\s*)?(?:\{[^}]*\bwritingThrough\b|\*[^;\n]*write-through)|=\s*writingThrough\b|\bimport\s*\*[^;\n]*write-through/g
    : /\bwritingThrough\b|['"`][^'"`\n]*\bwrite-through(?:\.[jt]s)?['"`]/g)].map((match) => hitAt(file, match.index, match[0].length)),
  allowed: {
    'lib/mount-index/store-write-guard.ts': { reason: 'reads which scope the work is in; it opens none', matches: 1 },
    'lib/database/repositories/doc-mount-file-links.repository.ts': { reason: 'reads which scope the work is in; it opens none', matches: 1 },
  },
  catches: [
    "import { writingThrough as go } from '@/lib/mount-index/write-through'\nexport const save = () => go('restore', work)",
    "export { writingThrough } from './write-through'",
    "export * from './write-through'",
    "const { writingThrough: go } = await import('@/lib/mount-index/write-through')",
  ],
  passes: ["import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard'"],
})

it('and the two that read the scope import nothing else of it', () => {
  for (const file of ['lib/mount-index/store-write-guard.ts', 'lib/database/repositories/doc-mount-file-links.repository.ts']) {
    expect(read(file)).toMatch(/import \{ writeThroughReason \} from '[^']*write-through'/)
  }
})

/** What asks the guard and answers by a promise. */
const ASKS = /\b(?:guardStoreWrite(?:ById)?|guardDatabaseStoreWrite|guardDocumentWrites?|guardLinkStore|guardVault|guardCharacterVault|guardLanternStore|guardBackdropStore|guardOtherNames|guardLinkedNames|guardRowStore|loadStoreForWrite|storeTakesWrites|linkStoreTakesWrites|archivedOwnerOf|storeOwnerOf|storeRefusalNow)\s*\(/g

/** An arrow function whose promise its caller throws away, or takes for an answer: `each((x) => ask(x))`. */
const NOBODY_WAITS = /\b(?:forEach|filter|some|every|find|findIndex|findLast|sort|setTimeout|setInterval|setImmediate|queueMicrotask|nextTick)\s*(?:<[^<>()]*>)?\(\s*(?:async\s*)?(?:\([^()]*\)|\w+)\s*(?::[^=()]*)?=>\s*$/
/** The same of a `map`, unless something waits for all of them. */
const MAPPED = /\b(?:map|flatMap)\s*(?:<[^<>()]*>)?\(\s*(?:async\s*)?(?:\([^()]*\)|\w+)\s*(?::[^=()]*)?=>\s*$/

const isWaitedFor = (before: string): boolean => {
  if (/\bawait\s*\(?\s*$|\breturn\s*$|\bfunction\s*$/.test(before)) return true
  if (!/=>\s*$/.test(before) || NOBODY_WAITS.test(before)) return false
  return !MAPPED.test(before) || /\bPromise\s*\.\s*(?:all|allSettled)\s*\([^;]*$/.test(before)
}

defineFence({
  name: 'the guard asked and not waited for',
  door: '`await` it, or hand its promise on (`return`, an arrow function that somebody waits for): a refusal that nobody waits for comes after the write',
  roots: ['lib', 'server', 'migrations'],
  sees: ['lib/mount-index/file-ops.ts', 'lib/mount-index/store-write-guard.ts', 'lib/photos/album-picture.ts', 'server/routes/v1/mount-points/[id]/folders/route.ts'],
  find: (file) => [...file.code.matchAll(ASKS)]
    .filter((match) => !isWaitedFor(file.code.slice(Math.max(0, match.index - 200), match.index)))
    .map((match) => hitAt(file, match.index, match[0].length)),
  allowed: {},
  catches: [
    "async function save() { guardStoreWrite(mp, 'write', ctx); await write() }",
    "async function save() { if (storeTakesWrites(id, 'save')) await write() }",
    "async function save() { void guardStoreWriteById(id, 'write', ctx) }",
    "[mp].forEach((m) => guardStoreWrite(m, 'write', ctx))",
    "[mp].forEach(async (m: DocMountPoint) => guardStoreWrite(m, 'write', ctx))",
    "const open = stores.filter((s) => storeTakesWrites(s.id, 'save'))",
    "stores.map((m) => guardStoreWrite(m, 'write', ctx))",
    "setTimeout(() => guardStoreWrite(mp, 'write', ctx), 0)",
  ],
  passes: [
    "async function save() { await guardStoreWrite(mp, 'write', ctx); await write() }",
    "const ask = () => guardStoreWriteById(id, 'write', ctx)",
    "await Promise.all(stores.map((m) => guardStoreWrite(m, 'write', ctx)))",
    "async function takes() { return id === null || (await storeTakesWrites(id, 'save')) }",
    'export async function guardStoreWrite(mp, verb, ctx) {}',
  ],
})

// A guard inside is awaited there, and its refusal goes to nobody: `forEach` drops the
// promise, and `filter` takes it for a yes. No rule about the guard alone sees that.
defineFence({
  name: 'an async function handed to `forEach` or `filter`',
  door: '`for … of` with an `await`, or `await Promise.all(list.map(async …))` and a filter of its answer',
  roots: ['lib', 'server', 'migrations'],
  sees: ['lib/mount-index/file-ops.ts', 'server/routes/v1/mount-points/[id]/route.ts'],
  find: (file) => [...file.code.matchAll(/\.\s*(?:forEach|filter)\s*(?:<[^<>()]*>)?\(\s*async\b/g)].map((match) => hitAt(file, match.index, match[0].length)),
  allowed: {},
  catches: [
    "stores.forEach(async (s) => { await guardStoreWrite(s, 'write', ctx) })",
    "const open = stores.filter(async (s) => storeTakesWrites(s.id, 'save'))",
    'stores.forEach(async function (s) { await guardStoreWrite(s) })',
  ],
  passes: ['for (const s of stores) await guardStoreWrite(s)', 'await Promise.all(stores.map(async (s) => guardStoreWrite(s)))'],
})

describe('the writers\' guard', () => {
  it.each(
    Object.entries(GUARDED).flatMap(([file, names]) => names.map(name => [file, name] as const)),
  )('%s: %s asks before it changes anything', (file, name) => {
    expect(bodyOf(read(file), name)).toMatch(GUARD)
  })

  it.each(GUARDED_ROUTES)('%s asks before it changes anything', (file) => {
    expect(read(file)).toMatch(GUARD)
  })

  it('a folder on the way to a file is made through the guarded function', () => {
    const source = read('lib/mount-index/folder-paths.ts')
    for (const name of ['ensureFolder', 'ensureFolderPath']) expect(bodyOf(source, name)).toMatch(/guarded: true|\bensureFolder\s*\(/)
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
    expect(bodyOf(source, 'syncMountPoint')).toMatch(/await assertSyncable\(mountPoint, options\)/)
    expect(bodyOf(source, 'runSync')).toMatch(/loadStoreForWrite\([^)]*\);\s*if \(now\) await assertSyncable\(now, options\);\s*await applyPlan\(/)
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

  // Everything the module offers is a writer that asks, a reader, or a name for one that is.
  it('database-store.ts exports no writer that does not ask', () => {
    const READS = ['readDatabaseDocument', 'readDatabaseBlobBytes', 'readDatabaseBlobForDocument', 'listDatabaseBlobTexts', 'readDatabaseDocumentIfExists',
      'assertNameSuitsContent', 'listDatabaseFiles', 'databaseDocumentExists', 'databaseFolderExists']
    const OTHERWISE: Record<string, RegExp> = {
      guardDocumentWrites: GUARD,
      editDatabaseDocument: /\bwriteDatabaseDocument\s*\(/,
      deleteDatabaseDocumentIfExists: /\bdeleteDatabaseDocument\s*\(/,
      moveDatabaseDocument: /\bmoveDatabaseFile\s*\(/,
      // Chunks alone, for the scan route and the scan at a start, which pass over a store that is switched off (`reindexLink` asks again).
      rescanDatabaseMountPoint: /\breindexSingleFile\s*\(/,
      // Once, when the folders' table is new and empty: folder rows for the files that are there.
      backfillFolderRowsForMountPoint: /\bensureFolderPath\s*\(/,
    }
    const source = read('lib/mount-index/database-store.ts')
    const exported = [...new Set([...source.matchAll(/^export (?:async )?function\*? (\w+)|^export (?:const|let) (\w+)/gm)].map(([, fn, value]) => fn ?? value))]
    const asks = new Set(GUARDED['lib/mount-index/database-store.ts'])
    expect(exported.filter((name) => !asks.has(name) && !READS.includes(name) && !(name in OTHERWISE))).toEqual([])
    for (const [name, how] of Object.entries(OTHERWISE)) expect(bodyOf(source, name)).toMatch(how)
    const WRITES = /\bdocMount\w+\s*\.\s*(?:create|update|delete|move|add|link[DB]|set|remove|bulk|replace)\w*\s*\(/
    for (const name of READS) expect(bodyOf(source, name)).not.toMatch(WRITES)
  })

  it('only work with one of the reasons is let into a store that is switched off', () => {
    const files = readSourceFiles({ roots: ['lib', 'server', 'migrations', 'scripts', 'packages/quilltap/lib'] })
    expect(files.length).toBeGreaterThan(100)
    const entered: Record<string, { reason: string; entries: number }> = {}
    for (const { rel, text } of files) {
      if (rel === 'lib/mount-index/write-through.ts') continue
      const reasons = [...code(text).matchAll(/\bwritingThrough(?:<[^>]*>)?\(\s*'([a-z-]+)'/g)].map(([, reason]) => reason)
      const mentions = code(text).match(/\bwritingThrough\b(?!\s*[,}]\s*(?:[\w\s,]*\}\s*)?from)/g)?.length ?? 0
      if (reasons.length === 0 && mentions <= (/import\s*\{[^}]*\bwritingThrough\b/.test(code(text)) ? 1 : 0)) continue
      entered[rel] = { reason: [...new Set(reasons)].join(', '), entries: reasons.length }
    }
    expect(entered).toEqual(MAY_WRITE_WHEN_DISABLED)
  })

  it('there is no other way: no flag that says a switched-off store may be written', () => {
    const offenders = readSourceFiles({ roots: ['lib', 'server', 'migrations'] })
      .filter(({ text }) => /\ballowDisabled(Store)?\b/.test(code(text)))
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
  })

  /** How often a file that asks the rule says itself that the owner is awake: outright, or by a name it gave a constant. */
  const saysAwake = (source: string): number => {
    if (!/\b(?:storeWriteRefusal|assertStoreWritable|deriveMountCapabilities)\s*\(/.test(source)) return 0
    const NO = '(?:false|!1|!true|null|undefined)\\b'
    const named = [...source.matchAll(new RegExp(`\\b(?:const|let|var)\\s+(\\w+)\\s*(?::[^=;]*)?=\\s*${NO}`, 'g'))].map(([, name]) => name)
    const outright = source.match(new RegExp(`\\bownerArchived\\s*:\\s*${NO}`, 'g'))?.length ?? 0
    const byName = [...source.matchAll(/\bownerArchived\s*:\s*(\w+)|[{,]\s*(ownerArchived)\s*(?=[,}])/g)]
      .filter(([, value, shorthand]) => named.includes(value ?? shorthand)).length
    return outright + byName
  }

  it('no caller of the rule says for itself that an owner is awake, but where nothing is put in', () => {
    const offenders = Object.fromEntries(readSourceFiles({ roots: ['lib', 'server', 'migrations'] })
      .map(({ rel, text }) => [rel, saysAwake(code(text))] as const).filter(([, times]) => times > 0))
    expect(offenders).toEqual({
      'lib/mount-index/archived-owner.ts': 1, // the first of two questions
      'lib/mount-index/capabilities.ts': 1, // the rule's own default for a delete
      'lib/mount-index/store-admin.ts': 1, // whether a store may be converted
      'lib/mount-index/store-write-guard.ts': 4, // the first of two questions; the owner as it is read, the second question, and the log
    })
  })

  it.each([
    "storeWriteRefusal(row, 'write', { ownerArchived: false })",
    "const ownerArchived = false; storeWriteRefusal(row, 'write', { ownerArchived })",
    "let awake: boolean = false; assertStoreWritable(row, 'write', { ownerArchived: awake })",
  ])('and that sees: %s', (source) => expect(saysAwake(source)).toBeGreaterThan(0))

  it.each([
    "storeWriteRefusal(row, 'write', await storeOwnerOf(row))",
    "deriveMountCapabilities(mp, { ownerArchived: mp.ownerArchived === true })",
  ])('and not: %s', (source) => expect(saysAwake(source)).toBe(0))

  it('a hard link asks for the stores of its other names, inside the write', () => {
    const source = read('lib/database/repositories/doc-mount-file-links.repository.ts')
    const fanOut = source.slice(source.search(/\bfunction fanOutGroupFileId\b/))
    expect(fanOut.slice(0, fanOut.indexOf('\n}\n'))).toMatch(/\bfindShutMember\([\s\S]*\blinkedStoreShutError\(/)
  })

  it('the parent asks again before it makes a write that a job was let make', () => {
    const source = read('lib/background-jobs/host/job-dispatcher.ts')
    expect(bodyOf(source, 'replayWrites')).toMatch(/\bleftOut\.shutStoreOf\(w\)/)
    expect(bodyOf(source, 'replayWrites').split('leftOutOfShutStore(w)')).toHaveLength(5)
    // And about each change of several writes, before the first write in either database.
    expect(bodyOf(source, 'applyUnderClaim')).toMatch(/\bchangesLeftOut\(writes, shutStoresOfBatch\(\)[^]*\breplayMainWrites\([^]*\bapplyMountIndex\(/)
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

const FOLLOWS_THE_FOLDER = 'the entries of a folder store follow its folder: the doors to the folder ask, and a scan of a store that is switched off does not run'
const A_CONVERSION = 'the conversion itself, whose store is marked as converting'
const A_SYNC = 'a sync asks the guard when it starts and again before its first change (assertSyncable, sync/index.ts)'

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
    'lib/mount-index/conversion.ts': {
      reason: A_CONVERSION,
      matches: 1,
    },
    'lib/mount-index/sync/apply-store.ts#writeStoreFile': {
      reason: A_SYNC,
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

defineFence({
  name: 'folders made without asking the guard',
  door: 'ensureFolderPath or ensureFolder, which ask when a folder must be made',
  roots: ['lib', 'server', 'migrations'],
  sees: ['lib/mount-index/folder-paths.ts', 'lib/mount-index/sync/apply-store.ts'],
  find: /\bensureFolderRows\s*\((?!mountPointId: string)/g,
  allowed: {
    'lib/mount-index/folder-store-index.ts': {
      reason: FOLLOWS_THE_FOLDER,
      matches: 5,
    },
    'lib/mount-index/sync/apply-store.ts': {
      reason: A_SYNC,
      matches: 2,
    },
    'lib/import/quilltap-import/import-document-stores.ts': {
      reason: 'into a store it has just made, whose row says it is switched off when the file does; one that was here before and takes no write is left alone',
      matches: 2,
    },
  },
  catches: ["async function save() { await ensureFolderRows(id, 'notes') }"],
  passes: ["async function save() { await ensureFolderPath(id, 'notes') }"],
})

/** The writes of `methods` that stand in no function that asks. */
const unasked = (methods: RegExp, asks: readonly RegExp[]) => (file: FenceFile): Hit[] => [...file.code.matchAll(methods)]
  .filter((match) => !asks.some((pattern) => pattern.test(outermostFunction(file, match.index))))
  .map((match) => ({ ...hitAt(file, match.index, match[0].length), within: enclosingFunction(file, match.index) }))


const ROWS_WITHOUT_ASKING: Record<string, { reason: string; matches: number }> = {
  'lib/background-jobs/host/job-dispatcher.ts#removeFoldersMadeForNothing': { reason: 'takes back the folders that the same batch has just made, for a move that was not made', matches: 1 },
  'lib/backup/restore/restore.ts': { reason: 'a restore puts back every store as the backup has it, switched off or not', matches: 5 },
  'lib/backup/restore/stored-file-map.ts': { reason: 'a restore: the captions of its archived files, on the links it has just made', matches: 1 },
  'lib/characters/archive-service.ts#pruneEmptyFolders': { reason: 'called by pruneVault, which asks', matches: 1 },
  'lib/doc-edit/reindex-file.ts#reindexDatabaseDocument': { reason: 'follows a write that a guarded door has made, or a re-chunk that asks for each file (reindexLink)', matches: 1 },
  'lib/mount-index/conversion.ts': { reason: A_CONVERSION, matches: 2 },
  'lib/mount-index/database-store.ts#backfillFolderRowsForMountPoint': { reason: 'once, when the table of folders is new: folder rows for the files that are there, no file changed', matches: 1 },
  'lib/mount-index/disk-entry.ts': { reason: FOLLOWS_THE_FOLDER, matches: 1 },
  'lib/mount-index/folder-store-index.ts': { reason: FOLLOWS_THE_FOLDER, matches: 16 },
  'lib/mount-index/scanner.ts': { reason: FOLLOWS_THE_FOLDER, matches: 8 },
  'lib/mount-index/svg-blob-conversion.ts#restoreLastModified': { reason: 'puts the time back on a file that the same pass has just written through a guarded door', matches: 1 },
  'lib/mount-index/sync/apply-store.ts': { reason: A_SYNC, matches: 3 },
  'lib/photos/auto-describe-attachment.ts#autoDescribeChatImageAttachment': { reason: 'only the links that blankLinksTo has just asked for (storeTakesWrites)', matches: 2 },
  'lib/photos/chunk-extracted-text.ts#writeTextChunks': { reason: 'the length of the text whose chunks it writes, for a caller that asked before it wrote the text', matches: 1 },
  'lib/startup/phases/server.ts': { reason: 'a count beside the rows, put right over the whole index', matches: 1 },
  'lib/startup/settle-legacy-file-references.ts#moveRowFactsOntoLink': { reason: 'the start-up pass over old file rows, which asks for each row (guardRowStore)', matches: 1 },
}

defineFence({
  name: 'the rows of files and folders are written only once the guard was asked',
  door: 'the doors of lib/mount-index (file-ops, folder-ops, store-file, database-store); a writer of its own asks guardStoreWriteById first',
  roots: ['lib', 'server'],
  exclude: ['lib/database/repositories/'],
  sees: ['lib/mount-index/database-store.ts', 'lib/mount-index/folder-paths.ts', 'lib/characters/archive-service.ts'],
  // A repository under a second name is a match by itself: what is written through it could not be seen.
  find: unasked(
    /\.(?:linkDocumentContent|deleteWithGC|moveLink|addLinkAt|moveFolderTree|linkFilesystemFile)\s*\(|\bdocMount(?:FileLinks|Folders|Documents|Files)\s*\.\s*(?:create|delete|update(?!PolicyFlags|ReplacedFile|Description))\w*\s*\(|\bdocMountFileLinks\s*\.\s*set\w+\s*\(|\{[^{}]*\b(?:linkDocumentContent|deleteWithGC|moveLink)\b[^{}]*\}\s*=(?!=|>)|[{,]\s*docMount(?:LinkMeta|FileLinks|Folders|Documents|Blobs)\s*:\s*\w+\s*(?:,[^{};]*)?\}\s*=(?!=|>)|=\s*[\w.()]*\bdocMount(?:LinkMeta|FileLinks|Folders|Documents|Blobs)\s*(?:;|,|\n)/g,
    [GUARD],
  ),
  allowed: ROWS_WITHOUT_ASKING,
  catches: [
    'async function save() { await repos.docMountFileLinks.linkDocumentContent(input) }',
    'async function drop() { await repos.docMountFileLinks.deleteWithGC(link.id) }',
    "async function make() { await repos.docMountFolders.create({ mountPointId, path: 'notes' }) }",
    "async function put() { await repos.docMountFileLinks.update(id, { description }) }",
    "async function stamp() { await repos.docMountFileLinks.setLinkTimestamps(id, { lastModified }) }",
    'async function tag() { const { docMountLinkMeta: meta } = getRepositories(); await meta.addTag(id, tagId) }',
    'async function tag() { const links = getRepositories().docMountFileLinks; await links.linkDocumentContent(input) }',
  ],
  passes: [
    "async function save() { await guardStoreWriteById(id, 'write', ctx); await repos.docMountFileLinks.linkDocumentContent(input) }",
    "const LINK_MOVE = 'docMountFileLinks.moveLink'",
    'const { docMountFileLinks, docMountFolders } = getRepositories()',
  ],
})

const SQL_WITHOUT_ASKING: Record<string, { reason: string; matches: number }> = {
  'lib/backup/restore/restore.ts': { reason: 'a restore puts back the bytes of every store', matches: 1 },
  'lib/mount-index/delete-store-cascade.ts': { reason: 'the delete of a whole store', matches: 1 },
  'lib/mount-index/orphan-store-reaper.ts': { reason: 'rows whose store or whose file is gone; those of a store that is there are left', matches: 7 },
  'lib/mount-index/swap-store.ts': { reason: 'an import swaps a store it has built into the one it overwrites', matches: 1 },
  'packages/quilltap/lib/maintenance-commands.js': { reason: 'bytes that no file in any store has any more', matches: 1 },
}

defineFence({
  name: 'SQL of one\'s own on what a store holds',
  door: 'the doc-mount repositories, behind a door that asks the guard',
  roots: ['lib', 'server', 'scripts', 'packages/quilltap/lib'],
  extensions: ['.ts', '.tsx', '.js', '.mjs'],
  exclude: ['lib/database/', /(^|\/)dist\//, /\.generated\.js$/],
  sees: ['lib/mount-index/swap-store.ts', 'packages/quilltap/lib/maintenance-commands.js'],
  find: /\b(?:UPDATE|INSERT(?:\s+OR\s+\w+)?\s+INTO|DELETE\s+FROM)\s+["'`]?doc_mount_(?:file_links|files|documents|blobs|chunks|folders|link_\w+)\b/gi,
  allowed: SQL_WITHOUT_ASKING,
  catches: ["db.prepare('UPDATE doc_mount_file_links SET description = ? WHERE id = ?').run(text, id)"],
  passes: ["db.prepare('SELECT id FROM doc_mount_file_links WHERE mountPointId = ?').all(id)"],
})

/** What asks for the store of a stored file before its tags, subjects or record change. */
const ASKS_FOR_LINK = [GUARD, /\brefuseLinkStore\s*\(/]

defineFence({
  name: "a stored file's record is changed only once its store was asked",
  door: 'guardLinkStore for what a person asked, linkStoreTakesWrites for Quilltap\'s own records (lib/files/link-store-guard.ts)',
  roots: ['lib', 'server'],
  exclude: ['lib/database/repositories/'],
  sees: ['lib/chat-files.ts', 'server/routes/v1/images/[id]/route.ts', 'lib/services/lantern-notifications/writer.ts'],
  find: (file) => [...file.code.matchAll(/\bdocMountLinkMeta\s*\.\s*(?:add|remove|upsert|set)\w*\s*\(|\bdocMountFileLinks\s*\.\s*(?:removeSubject|updateReplacedFile|updateDescription)\w*\s*\(|\bdocMountBlobs\s*\.\s*update\w+\s*\(/g)]
    .filter((match) => !ASKS_FOR_LINK.some((asks) => asks.test(outermostFunction(file, match.index))))
    .map((match) => ({ ...hitAt(file, match.index, match[0].length), within: enclosingFunction(file, match.index) })),
  allowed: {
    'lib/backup/restore/restore.ts': { reason: 'a restore puts back every store as the backup has it, switched off or not', matches: 2 },
    'lib/backup/restore/stored-file-map.ts': { reason: 'a restore: the facts of its archived files, moved onto the links it has just made', matches: 3 },
    'lib/import/quilltap-import/import-document-stores.ts#importStoreLinkMeta': {
      reason: 'the details of the files that this import has just written; a store it left alone has none among them',
      matches: 2,
    },
    'lib/import/quilltap-import/import-wardrobe-images.ts#importWardrobeItemImages': {
      reason: 'the vault that this import has just filled; one it left alone is passed over above',
      matches: 1,
    },
    'lib/file-storage/link-meta-write.ts#writeLinkMeta': { reason: 'beside the bytes that its caller has just written through a guarded door', matches: 1 },
    'lib/files/dissociate-stored-file.ts#dissociateStoredFile': { reason: 'beside a file that is being deleted, and the delete has asked (delete-stored-file.ts)', matches: 1 },
    'lib/files/replace-stored-file.ts#replaceOnDisk': { reason: 'beside the bytes it has just written through a guarded door (storeMountFile)', matches: 1 },
    'lib/mount-index/store-file.ts#extractBlobText': { reason: 'the text of bytes that a guarded door has just stored; the re-chunk and the pass over uploads ask for each file', matches: 1 },
    'lib/files/row-link-meta.ts#addLinkMetaForFileRow': { reason: 'called only by the start-up pass over old file rows, which asks for each row (guardRowStore)', matches: 1 },
    'lib/startup/settle-legacy-file-references.ts#moveRowFactsOntoLink': { reason: 'the same pass, for a row whose store it has asked (guardRowStore)', matches: 2 },
    'server/routes/v1/images/route.ts#handleUploadOrImport': {
      reason: 'the picture it has just stored, or one it found in a store that takes writes (createFile, lib/images.ts)',
      matches: 2,
    },
  },
  catches: [
    "async function f() { await repos.docMountLinkMeta.addTag(linkId, tagId) }",
    "async function f() { await repos.docMountLinkMeta.setRefiledFromFolder(linkId, '/old/') }",
    "async function f() { await repos.docMountFileLinks.removeSubjects(linkId) }",
  ],
  passes: ["async function f() { await guardLinkStore(linkId, 'tag'); await repos.docMountLinkMeta.addTag(linkId, tagId) }"],
})
