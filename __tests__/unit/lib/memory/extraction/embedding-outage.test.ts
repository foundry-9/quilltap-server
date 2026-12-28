/**
 * An embedding outage never loses a memory (S4.P3, ledger L059). A memory is
 * admitted only with its vector, so a window whose candidates cannot be
 * embedded for a passing reason is left unread and its job fails for a retry,
 * as when a model call is lost (`lost-call-reread.test.ts`).
 *
 * Admission is the real one, as the job child runs it: it embeds here and hands
 * the prepared row to the parent over host-RPC. Only the embedder, the parent's
 * end of that call and the cheap model are stood in for.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(() => ({})) }))
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(),
}))
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks/core-execution'),
  executeCheapLLMTask: jest.fn(),
}))
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }))
jest.mock('@/lib/memory/time/calendar-refresh', () => ({ refreshMemoryTimeZone: jest.fn(async () => 'UTC') }))
jest.mock('@/lib/memory/extraction', () => ({
  ...jest.requireActual('@/lib/memory/extraction'),
  buildExtractionContext: jest.fn(),
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  ...jest.requireActual('@/lib/background-jobs/queue-service'),
  enqueueMemoryExtraction: jest.fn(async () => 'job-next'),
  turnExtractionWaitUntil: jest.fn(async () => null),
  recordTurnReadThrough: jest.fn(async () => undefined),
}))
jest.mock('@/lib/services/system-events.service', () => ({ createMemoryExtractionEvent: jest.fn() }))
jest.mock('@/lib/services/cost-estimation.service', () => ({ estimateMessageCost: jest.fn(async () => ({ cost: 0 })) }))
jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { logger: { ...l, child: jest.fn(() => l) } }
})

import { getRepositories } from '@/lib/repositories/factory'
import { EmbeddingError, generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { callHost } from '@/lib/background-jobs/child/host-rpc-client'
import { buildExtractionContext, runFoldPass } from '@/lib/memory/extraction'
import { memoryCursorStore } from '@/lib/memory/extraction/cursors'
import { handleMemoryExtraction } from '@/lib/background-jobs/handlers/memory-extraction'
import { handleCarinaMemoryExtraction } from '@/lib/background-jobs/handlers/carina-memory-extraction'
import { enqueueMemoryExtraction, recordTurnReadThrough } from '@/lib/background-jobs/queue-service'
import type { ExtractionCursorMap } from '@/lib/schemas/memory-extraction-cursor.types'
import type { MessageEvent } from '@/lib/schemas/types'
import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures'
import { admissionOutcome } from '../../../../helpers/admission-mock'
import { defineFence } from '../../../../helpers/fence'
import { makeExtractionContext, seatMessage, type TestContextOptions, type TestSeat } from '../../../../helpers/extraction-context'

const mockExecute = jest.mocked(executeCheapLLMTask)
const mockEmbed = jest.mocked(generateEmbeddingForUser)
const mockHost = jest.mocked(callHost)

const ODALYS: TestSeat = { characterId: 'c-odalys', name: 'Odalys', participantId: 's-odalys' }
const BERTRAM: TestSeat = { characterId: 'c-bertram', name: 'Bertram', participantId: 's-bertram' }

const t = (minute: number) => new Date(Date.parse('2026-12-01T10:00:00.000Z') + minute * 60_000).toISOString()
const said = (id: string, minute: number, seat: TestSeat) => seatMessage(id, seat, `say-${id}`, t(minute))
const TURN = [said('m1', 1, ODALYS), said('m2', 2, BERTRAM)]

/** What the OpenAI SDK throws when the provider does not answer. */
const timeout = () => new Error('Request timed out.')

/** Texts asked to be embedded, retries included. */
let embedded: string[]
/** An embedder that fails with what `failure` answers for a text, and embeds the rest. */
function embedder(failure: (text: string) => Error | null = () => null): void {
  mockEmbed.mockImplementation(async (text) => {
    embedded.push(text)
    const error = failure(text)
    if (error) throw error
    return { embedding: new Float32Array([1, 0]), model: 'm', dimensions: 2, provider: 'OPENAI' }
  })
}

