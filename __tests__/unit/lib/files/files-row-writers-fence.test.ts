/**
 * @jest-environment node
 *
 * Refactor 4.17 Phase 8 part 2 (file identity spec §5.6, "Phase 8 on"): a
 * stored file's record is its link, the link's meta and its subjects. No
 * writer creates a `files` row for a file it stores, and nothing mirrors an
 * edit (a subject, a tag, a caption) onto a row. What still writes rows, and
 * why, is listed here:
 *
 *  - `files.create(` — the archive service (archive bundles are not in a
 *    store; Phase 11 gives them a sidecar), the `files/` watcher and start-up
 *    reconciliation (deleted in Phase 11), restore (it puts back the backup's
 *    own `files` table, and its replay of a pre-4.18 backup's rows keeps the
 *    folder each row recorded, which `filedFolderPaths` reads for a file
 *    re-filed under `restored/`). The `.qtap` import writes none: a
 *    project-less file filed under a folder lands under `imported/<folder>/`,
 *    where `filedFolderPaths` reads the folder from its path.
 *  - `files.update(` — edits to rows written before part 2: the archive
 *    service and its re-encryption, the start-up filing and the stray-file
 *    tool, the watcher and reconciliation, a wardrobe move repointing an old
 *    picture's row, and the project moves keeping an old row's `projectId` in
 *    step (`findProjectFileStats` reads rows by `projectId`).
 *
 * Phase 11 replaces this with the whole-tree fence (no `repos.files` at all).
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROW_CREATE = /\bfiles\.create(?:Many)?\(/
const ROW_UPDATE = /\bfiles\.update\(/
/** Edits that only mirrored a link's meta or subjects onto a row (Phase 7's dual write). */
const ROW_MIRROR = /\bfiles\.(?:addLink|addTag|removeTag|setDescription)\(|\bcreateGeneratedFileRow\b|\b(?:addSubjectsForFileRow|editTagForFileRow)\b/

const CREATE_ALLOWED: Record<string, string> = {
  'lib/characters/archive-service.ts': 'archive bundles keep their rows until Phase 11',
  'lib/file-storage/watcher.ts': 'deleted in Phase 11',
  'lib/file-storage/reconciliation.ts': 'deleted in Phase 11',
  'lib/backup/restore/restore.ts': "restores the backup's own rows; a replayed row keeps its recorded folder",
}

const UPDATE_ALLOWED: Record<string, string> = {
  'lib/characters/archive-service.ts': 'archive bundles',
  'lib/characters/archive-reencrypt.ts': 'archive bundles',
  'lib/startup/settle-legacy-file-references.ts': 'files a pre-4.17 disk-keyed row',
  'lib/files/stray-files.ts': 'files a stray row',
  'lib/file-storage/watcher.ts': 'deleted in Phase 11',
  'lib/file-storage/reconciliation.ts': 'deleted in Phase 11',
  'lib/wardrobe/item-images.ts': "a move repoints an old picture's row",
  'app/api/v1/projects/[id]/actions/files.ts': "add-file / remove-file keep an old row's projectId in step",
  'app/api/v1/projects/[id]/actions/project-crud.ts': "a deleted project's old rows lose their projectId",
}

describe('writers stop writing files rows (refactor 4.17 Phase 8 part 2)', () => {
  const files = readSourceFiles({ roots: ['lib', 'app', 'components', 'hooks'], exclude: ['migrations/scripts', /(^|\/)dist\//] })
    .filter((f) => !f.rel.startsWith('lib/database/repositories/'))
    .map((f) => ({ rel: f.rel, code: stripComments(f.text) }))

  const offenders = (pattern: RegExp, allowed: Record<string, string>) =>
    files.filter((f) => pattern.test(f.code) && !(f.rel in allowed)).map((f) => f.rel)
  const stale = (pattern: RegExp, allowed: Record<string, string>) =>
    Object.keys(allowed).filter((rel) => !pattern.test(files.find((f) => f.rel === rel)?.code ?? ''))

  it('creates a files row only where listed', () => {
    expect(offenders(ROW_CREATE, CREATE_ALLOWED)).toEqual([])
  })

  it('edits a files row only where listed', () => {
    expect(offenders(ROW_UPDATE, UPDATE_ALLOWED)).toEqual([])
  })

  it('mirrors nothing onto a row', () => {
    expect(offenders(ROW_MIRROR, {})).toEqual([])
  })

  it('the allow lists are not stale', () => {
    expect(stale(ROW_CREATE, CREATE_ALLOWED)).toEqual([])
    expect(stale(ROW_UPDATE, UPDATE_ALLOWED)).toEqual([])
  })

  it('catches what it is meant to catch', () => {
    expect(ROW_CREATE.test('await repos.files.create({ sha256 })')).toBe(true)
    expect(ROW_CREATE.test('await repos.docMountFiles.create({})')).toBe(false)
    expect(ROW_UPDATE.test('repos.files.update(id, { tags })')).toBe(true)
    expect(ROW_MIRROR.test('await repos.files.addLink(id, messageId)')).toBe(true)
    expect(ROW_MIRROR.test('await repos.docMountLinkMeta.addTag(linkId, tagId)')).toBe(false)
    expect(ROW_MIRROR.test('createGeneratedFileRow(repos, input)')).toBe(true)
  })
})
