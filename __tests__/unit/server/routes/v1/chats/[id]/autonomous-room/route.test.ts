/**
 * An autonomous room's run controls, through the real middleware: each action
 * reaches its own service call, a refusal is answered as one, and settings are
 * changed only in a room that is autonomous and only when they are well formed.
 */

import { GET, POST } from '@/server/routes/v1/chats/[id]/autonomous-room/route'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import * as rooms from '@/lib/services/chat-message/autonomous-room.service'

jest.mock('@/lib/services/chat-message/autonomous-room.service', () => ({
  startAutonomousRoomManually: jest.fn(),
  pauseAutonomousRoom: jest.fn(),
  resumeAutonomousRoom: jest.fn(),
  stopAutonomousRoom: jest.fn(),
  updateAutonomousRoomSettings: jest.fn(),
}))

const service = jest.mocked(rooms)
const findById = jest.fn()
const params = { params: Promise.resolve({ id: 'room-1' }) }
const url = 'http://localhost/api/v1/chats/room-1/autonomous-room'
const act = (action: string, body?: unknown) =>
  POST(new Request(`${url}?action=${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), params)

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1' } } as never)
  const repos = { users: { findById: async () => ({ id: 'u1' }) }, chats: { findById } } as never
  jest.mocked(getRepositories).mockReturnValue(repos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(repos)
  findById.mockResolvedValue({ id: 'room-1', chatType: 'autonomous', runState: 'paused', runTurnsConsumed: 4 })
})

it.each([
  ['start', service.startAutonomousRoomManually],
  ['resume', service.resumeAutonomousRoom],
] as const)('%s: answers the run, a refusal as 400 and a missing chat as 404', async (action, call) => {
  call.mockResolvedValueOnce({ ok: true, runId: 'run-1', jobId: 'job-1' } as never)
  expect(await (await act(action)).json()).toEqual({ runId: 'run-1', jobId: 'job-1' })
  expect(call).toHaveBeenCalledWith('room-1', 'u1')

  call.mockResolvedValueOnce({ ok: false, reason: 'already_running', message: 'The room is already running.' } as never)
  const refused = await act(action)
  expect(refused.status).toBe(400)
  expect((await refused.json()).error).toBe('The room is already running.')

  call.mockResolvedValueOnce({ ok: false, reason: 'chat_not_found', message: 'gone' } as never)
  expect((await act(action)).status).toBe(404)
})

it.each([
  ['pause', service.pauseAutonomousRoom, service.stopAutonomousRoom, { paused: true }],
  ['stop', service.stopAutonomousRoom, service.pauseAutonomousRoom, { stopped: true }],
] as const)('%s: does that and not the other', async (action, call, other, answer) => {
  call.mockResolvedValueOnce({ ok: true } as never)
  expect(await (await act(action)).json()).toEqual(answer)
  expect(call).toHaveBeenCalledWith('room-1')
  expect(other).not.toHaveBeenCalled()
  call.mockResolvedValueOnce({ ok: false, message: 'Nothing is running.' } as never)
  expect((await act(action)).status).toBe(400)
})

it('changes the settings of an autonomous room, and of no other chat', async () => {
  service.updateAutonomousRoomSettings.mockResolvedValue({ ok: true, clampedDestructive: true } as never)
  expect(await (await act('update-settings', { budgetMaxTurns: 12, scheduleCron: null })).json()).toEqual({ updated: true, clampedDestructive: true })
  expect(service.updateAutonomousRoomSettings).toHaveBeenCalledWith('room-1', { budgetMaxTurns: 12, scheduleCron: null })

  expect((await act('update-settings', { budgetMaxTurns: 0 })).status).toBe(400)
  findById.mockResolvedValue({ id: 'room-1', chatType: 'salon' })
  expect((await act('update-settings', { budgetMaxTurns: 12 })).status).toBe(400)
  findById.mockResolvedValue(null)
  expect((await act('update-settings', { budgetMaxTurns: 12 })).status).toBe(404)
  expect(service.updateAutonomousRoomSettings).toHaveBeenCalledTimes(1)
})

it('reports the run as it stands, with what is unset as null', async () => {
  const status = await (await GET(new Request(url), params)).json()
  expect(status).toMatchObject({ chatId: 'room-1', runState: 'paused', runTurnsConsumed: 4, runSpendUSD: 0, budgetMaxTurns: null })
})
