/**
 * Unit tests for the one-shot Brahma engine (`runBrahmaQuery`) — the isolated
 * console answer that backs the Brahma pseudocharacter when consulted as a Carina
 * answerer from a Salon.
 *
 * Construction-level checks with the heavy collaborators mocked. The invariants
 * under test: a `[system, user]`-only slate (NEVER the Salon transcript), the
 * Brahma tool flags (no ask_carina, no workspace tools, memory-less search, SQL
 * on), tool execution at the operator surface, accumulated-answer return, and a
 * clean `no-profile` failure.
 */

import { askedFromNote, runBrahmaQuery } from '../one-shot.service'

jest.mock('@/lib/plugins/provider-validation', () => ({
  requiresApiKey: jest.fn(() => false),
  acceptsApiKey: jest.fn(() => false),
}))
// The connection's key rule reads the catalogue (#635): a keyless provider here.
jest.mock('@/lib/plugins/provider-catalogue', () => ({
  ...jest.requireActual('@/lib/plugins/provider-catalogue'),
  providerConfigRequirements: jest.fn(() => ({ requiresApiKey: false })),
}))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  buildTools: jest.fn(),
  streamMessage: jest.fn(),
}))
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  processToolCalls: jest.fn(),
  detectToolCallsInResponse: jest.fn(),
}))
jest.mock('@/lib/services/chat-message/pseudo-tool.service', () => ({
  buildNativeToolSystemInstructions: jest.fn(() => 'NATIVE'),
  checkShouldUseTextBlockTools: jest.fn(() => false),
  buildTextBlockSystemInstructions: jest.fn(() => 'TEXTBLOCK'),
  parseTextBlocksFromResponse: jest.fn(() => []),
  stripTextBlockMarkersFromResponse: jest.fn((s: string) => s),
}))
jest.mock('@/lib/tools', () => ({
  hasTextBlockMarkers: jest.fn(() => false),
}))
jest.mock('@/lib/services/chat-message/agent-mode-resolver.service', () => ({
  buildAgentModeInstructions: jest.fn(() => 'AGENT'),
  buildForceFinalMessage: jest.fn(() => 'FORCE FINAL'),
  extractSubmitFinalResponseFromText: jest.fn((s: string) => s),
}))
jest.mock('@/lib/brahma-console/system-prompt-builder', () => ({
  buildBrahmaSystemPrompt: jest.fn(() => 'BRAHMA_SYS'),
}))
jest.mock('@/lib/services/console-engine/loop-guard', () => ({
  normalizeToolCallSignature: jest.fn(() => 'sig'),
  // The research guards are exercised in loop-guard.test.ts; off here.
  researchGuardFor: jest.fn(() => null),
}))
jest.mock('../inline-profile', () => ({
  resolveInlineBrahmaConnectionProfile: jest.fn(),
}))
jest.mock('../turn-budget', () => ({
  resolveBrahmaMaxAgentTurns: jest.fn().mockResolvedValue(25),
}))

import { buildTools, streamMessage } from '@/lib/services/chat-message/streaming.service'
import { processToolCalls, detectToolCallsInResponse } from '@/lib/services/chat-message/tool-execution.service'
import { resolveInlineBrahmaConnectionProfile } from '../inline-profile'
import { resolveBrahmaMaxAgentTurns } from '../turn-budget'
import { listAgentRuns, __resetAgentRunsForTests } from '@/lib/agent-runs/registry'
import { encodeFrame } from '@/lib/chat/stream-frames'

// The agent-run registry is real; only its announcements are stubbed.
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))

const MOCK_PROFILE = {
  id: 'conn-1',
  provider: 'anthropic',
  modelName: 'claude-haiku',
  apiKeyId: null,
  allowWebSearch: false,
}

const REPOS = {} as never

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(resolveInlineBrahmaConnectionProfile).mockResolvedValue(MOCK_PROFILE as never)
  jest.mocked(buildTools).mockResolvedValue({
    tools: [{ function: { name: 'run_sql' } }],
    modelSupportsNativeTools: true,
    useNativeWebSearch: false,
  } as never)
  jest.mocked(detectToolCallsInResponse).mockReturnValue([])
  jest.mocked(processToolCalls).mockResolvedValue({ toolMessages: [], generatedImagePaths: [] } as never)
  jest.mocked(streamMessage).mockImplementation(async function* () {
    yield { content: 'Tables: foo, bar.' }
    yield { done: true, rawResponse: {} }
  } as never)
})

