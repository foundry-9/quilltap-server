/**
 * Regression for #356: an out-of-budget (`budgetExhausted`) room's button was
 * labeled "Resume" while it sends `start`, which begins a new run. The label
 * now says "Start"; only a paused room says "Resume".
 */
import React from 'react'
import { screen, fireEvent } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { AutonomousRoomsCard } from '@/components/tools/autonomous-rooms-card'

const mockRun = jest.fn()

jest.mock('@/hooks/useRealtime', () => ({ useRealtimeRefetchInterval: () => false }))
jest.mock('@/hooks/useAutonomousRoomAction', () => ({
  ...jest.requireActual('@/hooks/useAutonomousRoomAction'),
  useAutonomousRoomAction: () => ({ run: mockRun, busyChatId: null }),
}))
jest.mock('@/components/new-chat/EditEnclaveModal', () => ({ EditEnclaveModal: () => null }))

const room = (id: string, title: string, runState: string) => ({
  id, title, participants: [], runState, runStateMessage: null, currentRunId: null,
  runStartedAt: null, runEndedAt: null, runPausedAccumMs: 0, runTurnsConsumed: 0, runTokensConsumed: 0,
  scheduleCron: '0 9 * * *', scheduleNextRunAt: null, scheduleLastRunAt: null, scheduleFreshnessWindowMs: null,
  budgetMaxTurns: null, budgetMaxTokens: null, budgetMaxWallClockMs: null, budgetEstimatedSpendCapUSD: null,
  runDestructiveToolsAllowed: 0, runVisibility: null, createdAt: 'c', updatedAt: 'u',
})

jest.mock('@/lib/query/fetcher', () => ({
  ...jest.requireActual('@/lib/query/fetcher'),
  apiFetch: jest.fn(),
}))
import { apiFetch } from '@/lib/query/fetcher'

beforeEach(() => {
  mockRun.mockClear()
  ;(apiFetch as jest.Mock).mockResolvedValue({
    rooms: [room('spent', 'Spent Room', 'budgetExhausted'), room('napping', 'Napping Room', 'paused')],
  })
})

function buttonFor(title: string, name: string) {
  const card = screen.getByText(title).closest('div.border') as HTMLElement
  return Array.from(card.querySelectorAll('button')).find((b) => b.textContent === name)
}

describe('AutonomousRoomsCard start/resume label (#356)', () => {
  it('labels an out-of-budget room "Start" and sends start', async () => {
    renderWithQuery(<AutonomousRoomsCard />)
    await screen.findByText('Spent Room')
    expect(buttonFor('Spent Room', 'Resume')).toBeUndefined()
    const start = buttonFor('Spent Room', 'Start')!
    expect(start).toBeDefined()
    fireEvent.click(start)
    expect(mockRun).toHaveBeenCalledWith('spent', 'start')
  })

  it('still labels a paused room "Resume" and sends resume', async () => {
    renderWithQuery(<AutonomousRoomsCard />)
    await screen.findByText('Napping Room')
    fireEvent.click(buttonFor('Napping Room', 'Resume')!)
    expect(mockRun).toHaveBeenCalledWith('napping', 'resume')
  })
})
