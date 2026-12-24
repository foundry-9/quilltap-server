/**
 * One door for diagram fences (#704). `DiagramBlock` is imported only by
 * `surfaces/document/diagrams/diagram-fence.ts`, which `provideDiagrams` loads
 * when a page first has a diagram on it. Every Markdown surface that draws
 * diagrams takes them from the `DOCUMENT_EMBEDS` token and never mounts a
 * `qt-diagram-block` of its own.
 */

import { readSourceFiles, stripComments } from '../../helpers/source-tree'

const DIAGRAMS = 'web/src/app/surfaces/document/diagrams/'
const DOOR = `${DIAGRAMS}diagram-fence.ts`

const IMPORTS_BLOCK = /from\s+['"][^'"]*\/diagram-block['"]|import\(\s*['"][^'"]*\/diagram-block['"]/
const MOUNTS_BLOCK = /<qt-diagram-block\b/
const IMPORTS_DOOR = /from\s+['"][^'"]*\/diagram-fence['"]|import\(\s*['"][^'"]*\/diagram-fence['"]/

const files = readSourceFiles({ roots: ['web/src', 'lib'] }).map(({ rel, text }) => ({ rel, code: stripComments(text) }))
const matching = (pattern: RegExp) => files.filter(({ code }) => pattern.test(code)).map(({ rel }) => rel)

describe('diagram fence chokepoint', () => {
  it('DiagramBlock is imported and mounted only by the door', () => {
    expect(matching(IMPORTS_BLOCK)).toEqual([DOOR])
    expect(matching(MOUNTS_BLOCK)).toEqual([DOOR])
  })

  it('the door is reached only by its provider and by the diagram file editor', () => {
    expect(matching(IMPORTS_DOOR)).toEqual([`${DIAGRAMS}provide-diagrams.ts`, 'web/src/app/surfaces/document/document-diagram-editor.ts'])
  })

  it.each(['web/src/app/surfaces/library/markdown-document-view.ts', 'web/src/app/surfaces/help/topic-reader.ts'])(
    '%s draws diagrams through DOCUMENT_EMBEDS',
    (rel) => {
      expect(files.find((file) => file.rel === rel)?.code).toMatch(/inject\(DOCUMENT_EMBEDS\)/)
    },
  )
})
