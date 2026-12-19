/**
 * The help reader draws diagram fences (#704), in the Clean style, and loads
 * the diagram code only for a page that has one: the reader is reachable from
 * every screen, so a page without a diagram must never request the module.
 * `help/diagrams.md` quotes its examples inside four-backtick fences, so it
 * draws nothing.
 */

import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { useQuery } from '@tanstack/react-query'
import { HelpTopicReader } from '@/components/help-chat/HelpTopicReader'

/** Every render of the lazily loaded door: rendering it is what requests its chunk. */
const mockDoorRequested = jest.fn()

jest.mock('@tanstack/react-query', () => ({ useQuery: jest.fn() }))
jest.mock('react-markdown', () => require('../../../helpers/markdown-fence-stand-in'))
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => {} }))
jest.mock('remark-math', () => ({ __esModule: true, default: () => {} }))
jest.mock('rehype-katex', () => ({ __esModule: true, default: () => {} }))
jest.mock('@/components/qtap/QtapLink', () => ({ QtapLink: () => null }))
// next/dynamic as React.lazy: the chunk is requested when the component first renders.
jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: (loader: () => Promise<{ default: React.ComponentType<object> }>) => {
    const Lazy = React.lazy(loader)
    const Dynamic = (props: object) => {
      mockDoorRequested()
      return (
        <React.Suspense fallback={null}>
          <Lazy {...props} />
        </React.Suspense>
      )
    }
    return Dynamic
  },
}))
jest.mock('@/components/chat/diagrams/DiagramBlock', () => ({
  DiagramBlock: (props: { engine: string; style: string }) => (
    <div data-testid="diagram" data-engine={props.engine} data-style={props.style} />
  ),
}))

function page(content: string) {
  jest.mocked(useQuery).mockReturnValue({
    data: { document: { content, title: 'Page' } },
    isPending: false,
    error: null,
  } as unknown as ReturnType<typeof useQuery>)
}

const reader = () => (
  <HelpTopicReader
    documentId="page"
    categoryLabel="Guide"
    onBack={jest.fn()}
    onNavigateDoc={jest.fn()}
    onNavigatePage={jest.fn()}
  />
)

describe('HelpTopicReader and diagrams', () => {
  beforeAll(() => {
    // jsdom has no scrolling; the reader scrolls to the top on load.
    Element.prototype.scrollTo = () => {}
  })

  beforeEach(() => {
    mockDoorRequested.mockClear()
  })

  it('draws a closed mermaid fence in the clean style', async () => {
    page('# Page\n\nA flow:\n\n```mermaid\nflowchart TD\n  A --> B\n```\n')
    render(reader())
    const drawn = await screen.findByTestId('diagram')
    expect(drawn).toHaveAttribute('data-engine', 'mermaid')
    expect(drawn).toHaveAttribute('data-style', 'clean')
  })

  it('keeps an ordinary fence on a diagram page in the help code block', async () => {
    page('```ts\nconst x = 1\n```\n\n```dot\ndigraph {}\n```\n')
    const { container } = render(reader())
    await screen.findByTestId('diagram')
    expect(container.querySelector('pre.qt-help-guide-code-block > code.language-ts')).not.toBeNull()
  })

  it('never loads the diagram code for a page without a diagram fence', async () => {
    page('# Page\n\n```ts\nconst x = 1\n```\n')
    const { container } = render(reader())
    expect(container.querySelector('pre.qt-help-guide-code-block > code.language-ts')).not.toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockDoorRequested).not.toHaveBeenCalled()
    expect(screen.queryByTestId('diagram')).toBeNull()
  })

  it('keeps a quoted diagram fence as code and loads nothing', async () => {
    page('````\n```mermaid\nflowchart TD\n```\n````\n')
    const { container } = render(reader())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockDoorRequested).not.toHaveBeenCalled()
    expect(container.querySelector('pre.qt-help-guide-code-block')?.textContent).toContain('```mermaid')
  })

  it('draws nothing on help/diagrams.md, whose examples are quoted', async () => {
    page(fs.readFileSync(path.join(__dirname, '../../../../help/diagrams.md'), 'utf8'))
    render(reader())
    await waitFor(() => expect(screen.getAllByText(/./).length).toBeGreaterThan(0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockDoorRequested).not.toHaveBeenCalled()
    expect(screen.queryByTestId('diagram')).toBeNull()
  })
})
