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

const ROOT = process.cwd()
const SOURCE_DIRS = ['lib', 'app', 'migrations', 'packages/quilltap/lib', 'scripts']

/** The one caller the facade is kept for. */
const FACADE_CALLERS = [path.join('lib', 'import', 'quilltap-import', 'import-document-stores.ts')]

function walk(dir: string, out: string[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name === 'dist' || entry.name === '.next') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(tsx?|m?js)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full)
  }
}

/** Source with comments removed, so a docstring may name what it replaced. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('the legacy blob facade (docMountBlobs.create)', () => {
  it('is called only by the importer', () => {
    const files: string[] = []
    for (const dir of SOURCE_DIRS) walk(path.join(ROOT, dir), files)
    expect(files.length).toBeGreaterThan(100)

    const callers = files
      .filter(file => /\bdocMountBlobs\s*\.\s*create\s*\(/.test(code(fs.readFileSync(file, 'utf8'))))
      .map(file => path.relative(ROOT, file))
      .sort()

    expect(callers).toEqual(FACADE_CALLERS)
  })

  it('the doc tool handlers store bytes through the pipeline, never the link writers or the transcode', () => {
    const files: string[] = []
    walk(path.join(ROOT, 'lib', 'tools', 'handlers', 'doc-edit'), files)
    expect(files.map(f => path.basename(f))).toContain('blob-handlers.ts')

    const forbidden = [
      /\blinkBlobContent\b/,
      /\blinkDocumentContent\b/,
      /\btranscodeBlobForStore\b/,
      /\btranscodeToWebP\b/,
      /\bnormalizeLinkBlobImage\b/,
    ]
    const offenders: string[] = []
    for (const file of files) {
      const text = code(fs.readFileSync(file, 'utf8'))
      for (const pattern of forbidden) {
        if (pattern.test(text)) offenders.push(`${path.relative(ROOT, file)}: ${pattern}`)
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