/** Who each admission reached the parent for, in order. */
const admittedFor = () => mockHost.mock.calls
  .filter(([method]) => method === 'admitMemory')
  .map(([, request]) => (request as { row: { characterId: string } }).row.characterId)

const task = (name: string) => mockExecute.mock.calls.filter(c => c[4] === name).length

/** One attempt of a job. The cursors are the chat's; an advance that a failed job would drop counts as made, so none may be asked for. */
function jobRunner(committed: ExtractionCursorMap, messages: MessageEvent[] = TURN, options: TestContextOptions = {}) {
  return async (payload: Record<string, unknown> = {}, attempts = 1): Promise<void> => {
    const ctx = makeExtractionContext({
      seats: [ODALYS, BERTRAM], messages, mode: { otherPass: 'hybrid', foldCandidatesPerSubject: 3 },
      chat: { summaryAnchorMessageIds: messages.map(m => m.id) },
      ...options,
    })
    const cursors = memoryCursorStore('chat-1', committed)
    jest.mocked(buildExtractionContext).mockResolvedValue({ ...ctx, cursors })
    try {
      await handleMemoryExtraction({
        id: 'job-1', type: 'MEMORY_EXTRACTION', attempts, maxAttempts: 3,
        payload: { chatId: 'chat-1', turnOpenerMessageId: null, extractionAnchorMessageId: null, connectionProfileId: 'profile-1', ...payload },
      } as never)
    } finally {
      Object.assign(committed, cursors.snapshot())
    }
  }
}

let answers: number

beforeEach(() => {
  jest.clearAllMocks()
  process.env.QUILLTAP_JOB_CHILD = '1'
  embedded = []
  answers = 0
  jest.mocked(getRepositories).mockReturnValue({
    connections: { findById: jest.fn(async () => ({ id: 'profile-1' })) },
    chats: { updateMessage: jest.fn(async () => undefined), findById: jest.fn(async () => null) },
    characters: {
      findById: jest.fn(async (id: string) => ({ id, name: id === 'c-odalys' ? 'Odalys' : 'Bertram', aliases: [] })),
    },
  } as never)
  // A model that never words an answer the same way twice, naming everyone so no subject is changed.
  mockExecute.mockImplementation(async (_sel, _messages, _user, parse, name) => {
    const words = `Odalys and Bertram will sail at dawn, telling ${++answers} (${name})`
    const raw = JSON.stringify([{ subjectIndex: 1, content: words, summary: words, narrative: words, importance: 0.8, entities: ['Odalys'] }])
    return { success: true, result: (parse as (raw: string) => unknown)(raw) } as never
  })
  let id = 0
  mockHost.mockImplementation(async (method) => (
    method === 'admitMemory' ? admissionOutcome('insert', { id: `mem-${++id}`, relatedMemoryIds: [] }) : undefined
  ) as never)
})

afterEach(() => {
  delete process.env.QUILLTAP_JOB_CHILD
})

