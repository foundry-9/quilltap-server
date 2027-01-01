import {
  handleAutonomousRoomTurn,
  checkBudget,
  computeBudgetProgress,
  computeAutonomousContextCap,
  DEFAULT_AUTONOMOUS_TARGET_TURNS,
  MIN_AUTONOMOUS_CONTEXT_TOKENS,
} from '@/lib/background-jobs/handlers/autonomous-room-turn'
import type { ChatMetadataBase } from '@/lib/schemas/types'
import { encodeFrame, type StreamFrame } from '@/lib/chat/stream-frames'
import { openTurnStream } from '@/lib/services/chat-message/turn-stream'
import { getRepositories } from '@/lib/repositories/factory'
import { handleSendMessage } from '@/lib/services/chat-message/orchestrator.service'
import {
  selectNextSpeaker,
  calculateTurnStateFromHistory,
  loadRoomCharacters,
} from '@/lib/chat/turn-manager'
import { enqueueAutonomousRoomTurn } from '@/lib/background-jobs/queue-service'
import { checkAndGenerateSummaryIfNeeded } from '@/lib/chat/context-summary'
import { estimateRunSpendUSD } from '@/lib/services/cost-estimation.service'
import { getInstanceSettings, defaultInstanceSettings } from '@/lib/instance-settings'
import { LLMLogsRepository } from '@/lib/database/repositories/llm-logs.repository'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { useFakeRepositories } from '../../../../helpers/fake-repositories'
import { readError } from '../../../../helpers/sqlite-fault'

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
  },
}))

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
// The logs database as it is after it could not be opened: degraded for as long
// as the process runs. Only the tests that use the real repository reach it.
jest.mock('@/lib/database/backends/sqlite/llm-logs-guard', () => ({
  requireLLMLogsDb: () => { throw new Error('The LLM logs database is degraded') },
}))
jest.mock('@/lib/services/chat-message/orchestrator.service', () => ({
  handleSendMessage: jest.fn(),
}))
jest.mock('@/lib/chat/turn-manager', () => ({
  selectNextSpeaker: jest.fn(),
  calculateTurnStateFromHistory: jest.fn(),
  loadRoomCharacters: jest.fn(),
  // Still used by the run-start announcement, which this handler calls into.
  getActiveCharacterParticipants: jest.fn((participants: unknown[]) => participants),
  // The cycle rotation is resolved before the speaker pick; these tests drive
  // `selectNextSpeaker` directly, so it stands in as "no rotation on file".
  resolveCycleOrder: jest.fn().mockResolvedValue([]),
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueAutonomousRoomTurn: jest.fn(),
}))
jest.mock('@/lib/chat/context-summary', () => ({
  checkAndGenerateSummaryIfNeeded: jest.fn(),
}))
jest.mock('@/lib/services/cost-estimation.service', () => ({
  estimateRunSpendUSD: jest.fn(),
}))

const mockGetInstanceSettings = jest.mocked(getInstanceSettings)
/** What the reader of the settings answers. */
const settingsAre = (settings: ReturnType<typeof defaultInstanceSettings>) => {
  mockGetInstanceSettings.mockResolvedValue(settings)
}
const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>
const mockHandleSendMessage = handleSendMessage as jest.MockedFunction<typeof handleSendMessage>
const mockSelectNextSpeaker = selectNextSpeaker as jest.MockedFunction<typeof selectNextSpeaker>
const mockCalculateTurnStateFromHistory = calculateTurnStateFromHistory as jest.MockedFunction<typeof calculateTurnStateFromHistory>
const mockLoadRoomCharacters = loadRoomCharacters as jest.MockedFunction<typeof loadRoomCharacters>
const mockEnqueueAutonomousRoomTurn = enqueueAutonomousRoomTurn as jest.MockedFunction<typeof enqueueAutonomousRoomTurn>
const mockCheckAndGenerateSummaryIfNeeded = checkAndGenerateSummaryIfNeeded as jest.MockedFunction<typeof checkAndGenerateSummaryIfNeeded>
const mockEstimateRunSpendUSD = estimateRunSpendUSD as jest.MockedFunction<typeof estimateRunSpendUSD>

/**
 * Build a child-style repository proxy that simulates the readonly-DB +
 * buffered-writes semantics of the forked-job runner. Reads return the
 * "committed" snapshot; writes are recorded but do NOT update the snapshot
 * (mirroring how the AsyncLocalStorage buffer holds writes until flush at
 * end of job, with the readonly connection unable to see them).
 */
const createBufferedRepos = (initial: {
  chat: Record<string, unknown>
  jobId: string
  chatId: string
}) => {
  const committed = { ...initial.chat }
  const chatUpdates: Array<Record<string, unknown>> = []
  const messageAdds: Array<{ id?: string; createdAt?: string; participantId?: string | null; type?: string }> = []

  return {
    state: {
      get committed() { return committed },
      get chatUpdates() { return chatUpdates },
      get messageAdds() { return messageAdds },
    },
    repos: {
      disguiseTimeline: { findByChatId: async () => [] },
      chats: {
        findById: jest.fn(async () => ({ ...committed })),
        getMessages: jest.fn(async () => messageAdds),
        update: jest.fn(async (_id: string, patch: Record<string, unknown>) => {
          chatUpdates.push({ ...patch })
          // Buffered: do NOT update `committed`.
        }),
        addMessage: jest.fn(async (_id: string, message: Record<string, unknown>) => {
          messageAdds.push(message as never)
        }),
      },
      llmLogs: {
        getTotalTokenUsageForRun: jest.fn(async () => ({ totalTokens: 0 })),
        getUsageByModelForRun: jest.fn(async () => []),
        getAutonomousTokenUsageSince: jest.fn(async () => ({ totalTokens: 0 })),
      },
      characters: {
        findById: jest.fn(async (id: string) => ({ id, name: `Char-${id}` })),
        findByIdRaw: jest.fn(async (id: string) => ({ id, name: `Char-${id}` })),
      },
    },
  }
}

const baseJob = (overrides: Record<string, unknown> = {}) => ({
  id: 'job-1',
  type: 'AUTONOMOUS_ROOM_TURN' as const,
  status: 'PROCESSING' as const,
  payload: { chatId: 'chat-1', runId: 'run-A' },
  priority: 0,
  attempts: 0,
  maxAttempts: 3,
  lastError: null,
  scheduledAt: new Date().toISOString(),
  startedAt: new Date().toISOString(),
  completedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...overrides,
})

