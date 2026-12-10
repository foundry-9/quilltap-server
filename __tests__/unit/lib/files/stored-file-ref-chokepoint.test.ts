/**
 * @jest-environment node
 *
 * One door turns an id into a stored file: `resolveStoredFile`
 * (`lib/files/stored-file-ref.ts`; refactor 4.17, file identity spec §5.1).
 * Before it, every reader probed twice — "a link with this id, else a `files`
 * row", or the reverse — and each copy had its own idea of which came first
 * and what a miss meant. This test keeps the copies from coming back:
 *
 *  - no `kind: 'legacy-file'` (the old avatar resolver's branch label);
 *  - no `buildLegacyFileUrl` (its URL builder for a `files.id`);
 *  - no `docMountFileLinks.findByIdWithContent` near a `files.findById` in one
 *    function, outside the door itself — the dual probe's shape. "Near" is
 *    the same function, judged by brace depth;
 *  - (from Phase 5) no `files.findById` outside the files repository, the
 *    migrations and the Phase 11 retirement list below: a stored reference
 *    holds a link id, so nothing may read one as a `files.id`. What is left
 *    reads a row by its own row id, found some other way first, and goes
 *    when its phase rewrites it.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'app', 'components', 'hooks']
const EXCLUDE = ['migrations/scripts', /(^|\/)dist\//]

/** The door itself is the one place both probes meet. */
const DOOR = 'lib/files/stored-file-ref.ts'