describe('a turn while the embedder is down', () => {
  it('fails the job, admits nothing and leaves the turn unread; the retry forms each memory once', async () => {
    const committed: ExtractionCursorMap = {}
    const run = jobRunner(committed)
    embedder(timeout)
    await expect(run()).rejects.toThrow(/could not be embedded.*Request timed out/)
    expect(admittedFor()).toEqual([])
    expect(committed).toEqual({})
    expect(recordTurnReadThrough).not.toHaveBeenCalled()

    embedder()
    await run({}, 2)
    expect(admittedFor()).toEqual(['c-odalys', 'c-bertram', 'c-odalys', 'c-bertram'])
    expect(committed.turn).toBe('m2')
  })

  it('admits nothing of SELF when only an OTHER candidate meets the outage', async () => {
    const committed: ExtractionCursorMap = {}
    embedder(text => (text.includes('memory-extraction-other') ? timeout() : null))
    await expect(jobRunner(committed)()).rejects.toThrow('Request timed out')
    expect(admittedFor()).toEqual([])
    expect(committed).toEqual({})
  })

  it('stops asking a dead embedder after the first candidate, as the whole window will be read again', async () => {
    embedder(timeout)
    await expect(jobRunner({})()).rejects.toThrow('Request timed out')
    expect(new Set(embedded).size).toBe(1)
  })

  it('keeps what was embedded on the last attempt, which then completes', async () => {
    const committed: ExtractionCursorMap = {}
    embedder(text => (text.includes('telling 1 ') ? timeout() : null))
    await jobRunner(committed)({}, 3)
    expect(admittedFor()).toEqual(['c-bertram', 'c-odalys', 'c-bertram'])
    expect(committed.turn).toBe('m2')
  })

  it('fails on the last attempt too when nothing could be embedded', async () => {
    const committed: ExtractionCursorMap = {}
    embedder(timeout)
    await expect(jobRunner(committed)({}, 3)).rejects.toThrow('Request timed out')
    expect(admittedFor()).toEqual([])
    expect(committed).toEqual({})
  })

  it('takes a default profile that could not be read for a failure, not for having none', async () => {
    const committed: ExtractionCursorMap = {}
    // As the repository does it: a failed read answers null, and throws only in the strict scope.
    const findDefault = jest.fn(async () => {
      if (strictRepositoryFailuresActive()) throw new Error('database is locked')
      return null
    })
    Object.assign(getRepositories(), { embeddingProfiles: { findDefault } })
    mockEmbed.mockImplementation(jest.requireActual('@/lib/embedding/embedding-service').generateEmbeddingForUser)
    await expect(jobRunner(committed)()).rejects.toThrow('database is locked')
    expect(findDefault).toHaveBeenCalled()
    expect(committed).toEqual({})
  })
})

describe('a failure that would come again', () => {
  it('costs an oversize candidate alone', async () => {
    const committed: ExtractionCursorMap = {}
    embedder(text => (text.includes('telling 1 ') ? new Error("This model's maximum context length is 8192 tokens.") : null))
    await jobRunner(committed)()
    expect(admittedFor()).toEqual(['c-bertram', 'c-odalys', 'c-bertram'])
    expect(committed.turn).toBe('m2')
  })

  it.each([
    'No embedding profile configured',
    'No API key found for OPENAI embedding profile',
    'Built-in embedding profile not yet fitted. Please wait for the vocabulary to be built from your memories.',
  ])('completes the job, saving nothing, when embedding is not set up: %s', async (message) => {
    const committed: ExtractionCursorMap = {}
    embedder(() => new EmbeddingError(message))
    await jobRunner(committed)()
    expect(admittedFor()).toEqual([])
    expect(committed.turn).toBe('m2')
  })
})

describe.each(['other-fold', 'episode-fold'] as const)('a %s catch-up while the embedder is down', (pass) => {
  const messages = Array.from({ length: 90 }, (_, i) => said(`h${i + 1}`, i, i % 2 ? BERTRAM : ODALYS))

  it('fails, admits nothing and leaves the cursor; the retry reads the slice again', async () => {
    const committed: ExtractionCursorMap = {}
    const run = jobRunner(committed, messages)
    embedder(timeout)
    await expect(run({ pass, ignoreIdle: true })).rejects.toThrow('Request timed out')
    expect(committed).toEqual({})
    expect(admittedFor()).toEqual([])
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled()

    embedder()
    await run({ pass, ignoreIdle: true }, 2)
    // Two holders a slice, two slices, each once.
    expect(admittedFor()).toHaveLength(4)
    expect(committed[pass]).toBe('h90')
  })

  it('completes when a slice was read before the outage, and hands the rest to a successor', async () => {
    const committed: ExtractionCursorMap = {}
    let made = 0
    embedder(() => (++made > 2 ? timeout() : null))
    await jobRunner(committed, messages)({ pass, ignoreIdle: true })
    expect(admittedFor()).toHaveLength(2)
    expect(committed[pass]).toBe('h60')
    expect(jest.mocked(enqueueMemoryExtraction).mock.calls[0][0]).toMatchObject({ pass, cursor: 'h60', ignoreIdle: true })
  })
})

