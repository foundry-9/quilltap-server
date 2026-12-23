/**
 * One list of text files (#768). `lib/mount-index/text-file-types.ts` says
 * which files are text and what text type each is stored as; the doc tools'
 * `isTextFile`, a database store's `detectNativeText`, the scanner's
 * `detectFileType` and the preview kinds all read it, so a filesystem store
 * and a database store accept the same text files, diagram files included.
 * Diagram extensions come from `DIAGRAM_FILE_EXTENSIONS`
 * (`lib/markdown/diagrams.ts`), the one list of them.
 *
 * The grep half keeps a second list from appearing: a quoted `.mmd`, `.gv` or
 * `.mermaid` anywhere but the diagram door, and a quoted `.toml` /
 * `.editorconfig` (the tail of a full text list) anywhere but the text door
 * and the maps that do something else with an extension (a MIME type for an
 * upload, a syntax-highlighting language).
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'
import {
  DIAGRAM_EXTENSIONS,
  DIAGRAM_FILE_EXTENSIONS,
  DIAGRAM_LANGUAGES,
  diagramEngineForPath,
  isDiagramFilePath,
} from '@/lib/markdown/diagrams'
import {
  SVG_TEXT_DOCUMENT_MAX_BYTES,
  TEXT_FILE_EXTENSIONS,
  isTextFilePath,
  textFileTypeFor,
} from '@/lib/mount-index/text-file-types'
import {
  EXTRACTABLE_BLOB_EXTENSIONS,
  detectNativeText,
  svgFitsAsTextDocument,
  textDocumentTypeOf,
  textNameRequiresText,
} from '@/lib/mount-index/path-utils'
import { previewKindOf } from '@/lib/folder-browser/preview-kind'
import { policyFor } from '@/lib/doc-edit/document-policy'
import { chunkStoreFile } from '@/lib/mount-index/chunker'
import { documentEditorKind, documentTypeLabel } from '@/components/chat/document-editor-kind'

const SVG = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="5" height="5"/></svg>\n'

describe('diagram file extensions', () => {
  it('give every diagram engine its usual extensions', () => {
    expect(new Set(Object.keys(DIAGRAM_FILE_EXTENSIONS))).toEqual(new Set(Object.values(DIAGRAM_LANGUAGES)))
    expect([...DIAGRAM_EXTENSIONS].sort()).toEqual(['.dot', '.gv', '.mermaid', '.mmd', '.svg'])
  })

  it.each([
    ['diagrams/flow.mmd', 'mermaid'],
    ['FLOW.MERMAID', 'mermaid'],
    ['graph.dot', 'graphviz'],
    ['graph.gv', 'graphviz'],
    ['logo.svg', 'svg'],
    ['https://example.com/a/flow.mmd?raw=1', 'mermaid'],
    ['qtap://Notes/flow.dot#top', 'graphviz'],
  ])('%s is drawn by %s', (path, engine) => {
    expect(diagramEngineForPath(path)).toBe(engine)
    expect(isDiagramFilePath(path)).toBe(true)
  })

  it.each(['notes.md', 'photo.png', 'dot', '.mmd/readme.txt', ''])('%s is not a diagram file', (path) => {
    expect(isDiagramFilePath(path)).toBe(false)
  })
})

describe('the text-file door', () => {
  it('stores Markdown, JSON and JSON Lines as their own types and every other text kind as txt', () => {
    expect(textFileTypeFor('a.md')).toBe('markdown')
    expect(textFileTypeFor('a.MARKDOWN')).toBe('markdown')
    expect(textFileTypeFor('a.json')).toBe('json')
    expect(textFileTypeFor('a.ndjson')).toBe('jsonl')
    for (const name of ['a.txt', 'a.yaml', 'a.yml', 'a.xml', 'a.html', 'a.css', 'a.csv', 'a.toml', 'a.py', 'x.gitignore']) {
      expect({ name, type: textFileTypeFor(name) }).toEqual({ name, type: 'txt' })
    }
  })

  it('counts every diagram file as text', () => {
    for (const ext of DIAGRAM_EXTENSIONS) {
      expect(TEXT_FILE_EXTENSIONS).toContain(ext)
      expect(textFileTypeFor(`x${ext}`)).toBe('txt')
    }
  })

  it('refuses binaries, and a bare dotfile name as path.extname does', () => {
    for (const name of ['a.png', 'a.pdf', 'a.docx', 'a.webp', 'noext', '.env', 'config/.gitignore']) {
      expect(isTextFilePath(name)).toBe(false)
    }
  })

  it('is what a database store keeps as a document (detectNativeText)', () => {
    for (const ext of TEXT_FILE_EXTENSIONS) {
      expect({ ext, native: detectNativeText(`folder/x${ext}`) }).toEqual({ ext, native: textFileTypeFor(`x${ext}`) })
    }
  })

  it('extracts text from every text blob but an SVG, plus PDF and DOCX', () => {
    expect(EXTRACTABLE_BLOB_EXTENSIONS).not.toContain('.svg')
    for (const ext of TEXT_FILE_EXTENSIONS.filter((e) => e !== '.svg')) {
      expect(EXTRACTABLE_BLOB_EXTENSIONS).toContain(ext)
    }
    expect(EXTRACTABLE_BLOB_EXTENSIONS).toEqual(expect.arrayContaining(['.pdf', '.docx']))
  })
})

describe('whether bytes may be a document', () => {
  it('keeps a UTF-8 SVG within the cap as text', () => {
    expect(svgFitsAsTextDocument(Buffer.from(SVG))).toBe(true)
    expect(textDocumentTypeOf('logo.svg', Buffer.from(SVG))).toBe('txt')
  })

  it('keeps an SVG over the cap, one that is not UTF-8, or one that is not SVG markup as a blob', () => {
    const big = Buffer.from(SVG.replace('<rect', `<!-- ${'x'.repeat(SVG_TEXT_DOCUMENT_MAX_BYTES)} --><rect`))
    expect(svgFitsAsTextDocument(big)).toBe(false)
    expect(textDocumentTypeOf('logo.svg', big)).toBeNull()
    const latin1 = Buffer.concat([Buffer.from('<svg>'), Buffer.from([0xe9, 0xff]), Buffer.from('</svg>')])
    expect(textDocumentTypeOf('logo.svg', latin1)).toBeNull()
    expect(textDocumentTypeOf('logo.svg', Buffer.from('plain words'))).toBeNull()
  })

  it('keeps Mermaid and Graphviz source as text when it is UTF-8', () => {
    expect(textDocumentTypeOf('flow.mmd', Buffer.from('flowchart TD\n  A --> B\n'))).toBe('txt')
    expect(textDocumentTypeOf('g.dot', Buffer.from('graph { a -- b }'))).toBe('txt')
    expect(textDocumentTypeOf('g.dot', Buffer.from([0xff, 0xfe]))).toBeNull()
  })

  it('lets only an SVG fall back to a blob when its bytes are not text', () => {
    expect(textNameRequiresText('notes.md')).toBe(true)
    expect(textNameRequiresText('flow.mmd')).toBe(true)
    expect(textNameRequiresText('logo.svg')).toBe(false)
    expect(textNameRequiresText('photo.png')).toBe(false)
  })
})

describe('a diagram file in the index', () => {
  it('is open to characters but never embedded', () => {
    expect(policyFor('diagrams/flow.mmd', 'txt', 'flowchart TD')).toEqual({ embed: false, characterRead: true, characterWrite: true })
    expect(policyFor('notes.txt', 'txt', 'words')).toEqual({ embed: true, characterRead: true, characterWrite: true })
  })

  it('is still closed under Disguises/', () => {
    expect(policyFor('Disguises/mask.svg', 'txt', SVG)).toEqual({ embed: false, characterRead: false, characterWrite: false })
  })

  it('keeps no chunks, while other text is chunked', () => {
    expect(chunkStoreFile('graph.dot', 'graph { a -- b }\n'.repeat(50))).toEqual([])
    expect(chunkStoreFile('notes.txt', 'Some words about the kettle.').length).toBeGreaterThan(0)
  })
})

describe('Document Mode', () => {
  it('edits a diagram file in the diagram editor and names its kind', () => {
    expect(documentEditorKind('flow.mmd', 10)).toBe('diagram')
    expect(documentEditorKind('logo.svg', 10)).toBe('diagram')
    expect(documentEditorKind('notes.md', 10)).toBe('markdown')
    expect(documentTypeLabel('flow.mermaid')).toBe('Mermaid diagram')
    expect(documentTypeLabel('graph.gv')).toBe('Graphviz diagram')
    expect(documentTypeLabel('logo.svg')).toBe('SVG drawing')
  })
})

describe('preview kinds', () => {
  it('draws a diagram file, unless an SVG was kept as a blob', () => {
    expect(previewKindOf({ name: 'flow.mmd', fileType: 'txt' })).toBe('diagram')
    expect(previewKindOf({ name: 'logo.svg', mimeType: 'image/svg+xml', fileType: 'txt' })).toBe('diagram')
    expect(previewKindOf({ name: 'big.svg', mimeType: 'image/svg+xml', fileType: 'blob' })).toBe('image')
  })

  it('shows any other text file as text', () => {
    expect(previewKindOf({ name: 'config.toml' })).toBe('text')
    expect(previewKindOf({ name: 'script.py' })).toBe('text')
  })
})

describe('no second list', () => {
  const files = readSourceFiles({ roots: ['lib', 'app', 'server', 'components', 'hooks', 'migrations'] })

  function quoting(pattern: RegExp): string[] {
    return files.filter(({ text }) => pattern.test(stripComments(text))).map(({ rel }) => rel).sort()
  }

  it('names the diagram extensions only in the diagram door', () => {
    expect(quoting(/['"`]\.(mmd|mermaid|gv)['"`]/)).toEqual(['lib/markdown/diagrams.ts'])
  })

  it('lists the text extensions only in the text door and the maps that do something else with them', () => {
    expect(quoting(/['"`]\.(toml|editorconfig)['"`]/)).toEqual([
      // MIME type of an upload, by extension.
      'lib/files/text-detection.ts',
      // Syntax-highlighting language for the preview (shared by both UIs).
      'lib/library/text-preview.ts',
      'lib/mount-index/text-file-types.ts',
      // Code-fence language for extracted file content.
      'lib/services/file-content-extractor.ts',
    ])
  })
})
