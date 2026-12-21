/**
 * One door for diagram fences (#704). `DiagramBlock` is imported only by
 * `components/chat/diagrams/DiagramFence.tsx`; every Markdown surface that
 * draws diagrams goes through `renderDiagramFence` (or its lazily loaded
 * default export) and never builds a DiagramBlock of its own.
 */

import { readSourceFiles, stripComments } from '../../../../helpers/source-tree'

const DOOR = 'components/chat/diagrams/DiagramFence.tsx'

describe('diagram fence chokepoint', () => {
  it('DiagramBlock is imported only by DiagramFence', () => {
    const importers = readSourceFiles({ roots: ['app', 'server', 'components', 'lib', 'hooks'] })
      .filter(({ text }) => /from\s+['"][^'"]*\/DiagramBlock['"]|import\(\s*['"][^'"]*\/DiagramBlock['"]/.test(stripComments(text)))
      .map(({ rel }) => rel)
    expect(importers).toEqual([DOOR])
  })

  it('the surfaces that draw diagrams reach them through the door', () => {
    for (const rel of [
      'components/chat/MessageContent.tsx',
      'components/files/FilePreview/MarkdownDocumentView.tsx',
      'components/help-chat/HelpTopicReader.tsx',
    ]) {
      const [file] = readSourceFiles({ roots: [rel] })
      expect({ rel, usesDoor: /components\/chat\/diagrams\/DiagramFence['"]/.test(file.text) }).toEqual({ rel, usesDoor: true })
    }
  })
})