const LINK_PROBE = /docMountFileLinks\.findByIdWithContent\(/
const ROW_PROBE = /files\.findById\(/
/** A `files` row read by id: `repos.files.findById(`, not `imageProfiles.findById(`. */
const FILES_ROW_READ = /\bfiles\.findById\(/

/**
 * The Phase 11 retirement list: files that still read a `files` row by its own
 * id, each with the phase that rewrites it. A file leaves the list when it
 * stops reading a row that way (the last test keeps the list from going stale).
 */
const ROW_READ_RETIREMENT_LIST: Record<string, string> = {
  'lib/cascade-delete.ts': 'deleteFileCompletely deletes a row by its row id (deleteStoredFile, Phase 9; Phase 11)',
  'lib/images-v2.ts': 'reads a row and its bytes by row id (readers on link meta, Phase 8)',
  'lib/photos/auto-describe-attachment.ts': "describes an upload's row by row id (setDescription on the link, Phase 8)",
  'lib/tools/handlers/doc-edit/photo-handlers.ts': 'describe_image re-reads the row it just described (Phase 8)',
  'lib/export/quilltap-export-service.ts': 'the files export reads rows by row id (Phase 10)',
  'lib/import/quilltap-import/execute.ts': 'preserveIds collision check on a bundle row id (Phase 10)',
  'lib/import/quilltap-import/preview.ts': 'import preview collision check on a bundle row id (Phase 10)',
  'lib/import/quilltap-import/import-files.ts': 'insert-policy collision check on a bundle row id (Phase 10)',
  'lib/import/quilltap-import/import-wardrobe-images.ts': 'collision check before keeping a bundle row id (Phase 10)',
  'lib/characters/archive-service.ts': 'an archive bundle row (sidecar, Phase 11)',
  'app/api/v1/files/[id]/actions/delete.ts': 're-reads the row it is deleting after dissociation (deleteStoredFile, Phase 9)',
}

/** A `files` row read by "its id or the link it records", which misses a row known only by alias. */
const ROW_OR_RECORDED_LINK_READ = /\bfiles\.findByIdOrMountLinkId\(/

/**
 * Refactor 4.17 Phase 5: a door handed an id that may be a link id finds the
 * row behind it with `findFileRowForId` (`lib/files/stored-file-ref.ts`),
 * which also reads the row's alias (most rows written before 4.17 record no
 * link). `files.findByIdOrMountLinkId` misses those rows; these files still
 * call it, each for a reason. A file leaves the list when it stops.
 */
const ROW_OR_RECORDED_LINK_LIST: Record<string, string> = {
  'lib/files/stored-file-ref.ts': 'the door itself (findFileRowForId)',
  'lib/chat-files-v2.ts': "an upload conflict's keep/replace, a delete path (switch with a per-path test)",
  'app/api/v1/files/[id]/actions/delete.ts': 'a delete path (switch with a per-path test; deleteStoredFile, Phase 9)',
  'app/api/v1/chat-files/[id]/route.ts': 'tag and delete of a chat file, a delete path (switch with a per-path test)',
  'app/api/v1/files/[id]/actions/thumbnail.ts': 'byte route fallback for bytes outside every store, by row id (Phase 11)',
  'app/api/v1/files/[id]/actions/download.ts': 'byte route fallback for bytes outside every store, by row id (Phase 11)',
  'lib/mount-index/item-images-route.ts': "a row id the item still holds, and a just-written picture's recorded link",
  'lib/photos/character-gallery-service.ts': 'saveFileToCharacterGallery: its callers pass a row id',
  'lib/import/quilltap-import/import-files.ts': "a bundle row's own id, already here (Phase 10)",
}

/**
 * Split source into its top-level functions (and other top-level statements),
 * by brace depth: a chunk ends when the depth returns to zero. Enough to tell
 * "in one function" from "in one file" for a grep-test.
 */
function topLevelChunks(text: string): string[] {
  const chunks: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        chunks.push(text.slice(start, i + 1))
        start = i + 1
      }
    }
  }
  chunks.push(text.slice(start))
  return chunks
}

describe('stored-file reference chokepoint', () => {
  const files = readSourceFiles({ roots: ROOTS, exclude: EXCLUDE }).map((f) => ({
    rel: f.rel,
    code: stripComments(f.text),
  }))

  it('scans the source tree', () => {
    expect(files.length).toBeGreaterThan(100)
    expect(files.some((f) => f.rel === DOOR)).toBe(true)
  })

  it("has no `kind: 'legacy-file'` branch", () => {
    const offenders = files.filter((f) => /kind:\s*['"]legacy-file['"]/.test(f.code)).map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('has no `buildLegacyFileUrl`', () => {
    const offenders = files.filter((f) => /\bbuildLegacyFileUrl\b/.test(f.code)).map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('has no link probe beside a files-row probe in one function outside the door', () => {
    const offenders: string[] = []
    for (const f of files) {
      if (f.rel === DOOR) continue
      if (!LINK_PROBE.test(f.code) || !ROW_PROBE.test(f.code)) continue
      topLevelChunks(f.code).forEach((chunk, index) => {
        if (LINK_PROBE.test(chunk) && ROW_PROBE.test(chunk)) offenders.push(`${f.rel} (top-level block ${index + 1})`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('reads no `files` row by id outside the repository and the retirement list', () => {
    const offenders = files
      .filter((f) => FILES_ROW_READ.test(f.code))
      .map((f) => f.rel)
      .filter((rel) => !rel.startsWith('lib/database/repositories/') && !(rel in ROW_READ_RETIREMENT_LIST))
    expect(offenders).toEqual([])
  })

  it('keeps the retirement list to files that still read a row by id', () => {
    const stale = Object.keys(ROW_READ_RETIREMENT_LIST).filter((rel) => {
      const file = files.find((f) => f.rel === rel)
      return !file || !FILES_ROW_READ.test(file.code)
    })
    expect(stale).toEqual([])
  })

  it('finds the row behind a link with findFileRowForId outside the named list (Phase 5)', () => {
    const offenders = files
      .filter((f) => ROW_OR_RECORDED_LINK_READ.test(f.code))
      .map((f) => f.rel)
      .filter((rel) => !rel.startsWith('lib/database/repositories/') && !(rel in ROW_OR_RECORDED_LINK_LIST))
    expect(offenders).toEqual([])
  })

  it('keeps that list to files that still call findByIdOrMountLinkId', () => {
    const stale = Object.keys(ROW_OR_RECORDED_LINK_LIST).filter((rel) => {
      const file = files.find((f) => f.rel === rel)
      return !file || !ROW_OR_RECORDED_LINK_READ.test(file.code)
    })
    expect(stale).toEqual([])
  })

  it('the chunker sees both probes in one function, and not across two', () => {
    const together = `async function a() {\n  await repos.docMountFileLinks.findByIdWithContent(id)\n  await repos.files.findById(id)\n}\n`
    const apart = `async function a() {\n  await repos.docMountFileLinks.findByIdWithContent(id)\n}\nasync function b() {\n  await repos.files.findById(id)\n}\n`
    const both = (src: string) => topLevelChunks(src).some((c) => LINK_PROBE.test(c) && ROW_PROBE.test(c))
    expect(both(together)).toBe(true)
    expect(both(apart)).toBe(false)
  })
})
