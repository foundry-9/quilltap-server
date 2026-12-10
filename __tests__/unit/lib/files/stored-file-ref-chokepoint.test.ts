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
 *    the same function, judged by brace depth.
 *
 * From Phase 5 a further clause joins it (no `files.findById` outside the
 * files repository, the Phase 11 retirement list and the migration); not yet.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'app', 'components', 'hooks']
const EXCLUDE = ['migrations/scripts', /(^|\/)dist\//]

/** The door itself is the one place both probes meet. */
const DOOR = 'lib/files/stored-file-ref.ts'

const LINK_PROBE = /docMountFileLinks\.findByIdWithContent\(/
const ROW_PROBE = /files\.findById\(/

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

  it('the chunker sees both probes in one function, and not across two', () => {
    const together = `async function a() {\n  await repos.docMountFileLinks.findByIdWithContent(id)\n  await repos.files.findById(id)\n}\n`
    const apart = `async function a() {\n  await repos.docMountFileLinks.findByIdWithContent(id)\n}\nasync function b() {\n  await repos.files.findById(id)\n}\n`
    const both = (src: string) => topLevelChunks(src).some((c) => LINK_PROBE.test(c) && ROW_PROBE.test(c))
    expect(both(together)).toBe(true)
    expect(both(apart)).toBe(false)
  })
})
