/**
 * One delete path for the mount index (Refactor 4.13). A link and everything
 * hanging from it — chunks, a hard-link group of one, the content row and its
 * document/blob payload — leave through `removeLinkTx` / `removeLinksTx` in
 * the links repository; a store is torn down by the store cascade, and its
 * contents replaced by the swap of an overwriting import (`swap-store.ts`);
 * the orphan reaper sweeps what an older build stranded. Raw SQL deletes from
 * `doc_mount_*` anywhere else are how five copies of the delete drifted apart
 * (#189: chunks left answering search; #191: shared content destroyed).
 *
 * The link rows themselves have a narrower fence still: only the links
 * repository deletes from `doc_mount_file_links`. The cascade, the swap and the
 * reaper reach it through `removeMountLinksTx`, so no link can leave without its
 * chunks going, its hard-link group being settled and its content collected.
 *
 * A link changes path only through `moveLink`, which re-derives its policy
 * flags from the destination (`Disguises/` is closed to characters by path).
 * A `docMountFileLinks.update(...)` that writes `relativePath` skips that, and
 * a folder moved into `Disguises/` left its files readable and embeddable.
 *
 * Shipped migrations (`migrations/scripts/`) are history and exempt. The CLI's
 * hand-written code is scanned, its generated bundles where their source lives.
 * One CLI file is allowed, `maintenance-commands.js`: the CLI cannot import the
 * repositories, and that file's sweep (`sweepOrphanedMountFiles`, `maintenance
 * run`) mirrors `gcOrphanedFileRow` in SQL, with a test of its own.
 */

import fs from 'fs'
import path from 'path'
import { listSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROOT = process.cwd()

const LINKS_REPOSITORY = path.join('lib', 'database', 'repositories', 'doc-mount-file-links.repository.ts')

/** The only files allowed to `DELETE FROM doc_mount_*`. */
const ALLOWED = new Set([
  LINKS_REPOSITORY,
  path.join('lib', 'mount-index', 'delete-store-cascade.ts'),
  path.join('lib', 'mount-index', 'orphan-store-reaper.ts'),
  path.join('lib', 'mount-index', 'swap-store.ts'),
  // The CLI's own sweep, until `maintenance run` asks the server (S16.P13).
  path.join('packages', 'quilltap', 'lib', 'maintenance-commands.js'),
])

const SCANNED_ROOTS = ['lib', 'server', 'scripts', 'migrations', 'plugins', 'packages/quilltap/bin', 'packages/quilltap/lib']
const EXEMPT_DIRS = ['migrations/scripts']

const RAW_DELETE = /DELETE\s+FROM\s+["'`]?doc_mount_/i
/** A delete from the link table itself: the links repository's alone. */
const RAW_LINK_DELETE = /DELETE\s+FROM\s+["'`]?doc_mount_file_links\b/i
/** A doc-mount repository deleting from its own table by a constant name. */
const RAW_DELETE_ANY = /DELETE\s+FROM\s/i

/** Every scanned source file, as an absolute path. */
function scannedFiles(): string[] {
  return listSourceFiles({
    roots: SCANNED_ROOTS,
    extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs'],
    includeTests: true,
    exclude: [...EXEMPT_DIRS, /(^|\/)(__tests__|dist)\//, /^packages\/.*\.generated\.js$/],
  }).map((rel) => path.join(ROOT, rel))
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

describe('mount-index delete chokepoint', () => {
  const files: string[] = []
  beforeAll(() => {
    files.push(...scannedFiles())
  })

  it('scans the files it fences', () => {
    const rels = files.map(f => path.relative(ROOT, f))
    expect(rels).toEqual(expect.arrayContaining([...ALLOWED]))
    expect(rels).toEqual(expect.arrayContaining([
      path.join('lib', 'database', 'repositories', 'doc-mount-blobs.repository.ts'),
      path.join('lib', 'database', 'repositories', 'doc-mount-documents.repository.ts'),
      path.join('lib', 'database', 'repositories', 'doc-mount-files.repository.ts'),
      path.join('packages', 'quilltap', 'lib', 'docs-commands.js'),
    ]))
    expect(rels.filter(rel => rel.endsWith('.generated.js'))).toEqual([])
  })

  it('every file allowed to delete still does', () => {
    expect([...ALLOWED].filter(rel => !RAW_DELETE.test(stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'))))).toEqual([])
  })

  it.each([
    ['a glob in a string', "const TOOLS = 'Tools/*.tool.json'"],
    ['a glob in a line comment', '// reads Tools/*.tool.json'],
  ])('sees a delete that stands between %s and a later comment', (_what, opener) => {
    const planted = `${opener}\ndb.exec('DELETE FROM doc_mount_chunks')\n/* a later comment */\n`
    expect(RAW_DELETE.test(stripComments(planted))).toBe(true)
    expect(RAW_DELETE.test(stripComments(`${opener}\n/* DELETE FROM doc_mount_chunks */\n// DELETE FROM doc_mount_chunks\n`))).toBe(false)
  })

  it('nothing outside the links repository, the cascade, the swap and the reaper deletes from doc_mount_*', () => {
    const offenders = files
      .map(f => path.relative(ROOT, f))
      .filter(rel => !ALLOWED.has(rel))
      .filter(rel => RAW_DELETE.test(stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'))))
    expect(offenders).toEqual([])
  })

  it('only the links repository deletes from doc_mount_file_links', () => {
    const offenders = files
      .map(f => path.relative(ROOT, f))
      .filter(rel => rel !== LINKS_REPOSITORY)
      .filter(rel => RAW_LINK_DELETE.test(stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'))))
    expect(offenders).toEqual([])
  })

  it('only the links repository deletes what hangs from a link: its aliases, meta and subjects (refactor 4.17 Phases 4 and 7)', () => {
    const RAW_LINK_CHILD_DELETE = /DELETE\s+FROM\s+["'`]?doc_mount_link_(aliases|meta|subjects)\b/i
    const offenders = files
      .map(f => path.relative(ROOT, f))
      .filter(rel => rel !== LINKS_REPOSITORY)
      .filter(rel => RAW_LINK_CHILD_DELETE.test(stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'))))
    expect(offenders).toEqual([])
    // And the links repository does delete each of them, inside the one remove.
    const links = stripComments(fs.readFileSync(path.join(ROOT, LINKS_REPOSITORY), 'utf8'))
    expect(links).toMatch(/DELETE FROM doc_mount_link_aliases WHERE linkId IN/)
    expect(links).toMatch(/\['meta', 'doc_mount_link_meta'\], \['subjects', 'doc_mount_link_subjects'\]/)
  })

  it('no other doc-mount repository issues a raw DELETE at all', () => {
    const offenders = files
      .map(f => path.relative(ROOT, f))
      .filter(rel => /^lib[\\/]database[\\/]repositories[\\/]doc-mount-.*\.repository\.ts$/.test(rel))
      .filter(rel => !ALLOWED.has(rel))
      .filter(rel => RAW_DELETE_ANY.test(stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'))))
    expect(offenders).toEqual([])
  })

  it('nothing outside the links repository moves a link with a raw update of its path', () => {
    const offenders = files
      .map(f => path.relative(ROOT, f))
      .filter(rel => rel !== LINKS_REPOSITORY)
      .filter(rel => linkUpdateArguments(stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8')))
        .some(args => /\brelativePath\b/.test(args)))
    expect(offenders).toEqual([])
  })
})