describe('runBrahmaQuery', () => {
  it('returns no-profile when there is no resolvable connection profile', async () => {
    jest.mocked(resolveInlineBrahmaConnectionProfile).mockResolvedValue(null as never)
    const result = await runBrahmaQuery({ repos: REPOS, userId: 'u1', chatId: 'c1', question: 'hi' })
    expect(result).toEqual({ ok: false, detail: 'no-profile' })
    expect(streamMessage).not.toHaveBeenCalled()
  })

  it.each([[null, true], ['stop', undefined]])('says whether the answer may be missing its ending: finish reason %s (#1107)', async (finish_reason, marked) => {
    jest.mocked(resolveInlineBrahmaConnectionProfile).mockResolvedValue({ ...MOCK_PROFILE, provider: 'OPENROUTER' } as never)
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { content: 'Tables: foo, b' }
      yield { done: true, rawResponse: { choices: [{ finish_reason }] } }
    } as never)
    const result = await runBrahmaQuery({ repos: REPOS, userId: 'u1', chatId: 'c1', question: 'hi' })
    expect(result).toEqual({ ok: true, answer: 'Tables: foo, b', ...(marked ? { endedWithoutReason: true } : {}) })
  })

  it('sends only [system, user] — never the Salon transcript', async () => {
    await runBrahmaQuery({ repos: REPOS, userId: 'u1', chatId: 'c1', question: 'what tables exist?' })
    const streamArgs = jest.mocked(streamMessage).mock.calls[0][0] as unknown as {
      messages: Array<{ role: string; content: string }>
    }
    expect(streamArgs.messages).toHaveLength(2)
    expect(streamArgs.messages[0]).toMatchObject({ role: 'system', content: 'BRAHMA_SYS' })
    expect(streamArgs.messages[1]).toMatchObject({ role: 'user', content: 'what tables exist?' })
  })

  it('prefixes the question with where it was asked — title and id, never the transcript', async () => {
    const repos = { chats: { findById: jest.fn().mockResolvedValue({ id: 'c1', title: 'The Lantern', chatType: 'salon' }) } } as never
    await runBrahmaQuery({ repos, userId: 'u1', chatId: 'c1', question: 'what is Riya carrying?' })
    const streamArgs = jest.mocked(streamMessage).mock.calls[0][0] as unknown as {
      messages: Array<{ role: string; content: string }>
    }
    expect(streamArgs.messages).toHaveLength(2)
    const content = streamArgs.messages[1].content
    expect(content).toContain('"The Lantern" (c1)')
    expect(content).toContain('lookup_chat_state')
    expect(content.endsWith('what is Riya carrying?')).toBe(true)
  })

  it('builds tools with the Brahma flags (no ask_carina / no workspace / no memory search / SQL on)', async () => {
    await runBrahmaQuery({ repos: REPOS, userId: 'u1', chatId: 'c1', question: 'q' })
    const [options] = jest.mocked(buildTools).mock.calls[0]
    expect(options).toMatchObject({
      agentModeEnabled: true,
      canManageInventory: false, // no inventory_* tools
      docToolsMode: 'full',
      askCarinaEnabled: false, // recursion guard
      includeWorkspaceTools: false,
      excludeMemorySearch: true,
      sqlAccess: true,
    })
  })

  it('returns the accumulated answer when the model replies without tools', async () => {
    const result = await runBrahmaQuery({ repos: REPOS, userId: 'u1', chatId: 'c1', question: 'q' })
    expect(result).toEqual({ ok: true, answer: 'Tables: foo, bar.' })
  })

  it('executes tools at the operator surface', async () => {
    jest
      .mocked(streamMessage)
      .mockImplementationOnce(async function* () {
        yield { done: true, rawResponse: { tool: true } }
      } as never)
      .mockImplementationOnce(async function* () {
        yield { content: 'Two tables.' }
        yield { done: true, rawResponse: {} }
      } as never)
    jest
      .mocked(detectToolCallsInResponse)
      .mockReturnValueOnce([{ name: 'run_sql', arguments: { sql: 'select 1' }, callId: 'c1' }] as never)
      .mockReturnValueOnce([] as never)
    jest.mocked(processToolCalls).mockResolvedValue({
      toolMessages: [{ toolName: 'run_sql', success: true, content: 'rows', callId: 'c1' }],
      generatedImagePaths: [],
    } as never)

    const result = await runBrahmaQuery({ repos: REPOS, userId: 'u1', chatId: 'c1', question: 'q' })

    expect(result).toEqual({ ok: true, answer: 'Two tables.' })
    const toolCtx = jest.mocked(processToolCalls).mock.calls[0][1] as { operatorSurface?: boolean }
    expect(toolCtx.operatorSurface).toBe(true)
  })

  it('returns an empty-response failure when the model produces nothing', async () => {
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { done: true, rawResponse: {} }
    } as never)
    const result = await runBrahmaQuery({ repos: REPOS, userId: 'u1', chatId: 'c1', question: 'q' })
    expect(result).toEqual({ ok: false, detail: 'empty response' })
  })

  it('salvages a partial answer from tool data when the turn budget is exhausted (Bug 47)', async () => {
    // Budget of 2: turn 1 runs a tool; turn 2 is the forced-final turn (runs no
    // tools) and the model answers it with another tool call, not a final
    // response — so the accumulated prose is empty.
    jest.mocked(resolveBrahmaMaxAgentTurns).mockResolvedValue(2)
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { done: true, rawResponse: { tool: true } }
    } as never)
    jest.mocked(detectToolCallsInResponse).mockReturnValue(
      [{ name: 'run_sql', arguments: { sql: 'select 1' }, callId: 'c1' }] as never,
    )
    jest.mocked(processToolCalls).mockResolvedValue({
      toolMessages: [{ toolName: 'run_sql', success: true, content: 'rows: 7', callId: 'c1' }],
      generatedImagePaths: [],
    } as never)

    const result = await runBrahmaQuery({ repos: REPOS, userId: 'u1', chatId: 'c1', question: 'q' })

    // Rather than a bare failure after spending real budget, the caller gets an
    // explanatory answer that folds in the last tool result.
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.answer).toContain('2-turn budget')
      expect(result.answer).toContain('rows: 7')
    }
  })
})

