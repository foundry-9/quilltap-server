/**
 * Editing any Salon line: what the edit disturbs, and regenerating the
 * memories the old text formed.
 *
 * A turn's memories are stamped with the turn's last character line, so an
 * edited user line must be traced to its whole turn; a Carina answer and a
 * machine established fact each have their own memory job; other Staff rows
 * form none.
 */

import {
  assessMessageEditImpact,
  locateMemorySource,
  memoriesOfLines,
  askAboutLine,
  mustAskFirst,
  regenerateEditedMessageMemories,
  retireTurnMemoriesBeforeReread,
} from '@/lib/services/chat-message/message-edit-impact'
import { InvalidSettingError } from '@/lib/instance-settings/errors'
import { readError } from '../../../../helpers/sqlite-fault'
import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories'
import type { StoredLineMemory } from '@/lib/database/repositories/memories.repository'
import { retireMemories } from '@/lib/memory/retire'
import {
  enqueueCarinaMemoryExtraction,
  enqueueEstablishedFactMemories,
  enqueueMemoryExtraction,
} from '@/lib/background-jobs/queue-service'
import { resolveChatExtractionProfileId } from '@/lib/memory/extraction'
import { AUTOMATIC_EPISODE_KEYWORD } from '@/lib/memory/extraction/parse'
import { FOLD_MEMORY_KEYWORD } from '@/lib/memory/recall/tags'
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types'
import type { MemoryCascadeAction } from '@/lib/schemas/settings.types'
import { damageMemorySetting, MEMORY_SETTING_NAMES } from '../../../../helpers/memory-setting-getters'

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
  },
}))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('../../../../helpers/memory-setting-getters').memorySettingGetters(),
}))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/memory/retire', () => ({ retireMemories: jest.fn() }))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueCarinaMemoryExtraction: jest.fn(),
  enqueueEstablishedFactMemories: jest.fn(),
  enqueueMemoryExtraction: jest.fn(),
}))
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }))
jest.mock('@/lib/memory/extraction', () => ({ resolveChatExtractionProfileId: jest.fn() }))

const mockRetire = retireMemories as jest.MockedFunction<typeof retireMemories>
const mockEnqueueTurn = enqueueMemoryExtraction as jest.MockedFunction<typeof enqueueMemoryExtraction>
const mockEnqueueCarina = enqueueCarinaMemoryExtraction as jest.MockedFunction<typeof enqueueCarinaMemoryExtraction>
const mockEnqueueFact = enqueueEstablishedFactMemories as jest.MockedFunction<typeof enqueueEstablishedFactMemories>
const mockProfile = resolveChatExtractionProfileId as jest.MockedFunction<typeof resolveChatExtractionProfileId>

let seq = 0
function msg(id: string, role: 'USER' | 'ASSISTANT', extra: Partial<MessageEvent> = {}): MessageEvent {
  seq += 1
  return {
    type: 'message',
    id,
    role,
    content: `${id} text`,
    participantId: role === 'ASSISTANT' ? 'seat-ai' : 'seat-user',
    createdAt: `2026-11-01T10:00:${String(seq).padStart(2, '0')}.000Z`,
    attachments: [],
    ...extra,
  } as unknown as MessageEvent
}

const chat = (chatType: string | null = null) =>
  ({ id: 'chat-1', userId: 'user-1', chatType, participants: [] }) as unknown as ChatMetadata

