/**
 * @jest-environment node
 *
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
import { readSourceFiles, stripComments as code } from '../../../helpers/source-tree'

const ROOT = process.cwd()
const SOURCE_DIRS = ['lib', 'app', 'migrations', 'packages/quilltap/lib', 'scripts']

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
