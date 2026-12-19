/**
 * The Scriptorium's Markdown preview draws diagram fences (#704): through
 * FilePreviewText (the preview modal and Document Mode's view-only pane) and
 * MarkdownDocumentView (also Document Mode's reading view), in the Clean
 * style. Other fences stay code, and a diagram fence quoted inside a longer
 * fence is that fence's text.
 */

import { render, screen } from '@testing-library/react'
import FilePreviewText from '@/components/files/FilePreview/FilePreviewText'
import MarkdownDocumentView from '@/components/files/FilePreview/MarkdownDocumentView'
import type { FileInfo } from '@/components/files/types'

jest.mock('react-markdown', () => require('../../../helpers/markdown-fence-stand-in'))
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => {} }))
jest.mock('remark-math', () => ({ __esModule: true, default: () => {} }))
jest.mock('rehype-katex', () => ({ __esModule: true, default: () => {} }))
// The highlighter pulls in ESM-only refractor; the Markdown branch never uses it.
jest.mock('react-syntax-highlighter', () => ({ Prism: () => null }))
jest.mock('react-syntax-highlighter/dist/cjs/styles/prism', () => ({ oneDark: {} }))
jest.mock('@/components/qtap/QtapLink', () => ({ QtapLink: () => null }))
jest.mock('@/components/chat/diagrams/DiagramBlock', () => ({
  DiagramBlock: (props: { engine: string; style: string; source: string }) => (
    <div data-testid="diagram" data-engine={props.engine} data-style={props.style}>{props.source}</div>
  ),
}))

const MERMAID = 'Intro.\n\n```mermaid\nflowchart TD\n  A --> B\n```\n'
const CODE = 'Intro.\n\n```ts\nconst x = 1\n```\n'
const QUOTED = 'Write it like this:\n\n````\n```mermaid\nflowchart TD\n```\n````\n'

function file(name: string): FileInfo {
  return { id: 'f1', originalFilename: name, mimeType: 'text/markdown' } as FileInfo
}

describe('MarkdownDocumentView', () => {
  it('draws a closed mermaid fence in the clean style', () => {
    render(<MarkdownDocumentView content={MERMAID} />)
    const drawn = screen.getByTestId('diagram')
    expect(drawn).toHaveAttribute('data-engine', 'mermaid')
    expect(drawn).toHaveAttribute('data-style', 'clean')
    expect(drawn.textContent).toBe('flowchart TD\n  A --> B')
  })

  it('keeps an ordinary fence as a code block', () => {
    const { container } = render(<MarkdownDocumentView content={CODE} />)
    expect(screen.queryByTestId('diagram')).toBeNull()
    expect(container.querySelector('pre > code.language-ts')?.textContent).toBe('const x = 1\n')
  })

  it('keeps a mermaid fence quoted inside a four-backtick fence as code', () => {
    const { container } = render(<MarkdownDocumentView content={QUOTED} />)
    expect(screen.queryByTestId('diagram')).toBeNull()
    expect(container.querySelector('pre > code')?.textContent).toContain('```mermaid')
  })

  it('shows the frontmatter table above the body', () => {
    render(<MarkdownDocumentView content={'---\ntitle: Map\n---\n' + MERMAID} />)
    expect(screen.getByText('Document Info')).toBeInTheDocument()
    expect(screen.getByText('Map')).toBeInTheDocument()
    expect(screen.getByTestId('diagram')).toBeInTheDocument()
  })
})

describe('FilePreviewText', () => {
  const base = { isLoading: false, error: null }

  it('draws a diagram fence in a Markdown file', () => {
    render(<FilePreviewText {...base} file={file('map.md')} content={MERMAID} />)
    expect(screen.getByTestId('diagram')).toBeInTheDocument()
  })

  it('keeps an ordinary fence as code', () => {
    render(<FilePreviewText {...base} file={file('notes.md')} content={CODE} />)
    expect(screen.queryByTestId('diagram')).toBeNull()
  })

  it('keeps a quoted diagram fence as code', () => {
    render(<FilePreviewText {...base} file={file('howto.md')} content={QUOTED} />)
    expect(screen.queryByTestId('diagram')).toBeNull()
  })
})
