/**
 * @jest-environment node
 *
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

const ROOT = path.resolve(__dirname, '../../../..')

const CONTAINMENT_SITES = [
  'lib/mount-index/file-ops.ts',
  'lib/mount-index/sync/apply-disk.ts',
  'lib/mount-index/scanner.ts',
  'lib/file-storage/backends/local/index.ts',
  'lib/themes/bundle-loader.ts',
  'lib/themes/theme-registry.ts',
  'lib/doc-edit/path-resolver.ts',
  'lib/tools/handlers/doc-edit/text-handlers.ts',
  'app/api/themes/assets/[...path]/route.ts',
  'app/api/themes/fonts/[...path]/route.ts',
]

const STORED_BYTES_SITES = [
  'app/api/v1/files/[id]/actions/download.ts',
  'app/api/v1/files/proxy/[...key]/route.ts',
  'app/api/v1/mount-points/[id]/blobs/[...path]/route.ts',
  'app/api/v1/mount-points/[id]/files/[...path]/route.ts',
  'app/api/v1/chats/[id]/qtap-target/route.ts',
  'app/api/v1/system/dynamic-backgrounds/route.ts',
  'app/api/themes/assets/[...path]/route.ts',
  'app/api/themes/fonts/[...path]/route.ts',
]

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf-8')
}

/** Source with line and block comments removed, so prose cannot trip a check. */
function code(rel: string): string {
  return read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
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

  function sourceFiles(dir: string): string[] {
    const out: string[] = []
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') out.push(...sourceFiles(rel))
      } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        out.push(rel)
      }
    }
    return out
  }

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

  const files = STORE_CODE_DIRS.flatMap(sourceFiles)

  it('finds the store code', () => {
    expect(files).toContain('lib/mount-index/file-ops.ts')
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