const baseChat = (overrides: Record<string, unknown> = {}) => ({
  id: 'chat-1',
  chatType: 'autonomous',
  currentRunId: 'run-A',
  runState: 'running',
  runStartedAt: '2026-05-26T16:00:00.000Z',
  runTurnsConsumed: 5,
  runTokensConsumed: 1000,
  budgetMaxTurns: null,
  budgetMaxTokens: null,
  budgetMaxWallClockMs: null,
  scheduleCron: null,
  scheduleNextRunAt: null,
  participants: [
    { id: 'p1', characterId: 'char-1', type: 'CHARACTER', status: 'active', controlledBy: 'llm' },
    { id: 'p2', characterId: 'char-2', type: 'CHARACTER', status: 'active', controlledBy: 'llm' },
  ],
  spokenThisCycleParticipantIds: [],
  ...overrides,
})

/** A turn's stream with these frames in it; with none, one that just closes. */
const drainableStream = (...frames: StreamFrame[]) => new ReadableStream<Uint8Array>({
  start(controller) {
    for (const frame of frames) controller.enqueue(encodeFrame(new TextEncoder(), frame))
    controller.close()
  },
})

beforeEach(() => {
  jest.clearAllMocks()
  settingsAre(defaultInstanceSettings())
  mockHandleSendMessage.mockResolvedValue(drainableStream() as never)
  // The handler only reads talkativeness / archived state out of this map; these
  // tests drive `selectNextSpeaker` directly, so an empty map is enough.
  mockLoadRoomCharacters.mockResolvedValue(new Map())
  mockCalculateTurnStateFromHistory.mockReturnValue({} as never)
  mockSelectNextSpeaker.mockReturnValue({ nextSpeakerId: 'p1', reason: 'next', cycleComplete: false } as never)
  mockEnqueueAutonomousRoomTurn.mockResolvedValue('job-next')
  mockEstimateRunSpendUSD.mockResolvedValue({ spendUSD: 0, unpricedModels: [] })
})

