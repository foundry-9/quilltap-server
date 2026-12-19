/**
 * A diagram file is drawn through the diagram door (#768): `DiagramFile`
 * picks the engine from the file's name, and a stored `.svg` goes through the
 * real sanitizer, so a script or an `on*` handler written into the file never
 * reaches the page. The Scriptorium viewer (`DiagramFileView`) is the host.
 */

import { render, screen, waitFor } from '@testing-library/react'
import DiagramFileView from '@/components/files/FilePreview/DiagramFileView'
import { DiagramFile } from '@/components/chat/diagrams/DiagramFence'
import { clearDiagramRenderCache } from '@/components/chat/diagrams/DiagramBlock'
import { renderMermaid } from '@/components/chat/diagrams/render-mermaid'

jest.mock('@/components/chat/diagrams/render-mermaid', () => ({
  renderMermaid: jest.fn(async () => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg" data-testid="mermaid-drawing"></svg>' })),
}))
jest.mock('@/components/chat/diagrams/render-graphviz', () => ({ renderGraphviz: jest.fn() }))
jest.mock('@/components/chat/CodeBlockWithCopy', () => ({
  CodeBlockWithCopy: ({ code, language }: { code: string; language: string }) => (
    <pre data-testid="code-block" data-language={language}>{code}</pre>
  ),
}))

const HOSTILE_SVG = [
  '<?xml version="1.0"?>',
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="window.__pwned = 1">',
  '  <script>window.__pwned = 2</script>',
  '  <rect width="5" height="5" fill="teal" onclick="window.__pwned = 3"/>',
  '</svg>',
].join('\n')

beforeEach(() => {
  clearDiagramRenderCache()
  jest.clearAllMocks()
})

describe('DiagramFile', () => {
  it('draws a .mmd file with the Mermaid engine in the given style', async () => {
    render(<DiagramFile path="diagrams/flow.mmd" source={'flowchart TD\n  A --> B\n'} style="clean" />)
    await waitFor(() => expect(renderMermaid).toHaveBeenCalled())
    expect((renderMermaid as jest.Mock).mock.calls[0][0]).toBe('flowchart TD\n  A --> B')
    expect((renderMermaid as jest.Mock).mock.calls[0][1]).toMatchObject({ style: 'clean' })
  })

  it('shows the fallback for a name that is no diagram file', () => {
    render(<DiagramFile path="notes.md" source="# Notes" style="clean" fallback={<span>plain</span>} />)
    expect(screen.getByText('plain')).toBeInTheDocument()
  })
})

describe('a stored .svg in the viewer', () => {
  it('keeps the drawing and drops every script and on* handler', async () => {
    const { container } = render(<DiagramFileView path="art/logo.svg" content={HOSTILE_SVG} isLoading={false} error={null} />)
    await waitFor(() => expect(container.querySelector('rect')).not.toBeNull())
    expect(container.querySelector('script')).toBeNull()
    for (const element of Array.from(container.querySelectorAll('*'))) {
      for (const attribute of Array.from(element.attributes)) {
        expect(attribute.name.toLowerCase().startsWith('on')).toBe(false)
      }
    }
    expect((window as unknown as Record<string, unknown>).__pwned).toBeUndefined()
  })

  it('says so when the file is empty', () => {
    render(<DiagramFileView path="art/blank.svg" content="" isLoading={false} error={null} />)
    expect(screen.getByText(/blank sheet/)).toBeInTheDocument()
  })
})
