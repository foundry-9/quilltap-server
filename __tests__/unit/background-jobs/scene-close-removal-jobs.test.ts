/**
 * The jobs side of removing a scene close (#677, #678):
 *   - `isSceneCloseJobInFlight` sees only a queued or running `scene-close`
 *     job for that close, never a ranged episode job or another close's;
 *   - a ranged episode job and its continuation are separate work to the
 *     dedupe, so a continuation is never absorbed by the job queueing it.
 */
import { enqueueMemoryExtraction, isSceneCloseJobInFlight } from '@/lib/background-jobs/queue-service'
import { getRepositories } from '@/lib/repositories/factory'

jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { logger: { ...l, child: jest.fn(() => l) } }
})
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))

type QueuedJob = { id: string; type: string; status: string; payload: Record<string, unknown> }
let queued: QueuedJob[]
let findAbsorbers: jest.Mock
let create: jest.Mock

const range = (afterMessageId: string | null) => ({
  sceneCloseId: 'close-1', afterMessageId, throughMessageId: 'm6', skipCharacterIds: [],
})

beforeEach(() => {
  jest.clearAllMocks()
  queued = []
  findAbsorbers = jest.fn(async (type: string, statuses: string[], scope: { payloadValue?: string } = {}) =>
    queued.filter(j => j.type === type && statuses.includes(j.status)
      && (scope.payloadValue === undefined || j.payload.chatId === scope.payloadValue)))
  create = jest.fn(async () => ({ id: 'job-new' }))
  jest.mocked(getRepositories).mockReturnValue({ backgroundJobs: { findAbsorbers, create } } as never)
})

describe('isSceneCloseJobInFlight', () => {
  const sceneCloseJob = (status: string, extra: Record<string, unknown> = {}): QueuedJob => ({
    id: `job-${status}`, type: 'MEMORY_EXTRACTION', status,
    payload: { chatId: 'chat-1', pass: 'scene-close', sceneCloseId: 'close-1', ...extra },
  })

  it.each(['PENDING', 'PROCESSING'])('is true for a %s scene-close job of that close', async status => {
    queued = [sceneCloseJob(status)]
    await expect(isSceneCloseJobInFlight('chat-1', 'close-1')).resolves.toBe(true)
    expect(findAbsorbers).toHaveBeenCalledWith('MEMORY_EXTRACTION', ['PENDING', 'PROCESSING'], {
      payloadField: 'chatId', payloadValue: 'chat-1',
    })
  })

  it('is false for a finished job, another close\'s job, or a ranged episode job', async () => {
    queued = [
      sceneCloseJob('COMPLETED'),
      sceneCloseJob('PENDING', { sceneCloseId: 'close-0' }),
      sceneCloseJob('PROCESSING', { pass: 'episode-fold', episodeRange: range('m2') }),
    ]
    await expect(isSceneCloseJobInFlight('chat-1', 'close-1')).resolves.toBe(false)
  })
})

describe('ranged episode job dedupe', () => {
  const payload = (afterMessageId: string | null) => ({
    chatId: 'chat-1', turnOpenerMessageId: null, extractionAnchorMessageId: null,
    connectionProfileId: 'prof-1', pass: 'episode-fold' as const, episodeRange: range(afterMessageId), backfill: true,
  })

  it('does not absorb a continuation into the running job that queues it', async () => {
    queued = [{ id: 'job-running', type: 'MEMORY_EXTRACTION', status: 'PROCESSING', payload: payload('m2') }]
    await expect(enqueueMemoryExtraction(payload('m4'))).resolves.toBe('job-new')
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('absorbs the same range queued twice', async () => {
    queued = [{ id: 'job-queued', type: 'MEMORY_EXTRACTION', status: 'PENDING', payload: payload('m2') }]
    await expect(enqueueMemoryExtraction(payload('m2'))).resolves.toBe('job-queued')
    expect(create).not.toHaveBeenCalled()
  })

  it('keeps a ranged job apart from the ordinary episode catch-up', async () => {
    queued = [{
      id: 'job-catchup', type: 'MEMORY_EXTRACTION', status: 'PENDING',
      payload: { chatId: 'chat-1', turnOpenerMessageId: null, extractionAnchorMessageId: null, connectionProfileId: 'prof-1', pass: 'episode-fold' },
    }]
    await expect(enqueueMemoryExtraction(payload('m2'))).resolves.toBe('job-new')
  })
})
