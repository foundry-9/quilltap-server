/**
 * The agent-run log: one progress block per tool loop under way in a scope,
 * read from `GET /api/v1/system/agent-runs`, and nothing at all otherwise.
 */

import { screen, waitFor } from '@testing-library/react'
import { renderWithQuery } from '@/__tests__/helpers/renderWithQuery'
import { AgentRunLog } from '@/components/agent-stream/AgentRunLog'
import { useRealtimeConnected } from '@/hooks/useRealtime'
import type { AgentRunView } from '@/lib/agent-runs/types'

// The progress view is loaded on demand in the app; here it is loaded at once.
jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => {
    const { AgentRunProgress } = jest.requireActual('@/components/agent-stream/AgentRunProgress')
    return AgentRunProgress
  },
}))
jest.mock('@/components/chat/ThinkingBlock', () => ({
  ThinkingBlock: ({ content }: { content: string }) => (content ? <div data-testid="thinking">{content}</div> : null),
}))
jest.mock('@/components/chat/QuillAnimation', () => ({
  QuillAnimation: () => <span data-testid="quill-animation" />,
}))
jest.mock('@/hooks/useRealtime', () => ({
  useRealtimeConnected: jest.fn(() => true),
}))

const run = (over: Partial<AgentRunView> = {}): AgentRunView => ({
  id: 'run-1',
  scope: 'chat-1',
  kind: 'custom-tool-research',
  actor: 'Pascal',
  subject: 'The Meridian Archive',
  startedAt: 1,
  toolCalls: [],
  reasoning: '',
  ...over,
})

let fetchSpy: jest.SpyInstance

const answerWith = (runs: AgentRunView[]) =>
  fetchSpy.mockImplementation(async () => new Response(JSON.stringify({ runs }), { status: 200 }))

beforeEach(() => {
  fetchSpy = jest.spyOn(global as unknown as { fetch: typeof fetch }, 'fetch')
  jest.mocked(useRealtimeConnected).mockReturnValue(true)
})

afterEach(() => {
  fetchSpy.mockRestore()
})

describe('AgentRunLog', () => {
  it('renders nothing while nothing is running', async () => {
    answerWith([])
    const { container } = renderWithQuery(<AgentRunLog scope="chat-1" />)

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    expect(container).toBeEmptyDOMElement()
  })

  it('reads the scope it is given', async () => {
    answerWith([])
    renderWithQuery(<AgentRunLog scope="chat 1/odd" />)

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    expect(String(fetchSpy.mock.calls[0][0])).toBe('/api/v1/system/agent-runs?scope=chat%201%2Fodd')
  })

  it('shows who is at work, a line per tool call and the reasoning so far', async () => {
    answerWith([
      run({
        toolCalls: [
          { name: 'find_documents', arguments: { text: 'the third signature' }, pending: false, success: true },
          { name: 'run_sql', arguments: { sql: 'SELECT name FROM characters' }, pending: true },
        ],
        reasoning: 'The ledger first, then the letters.',
      }),
    ])
    renderWithQuery(<AgentRunLog scope="chat-1" />)

    expect(await screen.findByText('Pascal is making enquiries for “The Meridian Archive”…')).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Pascal’s enquiries' })
    expect(list).toHaveTextContent('Looking for documents about “the third signature”')
    expect(list).toHaveTextContent('Consulting the ledgers: SELECT name FROM characters')
    expect(screen.getByTestId('thinking')).toHaveTextContent('The ledger first, then the letters.')
  })

  it('shows every run under way, each under its own name', async () => {
    answerWith([
      run({ id: 'a', kind: 'carina', actor: 'Friday', subject: null }),
      run({ id: 'b', kind: 'brahma', actor: 'Brahma', subject: null }),
    ])
    renderWithQuery(<AgentRunLog scope="chat-1" />)

    expect(await screen.findByText('Friday is looking into the matter…')).toBeInTheDocument()
    expect(screen.getByText('Brahma is going through the records…')).toBeInTheDocument()
  })

  it('marks a call that came to nothing', async () => {
    answerWith([
      run({ toolCalls: [{ name: 'doc_read_file', arguments: { path: 'Lore/gone.md' }, pending: false, success: false, error: 'not found' }] }),
    ])
    renderWithQuery(<AgentRunLog scope="chat-1" />)

    expect(await screen.findByText('Reading Lore/gone.md')).toBeInTheDocument()
    expect(screen.getByTitle('Came to nothing')).toBeInTheDocument()
  })

  it('reads nothing while it is switched off, or has no scope', async () => {
    answerWith([run()])
    const { container, rerender } = renderWithQuery(<AgentRunLog scope="chat-1" enabled={false} />)
    rerender(<AgentRunLog scope={null} />)

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(container).toBeEmptyDOMElement()
  })

  it('is the same scrolling log in each place, dressed for where it sits', async () => {
    const classOf = async (variant?: 'strip' | 'header' | 'inline') => {
      answerWith([run()])
      const { unmount } = renderWithQuery(<AgentRunLog scope="chat-1" variant={variant} />)
      const classes = (await screen.findByTestId('agent-run-log')).className.split(' ')
      unmount()
      return classes
    }

    expect(await classOf('strip')).toEqual(['qt-agent-run-log', 'qt-agent-run-log-strip'])
    expect(await classOf('header')).toEqual(['qt-agent-run-log', 'qt-agent-run-log-header'])
    expect(await classOf('inline')).toEqual(['qt-agent-run-log'])
    expect(await classOf()).toEqual(['qt-agent-run-log'])
  })

  it('can be reached and scrolled from the keyboard', async () => {
    answerWith([run()])
    renderWithQuery(<AgentRunLog scope="chat-1" />)
    expect(await screen.findByRole('region', { name: 'Enquiries under way' })).toHaveAttribute('tabindex', '0')
  })

  it('reads once and waits to be told while the realtime socket is up', async () => {
    answerWith([run()])
    renderWithQuery(<AgentRunLog scope="chat-1" />)
    await screen.findByTestId('agent-run-log')

    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('polls on its own while the socket is down, briskly while a run is showing', async () => {
    jest.useFakeTimers()
    try {
      jest.mocked(useRealtimeConnected).mockReturnValue(false)
      answerWith([run()])
      renderWithQuery(<AgentRunLog scope="chat-1" />)
      await jest.advanceTimersByTimeAsync(10)
      expect(fetchSpy).toHaveBeenCalledTimes(1)

      await jest.advanceTimersByTimeAsync(1_500)
      expect(fetchSpy).toHaveBeenCalledTimes(2)

      // Nothing running: only a slow watch for the next run.
      answerWith([])
      await jest.advanceTimersByTimeAsync(1_500)
      expect(fetchSpy).toHaveBeenCalledTimes(3)
      await jest.advanceTimersByTimeAsync(1_500)
      expect(fetchSpy).toHaveBeenCalledTimes(3)
      await jest.advanceTimersByTimeAsync(3_500)
      expect(fetchSpy).toHaveBeenCalledTimes(4)
    } finally {
      jest.useRealTimers()
    }
  })

  it('brings itself into view when it appears, since a tall dialog may have it out of sight', async () => {
    const scrollIntoView = jest.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      answerWith([run()])
      renderWithQuery(<AgentRunLog scope="chat-1" />)
      await screen.findByTestId('agent-run-log')
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' }))
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })
})