describe('a Carina answer while the embedder is down', () => {
  const question = { ...said('q1', 1, ODALYS), systemSender: 'carina', carinaMeta: { answererId: 'c-odalys', question: 'When?' } } as unknown as MessageEvent
  const run = async (attempts: number) => {
    jest.mocked(buildExtractionContext).mockResolvedValue(makeExtractionContext({ seats: [BERTRAM], extras: [ODALYS], messages: [question] }))
    await handleCarinaMemoryExtraction({
      id: 'job-2', type: 'CARINA_MEMORY_EXTRACTION', attempts, maxAttempts: 3,
      payload: { chatId: 'chat-1', carinaMessageId: 'q1', answererId: 'c-odalys', connectionProfileId: 'profile-1' },
    } as never)
  }

  it('fails the job and admits nothing', async () => {
    embedder(timeout)
    await expect(run(1)).rejects.toThrow('Request timed out')
    expect(admittedFor()).toEqual([])
  })

  it('keeps what was embedded on the last attempt', async () => {
    mockExecute.mockImplementation(async (_sel, _messages, _user, parse) => {
      const raw = JSON.stringify(['one', 'two'].map(n => ({ content: `I named bell ${n}.`, summary: `named bell ${n}`, importance: 0.8 })))
      return { success: true, result: (parse as (raw: string) => unknown)(raw) } as never
    })
    embedder(text => (text.includes('bell one') ? timeout() : null))
    await expect(run(1)).rejects.toThrow('Request timed out')
    expect(admittedFor()).toEqual([])
    await run(3)
    expect(admittedFor()).toEqual(['c-odalys'])
  })
})

describe('a dry run while the embedder is down', () => {
  it('reports what it could decide on, stops the fold there and withholds nothing', async () => {
    embedder(text => (text.includes('telling 1 ') ? timeout() : null))
    const ctx = makeExtractionContext({ seats: [ODALYS, BERTRAM], messages: TURN, mode: { otherPass: 'fold', foldCandidatesPerSubject: 3 }, dryRun: true })
    const result = await runFoldPass(ctx, 'other-fold', { windowMessages: TURN })
    expect(result.admitted.map(a => a.outcome.action.kind)).toEqual(['reject', 'insert'])
    expect(result).toMatchObject({ embeddingsLost: 1, withheld: false, cursorAdvancedTo: null })
  })
})

defineFence({
  name: 'admission from extraction',
  door: "the pass's own window (lib/memory/extraction/run.ts), which prepares every candidate before it admits one",
  roots: ['lib/memory/extraction'],
  sees: ['lib/memory/extraction/run.ts'],
  find: /\b(?:prepareCandidate|admitPreparedCandidate)\(/,
  allowed: { 'lib/memory/extraction/run.ts': 'the door itself' },
  catches: ['const preparation = await prepareCandidate(candidate, options)', 'await admitPreparedCandidate(prepared, options)'],
  passes: ['const outcome = await runPass(pass, window)'],
})

defineFence({
  name: 'extraction admits a candidate it has just embedded',
  door: 'prepareCandidate for the whole window, then admitPreparedCandidate for each',
  roots: ['lib/memory/extraction'],
  sees: ['lib/memory/extraction/run.ts'],
  find: /\b(?:admitCandidate|admitRow)\(/,
  catches: ['await admitCandidate(candidate, options)', 'await admitRow(row)'],
  passes: ['await admitPreparedCandidate(prepared, options)'],
})

describe('the hourly limit', () => {
  it('still counts each memory as it lands, whatever was prepared before it', async () => {
    embedder()
    await jobRunner({}, TURN, { limits: { enabled: true, maxPerHour: 1, softStartFraction: 1, softFloor: 0.7 } })()
    expect(admittedFor()).toEqual(['c-odalys', 'c-bertram'])
    expect(task('memory-extraction-other')).toBe(2)
  })
})
