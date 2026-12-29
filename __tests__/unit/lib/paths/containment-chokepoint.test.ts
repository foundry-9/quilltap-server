/**
 * Two chokepoints, held by grep:
 *
 *  - Path containment. Every module below turns a caller- or manifest-supplied
 *    relative path into a filesystem path, and does it through
 *    `lib/paths/resolve-inside.ts`. None may hand-roll the check with a
 *    `startsWith` prefix test, a `relative(...).startsWith('..')` test, or an
 *    `.includes('..')` test on an already-joined path.
 *  - Stored bytes. Every route below serves bytes a user or model supplied,
 *    and builds its headers through `lib/api/serve-stored-bytes.ts` — never a
 *    hand-written `Content-Type` / `Content-Disposition` pair — and none sends
 *    `Access-Control-Allow-Origin`.
 */

import fs from 'fs'
import path from 'path'
import { listSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROOT = path.resolve(__dirname, '../../../..')

const CONTAINMENT_SITES = [
  'lib/mount-index/resolve-fs-absolute.ts',
  'lib/mount-index/sync/apply-disk.ts',
  'lib/mount-index/scanner.ts',
  'lib/file-storage/backends/local/index.ts',
  'lib/themes/bundle-loader.ts',
  'lib/themes/theme-registry.ts',
  'lib/doc-edit/path-resolver.ts',
  'lib/tools/handlers/doc-edit/text-handlers.ts',
  'server/routes/themes/assets/[...path]/route.ts',
  'server/routes/themes/fonts/[...path]/route.ts',
]

const STORED_BYTES_SITES = [
  'server/routes/v1/files/[id]/actions/download.ts',
  'server/routes/v1/files/[id]/actions/thumbnail.ts',
  'server/routes/v1/mount-points/[id]/blobs/[...path]/route.ts',
  'server/routes/v1/mount-points/[id]/files/[...path]/route.ts',
  'server/routes/v1/chats/[id]/qtap-target/route.ts',
  'server/routes/v1/system/dynamic-backgrounds/route.ts',
  'server/routes/themes/assets/[...path]/route.ts',
  'server/routes/themes/fonts/[...path]/route.ts',
]

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf-8')
}

/** Source with line and block comments removed, so prose cannot trip a check. */
function code(rel: string): string {
  return stripComments(read(rel))
}

describe('path containment goes through resolveInside', () => {
  it.each(CONTAINMENT_SITES)('%s imports the helper', (rel) => {
    expect(read(rel)).toMatch(/from '(@\/lib|\.\.\/\.\.\/\.\.)\/paths\/resolve-inside'/)
  })

  it.each(CONTAINMENT_SITES)('%s has no hand-rolled prefix containment check', (rel) => {
    const src = code(rel)
    // `abs.startsWith(base + path.sep)`, `startsWith(baseWithSep)`, `startsWith(baseDir)`, …
    expect(src).not.toMatch(/\.startsWith\(\s*(base|root|dest|target)\w*\s*(\+\s*(path\.)?sep)?\s*\)/i)
    expect(src).not.toMatch(/\.startsWith\(\s*\w*(Dir|Base|Path)\s*(\+\s*(path\.)?sep)?\s*\)/)
    expect(src).not.toMatch(/relative\([^)]*\)\s*;?\s*\n?\s*if\s*\(\s*\w+\.startsWith\('\.\.'\)/)
    expect(src).not.toMatch(/normalize\([^)]*\)\.includes\('\.\.'\)/)
  })
})

/**
 * A path inside a store's folder is placed by its real location, not only by
 * its spelling: what is at an indexed path on disk need not be what was
 * indexed. Every `resolveInside*` call in the store code asks for the
 * real-location check, so a new reader cannot leave it out.
 */
