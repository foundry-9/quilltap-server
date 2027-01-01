/**
 * An autonomous room became an ordinary chat as the operator took a character in
 * it (#671): what is left to settle once the seat is saved. The write itself is in
 * seats-and-stored-prompts.integration.test.ts.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = () => logger
  return { logger }
})
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueAutonomousRoomTurn: jest.fn(),
  getPendingJobsForChat: jest.fn(),
  cancelJob: jest.fn(async () => true),
}))
jest.mock('@/lib/background-jobs/handlers/autonomous-run-start', () => ({ beginAutonomousRun: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({ getInstanceSettings: jest.fn() }))

import { settleConvertedRoom } from '@/lib/services/chat-message/autonomous-room.service'
import { cancelJob, getPendingJobsForChat } from '@/lib/background-jobs/queue-service'
import { publishRealtime } from '@/lib/realtime/bus'

beforeEach(() => jest.clearAllMocks())

it('cancels the queued turns of a converted room, and nothing else', async () => {
  jest.mocked(getPendingJobsForChat).mockResolvedValue([
    { id: 'turn-1', type: 'AUTONOMOUS_ROOM_TURN', status: 'PENDING' },
    { id: 'turn-2', type: 'AUTONOMOUS_ROOM_TURN', status: 'PROCESSING' },
    { id: 'mem-1', type: 'MEMORY_EXTRACTION', status: 'PENDING' },
  ] as never)
  await settleConvertedRoom('chat-1')
  expect(jest.mocked(cancelJob).mock.calls).toEqual([['turn-1']])
  expect(publishRealtime).toHaveBeenCalledWith('autonomousRooms')
})

it('does not fail when the turns cannot be listed', async () => {
  jest.mocked(getPendingJobsForChat).mockRejectedValue(new Error('locked'))
  await expect(settleConvertedRoom('chat-1')).resolves.toBeUndefined()
  expect(publishRealtime).toHaveBeenCalledWith('autonomousRooms')
})
