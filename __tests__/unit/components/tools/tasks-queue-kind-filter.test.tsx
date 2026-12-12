/**
 * The Tasks Queue's kind filter (S13.P9): All, then the five activity kinds by
 * their plain names, filtering by `JOB_TYPE_ACTIVITY`. A deep link's `kind`
 * (from a toolbar chip or a "queued" toast) opens the list filtered; a job
 * type no chip counts shows only under All.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { TasksQueueCard } from '@/components/tools/tasks-queue'
import { apiFetch } from '@/lib/query/fetcher'

jest.mock('@/lib/query/fetcher', () => ({
  ...jest.requireActual('@/lib/query/fetcher'),
  apiFetch: jest.fn(),
}))
jest.mock('@/hooks/useRealtime', () => ({ useRealtimeRefetchInterval: () => false }))

function job(id: string, type: string, typeName: string, status = 'PENDING') {
  return {
    id,
    type,
    typeName,
    status,
    priority: 200,
    attempts: status === 'FAILED' ? 1 : 0,
    maxAttempts: 3,
    scheduledAt: '2026-01-01T00:00:00.000Z',
    startedAt: null,
    lastError: status === 'FAILED' ? 'The kettle boiled dry' : null,
    estimatedTokens: 100,
  }
}

const queue = {
  stats: { pending: 3, processing: 0, failed: 1, completed: 0, dead: 0, paused: 0, held: 0, activeTotal: 4 },
  jobs: [
    job('j-memory', 'MEMORY_EXTRACTION', 'Memory Extraction', 'FAILED'),
    job('j-render', 'CONVERSATION_RENDER', 'Conversation Render'),
    job('j-backdrop', 'STORY_BACKGROUND_GENERATION', 'Story Background'),
    job('j-cleanup', 'LLM_LOG_CLEANUP', 'LLM Log Cleanup'),
  ],
  totalEstimatedTokens: 400,
  processorStatus: { running: true, processing: false, embeddingInFlight: 0, embeddingConcurrency: 1 },
  maxConcurrentJobs: 4,
}

beforeEach(() => {
  jest.mocked(apiFetch).mockResolvedValue(queue)
})

async function listedTypeNames(): Promise<string[]> {
  const heading = await screen.findByRole('heading', { name: 'Queue Items' }, { timeout: 4000 })
  const section = heading.closest('div')!.parentElement!
  await waitFor(() => expect(within(section).queryByText('Loading queue...')).toBeNull(), { timeout: 4000 })
  return ['Memory Extraction', 'Conversation Render', 'Story Background', 'LLM Log Cleanup'].filter(
    (name) => within(section).queryByText(name) !== null,
  )
}

describe('Tasks Queue kind filter', () => {
  it('offers All, then the five plain names', async () => {
    renderWithQuery(<TasksQueueCard />)
    const select = await screen.findByRole('combobox', { name: 'Kind of work' }, { timeout: 4000 })
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'All',
      'Memory',
      'Indexing',
      'Summaries',
      'Content checks',
      'Images',
    ])
    expect(select).toHaveValue('all')
  })

  it('lists every job under All, including types no chip counts', async () => {
    renderWithQuery(<TasksQueueCard />)
    await waitFor(async () => expect(await listedTypeNames()).toHaveLength(4), { timeout: 4000 })
  })

  it('opens filtered to the deep link\'s kind and shows its plain name', async () => {
    renderWithQuery(<TasksQueueCard focusKind="image" />)
    const select = await screen.findByRole('combobox', { name: 'Kind of work' }, { timeout: 4000 })
    expect(select).toHaveValue('image')
    expect((select as HTMLSelectElement).selectedOptions[0].textContent).toBe('Images')
    await waitFor(async () => expect(await listedTypeNames()).toEqual(['Story Background']), { timeout: 4000 })
  })

  it('filters by JOB_TYPE_ACTIVITY when the select changes', async () => {
    renderWithQuery(<TasksQueueCard />)
    const select = await screen.findByRole('combobox', { name: 'Kind of work' }, { timeout: 4000 })
    await waitFor(async () => expect(await listedTypeNames()).toHaveLength(4), { timeout: 4000 })

    fireEvent.change(select, { target: { value: 'summary' } })
    expect(await listedTypeNames()).toEqual(['Conversation Render'])

    fireEvent.change(select, { target: { value: 'memory' } })
    expect(await listedTypeNames()).toEqual(['Memory Extraction'])
  })

  it('says so when nothing of the chosen kind waits', async () => {
    renderWithQuery(<TasksQueueCard focusKind="danger" />)
    expect(await screen.findByText(/Nothing of that kind waits in the queue/, {}, { timeout: 4000 })).toHaveTextContent(
      'Choose All to see the other 4 tasks.',
    )
  })

  it('reads an unknown kind as All', async () => {
    renderWithQuery(<TasksQueueCard focusKind="teapots" />)
    expect(await screen.findByRole('combobox', { name: 'Kind of work' }, { timeout: 4000 })).toHaveValue('all')
  })

  it('follows a new deep link while mounted', async () => {
    const { rerender } = renderWithQuery(<TasksQueueCard focusKind="memory" />)
    const select = await screen.findByRole('combobox', { name: 'Kind of work' }, { timeout: 4000 })
    expect(select).toHaveValue('memory')
    rerender(<TasksQueueCard focusKind="summary" />)
    expect(select).toHaveValue('summary')
    rerender(<TasksQueueCard focusKind={null} />)
    expect(select).toHaveValue('all')
  })
})