describe("a store's folder is entered by real location", () => {
  const STORE_CODE_DIRS = ['lib/mount-index', 'lib/doc-edit']

  /** Calls that read no bytes and write none, with the reason. */
  const SPELLING_ONLY_CALLS: Array<{ file: string; call: RegExp; why: string }> = [
    {
      file: 'lib/mount-index/scanner.ts',
      call: /^resolveInside\(mountPoint\.basePath, row\.path\)$/,
      why: 'a stat that asks only whether a folder row still has a directory',
    },
  ]

  /** Each `resolveInside…(…)` call in `src`, whole, by matching its parentheses. */
  function resolveInsideCalls(src: string): string[] {
    const calls: string[] = []
    const opener = /\bresolveInside(?:Detailed)?(?:Sync)?\(/g
    for (let m = opener.exec(src); m; m = opener.exec(src)) {
      let depth = 0
      let end = m.index + m[0].length - 1
      for (; end < src.length; end++) {
        if (src[end] === '(') depth++
        else if (src[end] === ')' && --depth === 0) break
      }
      calls.push(src.slice(m.index, end + 1))
    }
    return calls
  }

  const files = listSourceFiles({ roots: STORE_CODE_DIRS })

  it('finds the store code', () => {
    expect(files).toContain('lib/mount-index/resolve-fs-absolute.ts')
    expect(files).toContain('lib/doc-edit/path-resolver.ts')
  })

  it('every resolveInside call in the store code asks for the real-location check', () => {
    const missing: string[] = []
    for (const file of files) {
      for (const call of resolveInsideCalls(code(file))) {
        if (/realpath:\s*true/.test(call)) continue
        if (SPELLING_ONLY_CALLS.some(allowed => allowed.file === file && allowed.call.test(call))) continue
        missing.push(`${file}: ${call}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('sees a call that stands between a glob in a string and a later comment', () => {
    const planted = "const TOOLS = 'Tools/*.tool.json'\nresolveInside(base, rel)\n/* a later comment */\n"
    expect(resolveInsideCalls(stripComments(planted))).toEqual(['resolveInside(base, rel)'])
    expect(resolveInsideCalls(stripComments("const TOOLS = 'Tools/*.tool.json'\n// resolveInside(base, rel)\n"))).toEqual([])
  })

  it('every listed exception is still there', () => {
    for (const allowed of SPELLING_ONLY_CALLS) {
      expect(resolveInsideCalls(code(allowed.file)).some(call => allowed.call.test(call))).toBe(true)
    }
  })

  it('an operator reindex reaches the folder through resolveFsAbsolute', () => {
    const src = code('lib/mount-index/reindex.ts')
    expect(src).toMatch(/resolveFsAbsolute\(mountPoint, link\.relativePath\)/)
    expect(src).not.toMatch(/resolve-inside/)
    expect(src).not.toMatch(/path\.(join|resolve)\(/)
  })
})

/**
 * An unlink, a rename or a replace acts on the directory entry, which can be
 * outside the store though the path leads into it. `locateEntry` answers that
 * for everyone; the store code asks it through `resolveFsEntry`.
 */
describe('a directory entry is located before it is changed', () => {
  const ENTRY_OPERATION = /\b(?:fs\.(?:unlink|rm|rmdir|rename|link|symlink)|writeFileAtomic|move(?:File|Folder)OnDisk)\(/

  /** Functions of `src`, cut at each top-level declaration. */
  const functionsOf = (src: string) => src.split(/\n(?=(?:export )?(?:async )?function )/)

  it.each([
    ['lib/mount-index/file-ops.ts', /resolveFsEntry\(|prepareFsDestination\(/],
    ['lib/mount-index/folder-ops.ts', /resolveFsEntry\(/],
    ['lib/mount-index/sync/apply-disk.ts', /resolveEntryInTarget\(/],
  ])('%s asks in every function that changes one', (file, asks) => {
    const changing = functionsOf(code(file)).filter(fn => ENTRY_OPERATION.test(fn))
    expect(changing.length).toBeGreaterThan(0)
    expect(changing.filter(fn => !asks.test(fn)).map(fn => fn.split('\n')[0])).toEqual([])
    expect(code(file)).not.toMatch(
      /(?:fs\.(?:unlink|rm|rmdir|rename|link)|writeFileAtomic|move(?:File|Folder)OnDisk)\(\s*(?:await )?(?:resolveFsAbsolute|resolveInTarget)\(/
    )
  })

  it('and nobody works out the place of an entry beside locateEntry', () => {
    for (const file of listSourceFiles({ roots: ['lib/mount-index', 'lib/doc-edit'] })) {
      expect({ file, byHand: /realpathDeepest(?:Sync)?\(\s*path\.dirname/.test(code(file)) }).toEqual({ file, byHand: false })
    }
  })
})

describe('stored bytes are served through serveStoredBytes', () => {
  it.each(STORED_BYTES_SITES)('%s uses the helper', (rel) => {
    const src = code(rel)
    expect(src).toMatch(/from '@\/lib\/api\/serve-stored-bytes'/)
    expect(src).toMatch(/serveStoredBytes\(/)
  })

  it.each(STORED_BYTES_SITES)('%s writes no Content-Type, disposition or CORS header by hand', (rel) => {
    const src = code(rel)
    expect(src).not.toMatch(/'Content-Type':/)
    expect(src).not.toMatch(/'Content-Disposition':/)
    expect(src).not.toMatch(/Access-Control-Allow-Origin/)
  })
})
