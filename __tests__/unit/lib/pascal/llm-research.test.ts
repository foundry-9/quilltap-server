/**
 * The researched consult — the loop wrapper behind a custom tool's
 * `llm.research`.
 *
 * What this file holds: reach becomes a research scope and nothing else
 * (`instance` is the operator surface and never a pool; `chat` is a pool and
 * never the operator surface); the researcher reads and never writes; the
 * model is Brahma's inline profile with the Concierge's reroute; the budget is
 * capped; and every failure — no profile, no key, a refused scope, a model
 * error, an abort, an empty answer, a salvage — becomes `{ ok: false, reason }`
 * rather than a throw or a posted mess.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/chat/turn-control', () => ({
  currentTurnStopSignal: jest.fn(() => undefined),
  currentTurnKeepAlive: jest.fn(() => undefined),
}))
jest.mock('@/lib/chat/speaker-names', () => ({
  ...jest.requireActual('@/lib/chat/speaker-names'),
  loadSpeakerNames: jest.fn(async () => new Map([['seat-riya', 'Riya'], ['seat-marcus', 'Marcus']])),
}))
jest.mock('@/lib/mount-index/tiered-mount-pool', () => ({ resolveTieredMountPool: jest.fn() }))
jest.mock('@/lib/mount-index/reach', () => ({ resolveCastPool: jest.fn() }))
jest.mock('@/lib/research/scope', () => ({
  ...jest.requireActual('@/lib/research/scope'),
  storesInScope: jest.fn(async () => [{ id: 'm1' }, { id: 'm2' }]),
}))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({ buildTools: jest.fn(), streamMessage: jest.fn() }))
jest.mock('@/lib/services/agent-loop/one-shot-loop', () => ({
  buildOneShotToolInstructions: jest.fn(() => 'TOOL INSTRUCTIONS'),
  runOneShotToolLoop: jest.fn(),
}))
jest.mock('@/lib/services/api-key.service', () => ({
  resolveConnectionProfileApiKey: jest.fn(),
  describeProfileApiKeyFailure: jest.fn((failure: { reason: string }) => `key: ${failure.reason}`),
}))
jest.mock('@/lib/services/brahma-console/inline-profile', () => ({
  resolveInlineBrahmaConnectionProfile: jest.fn(),
  resolveBrahmaConnectionProfileForProject: jest.fn(),
}))
jest.mock('@/lib/services/brahma-console/turn-budget', () => ({ resolveBrahmaMaxAgentTurns: jest.fn() }))
jest.mock('@/lib/brahma-console/brahma-sql-prompt', () => ({ BRAHMA_SQL_PROMPT: 'SQL PROMPT' }))
jest.mock('@/lib/concierge/chat-override', () => ({ shouldUseUncensoredRoute: jest.fn(() => false) }))
jest.mock('@/lib/services/dangerous-content/provider-routing.service', () => ({
  resolveProviderForDangerousContent: jest.fn(),
}))
jest.mock('@/lib/concierge/resolver', () => ({
  resolveConciergeSettings: jest.fn(() => ({ routeDirect: true, source: 'chat' })),
}))
jest.mock('@/lib/tools/handlers/doc-edit/shared', () => ({
  actingCharacterIsOpaqueToVaults: jest.fn(),
  collectPeerCharacterIdsForReads: jest.fn(),
}))
jest.mock('@/lib/wardrobe/turn-containers', () => ({ newWardrobeTurnContainers: jest.fn(() => ({})) }))

import {
  researchConsult,
  resolveConsultReach,
  INSTANCE_REACH_OPERATOR_ONLY,
  RESEARCH_CONSULT_MAX_TURNS,
  RESEARCH_CONSULT_TIMEOUT_MS,
  consultViewSeat,
} from '@/lib/pascal/llm-research'
import { getRepositories } from '@/lib/repositories/factory'
import { listAgentRuns, __resetAgentRunsForTests } from '@/lib/agent-runs/registry'
import { WORKBENCH_AGENT_RUN_SCOPE } from '@/lib/agent-runs/types'
import { currentTurnKeepAlive, currentTurnStopSignal } from '@/lib/chat/turn-control'
import { resolveTieredMountPool } from '@/lib/mount-index/tiered-mount-pool'
import { resolveCastPool } from '@/lib/mount-index/reach'
import { resolveResearchScope, storesInScope } from '@/lib/research/scope'
import { buildTools, streamMessage } from '@/lib/services/chat-message/streaming.service'
import { buildOneShotToolInstructions, runOneShotToolLoop } from '@/lib/services/agent-loop/one-shot-loop'
import { resolveConnectionProfileApiKey } from '@/lib/services/api-key.service'
import {
  resolveBrahmaConnectionProfileForProject,
  resolveInlineBrahmaConnectionProfile,
} from '@/lib/services/brahma-console/inline-profile'
import { resolveBrahmaMaxAgentTurns } from '@/lib/services/brahma-console/turn-budget'
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override'
import { resolveProviderForDangerousContent } from '@/lib/services/dangerous-content/provider-routing.service'
import { actingCharacterIsOpaqueToVaults, collectPeerCharacterIdsForReads } from '@/lib/tools/handlers/doc-edit/shared'

const mockRepos = getRepositories as jest.Mock
const mockTierPool = resolveTieredMountPool as jest.Mock
const mockCastPool = resolveCastPool as jest.Mock
const mockBuildTools = buildTools as jest.Mock
const mockInstructions = buildOneShotToolInstructions as jest.Mock
const mockLoop = runOneShotToolLoop as jest.Mock
const mockKey = resolveConnectionProfileApiKey as jest.Mock
const mockInlineProfile = resolveInlineBrahmaConnectionProfile as jest.Mock
const mockProjectProfile = resolveBrahmaConnectionProfileForProject as jest.Mock
const mockTurns = resolveBrahmaMaxAgentTurns as jest.Mock
const mockUncensoredRoute = shouldUseUncensoredRoute as jest.Mock
const mockReroute = resolveProviderForDangerousContent as jest.Mock
const mockOpaque = actingCharacterIsOpaqueToVaults as jest.Mock
const mockPeers = collectPeerCharacterIdsForReads as jest.Mock
const mockStopSignal = currentTurnStopSignal as jest.Mock
const mockKeepAlive = currentTurnKeepAlive as jest.Mock

const PROFILE = { id: 'prof-brahma', name: 'Brahma', provider: 'anthropic', modelName: 'big-model', isDangerousCompatible: false }
const UNCENSORED = { id: 'prof-desk', name: 'Desk', provider: 'openrouter', modelName: 'desk-model', isDangerousCompatible: true }
const POOL = {
  characterMountPointId: 'vault-riya',
  participantMountPointIds: ['vault-marcus'],
  groupMountPointIds: ['group-1'],
  projectMountPointIds: ['proj-store'],
  globalMountPointId: 'general',
  unread: [] as Array<{ tier: 'project'; ownerId: null; error: string }>,
}
const CHAT = {
  id: 'chat-1',
  title: 'Night Shift',
  projectId: 'proj-1',
  participants: [
    { id: 'seat-riya', characterId: 'char-riya', controlledBy: 'llm', status: 'active' },
    { id: 'seat-marcus', characterId: 'char-marcus', controlledBy: 'llm', status: 'active' },
    { id: 'seat-gone', characterId: 'char-gone', controlledBy: 'llm', status: 'removed' },
  ],
}
const OFFER = { kind: 'offered', names: new Set(['find_documents']) }

let messages: unknown[]

function primeRepos(over: { chat?: unknown } = {}) {
  mockRepos.mockReturnValue({
    chats: {
      findById: jest.fn(async () => (over.chat === undefined ? CHAT : over.chat)),
      getMessages: jest.fn(async () => messages),
    },
    characters: {
      findByIdRaw: jest.fn(async (id: string) => ({ id, name: id === 'char-riya' ? 'Riya' : 'Marcus', systemTransparency: true })),
    },
  })
}

const CONTEXT = {
  userId: 'user-1',
  chatId: 'chat-1',
  characterId: 'char-riya',
  callerParticipantId: 'seat-riya',
  // The operator's own run: only such a run may take "instance" reach.
  invokedBy: 'user' as 'llm' | 'user' | 'trigger',
  tool: { name: 'archive_query', title: 'The Meridian Archive' },
}

const consult = (over: Partial<typeof CONTEXT> & { reach?: 'chat' | 'instance' } = {}) => {
  const { reach = 'instance', ...context } = over
  return researchConsult({ ...CONTEXT, ...context }, 'You are the Archive. Riya typed: who signed it?', {
    maxOutputChars: 1500,
    research: reach,
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.useRealTimers()
  messages = [
    { type: 'message', id: 'm1', role: 'ASSISTANT', participantId: 'seat-riya', content: 'I will ask the Archive.', attachments: [], createdAt: '2026-11-30T10:00:00Z' },
    { type: 'message', id: 'm2', role: 'ASSISTANT', participantId: 'seat-marcus', content: 'A secret for the operator only.', targetParticipantIds: ['seat-operator'], attachments: [], createdAt: '2026-11-30T10:01:00Z' },
  ]
  primeRepos()
  mockInlineProfile.mockResolvedValue(PROFILE)
  mockProjectProfile.mockResolvedValue(PROFILE)
  mockKey.mockResolvedValue({ ok: true, apiKey: 'sk-test' })
  mockTurns.mockResolvedValue(10)
  mockUncensoredRoute.mockReturnValue(false)
  mockOpaque.mockResolvedValue(false)
  mockPeers.mockResolvedValue(['char-marcus'])
  mockTierPool.mockResolvedValue(POOL)
  mockCastPool.mockResolvedValue({ ...POOL, characterMountPointId: null })
  mockBuildTools.mockResolvedValue({ tools: [{}], modelSupportsNativeTools: true, offer: OFFER, customToolEffects: new Map(), pluginToolEffects: new Map() })
  mockLoop.mockResolvedValue({ ok: true, answer: 'Three signatures, one forged.', toolsExecuted: 4, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 }, turns: 3 })
  mockStopSignal.mockReturnValue(undefined)
  mockKeepAlive.mockReturnValue(undefined)
})

afterEach(() => {
  jest.useRealTimers()
})

describe('reach becomes a research scope', () => {
  it('"instance" is the operator surface, and never a pool', async () => {
    await consult({ reach: 'instance' })
    const toolContext = mockLoop.mock.calls[0][0].toolContext
    expect(toolContext.operatorSurface).toBe(true)
    expect(toolContext).not.toHaveProperty('mountPool')
    expect(mockTierPool).not.toHaveBeenCalled()
    expect(mockCastPool).not.toHaveBeenCalled()
  })

  it.each(['llm', 'trigger', undefined] as const)(
    'keeps "instance" reach to runs the operator started (invokedBy %s is refused)',
    async (invokedBy) => {
      const reach = await resolveConsultReach('instance', { ...CONTEXT, invokedBy }, CHAT as never)
      expect(reach).toEqual({ ok: false, reason: INSTANCE_REACH_OPERATOR_ONLY })
      await expect(consult({ reach: 'instance', invokedBy })).resolves.toEqual({
        ok: false,
        reason: INSTANCE_REACH_OPERATOR_ONLY,
      })
      expect(mockLoop).not.toHaveBeenCalled()
    }
  )

  it('still gives "chat" reach to a run a character started', async () => {
    await consult({ reach: 'chat', invokedBy: 'llm' })
    expect(mockLoop.mock.calls[0][0].toolContext.mountPool).toEqual(POOL)
  })

  it('"chat" is a pool, and never the operator surface', async () => {
    await consult({ reach: 'chat' })
    const toolContext = mockLoop.mock.calls[0][0].toolContext
    expect(toolContext.mountPool).toEqual(POOL)
    expect(toolContext).not.toHaveProperty('operatorSurface')
  })

  it('maps each reach onto the kit\'s own two scopes', async () => {
    expect(resolveResearchScope({ userId: 'u', ...(await resolveConsultReach('instance', CONTEXT, CHAT as never)) as object })).toEqual({
      ok: true,
      scope: { kind: 'everything' },
    })
    expect(resolveResearchScope({ userId: 'u', ...(await resolveConsultReach('chat', CONTEXT, CHAT as never)) as object })).toEqual({
      ok: true,
      scope: { kind: 'pool', pool: POOL },
    })
  })

  it('builds the chat pool the way the seat\'s own document tools are scoped', async () => {
    await resolveConsultReach('chat', CONTEXT, CHAT as never)
    expect(mockTierPool).toHaveBeenCalledWith(
      { characterId: 'char-riya', characterIds: ['char-marcus'], projectId: 'proj-1' },
      { includeParticipants: true, roster: 'gated', outOfSight: 'keep' }
    )
  })

  it('gives an opaque character no peer vault and not their own: the pool never holds more than the seat could read', async () => {
    mockOpaque.mockResolvedValue(true)
    const reach = await resolveConsultReach('chat', CONTEXT, CHAT as never)
    expect(mockPeers).not.toHaveBeenCalled()
    expect(mockTierPool).toHaveBeenCalledWith(
      { characterId: 'char-riya', characterIds: undefined, projectId: 'proj-1' },
      { includeParticipants: false, roster: 'gated', outOfSight: 'keep' }
    )
    expect(reach).toEqual({ ok: true, mountPool: { ...POOL, characterMountPointId: null } })
    // Her group stores, the project's and General stay.
    expect((reach as { mountPool: typeof POOL }).mountPool.groupMountPointIds).toEqual(['group-1'])
  })

  it('uses the cast\'s reach for a run nobody made, leaving removed seats out', async () => {
    const reach = await resolveConsultReach('chat', { userId: 'user-1', characterId: null }, CHAT as never)
    expect(mockCastPool).toHaveBeenCalledWith({
      userId: 'user-1',
      projectId: 'proj-1',
      characterIds: ['char-riya', 'char-marcus'],
    })
    expect(reach).toMatchObject({ ok: true })
    expect(mockTierPool).not.toHaveBeenCalled()
  })

  it('takes the reach from the character in the chair on the bench, which has no chat', async () => {
    await resolveConsultReach('chat', CONTEXT, null)
    expect(mockPeers).not.toHaveBeenCalled()
    expect(mockTierPool).toHaveBeenCalledWith(
      { characterId: 'char-riya', characterIds: undefined, projectId: null },
      { includeParticipants: true, roster: 'gated', outOfSight: 'keep' }
    )
  })

  it('fails soft on the bench with nobody in the chair', async () => {
    const reach = await resolveConsultReach('chat', { userId: 'user-1', characterId: null }, null)
    expect(reach.ok).toBe(false)
    primeRepos({ chat: null })
    await expect(consult({ reach: 'chat', chatId: null as never, characterId: null as never })).resolves.toMatchObject({
      ok: false,
      reason: expect.stringContaining('no chat or character'),
    })
    expect(mockLoop).not.toHaveBeenCalled()
  })
})

describe('the slate: the researcher reads and never writes', () => {
  it('builds a read-only slate with the full kit and SQL for the whole instance', async () => {
    await consult({ reach: 'instance' })
    expect(mockBuildTools).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionProfile: PROFILE,
        agentModeEnabled: true,
        docToolsMode: 'read',
        researchKit: 'full',
        sqlAccess: true,
        effectCeiling: 'read',
        canDressThemselves: false,
        canCreateOutfits: false,
        canManageInventory: false,
        askCarinaEnabled: false,
        includeWorkspaceTools: false,
        excludeMemorySearch: true,
        webSearch: false,
        pluginToolAllowlist: [],
      })
    )
  })

  it('gives chat reach documents only: no record lookups, no SQL', async () => {
    await consult({ reach: 'chat' })
    expect(mockBuildTools).toHaveBeenCalledWith(
      expect.objectContaining({ researchKit: 'documents', sqlAccess: false, documentsOnlySearch: true, effectCeiling: 'read' })
    )
    expect(mockLoop.mock.calls[0][0].systemPrompt).not.toContain('SQL PROMPT')
  })

  it('passes no custom-tool roster, so a consult cannot run another tool', async () => {
    await consult()
    expect(mockBuildTools.mock.calls[0][0]).not.toHaveProperty('customToolContext')
  })

  it('runs the loop under a read ceiling with the slate\'s own offer', async () => {
    await consult()
    const toolContext = mockLoop.mock.calls[0][0].toolContext
    expect(toolContext.effectCeiling).toBe('read')
    expect(toolContext.toolOffer).toBe(OFFER)
    expect(toolContext.chatId).toBe('chat-1')
  })

  it('runs as a drafting research loop, logged under its own type', async () => {
    await consult()
    const opts = mockLoop.mock.calls[0][0]
    expect(opts.agentKind).toBe('drafting')
    expect(opts.logType).toBe('CUSTOM_TOOL_RESEARCH')
    expect(mockInstructions).toHaveBeenCalledWith(expect.objectContaining({ agentKind: 'drafting' }))
  })
})

const USAGE = { promptTokens: 1, completionTokens: 1, totalTokens: 2 }

describe('the agent run: the research is shown while it happens', () => {
  afterEach(() => __resetAgentRunsForTests())

  it('opens a run in the chat it was run from, named for the tool, and hands the loop its sink and encoder', async () => {
    let during: ReturnType<typeof listAgentRuns> = []
    mockLoop.mockImplementationOnce(async () => {
      during = listAgentRuns('chat-1')
      return { ok: true, answer: 'The answer.', toolsExecuted: 0, usage: USAGE, turns: 1 }
    })

    await consult({ tool: { name: 'ship_computer', title: "Ship's Computer" } })

    expect(during).toHaveLength(1)
    expect(during[0]).toMatchObject({
      scope: 'chat-1',
      kind: 'custom-tool-research',
      actor: 'Pascal',
      subject: "Ship's Computer",
    })
    const opts = mockLoop.mock.calls[0][0]
    expect(typeof opts.controller.enqueue).toBe('function')
    expect(opts.encoder).toBeInstanceOf(TextEncoder)
    expect(typeof opts.onReasoning).toBe('function')
  })

  it('scopes a bench trial, which has no chat, to the Workbench', async () => {
    let during: ReturnType<typeof listAgentRuns> = []
    mockLoop.mockImplementationOnce(async () => {
      during = listAgentRuns(WORKBENCH_AGENT_RUN_SCOPE)
      return { ok: true, answer: 'The answer.', toolsExecuted: 0, usage: USAGE, turns: 1 }
    })

    await consult({ reach: 'instance', chatId: null as unknown as string })

    expect(during).toHaveLength(1)
    expect(during[0].scope).toBe(WORKBENCH_AGENT_RUN_SCOPE)
  })

  it('ends the run whether the research answers or fails', async () => {
    await consult()
    expect(listAgentRuns('chat-1')).toEqual([])

    mockLoop.mockRejectedValueOnce(new Error('provider fell over'))
    await expect(consult()).rejects.toThrow('provider fell over')
    expect(listAgentRuns('chat-1')).toEqual([])
  })
})

describe('what the researcher is given', () => {
  it('reads the conversation as the caller seat sees it', async () => {
    await consult()
    const { userMessage, systemPrompt } = mockLoop.mock.calls[0][0]
    expect(userMessage).toContain('Asked in the conversation: "Night Shift"')
    expect(userMessage).toContain('Instrument: The Meridian Archive (tool `archive_query`)')
    expect(userMessage).toContain('Consulted by: Riya')
    expect(userMessage).toContain('Riya: I will ask the Archive.')
    expect(userMessage).not.toContain('A secret for the operator only.')
    expect(userMessage).toContain('You are the Archive. Riya typed: who signed it?')
    expect(systemPrompt).toContain('TOOL INSTRUCTIONS')
    expect(systemPrompt).toContain('1,500 characters')
  })

  it("reads the rolling character's view when an operator runs the tool as that character", async () => {
    messages = [
      ...messages,
      { type: 'message', id: 'm3', role: 'ASSISTANT', participantId: 'seat-marcus', content: 'Riya, between us: the gable bell.', targetParticipantIds: ['seat-riya'], attachments: [], createdAt: '2026-11-30T10:02:00Z' },
    ]
    // The operator's Run Tool names a character and no seat.
    await consult({ callerParticipantId: null as never, invokedBy: 'user' })
    const { userMessage } = mockLoop.mock.calls[0][0]
    expect(userMessage).toContain('Marcus (whispered): Riya, between us: the gable bell.')
    expect(userMessage).not.toContain('A secret for the operator only.')
  })

  it('reads only the room when nobody in particular ran the tool', async () => {
    messages = [
      ...messages,
      { type: 'message', id: 'm3', role: 'ASSISTANT', participantId: 'seat-marcus', content: 'Riya, between us: the gable bell.', targetParticipantIds: ['seat-riya'], attachments: [], createdAt: '2026-11-30T10:02:00Z' },
    ]
    await consult({ callerParticipantId: null as never, characterId: null as never })
    const { userMessage } = mockLoop.mock.calls[0][0]
    expect(userMessage).toContain('Riya: I will ask the Archive.')
    expect(userMessage).not.toContain('the gable bell')
    expect(userMessage).not.toContain('A secret for the operator only.')
  })

  it('names the view seat: the caller, else the rolling character present in the chat, else nobody', () => {
    expect(consultViewSeat({ callerParticipantId: 'seat-marcus', characterId: 'char-riya' }, CHAT as never)).toBe('seat-marcus')
    expect(consultViewSeat({ callerParticipantId: null, characterId: 'char-riya' }, CHAT as never)).toBe('seat-riya')
    // A character who has left the chat has no view of it.
    expect(consultViewSeat({ callerParticipantId: null, characterId: 'char-gone' }, CHAT as never)).toBeNull()
    expect(consultViewSeat({ callerParticipantId: null, characterId: null }, CHAT as never)).toBeNull()
    expect(consultViewSeat({ callerParticipantId: null, characterId: 'char-riya' }, null)).toBeNull()
  })

  it('still researches when the stores in reach cannot be counted', async () => {
    jest.mocked(storesInScope).mockRejectedValueOnce(new Error('disk I/O error'))
    expect(await consult()).toMatchObject({ ok: true })
  })

  it('still researches when the conversation cannot be read', async () => {
    const repos = mockRepos()
    repos.chats.getMessages = jest.fn(async () => { throw new Error('rows unreadable') })
    mockRepos.mockReturnValue(repos)
    const result = await consult()
    expect(result.ok).toBe(true)
    expect(mockLoop.mock.calls[0][0].userMessage).not.toContain('<conversation>')
  })
})

describe('the model', () => {
  it('is Brahma\'s inline profile for the chat', async () => {
    const result = await consult()
    expect(mockInlineProfile).toHaveBeenCalledWith(expect.anything(), 'chat-1')
    expect(mockLoop.mock.calls[0][0]).toMatchObject({ connectionProfile: PROFILE, apiKey: 'sk-test' })
    expect(result).toEqual({
      ok: true,
      output: 'Three signatures, one forged.',
      provider: 'anthropic',
      model: 'big-model',
      research: { reach: 'instance', toolsExecuted: 4 },
    })
  })

  it('fails with a reason when no profile resolves', async () => {
    mockInlineProfile.mockResolvedValue(null)
    await expect(consult()).resolves.toEqual({
      ok: false,
      reason: 'no connection profile is available for a researched consult',
    })
    expect(mockLoop).not.toHaveBeenCalled()
  })

  it('fails with a reason when the profile has no key', async () => {
    mockKey.mockResolvedValue({ ok: false, reason: 'no-api-key-configured' })
    await expect(consult()).resolves.toEqual({ ok: false, reason: 'key: no-api-key-configured' })
    expect(mockLoop).not.toHaveBeenCalled()
  })

  it('takes the Concierge\'s reroute in an Unmoderated chat, and builds the slate for the stand-in', async () => {
    mockUncensoredRoute.mockReturnValue(true)
    mockReroute.mockResolvedValue({ rerouted: true, connectionProfile: UNCENSORED, apiKey: 'sk-desk', reason: 'rerouted' })
    const result = await consult()
    expect(mockReroute).toHaveBeenCalledWith(PROFILE, 'sk-test', expect.objectContaining({ routeDirect: true }), 'user-1')
    expect(mockBuildTools).toHaveBeenCalledWith(expect.objectContaining({ connectionProfile: UNCENSORED }))
    expect(mockLoop.mock.calls[0][0]).toMatchObject({ connectionProfile: UNCENSORED, apiKey: 'sk-desk' })
    expect(result).toMatchObject({ ok: true, provider: 'openrouter', model: 'desk-model' })
  })

  it('does not reroute a Moderated chat, or a profile that is already uncensored', async () => {
    await consult()
    expect(mockReroute).not.toHaveBeenCalled()

    mockUncensoredRoute.mockReturnValue(true)
    mockInlineProfile.mockResolvedValue({ ...PROFILE, isDangerousCompatible: true })
    await consult()
    expect(mockReroute).not.toHaveBeenCalled()
  })

  it('stays on its own profile when the desk has nobody to offer', async () => {
    mockUncensoredRoute.mockReturnValue(true)
    mockReroute.mockResolvedValue({ rerouted: false, connectionProfile: PROFILE, apiKey: 'sk-test', reason: 'nobody' })
    await consult()
    expect(mockLoop.mock.calls[0][0]).toMatchObject({ connectionProfile: PROFILE })
  })

  it('is never rerouted on the bench, which has no chat', async () => {
    mockUncensoredRoute.mockReturnValue(true)
    primeRepos({ chat: null })
    await consult({ chatId: null as never })
    expect(mockProjectProfile).toHaveBeenCalled()
    expect(mockInlineProfile).not.toHaveBeenCalled()
    expect(mockReroute).not.toHaveBeenCalled()
    expect(mockLoop.mock.calls[0][0].userMessage).toContain('Asked from: the proving bench')
  })

  it('logs and accounts a bench run to no chat, and gives its tools a made-up id (#1129)', async () => {
    primeRepos({ chat: null })
    await consult({ chatId: null as never })
    const loopArgs = mockLoop.mock.calls[0][0]
    expect(loopArgs.chatId).toBeNull()
    expect(loopArgs.toolContext.chatId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  })

  it('logs and accounts a run from a chat to that chat', async () => {
    await consult()
    const loopArgs = mockLoop.mock.calls[0][0]
    expect(loopArgs.chatId).toBe('chat-1')
    expect(loopArgs.toolContext.chatId).toBe('chat-1')
  })
})

describe('budget and time', () => {
  it('takes the smaller of the console\'s budget and its own cap', async () => {
    mockTurns.mockResolvedValue(10)
    await consult()
    expect(mockLoop.mock.calls[0][0].maxAgentTurns).toBe(10)

    mockTurns.mockResolvedValue(200)
    await consult()
    expect(mockLoop.mock.calls[1][0].maxAgentTurns).toBe(RESEARCH_CONSULT_MAX_TURNS)
  })

  it('enforces the wall clock through the loop\'s own signal, so the loop stops', async () => {
    jest.useFakeTimers()
    let signal: AbortSignal | undefined
    mockLoop.mockImplementation(
      (opts: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          signal = opts.signal
          opts.signal.addEventListener('abort', () => resolve({ ok: false, detail: 'aborted' }))
        })
    )
    const pending = consult()
    await jest.advanceTimersByTimeAsync(RESEARCH_CONSULT_TIMEOUT_MS - 1)
    expect(signal?.aborted).toBe(false)
    await jest.advanceTimersByTimeAsync(2)
    expect(signal?.aborted).toBe(true)
    await expect(pending).resolves.toEqual({ ok: false, reason: 'the research ran past its 300s limit' })
  })

  it('hands the turn back even if the loop never notices the abort', async () => {
    jest.useFakeTimers()
    mockLoop.mockImplementation(() => new Promise(() => {}))
    const pending = consult()
    await jest.advanceTimersByTimeAsync(RESEARCH_CONSULT_TIMEOUT_MS + 10_000)
    await expect(pending).resolves.toMatchObject({ ok: false, reason: expect.stringContaining('300s limit') })
  })

  it('stops when the turn that ran the tool is stopped', async () => {
    const turn = new AbortController()
    mockStopSignal.mockReturnValue(turn.signal)
    mockLoop.mockImplementation(
      (opts: { signal: AbortSignal }) =>
        new Promise((resolve) => opts.signal.addEventListener('abort', () => resolve({ ok: false, detail: 'aborted' })))
    )
    const pending = consult()
    await new Promise((resolve) => setImmediate(resolve))
    turn.abort()
    await expect(pending).resolves.toEqual({ ok: false, reason: 'the research was stopped' })
  })

  it('pings the waiting stream so a long consult is not cut off', async () => {
    jest.useFakeTimers()
    const ping = jest.fn(() => true)
    mockKeepAlive.mockReturnValue(ping)
    let finish: (value: unknown) => void = () => {}
    mockLoop.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const pending = consult()
    await jest.advanceTimersByTimeAsync(46_000)
    expect(ping).toHaveBeenCalledTimes(3)
    finish({ ok: true, answer: 'Done.', toolsExecuted: 0, usage: {}, turns: 1 })
    await pending
    await jest.advanceTimersByTimeAsync(60_000)
    expect(ping).toHaveBeenCalledTimes(3)
  })
})

describe('failure is still an outcome', () => {
  it('turns a model error into a reason', async () => {
    mockLoop.mockResolvedValue({ ok: false, detail: 'provider 500' })
    await expect(consult()).resolves.toEqual({ ok: false, reason: 'provider 500' })
  })

  it('turns an empty answer into a reason', async () => {
    mockLoop.mockResolvedValue({ ok: false, detail: 'empty response' })
    await expect(consult()).resolves.toEqual({ ok: false, reason: 'the researcher returned nothing' })
  })

  it('refuses the loop\'s salvage text: raw tool results are for an operator, never a scene', async () => {
    mockLoop.mockResolvedValue({
      ok: true,
      answer: 'I reached my 12-turn budget…\n\nHere is what I gathered before I stopped:\n\nrows: secret',
      toolsExecuted: 11,
      usage: {},
      turns: 12,
      salvaged: true,
    })
    await expect(consult()).resolves.toEqual({
      ok: false,
      reason: 'the researcher ran out of turns before it wrote an answer',
    })
  })

  it.each([
    ['OPENROUTER', null, { ok: false, reason: 'the provider never said why the answer stopped, so it may be missing its ending' }],
    ['OPENROUTER', 'stop', { ok: true, output: 'Three signatures, one' }],
    ['OPENAI_COMPATIBLE', null, { ok: true, output: 'Three signatures, one' }],
  ])('refuses an answer that may be cut short, for nobody reads it first: %s ending with %s (#1112)', async (provider, finish_reason, expected) => {
    mockInlineProfile.mockResolvedValue({ ...PROFILE, provider })
    mockLoop.mockImplementation(jest.requireActual('@/lib/services/agent-loop/one-shot-loop').runOneShotToolLoop)
    ;(streamMessage as jest.Mock).mockImplementation(async function* () {
      yield { content: 'Three signatures, one' }
      yield { done: true, rawResponse: { choices: [{ finish_reason }] } }
    })
    const result = await consult()
    expect(result).toMatchObject(expected)
    if (!expected.ok) expect(result).not.toHaveProperty('output')
  })

  it('fails when the chat it was run from cannot be read', async () => {
    primeRepos({ chat: null })
    await expect(consult()).resolves.toEqual({ ok: false, reason: 'the chat this tool was run from could not be read' })
    expect(mockLoop).not.toHaveBeenCalled()
  })
})
