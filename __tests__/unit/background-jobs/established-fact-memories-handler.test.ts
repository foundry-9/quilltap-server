/**
 * ESTABLISHED_FACT_MEMORIES: one MANUAL admission per non-removed LLM seat
 * (absent and silent included, the operator's seat excluded). One seat's
 * failure never stops the others, and one that may pass fails the job at the
 * end, so that the retry reaches the seat that missed out (L065).
 *
 * The two halves of admission are stood in for; what the handler makes of
 * their answers is real. The same on real tables:
 * established-fact-memories.integration.test.ts.
 */

jest.mock('@/lib/memory/admission/admit', () => {
  const prepareCandidate = jest.fn()
  const admitPreparedCandidate = jest.fn()
  return {
    prepareCandidate,
    admitPreparedCandidate,
    // As the real one: the two halves, with only the outcome left of a rejection.
    admitCandidate: jest.fn(async (candidate: unknown, resolved: unknown, opts: unknown) => {
      const preparation = await prepareCandidate(candidate, resolved, opts)
      return preparation.kind === 'prepared' ? admitPreparedCandidate(preparation.prepared, opts) : preparation.outcome
    }),
  }
})

import { handleEstablishedFactMemories } from '@/lib/background-jobs/handlers/established-fact-memories'
import { InvalidRowError } from '@/lib/database/repository-errors'
import { embeddingFailureKind } from '@/lib/embedding/failure-kind'
import { admitPreparedCandidate, prepareCandidate } from '@/lib/memory/admission/admit'
import type { MemoryCandidate } from '@/lib/memory/candidate'
import type { BackgroundJob } from '@/lib/schemas/types'
import { useFakeRepositories, type FakeRepositories } from '../../helpers/fake-repositories'

const FACT = 'The river has risen above the old mill.'
const QUEUED = '2026-10-01T10:00:01.000Z'

let repos: FakeRepositories
/** What embedding a holder's memory fails with, by holder. */
let embeddingErrors: Record<string, string>
/** The holders whose memory was written, in order. */
let written: string[]

const seat = (id: string, characterId: string, controlledBy: 'llm' | 'user', status: string) =>
  ({ id, type: 'CHARACTER', characterId, controlledBy, status })

const job = (attempts = 1): BackgroundJob => ({
  id: 'job-1', type: 'ESTABLISHED_FACT_MEMORIES', status: 'PROCESSING', priority: 200, attempts, maxAttempts: 3,
  payload: { chatId: 'chat-1', messageId: 'm-fact' }, scheduledAt: QUEUED, createdAt: QUEUED, updatedAt: QUEUED,
})

beforeEach(() => {
  embeddingErrors = {}
  written = []
  repos = useFakeRepositories({
    chats: {
      findById: async () => ({
        id: 'chat-1',
        projectId: 'proj-1',
        participants: [
          seat('p-alice', 'c-alice', 'llm', 'active'),
          seat('p-bob', 'c-bob', 'llm', 'silent'),
          seat('p-carol', 'c-carol', 'llm', 'absent'),
          seat('p-gone', 'c-gone', 'llm', 'removed'),
          seat('p-user', 'c-user', 'user', 'active'),
        ],
      }) as never,
      getMessages: async () => [{
        type: 'message', id: 'm-fact', role: 'ASSISTANT', content: FACT, participantId: null,
        systemSender: 'host', systemKind: 'established-fact', createdAt: '2026-10-01T10:00:00.000Z',
      }] as never,
    },
    characters: { findByIdRaw: async (id) => ({ id }) as never },
    memories: {
      findByCharacterAndSourceMessageIds: async (holder) => written.filter((id) => id === holder).map((id) => ({
        id: `mem-${id}`, characterId: id, source: 'MANUAL', content: FACT, sourceMessageId: 'm-fact', createdAt: QUEUED,
      })) as never,
      findIdsByContent: async () => [],
      findByIdsWithoutVectors: async () => [],
    },
  })
  jest.mocked(prepareCandidate).mockReset().mockImplementation(async (candidate) => {
    const error = embeddingErrors[candidate.subject.holderId]
    if (!error) return { kind: 'prepared', prepared: { candidate } } as never
    return {
      kind: 'rejected',
      embeddingFailure: embeddingFailureKind(error),
      outcome: { memory: null, action: { kind: 'reject', reason: 'embedding-failed' }, trace: { notes: [`embedding failed after retry (${error})`] } },
    } as never
  })
  jest.mocked(admitPreparedCandidate).mockReset().mockImplementation(async (prepared) => {
    const holder = (prepared as unknown as { candidate: MemoryCandidate }).candidate.subject.holderId
    written.push(holder)
    return { memory: { id: `mem-${holder}` }, action: { kind: 'insert' }, trace: { notes: [] } } as never
  })
})

