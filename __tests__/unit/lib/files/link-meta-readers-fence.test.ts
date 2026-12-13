/**
 * @jest-environment node
 *
 * Refactor 4.17 Phase 8 (file identity spec §6 item 8; part 1's readers, then
 * part 2's doors): the readers below read
 * a stored file's metadata from its link, its meta (`doc_mount_link_meta`)
 * and its subjects (`doc_mount_link_subjects`, what `files.linkedTo` held),
 * never from `files` rows. This keeps them there:
 *
 *  - no listed reader reads the `files` table (`files.find…(`, `files.count(`,
 *    `FROM files`) or a row's `linkedTo`;
 *  - the `files` repository's reads that only these readers used
 *    (`findByLinkedTo`, `findByLinkedToAny`, `findByGenerationKey`,
 *    `findUncensoredBySha256s`, `findGeneratedImages`, `findByTag`) are called
 *    nowhere (the export, their last caller, writes link meta since Phase 10).
 *
 * A caption written to a row before its link carried one is read only through
 * `lib/files/stored-file-caption.ts`; a folder re-filing lost, through
 * `filedFolderPaths`; a project's old rows, through `findProjectFileStats`.
 * The writers' side is `files-row-writers-fence.test.ts`. Phase 11 replaces
 * both with the whole-tree fence (no `repos.files` or `FROM files` anywhere);
 * until then a reader moved onto meta is added here.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

/** Readers on link meta and subjects since Phase 8. */
const MOVED_READERS: readonly string[] = [
  'lib/image-gen/avatar-cache.ts',
  'lib/photos/avatar-rolls-service.ts',
  'lib/photos/uncensored-images.ts',
  'lib/dynamic-backgrounds/pools.ts',
  'lib/dynamic-backgrounds/eligibility.ts',
  'lib/dynamic-backgrounds/compose.ts',
  'lib/photos/chat-gallery.ts',
  'lib/services/chat-message/context-builder.service.ts',
  'lib/chat/transcript-projection.ts',
  'lib/background-jobs/maintenance/collapse-stale-chat-assets.ts',
  'lib/wardrobe/item-images.ts',
  'lib/mount-index/item-family-images.ts',
  'lib/wardrobe/gallery-images.ts',
  'lib/mount-index/item-images-route.ts',
  'lib/files/get-file-associations.ts',
  'lib/services/home-data.service.ts',
  'lib/tools/handlers/project-info-handler.ts',
  'app/api/v1/help-chats/route.ts',
  'app/api/v1/chats/[id]/files/route.ts',
  // Phase 8 part 2: the doors that read rows until the writers stopped.
  'app/api/v1/tags/route.ts',
  'app/api/v1/tags/[id]/route.ts',
  'app/api/v1/projects/route.ts',
  'app/api/v1/images/route.ts',
  'app/api/v1/images/[id]/route.ts',
  'lib/images.ts',
  'lib/files/overwrite-utils.ts',
  'lib/system-tools/almanack-reports.ts',
  'lib/tools/almanack/phase3-ledgers.ts',
  'lib/tools/almanack/phase5-personae.ts',
  'lib/photos/auto-describe-attachment.ts',
  'lib/photos/persisted-image-description.ts',
  'lib/chat/file-attachment-fallback.ts',
  'lib/tools/handlers/doc-edit/photo-handlers.ts',
  'lib/photos/save-image-to-album.ts',
  'lib/photos/character-gallery-service.ts',
  'lib/photos/user-gallery-service.ts',
  'lib/services/character-wizard.service.ts',
  'lib/services/ai-import.service.ts',
  'lib/services/file-content-extractor.ts',
]

/** A read of the `files` table: through its repository, or in SQL. */
const FILES_READ = /\bfiles\.(?:find\w*|count)\(|\bFROM\s+"?files"?(?![\w-])/
/** A read of a row's `linkedTo` (a write names it in an object literal, `linkedTo:`). */
const LINKED_TO_READ = /\.linkedTo\b/

/** The row reads only the moved readers used, and who may still call them. */
const RETIRED_ROW_READS = /\bfiles\.(?:findByLinkedTo|findByLinkedToAny|findByGenerationKey|findUncensoredBySha256s|findGeneratedImages|findByTag)\(/
const RETIRED_ROW_READ_ALLOWED: Record<string, string> = {}

describe('readers on link meta (refactor 4.17 Phase 8)', () => {
  const files = readSourceFiles({ roots: ['lib', 'app', 'components', 'hooks'], exclude: ['migrations/scripts', /(^|\/)dist\//] })
    .map((f) => ({ rel: f.rel, code: stripComments(f.text) }))
  const byRel = new Map(files.map((f) => [f.rel, f.code]))

  it('finds every listed reader', () => {
    expect(MOVED_READERS.filter((rel) => !byRel.has(rel))).toEqual([])
  })

  it('no listed reader reads the files table or a row\'s linkedTo', () => {
    const offenders = MOVED_READERS.flatMap((rel) => {
      const code = byRel.get(rel) ?? ''
      return [
        ...(FILES_READ.test(code) ? [`${rel}: reads the files table`] : []),
        ...(LINKED_TO_READ.test(code) ? [`${rel}: reads a row's linkedTo`] : []),
      ]
    })
    expect(offenders).toEqual([])
  })

  it('the row reads the moved readers used are called only where allowed', () => {
    const offenders = files
      .filter((f) => RETIRED_ROW_READS.test(f.code))
      .map((f) => f.rel)
      .filter((rel) => !rel.startsWith('lib/database/repositories/') && !(rel in RETIRED_ROW_READ_ALLOWED))
    expect(offenders).toEqual([])
  })

  it('the allow list is not stale', () => {
    const stale = Object.keys(RETIRED_ROW_READ_ALLOWED).filter((rel) => !RETIRED_ROW_READS.test(byRel.get(rel) ?? ''))
    expect(stale).toEqual([])
  })

  it('catches what it is meant to catch', () => {
    expect(FILES_READ.test('await repos.files.findByLinkedTo(chatId)')).toBe(true)
    expect(FILES_READ.test('repos.files.count({ projectId })')).toBe(true)
    expect(FILES_READ.test('SELECT id FROM "files" WHERE 1')).toBe(true)
    expect(FILES_READ.test('SELECT * FROM files_archive')).toBe(false)
    expect(FILES_READ.test('repos.files.create({})')).toBe(false)
    expect(LINKED_TO_READ.test('file.linkedTo.includes(id)')).toBe(true)
    expect(LINKED_TO_READ.test('{ linkedTo: [chatId] }')).toBe(false)
  })
})
