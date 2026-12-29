/**
 * Bytes enter a database-backed store through the byte pipeline
 * (`storeMountFile`), which extracts text, chunks it, fires the store's event
 * and refreshes its stats. The legacy facade `docMountBlobs.create` goes
 * straight to `linkBlobContent` and does none of that; `doc_write_blob` used
 * it, so a PDF a character saved was never indexed (#427).
 *
 * The facade is left for one caller: the `.qtap` importer, which restores
 * rows with their ids and bytes exactly. This test fails when a second caller
 * appears, and when the doc tools' handlers reach the link writers or the
 * image transcode themselves.
 */

import fs from 'fs'
import path from 'path'
import { defineFence } from '../../../helpers/fence'
import { readSourceFiles, stripComments as code } from '../../../helpers/source-tree'

const ROOT = process.cwd()
const SOURCE_DIRS = ['lib', 'server', 'migrations', 'packages/quilltap/lib', 'scripts']

/** The one caller the facade is kept for. */
const FACADE_CALLERS = ['lib/import/quilltap-import/import-document-stores.ts']

// Comments are stripped (`code`), so a docstring may name what it replaced.
// A generated CLI bundle's source is scanned where it lives.
const scan = (roots: string[]) =>
  readSourceFiles({ roots, extensions: ['.ts', '.tsx', '.js', '.mjs'], exclude: [/(^|\/)dist\//, /\.generated\.js$/] })

describe('the legacy blob facade (docMountBlobs.create)', () => {
  it('is called only by the importer', () => {
    const files = scan(SOURCE_DIRS)
    expect(files.length).toBeGreaterThan(100)

    const callers = files
      .filter(({ text }) => /\bdocMountBlobs\s*\.\s*create\s*\(/.test(code(text)))
      .map(({ rel }) => rel)
      .sort()

    expect(callers).toEqual(FACADE_CALLERS)
  })

  it('the doc tool handlers store bytes through the pipeline, never the link writers or the transcode', () => {
    const files = scan(['lib/tools/handlers/doc-edit'])
    expect(files.map(({ rel }) => rel.split('/').pop())).toContain('blob-handlers.ts')

    const forbidden = [
      /\blinkBlobContent\b/,
      /\blinkDocumentContent\b/,
      /\btranscodeBlobForStore\b/,
      /\btranscodeToWebP\b/,
      /\bnormalizeLinkBlobImage\b/,
    ]
    const offenders: string[] = []
    for (const { rel, text } of files) {
      const body = code(text)
      for (const pattern of forbidden) {
        if (pattern.test(body)) offenders.push(`${rel}: ${pattern}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('doc_write_blob writes through the doc tool blob bridge', () => {
    const handler = code(fs.readFileSync(path.join(ROOT, 'lib', 'tools', 'handlers', 'doc-edit', 'blob-handlers.ts'), 'utf8'))
    expect(handler).toMatch(/\bwriteDocToolBlob\s*\(/)

    const bridge = code(fs.readFileSync(path.join(ROOT, 'lib', 'file-storage', 'doc-tool-blob-bridge.ts'), 'utf8'))
    expect(bridge).toMatch(/collision:\s*'overwrite'/)
    expect(bridge).toMatch(/indexText:\s*true/)
    expect(bridge).toMatch(/callHost<[^>]*>\('writeDocToolBlob'/)
  })
})

/**
 * A write over a hard-linked upload takes the text of the old bytes from its
 * other names too (`retiredSiblings`), and nobody else gives them the new (L337).
 */
const callsWriter = /\.linkBlobContent\(/g
defineFence({
  name: 'a writer of blob bytes reads the text of the file\'s hard links again',
  door: 'storeMountFile; or pass `retiredSiblings` on as the `hardLinks` of extractBlobText and run reindexLinkGroupSiblings',
  roots: ['lib', 'server'],
  sees: ['lib/mount-index/store-file.ts', 'lib/mount-index/sync/apply-store.ts'],
  find: (file) => (/\bhardLinks: retiredSiblings\b/.test(file.code) ? []
    : [...file.code.matchAll(callsWriter)].map((match) => ({ line: file.code.slice(0, match.index).split('\n').length, text: match[0] }))),
  allowed: {
    'lib/database/repositories/doc-mount-blobs.repository.ts': 'the importer\'s facade; it writes into a new store or one it has just emptied',
    'lib/database/repositories/doc-mount-file-links.repository.ts': 'text written into a picture with an album record, from which no text is extracted',
    'lib/file-storage/character-vault-bridge.ts': 'the portrait: its link is always new, so nothing of the old file is written over',
    'lib/mount-index/conversion.ts': 'the bytes do not change, so no text is retired',
    'lib/photos/save-image-to-album.ts': 'create-only: it never writes over a file',
    'lib/photos/character-gallery-service.ts': 'create-only: it never writes over a file',
    'lib/photos/user-gallery-service.ts': 'create-only: it never writes over a file',
  },
  catches: ['const { link } = await repos.docMountFileLinks.linkBlobContent({ data })'],
  passes: [
    'const { retiredSiblings } = await links.linkBlobContent({ data }); await extractBlobText({ data, hardLinks: retiredSiblings })',
    'const text = await extractBlobText({ data })',
  ],
})
