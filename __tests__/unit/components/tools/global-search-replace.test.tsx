/** The Library's global Search & Replace page: stale previews, the checked classes, the ledger. */
import React from 'react'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { SearchReplaceView } from '@/app/search-replace/SearchReplaceView'
import { REPLACE_TARGET_IDS } from '@/lib/search-replace/targets'
import type { GlobalReplacePreview, GlobalReplaceResult } from '@/lib/search-replace/types'

const mockConfirm = jest.fn()
jest.mock('@/lib/alert', () => ({
  showConfirmation: (...args: unknown[]) => mockConfirm(...args),
}))
jest.mock('@/components/providers/theme-provider', () => ({
  useSubsystemBackgroundStyle: () => undefined,
}))

const preview: GlobalReplacePreview = {
  targets: [
    {
      id: 'messages',
      records: 12,
      occurrences: 31,
      samples: [{ location: 'Chat: The Long Night', excerpt: { before: 'met ', match: 'Bob', after: ' at dusk' } }],
      notes: [],
    },
    { id: 'memories', records: 0, occurrences: 0, samples: [], notes: [] },
    { id: 'documents', records: 3, occurrences: 4, samples: [], notes: [] },
  ],
  totalRecords: 15,
  totalOccurrences: 35,
}

const result: GlobalReplaceResult = {
  targets: [
    {
      id: 'messages',
      recordsChanged: 12,
      occurrences: 31,
      reembedded: 0,
      reembedQueued: 5,
      errors: ['Chat 7 was locked'],
      errorCount: 1,
      notes: [],
    },
  ],
  totalRecordsChanged: 12,
  totalOccurrences: 31,
  totalErrors: 1,
  durationMs: 1500,
  stopped: false,
}

function installFetch() {
  const calls: { url: string; body?: Record<string, unknown> }[] = []
  ;(global.fetch as jest.Mock).mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.includes('global-progress')) return { ok: false, status: 404, body: null }
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const payload = url.includes('global-preview') ? preview : result
    return { ok: true, status: 200, statusText: 'OK', json: async () => payload }
  })
  return calls
}

async function search() {
  fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'Bob' } })
  fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'Robert' } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  await screen.findByText('12 messages · 31 occurrences', undefined, { timeout: 4000 })
}