describe('handleAutonomousRoomTurn — counter bookkeeping', () => {
  // Regression: the child-side repo proxy buffers writes; a read-modify-write
  // off `findById` after `update` always picks up the *previous* run's stale
  // counter, so the in-job increment-write lands after the reset-write at
  // flush time and clobbers it. The counter then accumulates across every
  // run forever. Verify the increment uses the local in-handler snapshot.

  it('resets the counter to 1 on the first turn of a new run (idle → running)', async () => {
    // Committed DB still shows the previous run's leftover counter (999),
    // because the manual-start path did NOT reset it — the reset happens
    // inside this handler at the idle → running transition.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'idle', runTurnsConsumed: 999, runTokensConsumed: 50000 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    // The first chats.update fires the idle → running reset (runTurnsConsumed:
    // 0). The final chats.update writes the post-turn counter. We assert on
    // the latter: it must be 1, not 1000 (the bug would yield 1000 because
    // post.runTurnsConsumed reads the still-stale 999 from the readonly DB).
    const updatesWithTurns = state.chatUpdates.filter(u => 'runTurnsConsumed' in u)
    expect(updatesWithTurns.length).toBeGreaterThanOrEqual(2)
    const resetUpdate = updatesWithTurns[0]
    const finalUpdate = updatesWithTurns[updatesWithTurns.length - 1]
    expect(resetUpdate.runTurnsConsumed).toBe(0)
    expect(finalUpdate.runTurnsConsumed).toBe(1)
  })

  it('clears the token counter to this run\'s own usage on the first turn of a new run', async () => {
    // Same buffered-read hazard as the turn counter, one field over: a fresh
    // manual/scheduled start leaves the previous run's 50000-token total in
    // the committed DB (the reset to 0 is buffered in the job child). This
    // run actually spent 3000 tokens. The post-turn write must record 3000,
    // not Math.max(3000, 50000) = 50000 — the bug floored against the stale
    // re-read `post.runTokensConsumed` and carried the old run's count over.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'idle', runTurnsConsumed: 999, runTokensConsumed: 50000 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    repos.llmLogs.getTotalTokenUsageForRun = jest.fn(async () => ({ totalTokens: 3000 })) as never
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const updatesWithTokens = state.chatUpdates.filter(u => 'runTokensConsumed' in u)
    const resetUpdate = updatesWithTokens[0]
    const finalUpdate = updatesWithTokens[updatesWithTokens.length - 1]
    expect(resetUpdate.runTokensConsumed).toBe(0)
    expect(finalUpdate.runTokensConsumed).toBe(3000)
  })

  it('keeps the accumulated token count when continuing a run (resume)', async () => {
    // A resumed run is already `running` (the service flipped it back without
    // touching the counters), so the idle → running reset never fires and
    // chat.runTokensConsumed holds the genuine pre-pause total (20000). The
    // run keeps accumulating: getTotalTokenUsageForRun re-sums every llm_logs
    // row tagged with the preserved runId (pre-pause + this turn) = 23000.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 5, runTokensConsumed: 20000 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    repos.llmLogs.getTotalTokenUsageForRun = jest.fn(async () => ({ totalTokens: 23000 })) as never
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const updatesWithTokens = state.chatUpdates.filter(u => 'runTokensConsumed' in u)
    // No reset write — only the single post-turn update.
    expect(updatesWithTokens).toHaveLength(1)
    expect(updatesWithTokens[0].runTokensConsumed).toBe(23000)
  })

  it('floors a transient zero token read against the run\'s preserved count (resume)', async () => {
    // The run's rows are buffered one turn behind, so a transient read can
    // return 0; Math.max against the local snapshot keeps the counter
    // monotonic. On a continuing run that floor is the preserved 20000 — the
    // count must never drop back to 0 mid-run.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 5, runTokensConsumed: 20000 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    // Default getTotalTokenUsageForRun returns { totalTokens: 0 }.
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const updatesWithTokens = state.chatUpdates.filter(u => 'runTokensConsumed' in u)
    expect(updatesWithTokens).toHaveLength(1)
    expect(updatesWithTokens[0].runTokensConsumed).toBe(20000)
  })

  it('increments off the local snapshot when continuing a run (already running)', async () => {
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 7 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const updatesWithTurns = state.chatUpdates.filter(u => 'runTurnsConsumed' in u)
    // No reset on a continuing run — only the single post-turn update.
    expect(updatesWithTurns).toHaveLength(1)
    expect(updatesWithTurns[0].runTurnsConsumed).toBe(8)
  })

  it('does NOT post the run-start banner when continuing an already-running run (resume)', async () => {
    // A resumed run is flipped to `running` by the service before the turn
    // job lands, so the handler must skip the idle → running start block —
    // no "autonomous-room-start" announcement, no counter reset.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 5, runTokensConsumed: 1000 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const startAnnouncements = state.messageAdds.filter(
      (m) => (m as { systemKind?: string }).systemKind === 'autonomous-room-start',
    )
    expect(startAnnouncements).toHaveLength(0)
    // No reset write either — counters only get the single post-turn update.
    const resetWrites = state.chatUpdates.filter(
      (u) => u.runTurnsConsumed === 0 && u.runTokensConsumed === 0,
    )
    expect(resetWrites).toHaveLength(0)
  })

  it('does not increment when handleSendMessage throws (turn failed)', async () => {
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 7 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)
    mockHandleSendMessage.mockRejectedValueOnce(new Error('boom'))

    await handleAutonomousRoomTurn(baseJob() as never)

    // No increment-write should land — only the error transition.
    const updatesWithTurns = state.chatUpdates.filter(
      u => 'runTurnsConsumed' in u && typeof u.runTurnsConsumed === 'number',
    )
    expect(updatesWithTurns).toHaveLength(0)
  })

  describe('a turn that fails inside its stream', () => {
    const emptyDone: StreamFrame = {
      kind: 'done', outcome: 'empty', messageId: null, usage: null, cacheUsage: null, attachmentResults: null,
      toolsExecuted: false, emptyResponseReason: 'The provider returned nothing.',
    }
    async function runTurn(stream: ReadableStream<Uint8Array>, duringTurn?: Record<string, unknown>) {
      const { state, repos } = createBufferedRepos({ chat: baseChat(), jobId: 'job-1', chatId: 'chat-1' })
      mockGetRepositories.mockReturnValue(repos as never)
      mockHandleSendMessage.mockImplementationOnce(async () => {
        // What the operator did in the parent while the turn ran.
        Object.assign(state.committed, duringTurn)
        return stream
      })
      await handleAutonomousRoomTurn(baseJob() as never)
      return state.chatUpdates
    }

    it('stops the room in the error state at once, with the provider’s reason, and queues no turn', async () => {
      const updates = await runTurn(openTurnStream('chat-1', async () => { throw new Error('401 invalid api key') }))
      expect(updates).toEqual([
        expect.objectContaining({ runState: 'error', runStateMessage: 'turn_error:401 invalid api key', runEndedAt: expect.any(String) }),
      ])
      expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
    })

    it('does the same when every model asked came back with nothing', async () => {
      const updates = await runTurn(drainableStream(emptyDone))
      expect(updates).toEqual([
        expect.objectContaining({ runState: 'error', runStateMessage: 'turn_error:The provider returned nothing.' }),
      ])
      expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
    })

    it('goes on after a reply and after a pass', async () => {
      for (const outcome of ['finished', 'skipped'] as const) {
        mockEnqueueAutonomousRoomTurn.mockClear()
        const updates = await runTurn(drainableStream({ ...emptyDone, outcome, emptyResponseReason: undefined }))
        expect(updates.some((u) => u.runState === 'error')).toBe(false)
        expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
      }
    })

    it.each([
      ['paused', { runState: 'paused' }],
      ['stopped', { runState: 'stopped', currentRunId: 'run-B' }],
    ])('leaves a room the operator %s during the turn as they left it', async (_what, duringTurn) => {
      const updates = await runTurn(openTurnStream('chat-1', async () => { throw new Error('network') }), duringTurn)
      expect(updates).toEqual([])
      expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
    })
  })

  it('does NOT trip budgetExhausted on the first turn of a fresh run with a small turn cap', async () => {
    // Original user-reported symptom: a chat with budgetMaxTurns=10 and a
    // stale counter of 999 carried over from a prior run would trip
    // budgetExhausted immediately on the first turn — the buggy
    // read-modify-write off `post.runTurnsConsumed` ignored the buffered
    // reset and saw 999 + 1 = 1000 >= 10. With the fix, the local snapshot
    // (mutated to 0 on the idle → running transition) gives 0 + 1 = 1,
    // well under the cap, so the next turn is enqueued normally.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({
        runState: 'idle',
        runTurnsConsumed: 999,
        budgetMaxTurns: 10,
      }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const exhaustionTransitions = state.chatUpdates.filter(
      u => u.runState === 'budgetExhausted',
    )
    expect(exhaustionTransitions).toHaveLength(0)
    expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
  })

  it('does NOT trip budgetExhausted on the first turn of a fresh run with a small token cap', async () => {
    // Token-counter mirror of the turn-cap regression above. A room with
    // budgetMaxTokens=10000 and a stale 50000-token total carried over from a
    // prior run would trip budgetExhausted immediately on the first turn — the
    // buggy floor against `post.runTokensConsumed` saw 50000 >= 10000. With the
    // fix the local snapshot (reset to 0 on idle → running) gives this run's
    // own 3000, well under the cap, so the next turn is enqueued normally.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({
        runState: 'idle',
        runTokensConsumed: 50000,
        budgetMaxTokens: 10000,
      }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    repos.llmLogs.getTotalTokenUsageForRun = jest.fn(async () => ({ totalTokens: 3000 })) as never
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const exhaustionTransitions = state.chatUpdates.filter(
      u => u.runState === 'budgetExhausted',
    )
    expect(exhaustionTransitions).toHaveLength(0)
    expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
  })

  it('uses the freshly-computed counter for the post-turn budget check', async () => {
    // Counter reaches the cap exactly on this turn (running, 7 → 8 with
    // cap=8). The post-turn budget check must see the just-computed value
    // (8), not the stale re-read (7), and trip the run. The near-end warning
    // is pre-marked (bit 2) so the run ends immediately rather than taking a
    // grace turn — this test is about the counter, not the grace path.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 7, budgetMaxTurns: 8, runMilestonesAnnounced: 2 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const stateTransitions = state.chatUpdates.filter(u => u.runState === 'budgetExhausted')
    expect(stateTransitions).toHaveLength(1)
    expect(stateTransitions[0].runStateMessage).toBe('budget:turns')
    expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
  })
})

