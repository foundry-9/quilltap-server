/**
 * A ranged `episode-fold` job (#677): a removed scene close's stretch given
 * its automatic episodes again. The handler runs `runRemovedStretchEpisodes`
 * (never the cursor-driven catch-up); part of the range left unread goes to a
 * successor starting where this job stopped, so what was read is never
 * written twice; a job that read nothing and lost a slice fails for a retry.
 */
jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { logger: { ...l, child: jest.fn(() => l) } }
})
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/memory/extraction', () => ({
  buildExtractionContext: jest.fn(),
  ExtractionContextError: jest.requireActual('@/lib/memory/extraction/context').ExtractionContextError,
  runFoldCatchup: jest.fn(),
  runTurnExtraction: jest.fn(),
  lostWork: jest.requireActual('@/lib/memory/extraction/run').lostWork,
  withoutLoss: jest.requireActual('@/lib/memory/extraction/run').withoutLoss,
}))
jest.mock('@/lib/scene-close/pass', () => ({
  runSceneClosePass: jest.fn(),
  runRemovedStretchEpisodes: jest.fn(),
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueMemoryExtraction: jest.fn(async () => 'job-next'),
  memoryExtractionPassOf: jest.requireActual('@/lib/background-jobs/queue-service').memoryExtractionPassOf,
}))
jest.mock('@/lib/services/system-events.service', () => ({ createMemoryExtractionEvent: jest.fn() }))
jest.mock('@/lib/services/cost-estimation.service', () => ({ estimateMessageCost: jest.fn() }))

import { handleMemoryExtraction } from '@/lib/background-jobs/handlers/memory-extraction'
import { getRepositories } from '@/lib/repositories/factory'
import { buildExtractionContext, runFoldCatchup } from '@/lib/memory/extraction'
import { runRemovedStretchEpisodes } from '@/lib/scene-close/pass'
import { enqueueMemoryExtraction } from '@/lib/background-jobs/queue-service'
import { CheapLLMTaskLostError } from '@/lib/memory/cheap-llm-tasks'

const ctx = { chat: { id: 'chat-1' }, route: { connectionProfile: { provider: 'OPENAI', modelName: 'm' } } }
const episodeRange = { sceneCloseId: 'close-1', afterMessageId: 'm2', throughMessageId: 'm300', skipCharacterIds: ['char-b'] }

const job = () => ({
  id: 'job-1',
  type: 'MEMORY_EXTRACTION',
  payload: {
    chatId: 'chat-1', turnOpenerMessageId: null, extractionAnchorMessageId: null,
    connectionProfileId: 'prof-1', pass: 'episode-fold', episodeRange, backfill: true,
  },
}) as never

const result = (over: Record<string, unknown> = {}) => ({
  pass: 'episode-fold', calls: 4, timedOut: 0, failed: 0, admitted: [], createdIds: [], reinforcedIds: [],
  usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, debugLogs: [],
  slices: 4, slicesDeferred: 0, cursorAdvancedTo: 'm300',
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue({ connections: { findById: jest.fn(async () => ({ id: 'prof-1' })) } } as never)
  jest.mocked(buildExtractionContext).mockResolvedValue(ctx as never)
})

it('runs the ranged pass, not the cursor-driven catch-up, and queues nothing when the range is done', async () => {
  jest.mocked(runRemovedStretchEpisodes).mockResolvedValue(result() as never)
  await handleMemoryExtraction(job())
  expect(runRemovedStretchEpisodes).toHaveBeenCalledWith(ctx, episodeRange)
  expect(runFoldCatchup).not.toHaveBeenCalled()
  expect(enqueueMemoryExtraction).not.toHaveBeenCalled()
})

it('continues from where it stopped when slices were deferred', async () => {
  jest.mocked(runRemovedStretchEpisodes).mockResolvedValue(result({ slicesDeferred: 2, cursorAdvancedTo: 'm240' }) as never)
  await handleMemoryExtraction(job())
  expect(enqueueMemoryExtraction).toHaveBeenCalledWith({
    chatId: 'chat-1', turnOpenerMessageId: null, extractionAnchorMessageId: null, connectionProfileId: 'prof-1',
    pass: 'episode-fold', episodeRange: { ...episodeRange, afterMessageId: 'm240' }, backfill: true,
  }, { keepWaitingPayload: true })
})

it('hands a timed-out slice to a successor, without failing, once earlier slices were read', async () => {
  jest.mocked(runRemovedStretchEpisodes).mockResolvedValue(result({ timedOut: 1, cursorAdvancedTo: 'm120' }) as never)
  await expect(handleMemoryExtraction(job())).resolves.toBeUndefined()
  expect(jest.mocked(enqueueMemoryExtraction).mock.calls[0][0]).toMatchObject({ episodeRange: { afterMessageId: 'm120' } })
})

it('fails for a retry when it read nothing and a slice timed out', async () => {
  jest.mocked(runRemovedStretchEpisodes).mockResolvedValue(result({ timedOut: 1, slices: 0, cursorAdvancedTo: null }) as never)
  await expect(handleMemoryExtraction(job())).rejects.toBeInstanceOf(CheapLLMTaskLostError)
  expect(enqueueMemoryExtraction).not.toHaveBeenCalled()
})

it('hands a slice that met an embedding outage to a successor, or fails when it was the first', async () => {
  const lost = { embeddingsLost: 1, embeddingError: 'Request timed out.', withheld: true }
  jest.mocked(runRemovedStretchEpisodes).mockResolvedValue(result({ ...lost, cursorAdvancedTo: 'm120' }) as never)
  await expect(handleMemoryExtraction(job())).resolves.toBeUndefined()
  expect(jest.mocked(enqueueMemoryExtraction).mock.calls[0][0]).toMatchObject({ episodeRange: { afterMessageId: 'm120' } })

  jest.mocked(enqueueMemoryExtraction).mockClear()
  jest.mocked(runRemovedStretchEpisodes).mockResolvedValue(result({ ...lost, slices: 0, cursorAdvancedTo: null }) as never)
  await expect(handleMemoryExtraction(job())).rejects.toThrow('Request timed out.')
  expect(enqueueMemoryExtraction).not.toHaveBeenCalled()
})
