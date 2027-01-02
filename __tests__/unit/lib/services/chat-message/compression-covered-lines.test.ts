/**
 * A stored compression is used only while the lines it covers read as they did
 * when it was made (refactor 5.1, S6.P4). The turn's own functions are the real
 * ones: what a seat reads (`buildMessageContext`), the pass a saved reply starts
 * (`finalizeMessageResponse`) and the look-up of the next turn
 * (`runPreContextPreCompute`). Only the call to the model is not made.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks'),
  compressConversationHistory: jest.fn(),
}))
// What the turn sends is not asked here; what it hands the prompt builder is.
jest.mock('@/lib/chat/context-manager', () => ({
  ...jest.requireActual('@/lib/chat/context-manager'),
  buildContext: jest.fn(async () => ({ messages: [], originalSystemPrompt: 'You are Mara.', informRowIds: [], warnings: [], tokenUsage: {} })),
}))
jest.mock('@/lib/pascal/trigger-runner', () => ({ runTriggeredCustomTools: jest.fn(async () => []) }))
jest.mock('@/lib/post-office/mailbox', () => ({
  ...jest.requireActual('@/lib/post-office/mailbox'),
  markMailAlertsDelivered: jest.fn(),
}))
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({ saveToolMessages: jest.fn(async () => ({ firstToolMessageId: null })) }))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  encodeDoneEvent: jest.fn(), encodeStatusEvent: jest.fn(), encodeKeepAlive: jest.fn(), safeEnqueue: jest.fn(() => true),
}))
jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn(async () => undefined),
  triggerContextSummaryCheck: jest.fn(async () => undefined),
  triggerChatDangerClassification: jest.fn(async () => undefined),
}))
jest.mock('@/lib/services/cost-estimation.service', () => ({ estimateMessageCost: jest.fn(async () => ({ cost: 0, source: 'none' })) }))
jest.mock('@/lib/chat/turn-manager', () => ({
  ...jest.requireActual('@/lib/chat/turn-manager'),
  calculateTurnStateFromHistory: jest.fn(() => ({ lastSpeakerId: 'seat-mara', queue: [] })),
  selectNextSpeaker: jest.fn(() => ({ nextSpeakerId: null, reason: 'user_turn', cycleComplete: true })),
  loadRoomCharacters: jest.fn(async () => new Map()),
  resolveCycleOrder: jest.fn(async () => []),
}))

import { buildContext } from '@/lib/chat/context-manager'
import { compressTurnHistory } from '@/lib/chat/context/turn-compression'
import { compressConversationHistory } from '@/lib/memory/cheap-llm-tasks'
import { buildMessageContext } from '@/lib/services/chat-message/context-builder.service'
import { clearCompressionCache } from '@/lib/services/chat-message/compression-cache.service'
import { finalizeMessageResponse } from '@/lib/services/chat-message/message-finalizer.service'
import { runPreContextPreCompute } from '@/lib/services/chat-message/pre-compute.service'
import { buildSummaryContent, buildSummaryOpaqueContent } from '@/lib/services/librarian-notifications/writer'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { getInstanceSettings } from '@/lib/instance-settings'
import { createMockCharacter, createMockChat } from '@/__tests__/unit/lib/fixtures/test-factories'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../../helpers/instance-settings-table'
import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories'

const CHAT = '11111111-1111-4111-8111-111111111111'
const [MARA, OLIN, PELL] = ['seat-mara', 'seat-olin', 'seat-pell']
const WINDOW = 5
const PROFILE = { id: 'p', name: 'p', provider: 'OPENAI', modelName: 'gpt-4o', isDefault: true, isCheap: true, parameters: { max_tokens: 1000 } } as never
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString()

type Row = { id: string; role: string; content: string; [field: string]: unknown }
const row = (n: number, role: string, content: string, participantId: string | null, extra: object = {}): Row =>
  ({ type: 'message', id: `row-${n}`, role, content, participantId, createdAt: at(n), attachments: [], ...extra })

/** Twelve lines, the operator's and Mara's by turns. */
const PLAIN = Array.from({ length: 12 }, (_, i) =>
  i % 2 ? row(i, 'ASSISTANT', `Mara tells part ${i} of the tale.`, MARA) : row(i, 'USER', `Pell asks question ${i}.`, PELL))