describe('handleAutonomousRoomTurn — pacing milestones', () => {
  const milestoneMessages = (
    adds: Array<{ systemKind?: string }>,
  ) => adds.filter((m) => m.systemKind === 'autonomous-room-halfway' || m.systemKind === 'autonomous-room-nearing-end')

  it('announces the halfway nudge once when the binding (turns) budget crosses 50%', async () => {
    // 10-turn cap, 4 turns done → this turn makes 5 (exactly 50%).
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 4, budgetMaxTurns: 10 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const halfway = state.messageAdds.filter((m) => (m as { systemKind?: string }).systemKind === 'autonomous-room-halfway')
    expect(halfway).toHaveLength(1)
    // Carries a persona-free body so opaque-anywhere rooms steer correctly.
    expect((halfway[0] as { opaqueContent?: string }).opaqueContent).toContain('halfway')
    expect((halfway[0] as { content?: string }).content).toContain('The Host')
    // The bitmask records bit 0 so it never re-fires this run.
    const maskWrites = state.chatUpdates.filter((u) => 'runMilestonesAnnounced' in u)
    expect(maskWrites[maskWrites.length - 1].runMilestonesAnnounced).toBe(1)
    // Run still continues.
    expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
  })

  it('announces the near-end nudge once when the binding (turns) budget crosses 90%', async () => {
    // 10-turn cap, 8 done → this turn makes 9 (90%).
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 8, budgetMaxTurns: 10 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const nearEnd = state.messageAdds.filter((m) => (m as { systemKind?: string }).systemKind === 'autonomous-room-nearing-end')
    expect(nearEnd).toHaveLength(1)
    expect((nearEnd[0] as { opaqueContent?: string }).opaqueContent).toContain('end soon')
    const maskWrites = state.chatUpdates.filter((u) => 'runMilestonesAnnounced' in u)
    expect(maskWrites[maskWrites.length - 1].runMilestonesAnnounced).toBe(3)
    expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
  })

  it('does not re-announce a milestone already recorded in the bitmask', async () => {
    // Halfway bit already set; this turn (5 → 6 of 10 = 60%) must stay quiet.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 5, budgetMaxTurns: 10, runMilestonesAnnounced: 1 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(milestoneMessages(state.messageAdds as never)).toHaveLength(0)
    expect(state.chatUpdates.filter((u) => 'runMilestonesAnnounced' in u)).toHaveLength(0)
  })

  it('fires only the near-end nudge (and marks both bits) when a turn vaults straight past 50%', async () => {
    // Token budget: a single heavy turn jumps from 0% to 95% in one go.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({
        runState: 'running',
        runTurnsConsumed: 1,
        runTokensConsumed: 0,
        budgetMaxTurns: null,
        budgetMaxTokens: 1000,
      }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    repos.llmLogs.getTotalTokenUsageForRun = jest.fn(async () => ({ totalTokens: 950 })) as never
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const halfway = state.messageAdds.filter((m) => (m as { systemKind?: string }).systemKind === 'autonomous-room-halfway')
    const nearEnd = state.messageAdds.filter((m) => (m as { systemKind?: string }).systemKind === 'autonomous-room-nearing-end')
    expect(halfway).toHaveLength(0)
    expect(nearEnd).toHaveLength(1)
    // Phrased around the token budget.
    expect((nearEnd[0] as { opaqueContent?: string }).opaqueContent).toContain('allotted length')
    const maskWrites = state.chatUpdates.filter((u) => 'runMilestonesAnnounced' in u)
    expect(maskWrites[maskWrites.length - 1].runMilestonesAnnounced).toBe(3)
  })

  it('stays silent when no room budget is configured', async () => {
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 50, budgetMaxTurns: null, budgetMaxTokens: null, budgetMaxWallClockMs: null }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(milestoneMessages(state.messageAdds as never)).toHaveLength(0)
    expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
  })

  it('resets the milestone bitmask to 0 on the first turn of a fresh run', async () => {
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'idle', runMilestonesAnnounced: 3, budgetMaxTurns: 100 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const resetWrites = state.chatUpdates.filter((u) => u.runMilestonesAnnounced === 0)
    expect(resetWrites.length).toBeGreaterThanOrEqual(1)
  })

  it('announces the halfway nudge for a wall-clock budget, phrased around time', async () => {
    // Continuing run, started ~31s ago with a 60s wall-clock cap → ~51% elapsed.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({
        runState: 'running',
        runStartedAt: new Date(Date.now() - 31_000).toISOString(),
        runPausedAccumMs: 0,
        budgetMaxTurns: null,
        budgetMaxTokens: null,
        budgetMaxWallClockMs: 60_000,
      }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const halfway = state.messageAdds.filter((m) => (m as { systemKind?: string }).systemKind === 'autonomous-room-halfway')
    expect(halfway).toHaveLength(1)
    expect((halfway[0] as { opaqueContent?: string }).opaqueContent).toContain('allotted time')
    expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
  })

  it('frames the near-end nudge as a pause (not an ending) when the daily user-token cap is binding', async () => {
    // No per-run cap; the cross-room daily cap is at 95%. The daily cap pauses
    // the room rather than ending it, so the nudge must tell the characters to
    // finish for now and reconvene later — not that the gathering closes.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', budgetMaxTurns: null, budgetMaxTokens: null, budgetMaxWallClockMs: null }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    settingsAre({ autonomousRoomSettings: { dailyTokenBudget: 10_000 } } as never)
    repos.llmLogs.getAutonomousTokenUsageSince = jest.fn(async () => ({ totalTokens: 9_500 })) as never
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    // Not exhausted (95% < 100%) — the run continues.
    expect(state.chatUpdates.filter((u) => u.runState === 'paused' || u.runState === 'budgetExhausted')).toHaveLength(0)
    expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)

    const nearEnd = state.messageAdds.filter((m) => (m as { systemKind?: string }).systemKind === 'autonomous-room-nearing-end')
    expect(nearEnd).toHaveLength(1)
    const opaque = (nearEnd[0] as { opaqueContent?: string }).opaqueContent ?? ''
    expect(opaque).toContain('pause')
    expect(opaque).toContain('resume')
    expect(opaque).toContain('allowance for the day')
    // Host body promises a reconvening rather than a close.
    expect((nearEnd[0] as { content?: string }).content).toContain('reconvene')
  })
})

describe('handleAutonomousRoomTurn — wall-clock anchor on a fresh run', () => {
  it('does NOT falsely exhaust a wall-clock budget on the first turn of a 2nd run', async () => {
    // Regression: the committed DB still shows the *previous* run's
    // runStartedAt (the manual-start service does not reset it; the handler's
    // idle → running reset is buffered). The post-turn budget check must use
    // the local snapshot's fresh start, not the stale re-read — otherwise a
    // wall-clock-budgeted room ends after a single turn on every repeat run.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({
        runState: 'idle',
        // A start far in the past — a previous run that ended long ago.
        runStartedAt: '2020-01-01T00:00:00.000Z',
        runPausedAccumMs: 0,
        budgetMaxTurns: null,
        budgetMaxTokens: null,
        budgetMaxWallClockMs: 60_000,
      }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const wallClockExhaustion = state.chatUpdates.filter(
      (u) => u.runState === 'budgetExhausted' && u.runStateMessage === 'budget:wall_clock',
    )
    expect(wallClockExhaustion).toHaveLength(0)
    expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
  })
})

