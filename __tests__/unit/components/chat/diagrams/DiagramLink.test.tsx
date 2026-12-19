/**
 * A Markdown image that names a diagram file by a relative path is drawn when
 * the host says which document holds it (#769): the document goes to the
 * server with the link, which resolves the path there. With no document (a
 * Salon message) nothing is asked and the link shows as its label; a link the
 * server refuses shows as its label too, never as an error.
 */

import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import DiagramLink, { paragraphHoldsDiagramLink } from '@/components/chat/diagrams/DiagramLink'
import { apiFetch } from '@/lib/query/fetcher'

jest.mock('@/lib/query/fetcher', () => ({ apiFetch: jest.fn() }))
jest.mock('@/components/chat/diagrams/DiagramFence', () => ({
  DiagramFile: (props: { path: string; source: string; style: string }) => (
    <div data-testid="diagram-file" data-path={props.path} data-style={props.style}>{props.source}</div>
  ),
}))

const mockApiFetch = jest.mocked(apiFetch)

const DOCUMENT = { scope: 'document_store' as const, mountPoint: 'store-1', filePath: 'plans/launch.md' }

function renderLink(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

function sentBody(): unknown {
  const init = mockApiFetch.mock.calls[0][1] as { body: string }
  return JSON.parse(init.body)
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('DiagramLink', () => {
  it('draws a relative link, sending the document it is resolved against', async () => {
    mockApiFetch.mockResolvedValue({ engine: 'mermaid', source: 'flowchart TD\n  A --> B\n' })

    renderLink(<DiagramLink href="../diagrams/flow.mmd" alt="The flow" style="clean" document={DOCUMENT} />)

    const drawn = await screen.findByTestId('diagram-file')
    expect(drawn).toHaveAttribute('data-path', '../diagrams/flow.mmd')
    expect(drawn.textContent).toBe('flowchart TD\n  A --> B\n')
    expect(mockApiFetch.mock.calls[0][0]).toBe('/api/v1/documents?action=read-diagram-source')
    expect(sentBody()).toEqual({ href: '../diagrams/flow.mmd', document: DOCUMENT })
  })

  it('asks nothing for a relative link with no document, and shows its label', () => {
    renderLink(<DiagramLink href="flow.mmd" alt="The flow" style="clean" />)

    expect(mockApiFetch).not.toHaveBeenCalled()
    const label = screen.getByText('The flow')
    expect(label.tagName).toBe('SPAN')
    expect(label).toHaveClass('qt-diagram-link--unread')
  })

  it('shows a refused relative link as a quiet label, not a link or an error', async () => {
    mockApiFetch.mockRejectedValue(new Error('The diagram link does not stay inside its store'))

    const { container } = renderLink(<DiagramLink href="../../flow.mmd" style="clean" document={DOCUMENT} />)

    await waitFor(() => expect(mockApiFetch).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText('../../flow.mmd')).toHaveClass('qt-diagram-link--unread'))
    expect(container.querySelector('a')).toBeNull()
    expect(screen.queryByTestId('diagram-file')).toBeNull()
  })

  it('reads a qtap:// link by its own address, without the document', async () => {
    mockApiFetch.mockResolvedValue({ engine: 'mermaid', source: 'flowchart LR\n' })

    renderLink(<DiagramLink href="qtap://Notes/flow.mmd" style="clean" document={DOCUMENT} />)

    await screen.findByTestId('diagram-file')
    expect(sentBody()).toEqual({ href: 'qtap://Notes/flow.mmd' })
  })
})

describe('paragraphHoldsDiagramLink', () => {
  const paragraphWith = (src: string) => ({
    children: [{ type: 'element', tagName: 'img', properties: { src } }],
  })

  it('counts a relative diagram image only for a host that draws them', () => {
    expect(paragraphHoldsDiagramLink(paragraphWith('../diagrams/flow.mmd'))).toBe(false)
    expect(paragraphHoldsDiagramLink(paragraphWith('../diagrams/flow.mmd'), { relative: true })).toBe(true)
    expect(paragraphHoldsDiagramLink(paragraphWith('qtap://Notes/flow.mmd'))).toBe(true)
    expect(paragraphHoldsDiagramLink(paragraphWith('../photos/cat.png'), { relative: true })).toBe(false)
  })
})
