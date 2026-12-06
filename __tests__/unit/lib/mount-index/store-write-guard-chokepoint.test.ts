/**
 * @jest-environment node
 *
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
 */

import fs from 'fs'
import path from 'path'

const ROOT = process.cwd()

/** Source with comments removed, so a docstring may name what it replaced. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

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

const GUARD = /\bguard(StoreWrite|StoreWriteById|DatabaseStoreWrite|DocumentWrite)\s*\(/

/** file → the functions in it that change a store and must ask first. */
const GUARDED: Record<string, string[]> = {
  'lib/mount-index/file-ops.ts': [
    'writeFileUnpublished',
    'copyFileUnpublished',
    'moveFileUnpublished',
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
  'lib/documents/core/write.ts': ['writeDocument', 'ensureDocument'],
  'lib/documents/core/move.ts': ['renameDocument'],
  'lib/documents/core/delete.ts': ['deleteDocument'],
  'lib/mount-index/link-groups.ts': ['unlinkFileFromGroup'],
  'lib/tools/handlers/doc-edit/blob-handlers.ts': ['handleWriteBlob'],
}

/** Routes that write without passing through one of the functions above. */
const GUARDED_ROUTES = [
  'app/api/v1/mount-points/[id]/folders/route.ts',
  'app/api/v1/mount-points/[id]/blobs/[...path]/route.ts',
  'app/api/v1/mount-points/[id]/files/[...path]/route.ts',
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
  'lib/mount-index/database-store.ts',
]

function walk(dir: string, out: string[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === 'dist' || entry.name === '.next') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full)
  }
}

describe('the writers\' guard', () => {
  it.each(
    Object.entries(GUARDED).flatMap(([file, names]) => names.map(name => [file, name] as const)),
  )('%s: %s asks before it changes anything', (file, name) => {
    expect(bodyOf(read(file), name)).toMatch(GUARD)
  })

  it.each(GUARDED_ROUTES)('%s asks before it changes anything', (file) => {
    expect(read(file)).toMatch(GUARD)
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

  it('moveDatabaseDocument is moveDatabaseFile', () => {
    expect(bodyOf(read('lib/mount-index/database-store.ts'), 'moveDatabaseDocument')).toMatch(/\bmoveDatabaseFile\s*\(/)
  })

  it('only the sanctioned writers may write to a disabled store', () => {
    const files: string[] = []
    for (const dir of ['lib', 'app', 'migrations']) walk(path.join(ROOT, dir), files)
    expect(files.length).toBeGreaterThan(100)

    const claimants = files
      .filter(file => /\ballowDisabled(Store)?\s*:\s*true\b/.test(code(fs.readFileSync(file, 'utf8'))))
      .map(file => path.relative(ROOT, file).split(path.sep).join('/'))
      .sort()

    expect(claimants).toEqual(MAY_WRITE_WHEN_DISABLED)
  })

  it('no route passes the bypass at all', () => {
    const files: string[] = []
    walk(path.join(ROOT, 'app'), files)
    const offenders = files
      .filter(file => /\ballowDisabled(Store)?\b/.test(code(fs.readFileSync(file, 'utf8'))))
      .map(file => path.relative(ROOT, file))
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
