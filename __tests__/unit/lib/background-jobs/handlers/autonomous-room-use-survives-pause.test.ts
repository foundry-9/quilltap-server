/**
 * A run that was paused by a restart or by a turn that could not be saved goes
 * on under a new run id, and what it had used still counts against its limits
 * (L378). The turn handler, the room service and the LLM logs repository are
 * the real ones, and the logs are in SQLite.
 */

import path from 'path'
import type { Database as DatabaseType } from 'better-sqlite3'

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})

let mockDb: DatabaseType
let mockFailure: Error | null = null
jest.mock('@/lib/database/backends/sqlite/llm-logs-guard', () => ({
  requireLLMLogsDb: () => {
    if (mockFailure) throw mockFailure
    return mockDb
  },
}))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/services/chat-message/orchestrator.service', () => ({ handleSendMessage: jest.fn() }))
jest.mock('@/lib/chat/turn-manager', () => ({
  selectNextSpeaker: jest.fn(() => ({ nextSpeakerId: 'p1', reason: 'next', cycleComplete: false })),
  calculateTurnStateFromHistory: jest.fn(() => ({})),
  loadRoomCharacters: jest.fn(async () => new Map()),
  resolveCycleOrder: jest.fn(async () => []),
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueAutonomousRoomTurn: jest.fn(async () => 'job-next') }))
jest.mock('@/lib/chat/context-summary', () => ({ checkAndGenerateSummaryIfNeeded: jest.fn() }))
// A dollar for a thousand tokens.
jest.mock('@/lib/services/cost-estimation.service', () => ({
  estimateRunSpendUSD: jest.fn(async (rows: Array<{ promptTokens: number; completionTokens: number }>) => ({
    spendUSD: rows.reduce((sum, row) => sum + row.promptTokens + row.completionTokens, 0) / 1000,
    unpricedModels: [],
  })),
}))

import { getAutonomousRunId } from '@/lib/background-jobs/autonomous-run-context'
import { handleAutonomousRoomTurn } from '@/lib/background-jobs/handlers/autonomous-room-turn'
import { LLMLogsRepository } from '@/lib/database/repositories/llm-logs.repository'
import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings'
import {
  reconcileAutonomousRunsAtStartup,
  reconcileFailedAutonomousTurn,
  resumeAutonomousRoom,
} from '@/lib/services/chat-message/autonomous-room.service'
import { UUIDSchema } from '@/lib/schemas/common.types'
import { handleSendMessage } from '@/lib/services/chat-message/orchestrator.service'
import { useFakeRepositories, type Stubs } from '../../../../helpers/fake-repositories'
import { sqliteError } from '../../../../helpers/sqlite-fault'

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const ROOM = '44444444-4444-4444-8444-444444444444'
const TWIN = '55555555-5555-4555-8555-555555555555'
const RUN = '66666666-6666-4666-8666-666666666666'

let logs: LLMLogsRepository
let room: Record<string, unknown>
let updateFails: boolean

const used = (chatId: string | null, runId: string | null, tokens: number) =>
  logs.create({
    type: 'CHAT_MESSAGE', provider: 'openai', modelName: 'm', chatId, autonomousRunId: runId,
    request: { messageCount: 1, messages: [], temperature: null, maxTokens: null, toolCount: 0 },
    response: { content: 'Hello', contentLength: 5, error: null },
    usage: { promptTokens: tokens, completionTokens: 0, totalTokens: tokens },
  } as never)

/** The real repository's methods that a pause, a resume and a turn call. */
const realLogs = (): Stubs['llmLogs'] => ({
  updateRunIdForChat: (...args) => logs.updateRunIdForChat(...args),
  getTotalTokenUsageForRun: (...args) => logs.getTotalTokenUsageForRun(...args),
  getUsageByModelForRun: (...args) => logs.getUsageByModelForRun(...args),
  getAutonomousTokenUsageSince: (...args) => logs.getAutonomousTokenUsageSince(...args),
})

/** The next turn job of the run the room holds, or of `runId`; the turn uses `tokens`. */
async function takeTurn(tokens: number, runId = room.currentRunId): Promise<void> {
  jest.mocked(handleSendMessage).mockImplementationOnce(async () => {
    await used(ROOM, getAutonomousRunId(), tokens)
    return new ReadableStream({ start: (controller) => controller.close() }) as never
  })
  await handleAutonomousRoomTurn({ id: 'job', createdAt: '2026-12-28T00:00:00.000Z', payload: { chatId: ROOM, runId } } as never)
}

const PAUSES: Array<[string, () => Promise<unknown>]> = [
  ['a restart', () => reconcileAutonomousRunsAtStartup()],
  ['a turn that could not be saved', () => reconcileFailedAutonomousTurn({ chatId: ROOM, runId: room.currentRunId as string }, 'constraint failed')],
]