describe('runBrahmaQuery — the agent run', () => {
  afterEach(() => __resetAgentRunsForTests())

  it('shows Brahma at work in the asking chat while the query runs, and not after', async () => {
    let during: ReturnType<typeof listAgentRuns> = []
    jest.mocked(streamMessage).mockImplementationOnce(async function* () {
      during = listAgentRuns('c1')
      yield { content: 'Tables: foo, bar.' }
      yield { done: true, rawResponse: {} }
    } as never)

    await runBrahmaQuery({ repos: REPOS, userId: 'u1', chatId: 'c1', question: 'what tables exist?' })

    expect(during).toHaveLength(1)
    expect(during[0]).toMatchObject({ scope: 'c1', kind: 'brahma', actor: 'Brahma' })
    expect(listAgentRuns('c1')).toEqual([])
  })

  it('runs its tools through the run\'s controller and encoder, and logs its reasoning', async () => {
    let afterTools: ReturnType<typeof listAgentRuns> = []
    jest
      .mocked(streamMessage)
      .mockImplementationOnce(async function* () {
        yield { reasoningContent: 'I should count the tables.' }
        yield { done: true, rawResponse: { tool: true } }
      } as never)
      .mockImplementationOnce(async function* () {
        afterTools = listAgentRuns('c1')
        yield { content: 'Two tables.' }
        yield { done: true, rawResponse: {} }
      } as never)
    jest
      .mocked(detectToolCallsInResponse)
      .mockReturnValueOnce([{ name: 'run_sql', arguments: { sql: 'select 1' }, callId: 'c1' }] as never)
      .mockReturnValueOnce([] as never)
    jest.mocked(processToolCalls).mockImplementationOnce(async (calls, _context, controller, encoder) => {
      controller.enqueue(
        encodeFrame(encoder, {
          kind: 'toolsDetected',
          names: calls.map((c) => c.name),
          arguments: calls.map((c) => c.arguments),
        }),
      )
      return { toolMessages: [{ toolName: 'run_sql', success: true, content: 'rows', callId: 'c1' }], generatedImagePaths: [] } as never
    })

    await runBrahmaQuery({ repos: REPOS, userId: 'u1', chatId: 'c1', question: 'q' })

    expect(afterTools[0].reasoning).toBe('I should count the tables.')
    expect(afterTools[0].toolCalls).toEqual([{ name: 'run_sql', arguments: { sql: 'select 1' }, pending: true }])
  })

  it('ends the run when the query fails', async () => {
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { done: true, rawResponse: {} }
    } as never)

    const result = await runBrahmaQuery({ repos: REPOS, userId: 'u1', chatId: 'c1', question: 'q' })

    expect(result.ok).toBe(false)
    expect(listAgentRuns('c1')).toEqual([])
  })
})

describe('askedFromNote', () => {
  it('names a Salon or autonomous conversation', () => {
    expect(askedFromNote({ id: 'x', title: 'T', chatType: 'salon' })).toContain('"T" (x)')
    expect(askedFromNote({ id: 'x', title: '', chatType: 'autonomous' })).toContain('"Untitled" (x)')
    expect(askedFromNote({ id: 'x', title: 'T', chatType: null })).not.toBeNull()
  })

  it('is null for a non-conversation or a missing chat', () => {
    expect(askedFromNote(null)).toBeNull()
    expect(askedFromNote({ id: 'x', title: 'T', chatType: 'brahma' })).toBeNull()
    expect(askedFromNote({ id: 'x', title: 'T', chatType: 'help' })).toBeNull()
  })
})