const seat = (id: string, characterId: string, controlledBy: string) => ({
  id, type: 'CHARACTER', characterId, controlledBy, status: 'active', isActive: true, displayOrder: 0,
  hasHistoryAccess: true, createdAt: at(0), updatedAt: at(0),
})
const CAST = new Map([
  ['char-mara', createMockCharacter({ id: 'char-mara', name: 'Mara' })],
  ['char-olin', createMockCharacter({ id: 'char-olin', name: 'Olin' })],
  ['char-pell', createMockCharacter({ id: 'char-pell', name: 'Pell' })],
])

interface Room { group?: boolean; cast?: typeof CAST; verbatimTurns?: number }
const roomOf = ({ group = false, cast = CAST }: Room) => {
  const participants = [seat(MARA, 'char-mara', 'llm'), ...(group ? [seat(OLIN, 'char-olin', 'llm')] : []), seat(PELL, 'char-pell', 'user')]
  return {
    chat: createMockChat({ id: CHAT, participants: participants as never, contextSummary: null }),
    character: cast.get('char-mara')!,
    characterParticipant: participants[0],
    isMultiCharacter: group,
    participantCharacters: cast,
  }
}

let table: InstanceSettingsTable
let repos: FakeRepositories
let stored: Record<string, unknown> | null

beforeEach(() => {
  jest.clearAllMocks()
  clearCompressionCache()
  table = openInstanceSettingsTable()
  stored = null
  repos = useFakeRepositories({
    disguiseTimeline: { findByChatId: async () => [] },
    characters: { findByIdRaw: async (id) => (CAST.get(id) ?? null) as never },
    chats: {
      // Each read parses the column anew, as the database does.
      findById: async () => ({ id: CHAT, participants: [], spokenThisCycleParticipantIds: '[]', compressionCache: JSON.parse(JSON.stringify(stored)) }) as never,
      getMessages: async () => [],
      addMessage: async () => undefined as never,
      update: async (_id, patch) => {
        if ('compressionCache' in patch) stored = patch.compressionCache as never
        return null
      },
    },
    connections: { findAll: async () => [PROFILE] },
  })
  jest.mocked(compressConversationHistory).mockImplementation(async (lines) => ({
    success: true,
    result: { compressedText: lines.map(l => l.content).join('\n'), originalTokens: 900, compressedTokens: 9 },
  }) as never)
})
afterEach(() => table.close())

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }

/** The turn's reading of `rows`. */
const read = (rows: Row[], room: Room = {}) => buildMessageContext({
  ...roomOf(room), repos: repos.container, userId: 'u',
  connectionProfile: { ...(PROFILE as object), ...(room.verbatimTurns ? { toolResultVerbatimTurns: room.verbatimTurns } : {}) },
  userCharacter: { name: 'Pell', description: '' }, roleplayTemplate: null, chatSettings: null, isContinueMode: true,
} as never, rows as never, [])