beforeEach(async () => {
  jest.clearAllMocks()
  jest.mocked(handleSendMessage).mockReset()
  mockFailure = null
  updateFails = false
  mockDb = new Database(':memory:')
  logs = new LLMLogsRepository()
  room = {
    id: ROOM, chatType: 'autonomous', runState: 'running', currentRunId: RUN,
    runStartedAt: '2026-12-28T00:00:00.000Z', runTurnsConsumed: 3, runTokensConsumed: 600, runSpendUSD: 0.6,
    // The near-end notice has been given, so reaching a limit ends the run at once.
    runMilestonesAnnounced: 3,
    participants: [{ id: 'p1', characterId: 'c1', type: 'CHARACTER', status: 'active', controlledBy: 'llm' }],
  }
  jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
  useFakeRepositories({
    chats: {
      findById: async () => ({ ...room }) as never,
      findAll: async () => [{ ...room }] as never,
      getMessages: async () => [],
      addMessage: async (_id, message) => message,
      update: async (_id, patch) => {
        if (updateFails) throw sqliteError('SQLITE_IOERR')
        return Object.assign(room, patch) as never
      },
    },
    connections: { findAll: async () => [] },
    backgroundJobs: { findAbsorbers: async () => [] },
    llmLogs: realLogs(),
  })
  await used(ROOM, RUN, 600)
})

afterEach(() => mockDb.close())

describe.each(PAUSES)('a run paused by %s and resumed', (_label, pause) => {
  it.each([
    ['token limit', { budgetMaxTokens: 1000 }, 'budget:tokens_room'],
    ['spending limit', { budgetEstimatedSpendCapUSD: 1 }, 'budget:spend'],
  ])('reaches its %s at the 400 it had left', async (_limit, cap, reason) => {
    Object.assign(room, cap)
    await pause()
    await resumeAutonomousRoom(ROOM, 'u1')
    await takeTurn(300)
    expect(room).toMatchObject({ runState: 'running', runTokensConsumed: 900 })
    await takeTurn(100)
    expect(room).toMatchObject({ runState: 'budgetExhausted', runStateMessage: reason, runTokensConsumed: 1000 })
  })

  it('still takes no turn from a job of the old run', async () => {
    await pause()
    await resumeAutonomousRoom(ROOM, 'u1')
    expect(room.currentRunId).not.toBe(RUN)
    expect(UUIDSchema.safeParse(room.currentRunId).success).toBe(true)
    await takeTurn(100, RUN)
    expect(handleSendMessage).not.toHaveBeenCalled()
  })
})

describe('what the pause moves', () => {
  it('leaves the count of another room that holds the same run id, as a restored copy does', async () => {
    await used(TWIN, RUN, 50)
    await reconcileAutonomousRunsAtStartup()
    await expect(logs.getTotalTokenUsageForRun(RUN)).resolves.toMatchObject({ totalTokens: 50 })
    await expect(logs.getTotalTokenUsageForRun(room.currentRunId as string)).resolves.toMatchObject({ totalTokens: 600 })
  })

  it('keeps two counts when a room and its restored copy are both paused', async () => {
    const rooms: Array<Record<string, unknown>> = [{ ...room }, { ...room, id: TWIN }]
    await used(TWIN, RUN, 600)
    useFakeRepositories({
      chats: {
        findAll: async () => rooms.map((r) => ({ ...r })) as never,
        update: async (id, patch) => Object.assign(rooms.find((r) => r.id === id)!, patch) as never,
      },
      llmLogs: realLogs(),
      backgroundJobs: { findAbsorbers: async () => [] },
    })
    await reconcileAutonomousRunsAtStartup()
    for (const { runState, currentRunId } of rooms) {
      expect(runState).toBe('paused')
      await expect(logs.getTotalTokenUsageForRun(currentRunId as string)).resolves.toMatchObject({ totalTokens: 600 })
    }
  })

  it('finds the count again when the pause itself was not saved the first time', async () => {
    updateFails = true
    await expect(reconcileAutonomousRunsAtStartup()).resolves.toEqual({ reconciledCount: 0 })
    expect(room).toMatchObject({ runState: 'running', currentRunId: RUN })
    updateFails = false
    await reconcileAutonomousRunsAtStartup()
    await expect(logs.getTotalTokenUsageForRun(room.currentRunId as string)).resolves.toMatchObject({ totalTokens: 600 })
  })

  it('pauses the room and keeps its run id when the logs cannot be written', async () => {
    mockFailure = sqliteError('SQLITE_IOERR')
    await reconcileAutonomousRunsAtStartup()
    expect(room).toMatchObject({ runState: 'paused', runStateMessage: 'restart:interrupted', currentRunId: RUN })
    await expect(logs.updateRunIdForChat(ROOM, RUN, TWIN)).rejects.toBe(mockFailure)
  })
})