describe('SearchReplaceView', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockConfirm.mockResolvedValue(true)
  })

  it('drops the preview and disables Replace… when the Find text changes', async () => {
    installFetch()
    renderWithQuery(<SearchReplaceView />)
    await search()
    expect(screen.getByRole('button', { name: 'Replace…' })).toBeEnabled()

    fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'Bobby' } })

    expect(screen.queryByText('12 messages · 31 occurrences')).toBeNull()
    expect(screen.getByRole('button', { name: 'Replace…' })).toBeDisabled()
  })

  it('is not left "Searching…" when an input changes mid-search and changes back', async () => {
    // The preview never answers until its request is aborted.
    ;(global.fetch as jest.Mock).mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        }),
    )
    renderWithQuery(<SearchReplaceView />)
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'Bob' } })
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'Robert' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByRole('button', { name: 'Searching…' })

    // Away and back again: the same inputs the abandoned search was made for.
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'Bobb' } })
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'Bob' } })

    const button = await screen.findByRole('button', { name: 'Search' }, { timeout: 4000 })
    expect(button).toBeEnabled()
  })

  it('drops the preview when a replace fails, since some of it may have been done', async () => {
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (url.includes('global-progress')) return { ok: false, status: 404, body: null }
      if (url.includes('global-preview')) return { ok: true, status: 200, statusText: 'OK', json: async () => preview }
      throw new TypeError('Failed to fetch')
    })
    renderWithQuery(<SearchReplaceView />)
    await search()

    fireEvent.click(screen.getByRole('button', { name: 'Replace…' }))

    await screen.findByText(/Some records may already have been rewritten/, undefined, { timeout: 4000 })
    expect(screen.queryByText('12 messages · 31 occurrences')).toBeNull()
    expect(screen.getByRole('button', { name: 'Replace…' })).toBeDisabled()
  })

  it('sends only the checked classes that have matches', async () => {
    const calls = installFetch()
    renderWithQuery(<SearchReplaceView />)
    await search()

    // Documents has matches but is switched off; memories is on but empty.
    fireEvent.click(screen.getByLabelText('Documents'))
    fireEvent.click(screen.getByRole('button', { name: 'Replace…' }))

    await waitFor(() => expect(calls.some((c) => c.url.includes('global-execute'))).toBe(true), { timeout: 4000 })
    const execute = calls.find((c) => c.url.includes('global-execute'))!
    expect(execute.body?.targets).toEqual(['messages'])
    expect(typeof execute.body?.progressId).toBe('string')
    expect(calls.find((c) => c.url.includes('global-preview'))?.body?.targets).toEqual([...REPLACE_TARGET_IDS])
  })

  it('shows a class’s counts and errors in the ledger', async () => {
    installFetch()
    renderWithQuery(<SearchReplaceView />)
    await search()
    fireEvent.click(screen.getByRole('button', { name: 'Replace…' }))

    const ledger = await screen.findByRole('region', { name: 'The Ledger' }, { timeout: 4000 })
    expect(within(ledger).getByText('12 messages changed · 31 occurrences')).toBeInTheDocument()
    expect(within(ledger).getByText('5 queued for re-embedding')).toBeInTheDocument()
    expect(within(ledger).getByText('1 error')).toBeInTheDocument()
    fireEvent.click(within(ledger).getByRole('button', { name: 'Show errors' }))
    expect(within(ledger).getByText('Chat 7 was locked')).toBeVisible()
  })

  // #441: a replace already running when the page opens is shown, followed
  // to its end, and can be stopped.
  describe('a replace already running when the page opens', () => {
    const progressId = '00000000-0000-4000-8000-00000000feed'
    const running = {
      progressId,
      startedAt: '2026-12-05T20:00:00.000Z',
      searchText: 'Bob',
      replaceText: 'Robert',
      caseSensitive: true,
      wholeWord: true,
      targets: ['messages'],
      stopRequested: false,
    }

    function installStatus(sequence: unknown[]) {
      const posts: string[] = []
      let statusReads = 0
      ;(global.fetch as jest.Mock).mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.includes('global-progress')) return { ok: false, status: 404, body: null }
        if (url.includes('global-status')) {
          const answer = sequence[Math.min(statusReads++, sequence.length - 1)]
          return { ok: true, status: 200, statusText: 'OK', json: async () => answer }
        }
        if (init?.method === 'POST') posts.push(url)
        return { ok: true, status: 200, statusText: 'OK', json: async () => ({ stopRequested: true }) }
      })
      return posts
    }

    it('shows the run with its terms, and its ledger when it ends', async () => {
      installStatus([
        { running, last: null, scopedRuns: 0 },
        { running: null, last: { progressId, finishedAt: 'x', outcome: 'completed', result, error: null }, scopedRuns: 0 },
      ])
      renderWithQuery(<SearchReplaceView />)

      expect(await screen.findByText(/already under way when the page opened/, undefined, { timeout: 4000 })).toBeInTheDocument()
      expect((screen.getByLabelText('Find') as HTMLInputElement).value).toBe('Bob')
      expect((screen.getByLabelText('Replace with') as HTMLInputElement).value).toBe('Robert')

      const ledger = await screen.findByRole('region', { name: 'The Ledger' }, { timeout: 6000 })
      expect(within(ledger).getByText('12 messages changed · 31 occurrences')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    }, 10000)

    it('asks the run to stop, and says so', async () => {
      const posts = installStatus([{ running, last: null, scopedRuns: 0 }])
      renderWithQuery(<SearchReplaceView />)

      fireEvent.click(await screen.findByRole('button', { name: 'Stop' }, { timeout: 4000 }))

      expect(await screen.findByRole('button', { name: 'Stopping…' })).toBeDisabled()
      expect(screen.getByText(/will stop after the record it is on/)).toBeInTheDocument()
      expect(posts.some((url) => url.includes('global-stop'))).toBe(true)
    })

    it('shows nothing running when nothing is', async () => {
      installStatus([{ running: null, last: null, scopedRuns: 0 }])
      renderWithQuery(<SearchReplaceView />)
      await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.some(([url]) => String(url).includes('global-status'))).toBe(true))
      expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    })
  })

  // A replace refused with 409 (another holds the run lock) wrote nothing:
  // no partial-run warning, and the page follows the run that is going.
  it('says a replace is already running on a 409, and follows it', async () => {
    const progressId = '00000000-0000-4000-8000-00000000beef'
    const otherRun = {
      progressId,
      startedAt: '2026-12-05T20:00:00.000Z',
      searchText: 'Alice',
      replaceText: 'Alicia',
      caseSensitive: true,
      wholeWord: true,
      targets: ['messages'],
      stopRequested: false,
    }
    let executed = false
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (url.includes('global-progress')) return { ok: false, status: 404, body: null }
      if (url.includes('global-preview')) return { ok: true, status: 200, statusText: 'OK', json: async () => preview }
      if (url.includes('global-status')) {
        const answer = executed ? { running: otherRun, last: null, scopedRuns: 0 } : { running: null, last: null, scopedRuns: 0 }
        return { ok: true, status: 200, statusText: 'OK', json: async () => answer }
      }
      if (url.includes('global-execute')) {
        executed = true
        return {
          ok: false,
          status: 409,
          statusText: 'Conflict',
          json: async () => ({ error: 'A search and replace is already running' }),
        }
      }
      return { ok: true, status: 200, statusText: 'OK', json: async () => ({}) }
    })
    renderWithQuery(<SearchReplaceView />)
    await search()
    fireEvent.click(screen.getByRole('button', { name: 'Replace…' }))

    expect(await screen.findByText(/Another replacement was already under way/, undefined, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.queryByText(/Some records may already have been rewritten/)).toBeNull()
    expect(await screen.findByRole('button', { name: 'Stop' }, { timeout: 4000 })).toBeInTheDocument()
    expect((screen.getByLabelText('Find') as HTMLInputElement).value).toBe('Alice')
  })

  it('says so in the ledger when a run was stopped', async () => {
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (url.includes('global-progress')) return { ok: false, status: 404, body: null }
      const payload = url.includes('global-preview') ? preview : url.includes('global-status')
        ? { running: null, last: null, scopedRuns: 0 }
        : { ...result, stopped: true }
      return { ok: true, status: 200, statusText: 'OK', json: async () => payload }
    })
    renderWithQuery(<SearchReplaceView />)
    await search()
    fireEvent.click(screen.getByRole('button', { name: 'Replace…' }))

    const ledger = await screen.findByRole('region', { name: 'The Ledger' }, { timeout: 4000 })
    expect(within(ledger).getByText(/stopped before it finished/)).toBeInTheDocument()
  })
})