/** A turn over `rows` that is answered with a line of Mara's: the summary for the next turn is made. Answers the rows after it. */
async function reply(rows: Row[], room: Room = {}): Promise<Row[]> {
  const { seatConversation } = await read(rows, room)
  const chatSettings = await getInstanceSettings()
  const { chat, character, characterParticipant, isMultiCharacter } = roomOf(room)
  await finalizeMessageResponse({
    repos: repos.container, chatId: CHAT, userId: 'u', chat, character, characterParticipant,
    userParticipantId: PELL, isMultiCharacter, isContinueMode: false,
    generatedImagePaths: [], toolMessages: [], preGeneratedAssistantMessageId: 'reply',
    connectionProfile: PROFILE, controller: { enqueue: jest.fn() } as never, encoder: new TextEncoder(),
    streaming: {
      fullResponse: 'And so it ended.', effectiveProfile: PROFILE, effectiveApiKey: 'key', usage: null, cacheUsage: null,
      attachmentResults: null, rawResponse: null, hasStartedStreaming: true, routeFailures: [], routeVia: 'primary',
    } as never,
    compression: {
      seatConversation, content: 'Go on.', builtContext: { originalSystemPrompt: 'You are Mara.', informRowIds: [] } as never,
      compressionEnabled: true, cheapLLMSelection: { provider: 'OPENAI', modelName: 'm' } as never, allProfiles: [PROFILE],
      contextCompressionSettings: { ...chatSettings.contextCompressionSettings, windowSize: WINDOW },
    },
    triggers: {
      conciergePolicy: resolveConciergeSettings(chatSettings, chat), chatSettings, participantCharacters: new Map(),
      resolvedIdentity: { name: 'Pell', description: '', characterId: null },
    } as never,
  })
  await settle()
  const last = Number(rows.at(-1)!.id.slice(4))
  return [...rows, row(last + 1, 'USER', 'Go on.', PELL), row(last + 2, 'ASSISTANT', 'And so it ended.', MARA)]
}

/** What the next turn finds, asked first of the entry in memory, then of the stored one (as after a restart). */
async function lookUp(from: 'memory' | 'database', rows: Row[], room: Room = {}) {
  if (from === 'database') clearCompressionCache()
  const found = await runPreContextPreCompute({
    ...roomOf(room), chatId: CHAT, userId: 'u', isContinueMode: true, content: '', existingMessages: rows,
    compressionEnabled: true, bypassCompression: false, cheapLLMSelection: null,
    allProfiles: [], controller: { enqueue: jest.fn() }, encoder: new TextEncoder(),
  } as never)
  found.stopKeepAlive()
  await settle()
  return found.cachedCompressionResponse
}

const edited = (rows: Row[], n: number, patch: object): Row[] => rows.map(r => (r.id === `row-${n}` ? { ...r, ...patch } : r))
const without = (rows: Row[], ...ns: number[]): Row[] => rows.filter(r => !ns.some(n => r.id === `row-${n}`))

