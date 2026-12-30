/**
 * The tool executor hands the turn's or run's stop signal to the plugin tool
 * registry, and skips the second owner lookup (`formatToolResults`) when a
 * plugin tool call failed.
 */

import type { ToolExecutionResult, ToolPlugin } from '@quilltap/plugin-sdk'
import { executeToolCallWithContext, type ToolExecutionContext, type ToolResult } from '@/lib/chat/tool-executor'
import { runWithTurnControl, stopActiveTurns } from '@/lib/chat/turn-control'
import { allowRunsAfterUnlock, runStoppable, stopRunsForLock } from '@/lib/process/stoppable-runs'
import { toolRegistry } from '@/lib/plugins/tool-registry'
import { OPERATOR_TOOL_OFFER } from '@/lib/tools/effects'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/plugins/tool-configs', () => ({
  loadSavedToolConfigs: jest.fn(async () => new Map<string, Record<string, unknown>>()),
}))

const TOOL_NAME = 'tide_check'
const STOPPED_ERROR =
  `The tool '${TOOL_NAME}' was stopped before it answered. It may still have done its work, so check before running it again.`

const context: ToolExecutionContext = {
  chatId: 'chat-1',
  userId: 'user-1',
  toolOffer: OPERATOR_TOOL_OFFER,
}

function makePlugin(options: {
  getToolDefinitions?: jest.Mock
  executeByName: (
    toolName: string,
    input: Record<string, unknown>,
    ctx: unknown
  ) => Promise<ToolExecutionResult>
}): ToolPlugin {
  const getToolDefinitions =
    options.getToolDefinitions ??
    jest.fn(async () => [
      {
        type: 'function' as const,
        function: {
          name: TOOL_NAME,
          description: 'Checks the harbor tide tables',
          parameters: { type: 'object', properties: {}, required: [] },
        },
      },
    ])

  return {
    metadata: {
      toolName: 'tide_tables',
      displayName: 'Tide tables',
      description: 'Harbor tide tables',
      category: 'utility',
    },
    getToolDefinitions,
    executeByName: options.executeByName,
    validateInput: () => true,
    formatResults: (result: ToolExecutionResult) => JSON.stringify(result),
  } as unknown as ToolPlugin
}

beforeEach(() => {
  jest.clearAllMocks()
  toolRegistry.reset()
})

afterEach(() => {
  toolRegistry.reset()
})

describe('plugin tool execution and stop signals', () => {
  it("ends a hung plugin tool call when the person presses Stop", async () => {
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    let settlePlugin!: (result: ToolExecutionResult) => void

    toolRegistry.registerPlugin(
      makePlugin({
        executeByName: () => {
          markStarted()
          return new Promise<ToolExecutionResult>((resolve) => {
            settlePlugin = resolve
          })
        },
      })
    )

    let outcome: ToolResult | undefined
    const run = runWithTurnControl('chat-1', async () => {
      const result = await executeToolCallWithContext({ name: TOOL_NAME, arguments: {} }, context)
      outcome = result
      return result
    })

    try {
      await started
      const stopResult = await stopActiveTurns('chat-1', { settleTimeoutMs: 1_000 })

      expect(stopResult).toEqual({ stopped: 1, settled: true })
      expect(outcome).toMatchObject({
        toolName: TOOL_NAME,
        success: false,
        result: null,
        error: STOPPED_ERROR,
      })
    } finally {
      settlePlugin({ success: true, result: { late: true } })
      await run
    }
  })

  it('ends a hung plugin tool call when the instance locks', async () => {
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    let settlePlugin!: (result: ToolExecutionResult) => void

    toolRegistry.registerPlugin(
      makePlugin({
        executeByName: () => {
          markStarted()
          return new Promise<ToolExecutionResult>((resolve) => {
            settlePlugin = resolve
          })
        },
      })
    )

    let ended = false
    let outcome: ToolResult | undefined
    const run = runStoppable('run-tool', async () => {
      const result = await executeToolCallWithContext({ name: TOOL_NAME, arguments: {} }, context)
      outcome = result
      ended = true
      return result
    })

    try {
      await started
      await stopRunsForLock(1_000)

      expect(ended).toBe(true)
      expect(outcome).toMatchObject({
        toolName: TOOL_NAME,
        success: false,
        result: null,
        error: STOPPED_ERROR,
      })
    } finally {
      settlePlugin({ success: true, result: { late: true } })
      await run
      allowRunsAfterUnlock()
    }
  })

  it('does not look up the plugin a second time when a plugin tool call fails', async () => {
    const getToolDefinitions = jest.fn(async () => [
      {
        type: 'function' as const,
        function: {
          name: TOOL_NAME,
          description: 'Checks the harbor tide tables',
          parameters: { type: 'object', properties: {}, required: [] },
        },
      },
    ])

    toolRegistry.registerPlugin(
      makePlugin({
        getToolDefinitions,
        executeByName: async () => ({
          success: false,
          error: 'The harbor office is closed',
        }),
      })
    )

    const result = await executeToolCallWithContext({ name: TOOL_NAME, arguments: {} }, context)

    expect(result).toMatchObject({
      toolName: TOOL_NAME,
      success: false,
      result: null,
      error: 'The harbor office is closed',
    })
    expect(getToolDefinitions).toHaveBeenCalledTimes(1)
  })
})