describe('handleAutonomousRoomTurn — context-summary fold', () => {
  it('runs the fold awaited+untagged from the handler when a cheap-LLM is configured', async () => {
    const { repos } = createBufferedRepos({ chat: baseChat(), jobId: 'job-1', chatId: 'chat-1' })
    // A cheap-LLM is configured → the fold should run.
    settingsAre({ cheapLLMSettings: { provider: 'anthropic' } } as never)
    // The responding participant (p1) has no profile of its own → falls back to the default.
    ;(repos as Record<string, unknown>).connections = {
      findAll: jest.fn(async () => ([
        { id: 'cp-default', provider: 'anthropic', modelName: 'claude', isDefault: true },
      ])),
    }
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(mockCheckAndGenerateSummaryIfNeeded).toHaveBeenCalledTimes(1)
    const args = mockCheckAndGenerateSummaryIfNeeded.mock.calls[0]
    // Signature: (chatId, provider, modelName, userId, connectionProfile, availableProfiles, options)
    expect(args[4]).toMatchObject({ id: 'cp-default' }) // resolved fold profile
    expect(args[6]).toEqual({ awaitFold: true })        // awaited so the forked-child write survives
    // The fold runs after the turn but before the next turn is enqueued.
    expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
  })

  it('skips the fold when no cheap-LLM is configured', async () => {
    const { repos } = createBufferedRepos({ chat: baseChat(), jobId: 'job-1', chatId: 'chat-1' })
    // Default getInstanceSettings answers the defaults → no cheapLLMSettings → no fold.
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(mockCheckAndGenerateSummaryIfNeeded).not.toHaveBeenCalled()
    expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
  })
})

describe('handleAutonomousRoomTurn — grace turn on budget exhaustion', () => {
  const graceMessages = (adds: Array<{ systemKind?: string }>) =>
    adds.filter((m) => m.systemKind === 'autonomous-room-grace')

  it('grants one grace turn (no end) when the budget is reached without a near-end warning', async () => {
    // 8-turn cap, 7 done → this turn makes 8 (exhausts). 7/8 = 87.5% → 8/8 =
    // 100%: the [90%,100%) band was vaulted, so near-end never fired (mask 0).
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 7, budgetMaxTurns: 8, runMilestonesAnnounced: 0 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    // The Host invites a final word...
    const grace = graceMessages(state.messageAdds as never)
    expect(grace).toHaveLength(1)
    expect((grace[0] as { content?: string }).content).toContain('The Host')
    expect((grace[0] as { opaqueContent?: string }).opaqueContent).toContain('one final turn')
    // ...the grace bit is recorded...
    const maskWrites = state.chatUpdates.filter((u) => 'runMilestonesAnnounced' in u)
    expect(maskWrites[maskWrites.length - 1].runMilestonesAnnounced).toBe(4) // MILESTONE_GRACE
    // ...the run does NOT end yet...
    expect(state.chatUpdates.filter((u) => u.runState === 'budgetExhausted')).toHaveLength(0)
    // ...and one more turn is enqueued.
    expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
  })

  it('runs the granted grace turn over budget, then ends the run', async () => {
    // Grace already granted (bit 4 set) and the counter is at the cap, so the
    // pre-turn check is over budget. The grace turn must still run, then end.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 8, budgetMaxTurns: 8, runMilestonesAnnounced: 4 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    // The grace turn actually ran (pre-turn budget check let it through).
    expect(mockHandleSendMessage).toHaveBeenCalledTimes(1)
    // No second grace announcement.
    expect(graceMessages(state.messageAdds as never)).toHaveLength(0)
    // The run ends after the grace turn.
    const ends = state.chatUpdates.filter((u) => u.runState === 'budgetExhausted')
    expect(ends).toHaveLength(1)
    expect(state.messageAdds.filter((m) => (m as { systemKind?: string }).systemKind === 'autonomous-room-end')).toHaveLength(1)
    expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
  })

  it('ends directly (no grace turn) when the near-end warning already fired', async () => {
    // Near-end bit (2) already set; reaching the cap ends the run at once.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', runTurnsConsumed: 7, budgetMaxTurns: 8, runMilestonesAnnounced: 2 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(graceMessages(state.messageAdds as never)).toHaveLength(0)
    expect(state.chatUpdates.filter((u) => u.runState === 'budgetExhausted')).toHaveLength(1)
    expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
  })
})

describe('spend cap (issue #374)', () => {
  const NOW = Date.parse('2026-05-26T16:10:00.000Z')
  const noDaily = { dailyTokenBudget: null, dailyTokensSpent: 0 }

  it('checkBudget exhausts the run once the run spend reaches the cap', () => {
    const under = baseChat({ budgetEstimatedSpendCapUSD: 1, runSpendUSD: 0.99 }) as unknown as ChatMetadataBase
    const at = baseChat({ budgetEstimatedSpendCapUSD: 1, runSpendUSD: 1 }) as unknown as ChatMetadataBase

    expect(checkBudget(under, NOW, noDaily)).toEqual({ exhausted: false })
    expect(checkBudget(at, NOW, noDaily)).toEqual({ exhausted: true, nextState: 'budgetExhausted', reason: 'spend' })
  })

  it('checkBudget ignores spend when the room has no cap, and reads a missing counter as zero', () => {
    const noCap = baseChat({ runSpendUSD: 500 }) as unknown as ChatMetadataBase
    const noCounter = baseChat({ budgetEstimatedSpendCapUSD: 1 }) as unknown as ChatMetadataBase

    expect(checkBudget(noCap, NOW, noDaily)).toEqual({ exhausted: false })
    expect(checkBudget(noCounter, NOW, noDaily)).toEqual({ exhausted: false })
  })

  it('computeBudgetProgress counts the spend cap as a binding limit', () => {
    const chat = baseChat({ budgetMaxTurns: 100, budgetEstimatedSpendCapUSD: 2 }) as unknown as ChatMetadataBase

    expect(computeBudgetProgress(chat, 10, 0, NOW, { budget: null, spent: 0 }, 1.5)).toEqual({ fraction: 0.75, binding: 'spend' })
    // Five-argument calls (the port harness) mean no spend: turns bind.
    expect(computeBudgetProgress(chat, 10, 0, NOW, { budget: null, spent: 0 })).toEqual({ fraction: 0.1, binding: 'turns' })
  })

  it('prices the run after a turn, records the spend and ends the run when it passes the cap', async () => {
    // Near-end already announced (bit 2), so reaching the cap ends at once.
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ budgetEstimatedSpendCapUSD: 1, runSpendUSD: 0.4, runMilestonesAnnounced: 2 }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)
    mockEstimateRunSpendUSD.mockResolvedValue({ spendUSD: 1.25, unpricedModels: [] })

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(repos.llmLogs.getUsageByModelForRun).toHaveBeenCalledWith('run-A')
    expect(state.chatUpdates.some((u) => u.runSpendUSD === 1.25)).toBe(true)
    const ends = state.chatUpdates.filter((u) => u.runState === 'budgetExhausted')
    expect(ends).toHaveLength(1)
    expect(ends[0].runStateMessage).toBe('budget:spend')
    expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
  })

  it('does not price the run for a room with no spend cap', async () => {
    const { state, repos } = createBufferedRepos({ chat: baseChat(), jobId: 'job-1', chatId: 'chat-1' })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(repos.llmLogs.getUsageByModelForRun).not.toHaveBeenCalled()
    expect(mockEstimateRunSpendUSD).not.toHaveBeenCalled()
    expect(state.chatUpdates.some((u) => 'runSpendUSD' in u)).toBe(false)
  })
})