describe.each(['memory', 'database'] as const)('a summary kept in %s', (from) => {
  it('is used while the lines it covers are as they were', async () => {
    const after = await reply(PLAIN)
    expect((await lookUp(from, after))?.result.compressedHistory).toContain('Pell asks question 0.')
  })

  // 14 lines after the reply, 5 of them word for word: rows 0 to 8 are covered.
  const changes: Array<[string, (rows: Row[]) => Row[]]> = [
    ['a covered line is edited', rows => edited(rows, 3, { content: 'Mara takes it back.' })],
    ['the last covered line is edited', rows => edited(rows, 8, { content: 'Pell asks something else.' })],
    ['a covered line is replaced by a newer version', rows => [
      ...edited(rows, 3, { swipeGroupId: 'g', swipeIndex: 0 }).slice(0, 4),
      row(3, 'ASSISTANT', 'Mara tells it another way.', MARA, { id: 'row-3b', swipeGroupId: 'g', swipeIndex: 1 }),
      ...rows.slice(4),
    ]],
    ['a covered line is deleted', rows => without(rows, 3)],
    ['a covered line is deleted and the chat has grown', rows => [...without(rows, 3), row(14, 'USER', 'One more.', PELL), row(15, 'USER', 'And another.', PELL)]],
    ['a line is put among the covered ones', rows => [...rows.slice(0, 4), row(3, 'USER', 'Pell adds a word.', PELL, { id: 'row-3c' }), ...rows.slice(4)]],
    ['a covered line is re-attributed', rows => edited(rows, 3, { participantId: PELL })],
    ['the lines are others under the same chat id, as many as before', rows => rows.map(r => ({ ...r, content: `Another tale: ${r.content}` }))],
  ]
  it.each(changes)('is not used once %s', async (_name, change) => {
    const after = await reply(PLAIN)
    expect(await lookUp(from, change(after))).toBeUndefined()
  })

  it('is dropped from the chat once it is found stale', async () => {
    const after = await reply(PLAIN)
    expect(stored).not.toBeNull()
    await lookUp(from, edited(after, 3, { content: 'Mara takes it back.' }))
    expect(stored).toBeNull()
  })

  it('stays in use when a line of the window is regenerated or edited', async () => {
    const after = await reply(PLAIN)
    const regenerated = [
      ...edited(after, 13, { swipeGroupId: 'g', swipeIndex: 0 }),
      row(14, 'ASSISTANT', 'Or did it?', MARA, { swipeGroupId: 'g', swipeIndex: 1 }),
    ]
    expect(await lookUp(from, regenerated)).toBeDefined()
    expect(await lookUp(from, edited(after, 9, { content: 'Mara tells part nine anew.' }))).toBeDefined()
  })

  // A re-attribution writes `participantId` and nothing else; the role stays as it was.
  it.each([
    ['from one character to another', 3, OLIN, 'Olin'],
    ['from a character to the operator', 3, PELL, 'Pell'],
    ['from the operator to a character', 4, OLIN, 'Olin'],
    ['from nobody to the operator\'s character', 0, PELL, 'Pell'],
  ])('is not used once a covered line is re-attributed %s, and the next one credits the new speaker', async (_name, n, to, name) => {
    const room = { group: true }
    const after = await reply(edited(PLAIN, 0, { participantId: null }), room)
    const moved = edited(after, n, { participantId: to })
    expect(await lookUp(from, moved, room)).toBeUndefined()

    jest.mocked(compressConversationHistory).mockClear()
    await reply(moved, room)
    expect(jest.mocked(compressConversationHistory).mock.calls[0][0][n]).toMatchObject({ content: moved[n].content, speaker: name })
  })

  it('stays in use when a line of the window is re-attributed', async () => {
    const after = await reply(PLAIN, { group: true })
    expect(await lookUp(from, edited(after, 9, { participantId: OLIN }), { group: true })).toBeDefined()
  })

  it('leaves no line out of both the summary and the window after a line of the window is deleted', async () => {
    const after = without(await reply(PLAIN), 10, 11)
    const found = (await lookUp(from, after))!
    jest.mocked(buildContext).mockClear()
    await buildMessageContext({
      ...roomOf({}), repos: repos.container, userId: 'u', connectionProfile: PROFILE,
      userCharacter: { name: 'Pell', description: '' }, roleplayTemplate: null, chatSettings: null, isContinueMode: true,
      cachedCompression: found,
    } as never, after as never, [])
    const given = jest.mocked(buildContext).mock.calls[0][0]
    const { applied, windowStart } = await compressTurnHistory({
      provider: 'OPENAI', userId: 'u', chatId: CHAT, characterName: 'Mara', userName: 'Pell', speakerNames: new Map(),
      existingMessages: given.existingMessages, systemPrompt: '', systemPromptTokens: 0, memoryEstimateTokens: 0,
      budgetInfo: { maxAvailable: 10, maxContext: 20, maxTokens: 5 }, settings: { enabled: true, windowSize: WINDOW } as never,
      selection: { provider: 'OPENAI', modelName: 'm' } as never, bypass: false,
      cached: given.cachedCompression, warnings: [],
    })
    expect(applied).toBe(true)
    const sent = given.existingMessages.slice(windowStart).map(m => m.content)
    expect(sent).toEqual(after.slice(9).map(r => r.content))
    for (const r of after.slice(0, 9)) expect(found.result.compressedHistory).toContain(r.content)
  })

  it('is not used when no line would be left to send word for word', async () => {
    const after = await reply(PLAIN)
    expect(await lookUp(from, after.slice(0, 9))).toBeUndefined()
    expect(await lookUp(from, after.slice(0, 2))).toBeUndefined()
  })
})