describe('locateMemorySource', () => {
  // greeting, then two user-opened turns, with a Staff row in the second
  const greeting = msg('greet', 'ASSISTANT')
  const u1 = msg('u1', 'USER')
  const a1 = msg('a1', 'ASSISTANT')
  const u2 = msg('u2', 'USER')
  const staff = msg('staff', 'ASSISTANT', { systemSender: 'lantern', participantId: null } as Partial<MessageEvent>)
  const a2 = msg('a2', 'ASSISTANT')
  const messages = [greeting, u1, a1, u2, staff, a2]

  it('traces a user line to its whole turn', () => {
    expect(locateMemorySource(messages, u1, null)).toEqual({
      kind: 'turn',
      locator: { turnOpenerMessageId: 'u1' },
      sourceMessageIds: ['u1', 'a1'],
    })
  })

  it('traces a character line to the turn its opener began', () => {
    const source = locateMemorySource(messages, a2, null)
    expect(source).toMatchObject({ kind: 'turn', locator: { turnOpenerMessageId: 'u2' } })
    expect(source && source.kind === 'turn' && source.sourceMessageIds).toEqual(['u2', 'a2'])
  })

  it('traces the greeting to the null-opener turn', () => {
    expect(locateMemorySource(messages, greeting, null)).toEqual({
      kind: 'turn',
      locator: { turnOpenerMessageId: null },
      sourceMessageIds: ['greet'],
    })
  })

  it('gives an ordinary Staff row no memory source', () => {
    expect(locateMemorySource(messages, staff, null)).toBeNull()
  })

  it('sends a Carina answer to its own job', () => {
    const carina = msg('car', 'ASSISTANT', {
      systemSender: 'carina',
      carinaMeta: { answererId: 'char-9', question: 'Who?' },
    } as Partial<MessageEvent>)
    expect(locateMemorySource([...messages, carina], carina, null)).toEqual({
      kind: 'carina',
      messageId: 'car',
      answererId: 'char-9',
    })
  })

  it('sends a machine established fact to its own job', () => {
    const fact = msg('fact', 'ASSISTANT', { systemSender: 'host', systemKind: 'established-fact' } as Partial<MessageEvent>)
    expect(locateMemorySource([...messages, fact], fact, null)).toEqual({ kind: 'established-fact', messageId: 'fact' })
  })

  it('in an autonomous room, traces a line to the speaker turn that closes over it', () => {
    const r1 = msg('r1', 'ASSISTANT')
    const note = msg('note', 'ASSISTANT', { systemSender: 'host', participantId: null } as Partial<MessageEvent>)
    const whisper = msg('w', 'ASSISTANT', { isSilentMessage: true } as Partial<MessageEvent>)
    const r2 = msg('r2', 'ASSISTANT')
    const room = [r1, note, whisper, r2]
    expect(locateMemorySource(room, whisper, 'autonomous')).toEqual({
      kind: 'turn',
      locator: { turnOpenerMessageId: null, extractionAnchorMessageId: 'r2', extractAfterMessageId: 'r1' },
      sourceMessageIds: ['w', 'r2'],
    })
  })

  // #236: extraction reads a swipe group as its newest variant, so the turn is
  // located on that reading, and a replaced variant's own id stays a source.
  it('locates a replaced swipe variant through the one that replaced it', () => {
    const opener = msg('su', 'USER')
    const old = msg('sv0', 'ASSISTANT', { swipeGroupId: 'swipe-sv0', swipeIndex: 0 })
    const fresh = msg('sv1', 'ASSISTANT', { swipeGroupId: 'swipe-sv0', swipeIndex: 1 })
    expect(locateMemorySource([opener, old, fresh], old, null)).toEqual({
      kind: 'turn',
      locator: { turnOpenerMessageId: 'su' },
      sourceMessageIds: ['su', 'sv1', 'sv0'],
    })
  })

  it('in an autonomous room, a replaced swipe variant does not split the speaker turn', () => {
    const r1 = msg('r1', 'ASSISTANT')
    const old = msg('r2a', 'ASSISTANT', { swipeGroupId: 'swipe-r2a', swipeIndex: 0 })
    const fresh = msg('r2b', 'ASSISTANT', { swipeGroupId: 'swipe-r2a', swipeIndex: 1 })
    expect(locateMemorySource([r1, old, fresh], old, 'autonomous')).toEqual({
      kind: 'turn',
      locator: { turnOpenerMessageId: null, extractionAnchorMessageId: 'r2b', extractAfterMessageId: 'r1' },
      sourceMessageIds: ['r2b', 'r2a'],
    })
  })

  it('in an autonomous room, a line after the last speaker has no closed turn yet', () => {
    const r1 = msg('r1', 'ASSISTANT')
    const trailing = msg('t', 'ASSISTANT', { isSilentMessage: true } as Partial<MessageEvent>)
    expect(locateMemorySource([r1, trailing], trailing, 'autonomous')).toBeNull()
  })
})