describe('computeAutonomousContextCap — per-turn budget slice', () => {
  const chat = (overrides: Record<string, unknown> = {}) =>
    baseChat(overrides) as unknown as ChatMetadataBase

  it('returns undefined when the room has no token budget (unchanged behavior)', () => {
    expect(computeAutonomousContextCap(chat({ budgetMaxTokens: null }))).toBeUndefined()
  })

  it('slices the full budget across the default turns target at run start', () => {
    // Fresh run: runTokensConsumed reset to 0, no explicit turn budget.
    const cap = computeAutonomousContextCap(
      chat({ budgetMaxTokens: 250_000, runTokensConsumed: 0, budgetMaxTurns: null }),
    )
    expect(cap).toBe(Math.floor(250_000 / DEFAULT_AUTONOMOUS_TARGET_TURNS))
  })

  it('slices the remaining budget (not the original) as the run progresses', () => {
    const cap = computeAutonomousContextCap(
      chat({ budgetMaxTokens: 250_000, runTokensConsumed: 100_000, budgetMaxTurns: null }),
    )
    // remaining 150k / 6 = 25k
    expect(cap).toBe(Math.floor(150_000 / DEFAULT_AUTONOMOUS_TARGET_TURNS))
  })

  it('cooperates with budgetMaxTurns: divides remaining by turns left, not the default', () => {
    const cap = computeAutonomousContextCap(
      chat({ budgetMaxTokens: 240_000, runTokensConsumed: 0, budgetMaxTurns: 8, runTurnsConsumed: 2 }),
    )
    // turnsLeft = 8 - 2 = 6 → 240k / 6 = 40k (not 240k / DEFAULT)
    expect(cap).toBe(40_000)
  })

  it('floors at MIN_AUTONOMOUS_CONTEXT_TOKENS so a nearly-spent run still ships a usable turn', () => {
    const cap = computeAutonomousContextCap(
      chat({ budgetMaxTokens: 250_000, runTokensConsumed: 249_000, budgetMaxTurns: null }),
    )
    // remaining 1k / 6 = 166 → clamped up to the floor
    expect(cap).toBe(MIN_AUTONOMOUS_CONTEXT_TOKENS)
  })

  it('never goes negative when the counter has overshot the budget', () => {
    const cap = computeAutonomousContextCap(
      chat({ budgetMaxTokens: 250_000, runTokensConsumed: 650_000, budgetMaxTurns: null }),
    )
    expect(cap).toBe(MIN_AUTONOMOUS_CONTEXT_TOKENS)
  })

  it('clamps turnsLeft to at least 1 once the turn budget is spent', () => {
    const cap = computeAutonomousContextCap(
      chat({ budgetMaxTokens: 90_000, runTokensConsumed: 0, budgetMaxTurns: 5, runTurnsConsumed: 9 }),
    )
    // turnsLeft = max(1, 5 - 9) = 1 → whole remaining 90k
    expect(cap).toBe(90_000)
  })
})

