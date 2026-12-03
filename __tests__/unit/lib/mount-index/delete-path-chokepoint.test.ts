/**
 * @jest-environment node
 *
 * One delete path for the mount index (Refactor 4.13). A link and everything
 * hanging from it — chunks, a hard-link group of one, the content row and its
 * document/blob payload — leave through `removeLinkTx` / `removeLinksTx` in
 * the links repository; a store is emptied or torn down by the store cascade;
 * the orphan reaper sweeps what an older build stranded. Raw SQL deletes from
 * `doc_mount_*` anywhere else are how five copies of the delete drifted apart
 * (#189: chunks left answering search; #191: shared content destroyed).
 *
 * The link rows themselves have a narrower fence still: only the links
 * repository deletes from `doc_mount_file_links`. The cascade and the reaper
 * both reach it through `removeMountLinksTx`, so no link can leave without its
 * chunks going, its hard-link group being settled and its content collected.
 *
 * A link changes path only through `moveLink`, which re-derives its policy
 * flags from the destination (`Disguises/` is closed to characters by path).
 * A `docMountFileLinks.update(...)` that writes `relativePath` skips that, and
 * a folder moved into `Disguises/` left its files readable and embeddable.
 *
 * Shipped migrations (`migrations/scripts/`) are history and exempt. So is the
 * CLI (`packages/quilltap/`): it cannot import the repositories, and its one
 * sweep (`sweepOrphanedMountFiles`, `maintenance run`) mirrors
 * `gcOrphanedFileRow` in SQL, with a test of its own.
 */

import fs from 'fs'
import path from 'path'

const ROOT = process.cwd()

const LINKS_REPOSITORY = path.join('lib', 'database', 'repositories', 'doc-mount-file-links.repository.ts')

/** The only files allowed to `DELETE FROM doc_mount_*`. */
const ALLOWED = new Set([
  LINKS_REPOSITORY,
  path.join('lib', 'mount-index', 'delete-store-cascade.ts'),
  path.join('lib', 'mount-index', 'orphan-store-reaper.ts'),
])

const SCANNED_ROOTS = ['lib', 'app', 'scripts', 'migrations', 'plugins']
const EXEMPT_DIRS = [path.join('migrations', 'scripts')]

const RAW_DELETE = /DELETE\s+FROM\s+["'`]?doc_mount_/i
/** A delete from the link table itself: the links repository's alone. */
const RAW_LINK_DELETE = /DELETE\s+FROM\s+["'`]?doc_mount_file_links\b/i
/** A doc-mount repository deleting from its own table by a constant name. */
const RAW_DELETE_ANY = /DELETE\s+FROM\s/i

function walk(dir: string, out: string[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    const rel = path.relative(ROOT, full)
    if (EXEMPT_DIRS.some(d => rel === d || rel.startsWith(d + path.sep))) continue
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) out.push(full)
  }
}

/** The argument object of every `docMountFileLinks.update(` call in `text`. */
function linkUpdateArguments(text: string): string[] {
  const out: string[] = []
  const call = /docMountFileLinks\.update\(/g
  let match: RegExpExecArray | null
  while ((match = call.exec(text)) !== null) {
    const rest = text.slice(match.index + match[0].length)
    const end = rest.indexOf('})')
    out.push(end === -1 ? rest : rest.slice(0, end))
  }
  return out
}

/** Source with comments removed, so a docstring may name what it replaced. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('mount-index delete chokepoint', () => {
  const files: string[] = []
  beforeAll(() => {
    for (const root of SCANNED_ROOTS) walk(path.join(ROOT, root), files)
  })

  it('scans the files it fences', () => {
    const rels = files.map(f => path.relative(ROOT, f))
    expect(rels).toEqual(expect.arrayContaining([...ALLOWED]))
    expect(rels).toEqual(expect.arrayContaining([
      path.join('lib', 'database', 'repositories', 'doc-mount-blobs.repository.ts'),
      path.join('lib', 'database', 'repositories', 'doc-mount-documents.repository.ts'),
      path.join('lib', 'database', 'repositories', 'doc-mount-files.repository.ts'),
    ]))
  })

  it('nothing outside the links repository, the cascade and the reaper deletes from doc_mount_*', () => {
    const offenders = files
      .map(f => path.relative(ROOT, f))
      .filter(rel => !ALLOWED.has(rel))
      .filter(rel => RAW_DELETE.test(code(fs.readFileSync(path.join(ROOT, rel), 'utf8'))))
    expect(offenders).toEqual([])
  })

  it('only the links repository deletes from doc_mount_file_links', () => {
    const offenders = files
      .map(f => path.relative(ROOT, f))
      .filter(rel => rel !== LINKS_REPOSITORY)
      .filter(rel => RAW_LINK_DELETE.test(code(fs.readFileSync(path.join(ROOT, rel), 'utf8'))))
    expect(offenders).toEqual([])
  })

  it('no other doc-mount repository issues a raw DELETE at all', () => {
    const offenders = files
      .map(f => path.relative(ROOT, f))
      .filter(rel => /^lib[\\/]database[\\/]repositories[\\/]doc-mount-.*\.repository\.ts$/.test(rel))
      .filter(rel => !ALLOWED.has(rel))
      .filter(rel => RAW_DELETE_ANY.test(code(fs.readFileSync(path.join(ROOT, rel), 'utf8'))))
    expect(offenders).toEqual([])
  })

  it('nothing outside the links repository moves a link with a raw update of its path', () => {
    const offenders = files
      .map(f => path.relative(ROOT, f))
      .filter(rel => rel !== LINKS_REPOSITORY)
      .filter(rel => linkUpdateArguments(code(fs.readFileSync(path.join(ROOT, rel), 'utf8')))
        .some(args => /\brelativePath\b/.test(args)))
    expect(offenders).toEqual([])
  })
})