describe('assessMessageEditImpact / regenerateEditedMessageMemories', () => {
  const u1 = msg('u1', 'USER')
  const a1 = msg('a1', 'ASSISTANT')
  const u2 = msg('u2', 'USER')
  const a2 = msg('a2', 'ASSISTANT')
  const messages = [u1, a1, u2, a2]

  /** A memory as stored; the turn's own unless `extra` says otherwise. */
  const row = (id: string, sourceMessageId: string, extra: Partial<StoredLineMemory> = {}): StoredLineMemory => ({
    id, sourceMessageId, characterId: 'char-1', kind: 'semantic', source: 'AUTO', tier: 'hot', sceneCloseId: null, keystone: false, keywords: [], ...extra,
  })
  let repos: FakeRepositories['mocks']
  const remembers = (...rows: StoredLineMemory[]) =>
    repos.memories.findBySourceMessageIds.mockImplementation(async (ids) => rows.filter(r => ids.includes(r.sourceMessageId!)))

  beforeEach(() => {
    jest.clearAllMocks()
    repos = useFakeRepositories().mocks
    remembers(row('m1', 'a1'), row('m2', 'a1'), row('hand', 'a1', { source: 'MANUAL' }))
    mockProfile.mockResolvedValue('profile-1')
    mockRetire.mockResolvedValue({ retired: 2 } as Awaited<ReturnType<typeof retireMemories>>)
    mockEnqueueTurn.mockResolvedValue('job-1')
  })

  it('reports later model calls less the line\'s own generation, and the turn\'s AUTO memories', async () => {
    repos.llmLogs.countForChatSince.mockImplementation(async (_chat, _since, only) => (only ? 1 : 4))
    const impact = await assessMessageEditImpact(chat(), messages, a1)
    expect(impact).toEqual({
      seenByLlm: true,
      laterLlmCalls: 3,
      laterCharacterLines: 1,
      memoryCount: 2,
      memorySource: 'turn',
      canRegenerateMemories: true,
    })
    expect(repos.llmLogs.countForChatSince).toHaveBeenCalledWith('chat-1', a1.createdAt, {
      messageIds: ['a1'],
      types: ['CHAT_MESSAGE', 'TOOL_CONTINUATION'],
    })
  })

  it('falls back to later character lines when nothing was logged', async () => {
    repos.llmLogs.countForChatSince.mockResolvedValue(0)
    const impact = await assessMessageEditImpact(chat(), messages, u2)
    expect(impact.laterLlmCalls).toBe(0)
    expect(impact.laterCharacterLines).toBe(1)
    expect(impact.seenByLlm).toBe(true)
  })

  it('calls the newest unanswered line unseen', async () => {
    repos.llmLogs.countForChatSince.mockResolvedValue(0)
    const fresh = msg('u3', 'USER')
    const impact = await assessMessageEditImpact(chat(), [...messages, fresh], fresh)
    expect(impact.seenByLlm).toBe(false)
    expect(impact.memoryCount).toBe(0)
    expect(impact.canRegenerateMemories).toBe(false)
  })

  it('cannot offer a regenerate without a profile to extract on', async () => {
    repos.llmLogs.countForChatSince.mockResolvedValue(0)
    mockProfile.mockResolvedValue(null)
    const impact = await assessMessageEditImpact(chat(), messages, u1)
    expect(impact.memoryCount).toBe(2)
    expect(impact.canRegenerateMemories).toBe(false)
  })

  it('still says what was read and remembered while the setting that names the profile is damaged (S1.P15)', async () => {
    repos.llmLogs.countForChatSince.mockResolvedValue(0)
    mockProfile.mockRejectedValue(new InvalidSettingError('cheapLLMSettings', 40, ['strategy']))
    await expect(assessMessageEditImpact(chat(), messages, u1)).resolves.toMatchObject({
      seenByLlm: true, memoryCount: 2, canRegenerateMemories: false,
    })
  })

  it('answers nothing when the profile could not be read', async () => {
    repos.llmLogs.countForChatSince.mockResolvedValue(0)
    mockProfile.mockRejectedValue(readError('connection_profiles'))
    await expect(assessMessageEditImpact(chat(), messages, u1)).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('retires the turn\'s AUTO memories and re-extracts the turn whole', async () => {
    const result = await regenerateEditedMessageMemories(chat(), messages, u1)
    expect(mockRetire).toHaveBeenCalledWith(['m1', 'm2'], { reason: 'message-edit' })
    expect(mockEnqueueTurn).toHaveBeenCalledWith({
      chatId: 'chat-1',
      turnOpenerMessageId: 'u1',
      extractionAnchorMessageId: null,
      connectionProfileId: 'profile-1',
      backfill: true,
      reread: { messageIds: ['u1'], reason: 'message-edit' },
    })
    expect(result).toEqual({ memoriesRetired: 2, jobId: 'job-1' })
  })

  it('leaves the rows the turn would not form again: a scene close\'s, an episode, a fold memory, a keystone', async () => {
    repos.llmLogs.countForChatSince.mockResolvedValue(0)
    remembers(
      row('turn', 'a1', { kind: 'episodic', keywords: ['fair'] }),
      row('close', 'a1', { kind: 'episodic', sceneCloseId: 'close-1' }),
      row('episode', 'a1', { kind: 'episodic', keywords: ['fair', AUTOMATIC_EPISODE_KEYWORD] }),
      row('fold', 'a1', { keywords: ['fair', FOLD_MEMORY_KEYWORD, 'present'] }),
      row('keystone', 'a1', { keystone: true }),
    )
    // Editing the user's line: the turn's memories sit on the reply.
    expect((await assessMessageEditImpact(chat(), messages, u1)).memoryCount).toBe(1)
    await regenerateEditedMessageMemories(chat(), messages, u1)
    expect(mockRetire).toHaveBeenCalledWith(['turn'], { reason: 'message-edit' })
  })

  it('keeps the old memories when there is no profile to form new ones', async () => {
    mockProfile.mockResolvedValue(null)
    const result = await regenerateEditedMessageMemories(chat(), messages, u1)
    expect(mockRetire).not.toHaveBeenCalled()
    expect(mockEnqueueTurn).not.toHaveBeenCalled()
    expect(result).toEqual({ memoriesRetired: 0, jobId: null })
  })

  it.each(MEMORY_SETTING_NAMES)('keeps the old memories, and says why, while %s is damaged (S1.P14)', async (setting) => {
    damageMemorySetting(setting)
    await expect(regenerateEditedMessageMemories(chat(), messages, u1)).rejects.toMatchObject({ name: 'InvalidSettingError', key: setting })
    expect(mockRetire).not.toHaveBeenCalled()
    expect(mockEnqueueTurn).not.toHaveBeenCalled()
  })

  describe('retireTurnMemoriesBeforeReread (#1009)', () => {
    const payload = (messageIds: string[], turnOpenerMessageId: string | null = 'u1') => ({
      chatId: 'chat-1', turnOpenerMessageId, extractionAnchorMessageId: null, connectionProfileId: 'profile-1',
      backfill: true, reread: { messageIds, reason: 'message-edit' as const },
    })
    const inChat = (rows: MessageEvent[], found: ChatMetadata | null = chat()) => {
      repos.chats.findById.mockResolvedValue(found)
      repos.chats.getMessages.mockResolvedValue(rows)
    }

    it('retires what the turn gained since, and nothing a whole read would not write again', async () => {
      inChat(messages)
      expect(await retireTurnMemoriesBeforeReread(payload(['u1']))).toBe(2)
      expect(mockRetire).toHaveBeenCalledWith(['m1', 'm2'], { reason: 'message-edit' })
    })

    it('covers every variant the re-rolls replaced', async () => {
      const variant = (id: string, swipeIndex: number) => ({ ...a1, id, swipeGroupId: 'swipe-a1', swipeIndex }) as MessageEvent
      inChat([u1, variant('a1', 0), variant('a1b', 1), variant('a1c', 2), u2, a2])
      expect(await retireTurnMemoriesBeforeReread(payload(['a1', 'a1b']))).toBe(2)
      const asked = [...repos.memories.findBySourceMessageIds.mock.calls[0][0]].sort()
      expect(asked).toEqual(['a1', 'a1b', 'a1c', 'u1'])
    })

    it('goes by the opener when the rewritten line was deleted since', async () => {
      inChat(messages)
      expect(await retireTurnMemoriesBeforeReread(payload(['gone']))).toBe(2)
    })

    it('takes what a job wrote for a line it had read before the line was deleted (S7.P1)', async () => {
      inChat(messages)
      remembers(row('late', 'gone'))
      expect(await retireTurnMemoriesBeforeReread(payload(['a1', 'gone']))).toBe(2)
      expect(mockRetire).toHaveBeenCalledWith(['late'], { reason: 'message-edit' })
    })

    it('retires nothing when the turn has none, is another turn, or the chat is gone', async () => {
      inChat(messages)
      expect(await retireTurnMemoriesBeforeReread(payload(['a2'], 'u2'))).toBe(0)
      expect(await retireTurnMemoriesBeforeReread(payload(['a1'], 'u0'))).toBe(0)
      inChat(messages, null)
      expect(await retireTurnMemoriesBeforeReread(payload(['a1']))).toBe(0)
      expect(mockRetire).not.toHaveBeenCalled()
    })
  })

  describe('memoriesOfLines', () => {
    const fact = msg('fact', 'ASSISTANT', { systemSender: 'host', systemKind: 'established-fact' } as Partial<MessageEvent>)

    it('is the turn\'s own memories, and every line-bound row of the lines themselves', async () => {
      remembers(
        row('m1', 'a1'), row('hand-elsewhere', 'a1', { source: 'MANUAL' }), row('hand-here', 'u1', { source: 'MANUAL' }),
        row('digest', 'u1', { source: 'CONSOLIDATED' }), row('next', 'a2'),
      )
      expect(await memoriesOfLines(chat(), messages, ['u1'])).toEqual({ ids: ['m1', 'hand-here'], beyondLine: ['m1'] })
      expect(repos.memories.findBySourceMessageIds).toHaveBeenCalledTimes(1)
    })

    it('the line that opened the turn brings the turn\'s along though it is blank; a blank reply does not', async () => {
      remembers(row('m1', 'a1'), row('next', 'a2'))
      const wordless = { ...u1, content: '' } as MessageEvent
      const blank = msg('b1', 'ASSISTANT', { content: '' })
      const lines = [wordless, a1, blank, u2, a2]
      expect(await memoriesOfLines(chat(), lines, ['u1'])).toEqual({ ids: ['m1'], beyondLine: ['m1'] })
      expect(await memoriesOfLines(chat(), lines, ['b1'])).toEqual({ ids: [], beyondLine: [] })
      // Regenerated, the blank reply has the whole turn read again.
      expect(await memoriesOfLines(chat(), lines, ['b1'], 'regenerate')).toEqual({ ids: ['m1'], beyondLine: ['m1'] })
    })

    it('a regenerate leaves a memory written by hand for the line', async () => {
      remembers(row('m1', 'a1'), row('hand', 'a1', { source: 'MANUAL' }))
      expect(await memoriesOfLines(chat(), messages, ['a1'], 'regenerate')).toEqual({ ids: ['m1'], beyondLine: [] })
    })

    it('a fact is no part of the turn around it, and its keystone stays', async () => {
      remembers(row('f1', 'fact', { source: 'MANUAL' }), row('f2', 'fact', { source: 'MANUAL', keystone: true }), row('m1', 'a1'))
      expect(await memoriesOfLines(chat(), [u1, a1, fact, u2, a2], ['fact'])).toEqual({ ids: ['f1'], beyondLine: [] })
    })
  })

  describe('mustAskFirst', () => {
    const turn = [u1, a1, msg('b1', 'ASSISTANT'), u2, a2]
    const room = { ...chat(), participants: [{ id: 'seat-ai', type: 'CHARACTER', characterId: 'char-1', controlledBy: 'llm' }] } as unknown as ChatMetadata
    /** So many memories, so many of them another line's. */
    const holds = (all: number, beyond: number) => remembers(...Array.from({ length: all }, (_, i) => row(`m${i}`, i < beyond ? 'b1' : 'a1')))
    /** A choice saved before it was said to cover the whole turn. */
    const saved = (memoryAction: MemoryCascadeAction | null) => ({ memoryAction, asked: false, warnedOf: null, coversTurn: false })
    const standing = (memoryAction: MemoryCascadeAction | null) => ({ ...saved(memoryAction), coversTurn: true })
    const answer = (memoryAction: MemoryCascadeAction | null, warnedOf: number | null) => ({ memoryAction, asked: true, warnedOf, coversTurn: false })

    it.each([
      [saved(null), 0, 0, false], [saved(null), 1, 0, true], [saved('ASK_EVERY_TIME'), 1, 0, true],
      [saved('DELETE_MEMORIES'), 3, 0, false], [saved('DELETE_MEMORIES'), 3, 1, true],
      [saved('REGENERATE_MEMORIES'), 3, 0, false], [saved('REGENERATE_MEMORIES'), 3, 3, true],
      [saved('KEEP_MEMORIES'), 3, 3, false],
      [standing('DELETE_MEMORIES'), 3, 3, false], [standing('REGENERATE_MEMORIES'), 3, 3, false],
      [answer('DELETE_MEMORIES', 1), 3, 1, false], [answer('DELETE_MEMORIES', 2), 3, 1, false], [answer('DELETE_MEMORIES', 1), 3, 2, true],
      [answer('REGENERATE_MEMORIES', 0), 3, 1, true], [answer('DELETE_MEMORIES', null), 3, 3, false],
      [answer('KEEP_MEMORIES', 0), 3, 3, false], [answer(null, null), 3, 3, false],
    ] as const)('%j with %i memories, %i of other lines: %s', async (choice, all, beyond, asks) => {
      holds(all, beyond)
      expect((await mustAskFirst(room, turn, ['a1'], choice)).asks).toBe(asks)
    })

    it.each([
      [saved(null), 0, 0, false], [saved(null), 1, 0, true],
      [saved('REGENERATE_MEMORIES'), 0, 0, false], [saved('REGENERATE_MEMORIES'), 1, 0, true], [standing('REGENERATE_MEMORIES'), 3, 2, false],
      [answer('REGENERATE_MEMORIES', 1), 3, 1, false], [answer('REGENERATE_MEMORIES', 1), 3, 2, true], [saved('KEEP_MEMORIES'), 3, 3, false],
    ] as const)('for a regenerate, %j with %i memories, %i of other lines: %s', async (choice, all, beyond, asks) => {
      holds(all, beyond)
      const verdict = await askAboutLine('regenerate', room, turn, a1, choice)
      expect(verdict.question !== null).toBe(asks)
      if (asks) expect(verdict.question).toMatchObject({ memoryCount: all, memoryCountBeyondLine: beyond, messageIds: ['a1'], rereadable: true })
    })

    it('"Delete and regenerate" has nothing to ask when the turn cannot be read again, and may take nothing of other lines', async () => {
      holds(3, 1)
      const quiet = { asks: false, memories: { ids: ['m0', 'm1', 'm2'], beyondLine: [] } }
      mockProfile.mockResolvedValueOnce(null)
      expect(await mustAskFirst(room, turn, ['a1'], saved('REGENERATE_MEMORIES'))).toEqual(quiet)
      damageMemorySetting(MEMORY_SETTING_NAMES[0])
      expect(await mustAskFirst(room, turn, ['a1'], saved('REGENERATE_MEMORIES'))).toEqual(quiet)
    })

    it('it asks without a profile too when nothing is left to read: the memories go then', async () => {
      mockProfile.mockResolvedValue(null)
      const b1 = { ...msg('b1', 'ASSISTANT'), participantId: 'seat-gone' } as MessageEvent
      remembers(row('m1', 'b1'))
      expect((await mustAskFirst(room, [a1, b1], ['a1'], saved('REGENERATE_MEMORIES'))).asks).toBe(true)
    })

    it('does not take a profile that cannot be read for none', async () => {
      holds(3, 1)
      mockProfile.mockRejectedValueOnce(new Error('the disk is away'))
      await expect(mustAskFirst(room, turn, ['a1'], saved('REGENERATE_MEMORIES'))).rejects.toThrow('the disk is away')
    })
  })

  it('re-runs a Carina answer through its own job', async () => {
    const carina = msg('car', 'ASSISTANT', {
      systemSender: 'carina',
      carinaMeta: { answererId: 'char-9', question: 'Who?' },
    } as Partial<MessageEvent>)
    remembers(row('c1', 'car'))
    mockEnqueueCarina.mockResolvedValue('job-c')
    const result = await regenerateEditedMessageMemories(chat(), [...messages, carina], carina)
    expect(mockRetire).toHaveBeenCalledWith(['c1'], { reason: 'message-edit' })
    expect(mockEnqueueCarina).toHaveBeenCalledWith({
      chatId: 'chat-1',
      carinaMessageId: 'car',
      answererId: 'char-9',
      connectionProfileId: 'profile-1',
    })
    expect(result.jobId).toBe('job-c')
  })

  it('re-admits an established fact (MANUAL rows) without needing a profile', async () => {
    const fact = msg('fact', 'ASSISTANT', { systemSender: 'host', systemKind: 'established-fact' } as Partial<MessageEvent>)
    remembers(row('f1', 'fact', { source: 'MANUAL' }))
    mockProfile.mockResolvedValue(null)
    mockEnqueueFact.mockResolvedValue('job-f')
    const result = await regenerateEditedMessageMemories(chat(), [...messages, fact], fact)
    expect(mockRetire).toHaveBeenCalledWith(['f1'], { reason: 'message-edit' })
    expect(mockEnqueueFact).toHaveBeenCalledWith({ chatId: 'chat-1', messageId: 'fact' })
    expect(result.jobId).toBe('job-f')
  })
})