describe('what a running chat does to its covered lines by itself', () => {
  const staff = (n: number, sender: string, kind: string, content: string, extra: object = {}) =>
    row(n, 'ASSISTANT', content, null, { systemSender: sender, systemKind: kind, opaqueContent: `Plainly: ${content}`, ...extra })
  /** A covered part with every kind of line that the turn rewrites for its reader. */
  const mixed = [
    row(0, 'USER', 'Everybody knows the bridge is out.', PELL, { isEstablishedFact: true }),
    row(1, 'USER', 'Keep this between us.', PELL, { targetParticipantIds: [MARA] }),
    row(2, 'ASSISTANT', 'I will.', MARA, { targetParticipantIds: [PELL] }),
    row(3, 'ASSISTANT', 'You did not hear this.', OLIN, { targetParticipantIds: [PELL] }),
    staff(4, 'host', 'timestamp', 'It is ten o\'clock.'),
    row(5, 'TOOL', JSON.stringify({ tool: 'rng', success: true, result: 'The die shows four.' }), MARA),
    row(6, 'ASSISTANT', 'A letter for you all.', null, { customAnnouncer: { kind: 'custom', displayName: 'The Porter' } }),
    row(7, 'USER', '', PELL, { attachments: ['file-1'] }),
    ...Array.from({ length: 8 }, (_, i) => PLAIN[i + 4]).map((r, i) => ({ ...r, id: `row-${i + 8}`, createdAt: at(i + 8) })),
  ]

  it.each([['one character', false], ['a group', true]])('the next turn reads the covered lines as the pass did: %s', async (_name, group) => {
    const room = { group }
    const after = await reply(mixed, room)
    expect(await lookUp('database', after, room)).toMatchObject({ result: { compressionApplied: true } })
  })

  it('a tool result that has become old enough to be cut short changes nothing', async () => {
    const room = { verbatimTurns: 7 }
    const after = await reply(mixed, room)
    expect((await lookUp('database', after, room))?.result.compressedHistory).toContain('The die shows four.')
    const later = [...after, ...[18, 19, 20].map(n => row(n, 'ASSISTANT', `Mara goes on, ${n}.`, MARA))]
    expect((await read(later, room)).seatConversation.messages.map(m => m.content).join()).not.toContain('The die shows four.')
    expect(await lookUp('database', later, room)).toBeDefined()
  })

  it.each([
    ['the running summary', (n: number, text: string, generation: number) => staff(n, 'librarian', 'summary', buildSummaryContent(text), {
      opaqueContent: buildSummaryOpaqueContent(text), summaryAnchor: { compactionGeneration: generation },
    })],
    ['the recalled conversations', (n: number, text: string) => staff(n, 'commonplaceBook', 'relevant-conversations', text)],
    ['Aurora\'s reminder', (n: number, text: string) => staff(n, 'aurora', 'core-whisper', text, { targetParticipantIds: [MARA] })],
  ])('a fresher copy of %s in place of a covered one changes nothing, and every line is still in one place', async (_name, snapshot) => {
    const before = [...PLAIN.slice(0, 4), { ...snapshot(3, 'The old copy', 1), id: 'row-3-staff' }, ...PLAIN.slice(4)]
    const after = await reply(before)
    const swept = [...after.filter(r => !r.content.includes('The old copy')), snapshot(20, 'The new copy', 2)]
    const found = (await lookUp('database', swept))!
    expect(found).toBeDefined()
    // 15 lines, 5 of them word for word: the old copy and rows 0 to 8 were covered.
    expect(found.coveredCount).toBe(9)
    expect(found.result.compressedHistory).toContain('Pell asks question 8.')
  })

  it('a group where one character may not hear the Staff by name is read so by the next turn too', async () => {
    const room = { group: true, cast: new Map(CAST).set('char-mara', { ...CAST.get('char-mara')!, systemTransparency: true }) }
    const after = await reply(mixed, room)
    expect((await lookUp('database', after, room))?.result.compressedHistory).toContain('Plainly: It is ten')
  })

  it('a chat that turns opaque does not use a summary of the Staff\'s own words', async () => {
    const clear = new Map(CAST).set('char-mara', { ...CAST.get('char-mara')!, systemTransparency: true })
    const after = await reply(mixed, { cast: clear })
    expect(await lookUp('database', after, { cast: clear })).toBeDefined()
    expect(await lookUp('database', after)).toBeUndefined()
  })
})

