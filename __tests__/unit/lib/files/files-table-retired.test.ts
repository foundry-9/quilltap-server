/**
 * @jest-environment node
 *
 * Refactor 4.17 Phase 11 (file identity spec §6 item 11, §7): the `files`
 * table is retired. A stored file is its document-store link, the link's meta
 * and its subjects; an archived character's bundle is described by its
 * `bundle.json` sidecar. Nothing under `lib/`, `app/`, `components/`, `hooks/`
 * or `packages/quilltap/lib` names `repos.files`, the `files` table in SQL, or
 * the deleted `FilesRepository` / `lib/schemas/file.types`.
 *
 * The table is read only by `migrations/` (`migrations/lib/legacy-file-rows.ts`,
 * the migrations that read it before `drop-files-table-v1` drops it), which
 * this test does not scan, and by the one exception below, which reads an
 * OLDER backup's table, never the live instance's.
 *
 * Replaces the Phase 8 fences (`files-row-writers-fence.test.ts`,
 * `link-meta-readers-fence.test.ts`).
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const REPOS_FILES = /\b(?:repos|repositories|getRepositories\(\))\??\.files\b/
const FILES_SQL = /\b(?:FROM|INTO|UPDATE|JOIN|TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?)\s+"?files"?(?![\w-])/i
const RETIRED_MODULES = /\bFilesRepository\b|schemas\/file\.types|\bFileEntrySchema\b/

const ALLOWED: Record<string, string> = {
  'lib/backup/relink-from-backup.ts': "reads an older physical backup's own `files` table, never the live instance's",
}

describe('the files table is retired (refactor 4.17 Phase 11)', () => {
  const files = readSourceFiles({
    roots: ['lib', 'app', 'components', 'hooks', 'packages/quilltap/lib'],
    extensions: ['.ts', '.tsx', '.js', '.mjs'],
    exclude: [/(^|\/)dist\//, /__tests__\//, /\.test\.[tj]sx?$/],
  }).map((f) => ({ rel: f.rel, code: stripComments(f.text) }))

  it('scans the source tree', () => {
    expect(files.length).toBeGreaterThan(100)
    expect(files.some((f) => f.rel.startsWith('packages/quilltap/lib/'))).toBe(true)
  })

  it('names no repos.files, no files table in SQL and no retired module', () => {
    const offenders = files.flatMap((f) => {
      if (f.rel in ALLOWED) return []
      return [
        ...(REPOS_FILES.test(f.code) ? [`${f.rel}: repos.files`] : []),
        ...(FILES_SQL.test(f.code) ? [`${f.rel}: SQL against files`] : []),
        ...(RETIRED_MODULES.test(f.code) ? [`${f.rel}: a retired module`] : []),
      ]
    })
    expect(offenders).toEqual([])
  })

  it('keeps its exceptions to files that still need them', () => {
    const stale = Object.keys(ALLOWED).filter((rel) => !FILES_SQL.test(files.find((f) => f.rel === rel)?.code ?? ''))
    expect(stale).toEqual([])
  })

  it('catches what it is meant to catch', () => {
    expect(REPOS_FILES.test('await repos.files.findAll()')).toBe(true)
    expect(REPOS_FILES.test('repos.docMountFiles.findBySha256(x)')).toBe(false)
    expect(FILES_SQL.test('SELECT id FROM files WHERE 1')).toBe(true)
    expect(FILES_SQL.test('DELETE FROM "files" WHERE id = ?')).toBe(true)
    expect(FILES_SQL.test('SELECT COUNT(*) AS files FROM doc_mount_files')).toBe(false)
    expect(FILES_SQL.test('SELECT * FROM files_archive')).toBe(false)
    expect(RETIRED_MODULES.test("import { X } from '@/lib/schemas/file.types'")).toBe(true)
    expect(RETIRED_MODULES.test('DocMountFilesRepository')).toBe(false)
  })
})
