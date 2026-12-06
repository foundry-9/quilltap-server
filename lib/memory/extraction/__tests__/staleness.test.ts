/**
 * The save-time staleness review (`../staleness.ts`): which new rows are
 * reviewed, how a call is built, which answers are accepted, and how the
 * review hands its moves to the parent-side writer.
 *
 * The running example is invented: Mara wrote "Tobias does not know about the
 * job offer" a day after the note that she told him at dinner.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

jest.mock('../../cheap-llm-tasks/core-execution', () => ({
  executeCheapLLMTask: jest.fn(),
}))

jest.mock('../../admission/staleness-writes', () => ({
  supersedeStaleMemories: jest.fn(),
  supersedeStaleMemoriesOnHost: jest.fn(),
  staleMoveSkipReason: jest.fn(),
}))

import {
  buildStalenessCalls,
  collectStalenessItems,
  parseStalenessAnswer,
  reviewStaleness,
  STALENESS_MAX_NEW_PER_CALL,
  STALENESS_SYSTEM_PROMPT,
  type StalenessItem,
} from '../staleness'
import { executeCheapLLMTask } from '../../cheap-llm-tasks/core-execution'
import { supersedeStaleMemories } from '../../admission/staleness-writes'
import { getRepositories } from '@/lib/repositories/factory'
import { emptyPassResult, type AdmittedCandidate } from '../run'
import type { ExtractionContext } from '../context'
import type { Memory } from '@/lib/schemas/types'
import type { AdmissionOutcome } from '../../admission'

const HOLDER = 'holder-mara'
const UTC = 'UTC'

function row(id: string, summary: string, overrides: Partial<Memory> = {}): Memory {
  return {
    id,
    characterId: HOLDER,
    summary,
    content: summary,
    importance: 0.85,
    source: 'AUTO',
    tier: 'hot',
    keywords: [],
    relatedMemoryIds: [],
    createdAt: '2026-11-20T12:00:00.000Z',
    updatedAt: '2026-11-20T12:00:00.000Z',
    ...overrides,
  } as unknown as Memory
}

function admitted(memory: Memory, assessments: Array<{ id: string; cosine: number }>, kind: 'insert' | 'reinforce' = 'insert'): AdmittedCandidate {
  const outcome = {
    action: kind === 'insert' ? { kind: 'insert' } : { kind: 'reinforce', into: 'x' },
    memory,
    novelDetails: [],
    linkedIds: [],
    trace: {
      thresholds: {} as never,
      assessments: assessments.map((a) => ({ ...a, verdict: 'band' as const })),
      embeddingAttempts: 1,
      orphansIgnored: 0,
      searchedK: 5,
      notes: [],
    },
  } as unknown as AdmissionOutcome
  return { candidate: {} as never, occurredAt: null, narrativeTime: null, holderName: 'Mara', aboutName: 'Tobias', outcome }
}

const told = row('told', 'told tobias about the job offer at dinner', { createdAt: '2026-11-20T19:30:00.000Z' })
const stale = row('stale', 'tobias does not know about the job offer', { createdAt: '2026-11-21T22:48:00.000Z' })

describe('collectStalenessItems', () => {
  it('reviews an inserted row with close neighbours, closest first', () => {
    const items = collectStalenessItems([admitted(stale, [{ id: 'far', cosine: 0.4 }, { id: 'told', cosine: 0.66 }, { id: 'near', cosine: 0.8 }])])
    expect(items).toEqual([{ memory: stale, holderName: 'Mara', neighbourIds: ['near', 'told'] }])
  })

  it('skips a reinforcement, a minor row and a row with no close neighbour', () => {
    expect(collectStalenessItems([admitted(stale, [{ id: 'told', cosine: 0.9 }], 'reinforce')])).toEqual([])
    expect(collectStalenessItems([admitted(row('minor', 'a passing mood', { importance: 0.3 }), [{ id: 'told', cosine: 0.9 }])])).toEqual([])
    expect(collectStalenessItems([admitted(stale, [{ id: 'told', cosine: 0.55 }])])).toEqual([])
  })
})

describe('buildStalenessCalls', () => {
  it('lists new notes with their related handles, and each related note once', () => {
    const other = row('other', 'mara starts the new job in january', { createdAt: '2026-11-21T23:00:00.000Z' })
    const items: StalenessItem[] = [
      { memory: stale, holderName: 'Mara', neighbourIds: ['told'] },
      { memory: other, holderName: 'Mara', neighbourIds: ['told', 'gone'] },
    ]
    const [call] = buildStalenessCalls(items, new Map([['told', told]]), UTC)
    expect(call.pairs).toEqual(new Map([['n1', ['m1']], ['n2', ['m1']]]))
    expect(call.userMessage).toContain('n1 | 2026-11-21 22:48 | tobias does not know about the job offer\n   related: m1')
    expect(call.userMessage.match(/^m1 \|/gm)).toHaveLength(1)
    expect(call.userMessage).toContain('m1 | 2026-11-20 19:30 | told tobias about the job offer at dinner')
  })

  it('leaves out cold neighbours, and a new note left with none', () => {
    const cold = row('cold', 'an archived note', { tier: 'cold' })
    expect(buildStalenessCalls([{ memory: stale, holderName: 'Mara', neighbourIds: ['cold'] }], new Map([['cold', cold]]), UTC)).toEqual([])
  })

  it(`splits a holder's rows into calls of ${STALENESS_MAX_NEW_PER_CALL}`, () => {
    const items = Array.from({ length: STALENESS_MAX_NEW_PER_CALL + 1 }, (_, i) => ({
      memory: row(`new-${i}`, `note ${i}`),
      holderName: 'Mara',
      neighbourIds: ['told'],
    }))
    const calls = buildStalenessCalls(items, new Map([['told', told]]), UTC)
    expect(calls.map((c) => c.pairs.size)).toEqual([STALENESS_MAX_NEW_PER_CALL, 1])
  })
})

describe('parseStalenessAnswer', () => {
  const call = {
    notes: new Map([['n1', stale], ['m1', told], ['m2', row('unrelated', 'unrelated note')]]),
    pairs: new Map([['n1', ['m1']]]),
  }

  it('accepts an offered pairing either way round', () => {
    expect(parseStalenessAnswer('{"outOfDate":[{"note":"n1","overtakenBy":"m1","why":"he was told"}]}', call)).toEqual([
      { staleId: 'stale', supersededById: 'told', why: 'he was told' },
    ])
    expect(parseStalenessAnswer('{"outOfDate":[{"note":"m1","overtakenBy":"n1"}]}', call)).toEqual([
      { staleId: 'told', supersededById: 'stale' },
    ])
  })

  it('drops a pairing it was not offered, a self-pairing and an unreadable answer', () => {
    expect(parseStalenessAnswer('{"outOfDate":[{"note":"m2","overtakenBy":"n1"}]}', call)).toEqual([])
    expect(parseStalenessAnswer('{"outOfDate":[{"note":"n1","overtakenBy":"n1"}]}', call)).toEqual([])
    expect(parseStalenessAnswer('not json', call)).toEqual([])
    expect(parseStalenessAnswer('{"outOfDate":[]}', call)).toEqual([])
  })

  it('carries the rules a model needs', () => {
    expect(STALENESS_SYSTEM_PROMPT).toMatch(/People do not un-learn news/)
    expect(STALENESS_SYSTEM_PROMPT).toMatch(/Events stay true/)
    expect(STALENESS_SYSTEM_PROMPT).toMatch(/When unsure, leave it/)
  })
})

describe('reviewStaleness', () => {
  const run = jest.fn((fn: () => Promise<unknown>) => fn())
  function ctx(overrides: Partial<ExtractionContext> = {}): ExtractionContext {
    return {
      dryRun: false,
      backfill: false,
      userId: 'u',
      chat: { id: 'chat-1' },
      clock: { timeZone: UTC, nowMs: 0, timelineMode: 'realtime' },
      route: { cheapLLM: { provider: 'OPENAI' }, uncensoredFallback: null },
      modelCalls: { run, limit: 1 },
      ...overrides,
    } as unknown as ExtractionContext
  }

  beforeEach(() => {
    jest.mocked(getRepositories).mockReturnValue({ memories: { findByIds: jest.fn(async () => [told]) } } as never)
    jest.mocked(executeCheapLLMTask).mockReset()
    jest.mocked(supersedeStaleMemories).mockReset()
    jest.mocked(supersedeStaleMemories).mockResolvedValue({ superseded: ['stale'], skipped: [] })
  })

  it('asks once per holder and hands the accepted moves to the writer', async () => {
    jest.mocked(executeCheapLLMTask).mockImplementation(async (_s, _m, _u, parse) => ({
      success: true,
      result: (parse as (raw: string) => unknown)('{"outOfDate":[{"note":"n1","overtakenBy":"m1","why":"told at dinner"}]}'),
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    }) as never)
    const result = emptyPassResult('self-turn')
    result.admitted.push(admitted(stale, [{ id: 'told', cosine: 0.7 }]))

    await reviewStaleness(ctx(), result)

    expect(executeCheapLLMTask).toHaveBeenCalledTimes(1)
    expect(jest.mocked(executeCheapLLMTask).mock.calls[0][4]).toBe('memory-staleness-review')
    expect(supersedeStaleMemories).toHaveBeenCalledWith({
      characterId: HOLDER,
      moves: [{ staleId: 'stale', supersededById: 'told', why: 'told at dinner' }],
    })
    expect(result.usage.totalTokens).toBe(15)
    expect(result.debugLogs.join('\n')).toContain('retired "tobias does not know about the job offer"')
  })

  it('makes no call in a dry run, a backfill, or when nothing qualifies', async () => {
    const result = emptyPassResult('self-turn')
    result.admitted.push(admitted(stale, [{ id: 'told', cosine: 0.7 }]))
    await reviewStaleness(ctx({ dryRun: true }), result)
    await reviewStaleness(ctx({ backfill: true }), result)
    await reviewStaleness(ctx(), emptyPassResult('self-turn'))
    expect(executeCheapLLMTask).not.toHaveBeenCalled()
  })

  it('writes nothing when the model finds nothing, and never throws', async () => {
    jest.mocked(executeCheapLLMTask).mockResolvedValueOnce({ success: true, result: [] } as never)
    const result = emptyPassResult('self-turn')
    result.admitted.push(admitted(stale, [{ id: 'told', cosine: 0.7 }]))
    await reviewStaleness(ctx(), result)
    expect(supersedeStaleMemories).not.toHaveBeenCalled()

    jest.mocked(executeCheapLLMTask).mockRejectedValueOnce(new Error('boom'))
    await expect(reviewStaleness(ctx(), result)).resolves.toBeUndefined()
    expect(result.debugLogs.join('\n')).toContain('Staleness review failed: boom')
  })
})