describe('a pass still running', () => {
  it('may store a summary of lines that were replaced meanwhile, and the next turn does not use it', async () => {
    let finish!: () => void
    jest.mocked(compressConversationHistory).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ success: true, result: { compressedText: 'The old tale.', originalTokens: 9, compressedTokens: 1 } } as never)
    }))
    const after = await reply(PLAIN)
    const replaced = after.map(r => ({ ...r, content: `Another tale: ${r.content}` }))
    finish()
    await settle()
    expect(stored).toMatchObject({ result: { compressedHistory: 'The old tale.' } })
    expect(await lookUp('database', replaced)).toBeUndefined()
  })

  it('is not taken for a summary of the chat as it is now, and a reply starts another', async () => {
    jest.mocked(compressConversationHistory).mockImplementationOnce(() => new Promise(() => {}))
    const after = await reply(PLAIN)
    await reply(edited(after, 3, { content: 'Mara takes it back.' }))
    expect(jest.mocked(compressConversationHistory)).toHaveBeenCalledTimes(2)
    expect(stored).toMatchObject({ result: { compressedHistory: expect.stringContaining('Mara takes it back.') } })
  })
})

it('a pass that gave no summary leaves nothing to use, and the turn makes its own', async () => {
  jest.mocked(compressConversationHistory).mockResolvedValue({ success: false, error: 'No answer' } as never)
  const after = await reply(PLAIN)
  expect((await lookUp('memory', after))?.result.compressionApplied).toBe(false)
  expect(stored).toBeNull()
  expect(await lookUp('database', after)).toBeUndefined()
})

it('no pass is started while only Staff lines that a fresher copy replaces stand before the window', async () => {
  const core = row(0, 'ASSISTANT', 'Aurora reminds her.', null, {
    systemSender: 'aurora', systemKind: 'core-whisper', targetParticipantIds: [MARA],
  })
  // With the question and the answer of the turn: six lines, so one stands before the window of five.
  const given = [core, ...PLAIN.slice(1, 4)]
  await reply(given)
  expect(compressConversationHistory).not.toHaveBeenCalled()
  expect(stored).toBeNull()
  await reply([...given, row(4, 'USER', 'Another line.', PELL)])
  expect(compressConversationHistory).toHaveBeenCalledTimes(1)
})

it('an entry stored before entries named the lines they cover is not used, and is cleared', async () => {
  const after = await reply(PLAIN)
  const { coveredCount: _count, coveredDigest: _digest, ...old } = stored as Record<string, unknown>
  stored = old
  expect(await lookUp('database', after)).toBeUndefined()
  expect(stored).toBeNull()
})

it('a disguise ledger that cannot be read costs the turn its stored summary, and clears nothing', async () => {
  const after = await reply(mixedWhisper)
  repos.failReads('disguiseTimeline', 'findByChatId')
  expect(await lookUp('database', after)).toBeUndefined()
  expect(stored).not.toBeNull()
})
const mixedWhisper = [row(0, 'ASSISTANT', 'Only for you.', MARA, { targetParticipantIds: [PELL] }), ...PLAIN.slice(1)]
