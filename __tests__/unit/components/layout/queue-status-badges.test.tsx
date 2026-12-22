/**
 * The toolbar's activity chips (S13.P9): five buttons whose accessible names
 * carry the plain name and the counts, a failure state from `failedByKind`, and
 * a click that opens the Tasks Queue filtered to the chip's kind through the
 * workspace (never a route change).
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { QueueStatusBadges, chipSummary } from '@/components/layout/queue-status-badges'
import { apiFetch } from '@/lib/query/fetcher'
import { useWorkspaceNavigate } from '@/components/workspace/useWorkspaceNavigate'

jest.mock('@/hooks/useRealtime', () => ({ useRealtimeConnected: () => true }))
jest.mock('@/lib/query/fetcher', () => ({
  ...jest.requireActual('@/lib/query/fetcher'),
  apiFetch: jest.fn(),
}))
jest.mock('@/components/workspace/useWorkspaceNavigate', () => ({ useWorkspaceNavigate: jest.fn() }))

const zero = { memory: 0, embedding: 0, summary: 0, danger: 0, image: 0 }
let mockNavigate: jest.Mock

beforeEach(() => {
  mockNavigate = jest.fn()
  jest.mocked(useWorkspaceNavigate).mockReturnValue(mockNavigate)
  jest.mocked(apiFetch).mockResolvedValue({
    activeByKind: { ...zero, memory: 2 },
    startedByKind: zero,
    failedByKind: { ...zero, memory: 1, image: 3 },
  })
})

async function renderChips() {
  renderWithQuery(<QueueStatusBadges />)
  const group = screen.getByRole('group', { name: 'Background activity' })
  await waitFor(() => within(group).getByRole('button', { name: 'Mem 2, Memory: 2 running, 1 failed' }), { timeout: 4000 })
  return group
}

describe('QueueStatusBadges', () => {
  it('draws five buttons named by kind and count, with the short label as the visible text', async () => {
    const group = await renderChips()
    const buttons = within(group).getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Mem 2, Memory: 2 running, 1 failed',
      'Emb 0, Indexing: nothing running',
      'Sum 0, Summaries: nothing running',
      'Dgr 0, Content checks: nothing running',
      'Img 0, Images: nothing running, 3 failed',
    ])
    expect(buttons[0]).toHaveTextContent('Mem 2')
    expect(buttons[1]).toHaveTextContent('Emb 0')
    expect(buttons.every((b) => b.getAttribute('type') === 'button')).toBe(true)
  })

  it('marks a chip with failures and only those chips', async () => {
    const group = await renderChips()
    const memory = within(group).getByRole('button', { name: /Memory/ })
    const indexing = within(group).getByRole('button', { name: /Indexing/ })
    const images = within(group).getByRole('button', { name: /Images/ })

    expect(memory).toHaveClass('qt-queue-badge-failed')
    expect(images).toHaveClass('qt-queue-badge-failed', 'qt-queue-badge-idle')
    expect(indexing).not.toHaveClass('qt-queue-badge-failed')
    expect(memory.querySelector('.qt-queue-badge-failed-icon')).not.toBeNull()
    expect(indexing.querySelector('.qt-queue-badge-failed-icon')).toBeNull()
    // A failure state, not the red "this click deletes" button.
    expect(memory.className).not.toMatch(/qt-button-destructive/)
  })

  it('opens the Tasks Queue filtered to the chip\'s kind', async () => {
    const group = await renderChips()
    fireEvent.click(within(group).getByRole('button', { name: /Images/ }))
    expect(mockNavigate).toHaveBeenCalledWith('/settings?section=tasks-queue&kind=image')
    fireEvent.click(within(group).getByRole('button', { name: /Content checks/ }))
    expect(mockNavigate).toHaveBeenLastCalledWith('/settings?section=tasks-queue&kind=danger')
  })

  it('shows the plain name and counts in a tooltip on keyboard focus', async () => {
    const group = await renderChips()
    // jsdom has no keyboard modality: say this focus came from the keyboard.
    const realMatches = Element.prototype.matches
    const matches = jest.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':focus-visible' ? true : realMatches.call(this, selector)
    } as typeof Element.prototype.matches)
    try {
      act(() => within(group).getByRole('button', { name: /Images/ }).focus())
      const tip = await screen.findByRole('tooltip', { hidden: true }, { timeout: 4000 })
      expect(tip).toHaveTextContent('Images: nothing running, 3 failed')
    } finally {
      matches.mockRestore()
    }
  })

  it('treats a response without failedByKind as no failures', async () => {
    jest.mocked(apiFetch).mockResolvedValue({ activeByKind: { ...zero, memory: 2 }, startedByKind: zero })
    renderWithQuery(<QueueStatusBadges />)
    const group = screen.getByRole('group', { name: 'Background activity' })
    const memory = await waitFor(() => within(group).getByRole('button', { name: 'Mem 2, Memory: 2 running' }), { timeout: 4000 })
    expect(memory).not.toHaveClass('qt-queue-badge-failed')
  })
})

describe('chipSummary', () => {
  it('says nothing is running rather than nothing at all', () => {
    expect(chipSummary('Memory', 0, 0)).toBe('Memory: nothing running')
    expect(chipSummary('Memory', 2, 0)).toBe('Memory: 2 running')
    expect(chipSummary('Memory', 2, 1)).toBe('Memory: 2 running, 1 failed')
    expect(chipSummary('Memory', 0, 4)).toBe('Memory: nothing running, 4 failed')
  })
})