it('admits one MANUAL memory per non-removed LLM seat, absent and silent included', async () => {
  await handleEstablishedFactMemories(job())
  expect(written).toEqual(['c-alice', 'c-bob', 'c-carol'])
  expect(jest.mocked(prepareCandidate).mock.calls[0][0]).toMatchObject({
    content: FACT,
    summary: FACT,
    kind: 'semantic',
    importance: 0.8,
    targeting: { temporal: 'present', scope: 'wide', context: 'information' },
    subject: { holderId: 'c-alice', aboutId: null },
    provenance: {
      source: 'MANUAL',
      pass: 'established-fact',
      chatId: 'chat-1',
      projectId: 'proj-1',
      sourceMessageId: 'm-fact',
    },
  })
})

it('makes no memory of a fact that drew on a file closed to embedding', async () => {
  const [fact] = await repos.container.chats.getMessages('chat-1')
  repos.mocks.chats.getMessages.mockResolvedValue([{ ...fact, drewOnClosedFile: true } as never])
  await handleEstablishedFactMemories(job())
  expect(written).toEqual([])
})

describe('a seat that misses out for a passing reason (L065)', () => {
  it('stops no other; the job fails, and the retry admits it and counts nobody twice', async () => {
    embeddingErrors = { 'c-alice': 'Request timed out.' }
    await expect(handleEstablishedFactMemories(job(1))).rejects.toThrow(/1 of 3 characters.*Request timed out/)
    expect(written).toEqual(['c-bob', 'c-carol'])

    embeddingErrors = {}
    await handleEstablishedFactMemories(job(2))
    expect(written).toEqual(['c-bob', 'c-carol', 'c-alice'])
  })

  it('also when the parent could not make the admission', async () => {
    jest.mocked(admitPreparedCandidate).mockRejectedValueOnce(new Error('database is locked'))
    await expect(handleEstablishedFactMemories(job())).rejects.toThrow(/1 of 3 characters.*database is locked/)
    expect(written).toEqual(['c-bob', 'c-carol'])
  })
})

describe('a read that fails is not an answer', () => {
  it.each([
    ['the chat', 'chats', 'findById'],
    ['the transcript', 'chats', 'getMessages'],
    ['a character', 'characters', 'findByIdRaw'],
  ] as const)('%s: the job fails and is tried again', async (_what, repository, method) => {
    repos.failReads(repository, method as never)
    await expect(handleEstablishedFactMemories(job())).rejects.toThrow()
    expect(written).toEqual([])
  })
})

describe('what is not tried again', () => {
  it.each([
    ['a text that can never be embedded', 'the input length exceeds the context length'],
    ['nothing set up to embed with', 'No embedding profile configured'],
  ])('%s: the others are admitted and the job ends', async (_what, error) => {
    embeddingErrors = { 'c-alice': error }
    await handleEstablishedFactMemories(job())
    expect(written).toEqual(['c-bob', 'c-carol'])
  })

  it('a character that is gone, archived, or whose row is damaged', async () => {
    repos.mocks.characters.findByIdRaw.mockImplementation(async (id) => {
      if (id === 'c-alice') return null
      if (id === 'c-bob') return { id, archivedAt: QUEUED } as never
      throw new InvalidRowError('characters', id, ['name: Required'])
    })
    await handleEstablishedFactMemories(job())
    expect(written).toEqual([])
  })

  it('a fact whose row is gone', async () => {
    repos.mocks.chats.getMessages.mockResolvedValue([])
    await handleEstablishedFactMemories(job())
    expect(prepareCandidate).not.toHaveBeenCalled()
  })
})