describe('handleAutonomousRoomTurn — autonomous context cap wiring', () => {
  it('passes the computed per-turn cap into handleSendMessage', async () => {
    const { repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', budgetMaxTokens: 240_000, runTokensConsumed: 0, budgetMaxTurns: null }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(mockHandleSendMessage).toHaveBeenCalledWith(
      expect.anything(),
      'chat-1',
      SINGLE_USER_ID,
      expect.objectContaining({
        autonomousContextCap: Math.floor(240_000 / DEFAULT_AUTONOMOUS_TARGET_TURNS),
      }),
    )
  })

  it('leaves the cap undefined for a room without a token budget', async () => {
    const { repos } = createBufferedRepos({
      chat: baseChat({ runState: 'running', budgetMaxTokens: null }),
      jobId: 'job-1',
      chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)

    await handleAutonomousRoomTurn(baseJob() as never)

    const opts = mockHandleSendMessage.mock.calls[0][3]
    expect(opts.autonomousContextCap).toBeUndefined()
  })
})

describe('handleAutonomousRoomTurn — a seat marked as the operator’s', () => {
  it('ends the run with a reason instead of picking the silent seat for ever', async () => {
    const { state, repos } = createBufferedRepos({
      chat: baseChat({ impersonatingParticipantIds: ['p1'] }), jobId: 'job-1', chatId: 'chat-1',
    })
    mockGetRepositories.mockReturnValue(repos as never)
    await handleAutonomousRoomTurn(baseJob() as never)
    expect(mockHandleSendMessage).not.toHaveBeenCalled()
    expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
    expect(state.chatUpdates.at(-1)).toMatchObject({ runState: 'error', runStateMessage: expect.stringMatching(/^turn_error:.*play/) })
  })
})

describe('handleAutonomousRoomTurn — a room whose use cannot be counted', () => {
  const settings = (overrides: { logging?: boolean; dailyTokenBudget?: number } = {}) => {
    const defaults = defaultInstanceSettings()
    return {
      ...defaults,
      llmLoggingSettings: { ...defaults.llmLoggingSettings, enabled: overrides.logging ?? true },
      autonomousRoomSettings: { ...defaults.autonomousRoomSettings, dailyTokenBudget: overrides.dailyTokenBudget ?? null },
    }
  }
  const setUp = (chat: Record<string, unknown> = {}) => {
    const buffered = createBufferedRepos({ chat: baseChat(chat), jobId: 'job-1', chatId: 'chat-1' })
    mockGetRepositories.mockReturnValue(buffered.repos as never)
    return buffered
  }
  const pauses = (state: ReturnType<typeof createBufferedRepos>['state']) =>
    state.chatUpdates.filter((u) => u.runState === 'paused')
  const notices = (state: ReturnType<typeof createBufferedRepos>['state']) =>
    (state.messageAdds as Array<{ systemKind?: string; content?: string }>).filter(
      (m) => m.systemKind === 'autonomous-room-paused',
    )
  const READ_FAILED = async () => { throw new Error('disk I/O error') }

  describe('with LLM logging off', () => {
    it.each([
      ['a token limit', { budgetMaxTokens: 5_000 }, undefined],
      ['a spending limit', { budgetEstimatedSpendCapUSD: 1 }, undefined],
      ['a daily token budget', {}, 10_000],
    ])('pauses a room with %s before any model is called', async (_label, chat, dailyTokenBudget) => {
      const { state } = setUp({ ...chat, scheduleCron: '0 4 * * *' })
      settingsAre(settings({ logging: false, dailyTokenBudget }) as never)

      await handleAutonomousRoomTurn(baseJob() as never)

      expect(mockHandleSendMessage).not.toHaveBeenCalled()
      expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
      expect(pauses(state)).toEqual([
        expect.objectContaining({
          runStateMessage: 'budget:usage_unreadable',
          runPausedAt: expect.any(String),
          scheduleNextRunAt: expect.any(String),
        }),
      ])
      // The run is held, not begun again: its id and its counts stay.
      expect(state.chatUpdates.some((u) => 'currentRunId' in u || 'runTokensConsumed' in u)).toBe(false)
      expect(notices(state)).toHaveLength(1)
      expect(notices(state)[0].content).toContain('LLM logging')
    })

    it('leaves a room limited only by turns and time alone', async () => {
      const { state } = setUp({ budgetMaxTurns: 100, budgetMaxWallClockMs: Number.MAX_SAFE_INTEGER })
      settingsAre(settings({ logging: false }) as never)

      await handleAutonomousRoomTurn(baseJob() as never)

      expect(mockHandleSendMessage).toHaveBeenCalledTimes(1)
      expect(pauses(state)).toEqual([])
      expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
    })

    it('goes on once logging is on again', async () => {
      setUp({ budgetMaxTokens: 5_000 })
      settingsAre(settings({ logging: true }) as never)

      await handleAutonomousRoomTurn(baseJob() as never)

      expect(mockHandleSendMessage).toHaveBeenCalledTimes(1)
    })
  })

  describe('before the turn', () => {
    it.each([
      ['a token limit', { budgetMaxTokens: 5_000 }, undefined],
      ['a spending limit', { budgetEstimatedSpendCapUSD: 1 }, undefined],
      ['a daily token budget', {}, 10_000],
    ])('pauses a room with %s, with no model called, while the logs database is degraded (L378)', async (_label, chat, dailyTokenBudget) => {
      const { state, repos } = setUp({ ...chat, scheduleCron: '0 4 * * *' })
      repos.llmLogs = new LLMLogsRepository() as never
      settingsAre(settings({ dailyTokenBudget }) as never)

      await handleAutonomousRoomTurn(baseJob() as never)
      expectHeld(state)
    })

    it('pauses any room when the settings, and with them the daily budget, cannot be read (L378)', async () => {
      const { state } = setUp({ budgetMaxTurns: 100, scheduleCron: '0 4 * * *' })
      mockGetInstanceSettings.mockRejectedValue(new Error('disk I/O error'))

      await handleAutonomousRoomTurn(baseJob() as never)
      expectHeld(state)
    })

    /** Paused as it stood: resolved, so the pause is kept, and the same run goes on after Resume. */
    function expectHeld(state: ReturnType<typeof createBufferedRepos>['state']): void {
      expect(mockHandleSendMessage).not.toHaveBeenCalled()
      expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
      expect(state.chatUpdates).toEqual([{
        runState: 'paused',
        runStateMessage: 'budget:usage_unreadable',
        runPausedAt: expect.any(String),
        scheduleNextRunAt: expect.any(String),
      }])
      expect(notices(state)).toHaveLength(1)
      // Nobody spoke, so there is no last turn to speak of.
      expect(notices(state)[0].content).not.toContain('last turn is saved')
    }
  })

  describe('after the turn', () => {
    const failsAfterTurn = (
      repos: ReturnType<typeof createBufferedRepos>['repos'],
      method: 'getTotalTokenUsageForRun' | 'getUsageByModelForRun' | 'getAutonomousTokenUsageSince',
    ) => mockHandleSendMessage.mockImplementation(async () => {
      repos.llmLogs[method] = jest.fn(READ_FAILED) as never
      return drainableStream() as never
    })

    it.each([
      ['token sum', 'getTotalTokenUsageForRun', { budgetMaxTokens: 5_000 }, undefined],
      ['spend sum', 'getUsageByModelForRun', { budgetEstimatedSpendCapUSD: 1 }, undefined],
      ['daily sum', 'getAutonomousTokenUsageSince', {}, 10_000],
    ] as const)('pauses the run and keeps the turn when the %s fails', async (_label, method, chat, dailyTokenBudget) => {
      const { state, repos } = setUp(chat)
      settingsAre(settings({ dailyTokenBudget }) as never)
      failsAfterTurn(repos, method)

      await handleAutonomousRoomTurn(baseJob() as never)

      // Resolved, so the job's writes (the reply among them) are kept.
      expect(state.chatUpdates).toContainEqual(expect.objectContaining({ runTurnsConsumed: 6, runTokensConsumed: 1000 }))
      expect(pauses(state)).toEqual([
        expect.objectContaining({ runStateMessage: 'budget:usage_unreadable', runPausedAt: expect.any(String) }),
      ])
      expect(notices(state)).toHaveLength(1)
      expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
    })

    it('goes on in a room limited only by turns, keeping the count it had', async () => {
      const { state, repos } = setUp({ budgetMaxTurns: 100 })
      failsAfterTurn(repos, 'getTotalTokenUsageForRun')

      await handleAutonomousRoomTurn(baseJob() as never)

      expect(state.chatUpdates).toContainEqual(expect.objectContaining({ runTurnsConsumed: 6, runTokensConsumed: 1000 }))
      expect(pauses(state)).toEqual([])
      expect(mockEnqueueAutonomousRoomTurn).toHaveBeenCalledTimes(1)
    })

    it('does not write over a pause the operator pressed during the turn', async () => {
      const { state, repos } = setUp({ budgetMaxTokens: 5_000 })
      mockHandleSendMessage.mockImplementation(async () => {
        repos.llmLogs.getTotalTokenUsageForRun = jest.fn(READ_FAILED) as never
        state.committed.runState = 'paused'
        state.committed.runStateMessage = 'manual:paused'
        return drainableStream() as never
      })

      await handleAutonomousRoomTurn(baseJob() as never)

      expect(pauses(state)).toEqual([])
      expect(notices(state)).toEqual([])
      expect(state.chatUpdates).toContainEqual(expect.objectContaining({ runTurnsConsumed: 6 }))
      expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
    })

    it.each([
      ['the turn', 1],
      ['the count', 2],
    ])('keeps the reply, and leaves the run to the scheduler, when the room cannot be read after %s', async (_label, failing) => {
      const { repos } = setUp({ budgetMaxTurns: 100 })
      mockHandleSendMessage.mockImplementation(async () => {
        const read = repos.chats.findById
        let reads = 0
        repos.chats.findById = jest.fn(async () => {
          if (++reads === failing) throw readError('chats')
          return read()
        }) as never
        return drainableStream() as never
      })

      // Resolved, so the job's writes (the reply among them) are kept.
      await handleAutonomousRoomTurn(baseJob() as never)

      expect(repos.chats.findById).toHaveBeenCalledTimes(failing)
      expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
    })
  })
})

describe('handleAutonomousRoomTurn — a pause and the end of a run', () => {
  const NEAR_END = 2
  const GRACE = 4

  /**
   * A room as the job child has it: reads answer the committed row, and writes
   * wait in `updates` for the end of the job. `row` is changed by a test where
   * the operator acts in the server meanwhile.
   */
  const roomInHand = (overrides: Record<string, unknown>) => {
    const row: Record<string, unknown> = baseChat(overrides)
    const updates: Array<Record<string, unknown>> = []
    const notices: unknown[] = []
    const repos = useFakeRepositories({
      chats: {
        findById: async () => ({ ...row }) as never,
        getMessages: async () => [],
        update: async (_id, patch) => { updates.push({ ...patch }); return null },
        addMessage: async (_id, message) => { notices.push((message as { systemKind?: string }).systemKind); return message },
      },
      llmLogs: {
        getTotalTokenUsageForRun: async () => ({ totalTokens: 0 }) as never,
        getAutonomousTokenUsageSince: async () => ({ totalTokens: 0 }) as never,
      },
    })
    return { row, updates, notices, repos, states: () => updates.filter((u) => 'runState' in u) }
  }
  const dailyBudget = (dailyTokenBudget: number) => {
    const defaults = defaultInstanceSettings()
    settingsAre({ ...defaults, autonomousRoomSettings: { ...defaults.autonomousRoomSettings, dailyTokenBudget } } as never)
  }
  /** What happens while the turn is being written. */
  const duringTurn = (act: () => void) => mockHandleSendMessage.mockImplementationOnce(async () => {
    act()
    return drainableStream() as never
  })

  it('stamps the pause when the daily budget is reached after a turn (L121)', async () => {
    dailyBudget(10_000)
    const { repos, notices, states } = roomInHand({ runMilestonesAnnounced: NEAR_END })
    duringTurn(() => repos.mocks.llmLogs.getAutonomousTokenUsageSince.mockResolvedValue({ totalTokens: 10_500 } as never))

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(states()).toEqual([{
      runState: 'paused', runStateMessage: 'budget:tokens_user_daily', runEndedAt: expect.any(String), runPausedAt: expect.any(String),
    }])
    expect(notices).toEqual(['autonomous-room-paused'])
  })

  it('stamps no pause on a run that is over', async () => {
    const { states } = roomInHand({ runTurnsConsumed: 7, budgetMaxTurns: 8, runMilestonesAnnounced: NEAR_END })

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(states()).toEqual([{
      runState: 'budgetExhausted', runStateMessage: 'budget:turns', runEndedAt: expect.any(String), runPausedAt: null,
    }])
  })

  it.each([
    ['the turn that spends the budget', { runMilestonesAnnounced: NEAR_END }],
    ['a turn that would earn the company one last word', { runMilestonesAnnounced: 0 }],
  ])('leaves a room paused during %s as it is, with no notice (L142)', async (_label, mask) => {
    const { row, updates, notices } = roomInHand({ runTurnsConsumed: 7, budgetMaxTurns: 8, ...mask })
    duringTurn(() => { row.runState = 'paused' })

    await handleAutonomousRoomTurn(baseJob() as never)

    // The turn was taken, so it counts, and the run worked until its end.
    expect(updates).toEqual([{ runTurnsConsumed: 8, runTokensConsumed: 1000, runPausedAt: expect.any(String) }])
    expect(notices).toEqual([])
    expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
  })

  it('does not give a second last turn after a pause during the first', async () => {
    const room = { runTurnsConsumed: 8, budgetMaxTurns: 8, runMilestonesAnnounced: GRACE }
    const first = roomInHand(room)
    duringTurn(() => { first.row.runState = 'paused' })
    await handleAutonomousRoomTurn(baseJob() as never)
    expect(first.states()).toEqual([])

    // Resumed: the limit is still spent, and the last word has been said.
    const resumed = roomInHand(Object.assign({ ...room }, ...first.updates))
    mockHandleSendMessage.mockClear()
    await handleAutonomousRoomTurn(baseJob() as never)

    expect(mockHandleSendMessage).not.toHaveBeenCalled()
    expect(resumed.states()).toEqual([expect.objectContaining({ runState: 'budgetExhausted' })])
  })

  it.each([
    ['a pause', { runState: 'paused' }, [{ runTurnsConsumed: 6, runTokensConsumed: 1000, runPausedAt: expect.any(String) }]],
    ['a stop', { runState: 'stopped', currentRunId: 'run-stopped' }, []],
    ['a new run', { runState: 'running', currentRunId: 'run-B', runTurnsConsumed: 0 }, []],
  ])('lets %s stand that came while the use was being counted, when a later count fails', async (_label, meanwhile, written) => {
    dailyBudget(10_000)
    const { row, repos, updates, notices } = roomInHand({})
    duringTurn(() => {
      repos.mocks.llmLogs.getTotalTokenUsageForRun.mockImplementation(async () => {
        Object.assign(row, meanwhile)
        return { totalTokens: 0 } as never
      })
      repos.failReads('llmLogs', 'getAutonomousTokenUsageSince')
    })

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(updates).toEqual(written)
    expect(notices).toEqual([])
    expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
  })

  it('goes by the limits and the schedule as they are when the count has failed', async () => {
    dailyBudget(10_000)
    const { row, repos, states } = roomInHand({})
    duringTurn(() => {
      repos.mocks.llmLogs.getTotalTokenUsageForRun.mockImplementation(async () => {
        row.scheduleCron = '0 4 * * *'
        return { totalTokens: 0 } as never
      })
      repos.failReads('llmLogs', 'getAutonomousTokenUsageSince')
    })

    await handleAutonomousRoomTurn(baseJob() as never)

    expect(states()).toEqual([expect.objectContaining({
      runState: 'paused', runStateMessage: 'budget:usage_unreadable', scheduleNextRunAt: expect.any(String),
    })])
  })

  describe.each(['budgetExhausted', 'error'])('a run that is over (%s)', (runState) => {
    it('takes no turn from a job that was left waiting', async () => {
      const { updates } = roomInHand({ runState })

      await handleAutonomousRoomTurn(baseJob() as never)

      expect(mockHandleSendMessage).not.toHaveBeenCalled()
      expect(updates).toEqual([])
      expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
    })

    it('stays as it is when it ended during the turn: no nudge and no next turn', async () => {
      // Turn 5 of 10 would bring the halfway nudge.
      const { row, updates, notices } = roomInHand({ runTurnsConsumed: 4, budgetMaxTurns: 10 })
      duringTurn(() => { row.runState = runState })

      await handleAutonomousRoomTurn(baseJob() as never)

      expect(updates).toEqual([{ runTurnsConsumed: 5, runTokensConsumed: 1000 }])
      expect(notices).toEqual([])
      expect(mockEnqueueAutonomousRoomTurn).not.toHaveBeenCalled()
    })

    it('stays as it is when the turn then fails', async () => {
      const { row, updates } = roomInHand({})
      mockHandleSendMessage.mockImplementationOnce(async () => {
        row.runState = runState
        throw new Error('network')
      })

      await handleAutonomousRoomTurn(baseJob() as never)

      expect(updates).toEqual([])
    })
  })
})
