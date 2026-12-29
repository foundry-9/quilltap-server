/**
 * Unit tests for the Character Rename / Replace service.
 *
 * Covers preview (dry-run) counting, executed writes across character fields /
 * memories / chats, case sensitivity, and the rule that only spoken messages
 * (USER / ASSISTANT, no systemSender) are rewritten. Memories go through
 * `updateMemory` and messages through `ChatsRepository.replaceInMessages`,
 * under the shared search-and-replace run lock.
 */

import { runCharacterRename } from '@/lib/services/character-rename.service'
import type { RenameRequest } from '@/lib/services/character-rename.service'
import { enqueueConversationRender } from '@/lib/background-jobs/queue-service'
import { updateMemory, type MemoryEditPatch, type MemoryEditPlanner } from '@/lib/memory/admission'
import { PartialMessageReplaceError } from '@/lib/search-replace/message-plan'
import { getRepositories } from '@/lib/repositories/factory'
import {
  beginGlobalReplace,
  endGlobalReplace,
  ReplaceInProgressError,
  resetReplaceRunLockForTests,
} from '@/lib/search-replace/run-lock'
import {
  createMockCharacter,
  createMockChat,
  createMockMemory,
  createMockMessage,
} from '../fixtures/test-factories'
import { clockByHand, slowRowsInEachTest } from '../../../helpers/slow-rows'
import { useFakeRepositories } from '../../../helpers/fake-repositories'
import { withStrictRepositoryFailures as strictly } from '@/lib/database/repositories/strict-failures'

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueConversationRender: jest.fn(),
}))
jest.mock('@/lib/memory/admission', () => ({
  updateMemory: jest.fn(),
}))
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

type RenameRepos = Parameters<typeof runCharacterRename>[3]

const enqueueRenderMock = jest.mocked(enqueueConversationRender)
const updateMemoryMock = jest.mocked(updateMemory)
const replaceInMessagesMock = jest.fn()

/** Build a mock repos surface exposing only what the service touches. */
function buildRepos(over: {
  /** The character as a fresh read finds it; every executed run reads it again. */
  character?: unknown
  memories?: unknown[]
  chats?: unknown[]
  messagesByChat?: Record<string, unknown[]>
} = {}) {
  const memoryUpdate = jest.fn().mockResolvedValue(null)
  const characterUpdate = jest.fn(async (id: string, patch: object): Promise<object | null> => ({ id, ...patch }))
  const chatUpdate = jest.fn().mockImplementation(async (id: string) => ({ id }))
  const messageUpdate = jest.fn().mockResolvedValue(null)

  const repos = {
    characters: { update: characterUpdate, findById: jest.fn().mockResolvedValue(over.character ?? null) },
    memories: {
      findByCharacterId: jest.fn().mockResolvedValue(over.memories ?? []),
      update: memoryUpdate,
    },
    chats: {
      findByCharacterId: jest.fn().mockResolvedValue(over.chats ?? []),
      findById: jest.fn().mockImplementation(async (chatId: string) =>
        (over.chats as Array<{ id: string }> | undefined)?.find((chat) => chat.id === chatId) ?? null
      ),
      getMessages: jest.fn().mockImplementation(async (chatId: string) =>
        over.messagesByChat?.[chatId] ?? []
      ),
      update: chatUpdate,
      updateMessage: messageUpdate,
    },
  }

  // `rewriteMemories` and `replaceInChatMessages` reach the repositories themselves.
  jest.mocked(getRepositories).mockReturnValue({
    chats: { replaceInMessages: replaceInMessagesMock },
    memories: {
      findByIdForCharacter: async (_characterId: string, id: string) =>
        (over.memories as Array<{ id: string }> | undefined)?.find((memory) => memory.id === id) ?? null,
    },
  } as never)

  return { repos: repos as unknown as RenameRepos, characterUpdate, memoryUpdate, chatUpdate, messageUpdate }
}

const renameDaciana = (over: Partial<RenameRequest> = {}): RenameRequest => ({
  primaryRename: { oldValue: 'Daciana', newValue: 'Morgan', caseSensitive: false },
  additionalReplacements: [],
  dryRun: true,
  ...over,
})

const emptyCounts = () => ({ spoken: { messages: 0, occurrences: 0 }, staff: { messages: 0, occurrences: 0 } })

beforeEach(() => {
  jest.clearAllMocks()
  resetReplaceRunLockForTests()
  enqueueRenderMock.mockResolvedValue({ jobId: 'job-1', isNew: true })
  updateMemoryMock.mockResolvedValue({ ok: true } as never)
  replaceInMessagesMock.mockResolvedValue({ spoken: { messages: 1, occurrences: 1 }, staff: { messages: 0, occurrences: 0 } })
})

describe('runCharacterRename — preview (dry run)', () => {
  it('counts occurrences across character fields without writing', async () => {
    const character = createMockCharacter({
      name: 'Daciana',
      description: 'Daciana is brave. Everyone respects Daciana.',
      personality: 'Reserved',
    })
    const { repos, characterUpdate } = buildRepos()

    const result = await runCharacterRename(character, renameDaciana(), 'user-1', repos)

    // name (1) + description (2) = 3 character-field matches
    expect(result.summary.characterFields).toBe(3)
    expect(result.summary.total).toBe(3)
    expect(result.dryRun).toBe(true)
    expect(result.replacements.length).toBeGreaterThan(0)
    expect(characterUpdate).not.toHaveBeenCalled()
  })

  it('counts memory and chat matches and skips Staff messages', async () => {
    const character = createMockCharacter({ id: 'char-1', name: 'Daciana' })
    const chat = createMockChat({ id: 'chat-1', title: 'A talk with Daciana' })
    const userMsg = createMockMessage({ id: 'm1', content: 'Hello Daciana, how are you?' })
    const staffMsg = createMockMessage({ id: 'm2', content: 'Daciana has joined', systemSender: 'host' })
    const memory = createMockMemory({ id: 'mem-1', content: 'Daciana likes tea', summary: 'about Daciana' })

    const { repos } = buildRepos({
      memories: [memory],
      chats: [chat],
      messagesByChat: { 'chat-1': [userMsg, staffMsg] },
    })

    const result = await runCharacterRename(character, renameDaciana(), 'user-1', repos)

    expect(result.summary.chatTitles).toBe(1)
    expect(result.summary.chatMessages).toBe(1) // staff message NOT counted
    expect(result.summary.memories).toBe(2) // content + summary
  })

  it('never counts TOOL or SYSTEM rows', async () => {
    const character = createMockCharacter({ id: 'char-1', name: 'Daciana' })
    const chat = createMockChat({ id: 'chat-1', title: 'Untitled' })
    const toolMsg = createMockMessage({ id: 't1', role: 'TOOL', content: '{"result":"Daciana"}' })
    const systemMsg = createMockMessage({ id: 's1', role: 'SYSTEM', content: 'Daciana enters' })
    const { repos } = buildRepos({ chats: [chat], messagesByChat: { 'chat-1': [toolMsg, systemMsg] } })

    const result = await runCharacterRename(character, renameDaciana(), 'user-1', repos)

    expect(result.summary.chatMessages).toBe(0)
  })

  it('counts a memory matched only in its keywords', async () => {
    const character = createMockCharacter({ id: 'char-1', name: 'Someone' })
    const memory = createMockMemory({ id: 'mem-1', content: 'likes tea', summary: 'tea', keywords: ['Daciana', 'tea'] })
    const { repos } = buildRepos({ memories: [memory] })

    const result = await runCharacterRename(character, renameDaciana(), 'user-1', repos)

    expect(result.summary.memories).toBe(1)
    expect(result.summary.total).toBe(1)
    expect(result.replacements).toEqual([expect.objectContaining({ field: 'memory.keywords' })])
  })
})

describe('runCharacterRename — execute', () => {
  it('writes character, memory, and chat updates through the shared doors', async () => {
    const character = createMockCharacter({ id: 'char-1', name: 'Daciana', description: 'Daciana the brave' })
    const chat = createMockChat({ id: 'chat-1', title: 'Daciana session' })
    const userMsg = createMockMessage({ id: 'm1', content: 'Hi Daciana' })
    const staffMsg = createMockMessage({ id: 'm2', content: 'Daciana joined', systemSender: 'host' })
    const memory = createMockMemory({ id: 'mem-1', characterId: 'char-1', content: 'Daciana is kind', summary: 'note', keywords: [] })

    const { repos, characterUpdate, memoryUpdate, chatUpdate, messageUpdate } = buildRepos({
      character,
      memories: [memory],
      chats: [chat],
      messagesByChat: { 'chat-1': [userMsg, staffMsg] },
    })

    const result = await runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', repos)

    expect(characterUpdate).toHaveBeenCalledWith('char-1', expect.objectContaining({
      name: 'Morgan',
      description: 'Morgan the brave',
    }))
    // Memories through updateMemory (re-embed, frozen archive, realtime), never a bare row write
    expect(updateMemoryMock).toHaveBeenCalledWith('char-1', 'mem-1', expect.any(Function), { userId: 'user-1' })
    expect((updateMemoryMock.mock.calls[0][2] as MemoryEditPlanner)(memory)).toEqual({ content: 'Morgan is kind' })
    expect(memoryUpdate).not.toHaveBeenCalled()
    expect(chatUpdate).toHaveBeenCalledWith('chat-1', { title: 'Morgan session' })
    // Messages through the repository's validated bulk door, spoken rows only
    expect(replaceInMessagesMock).toHaveBeenCalledWith('chat-1', 'Daciana', 'Morgan', {
      match: { caseSensitive: false, wholeWord: false },
      classes: ['spoken'],
    })
    expect(messageUpdate).not.toHaveBeenCalled()
    // Archive re-render enqueued for the chat whose messages changed
    expect(enqueueRenderMock).toHaveBeenCalledWith({ chatId: 'chat-1' }, { lane: 'backfill' })
    expect(result.errors).toEqual([])
  })

  it('runs one matcher per pair, in order, each memory pass over a fresh read', async () => {
    const character = createMockCharacter({ id: 'char-1', name: 'Daciana' })
    const chat = createMockChat({ id: 'chat-1', title: 'Untitled' })
    const before = createMockMemory({ id: 'mem-1', characterId: 'char-1', content: 'Daciana, called Dac', summary: 'x', keywords: [] })
    const memories = [before]
    const { repos } = buildRepos({
      character,
      memories,
      chats: [chat],
      messagesByChat: { 'chat-1': [createMockMessage({ id: 'm1', content: 'Daciana and Dac' })] },
    })
    const memoryPatches: Array<MemoryEditPatch | null> = []
    // Each write lands in the stored row, so the next pass reads what the last one wrote.
    updateMemoryMock.mockImplementation(async (_characterId, _id, plan) => {
      const patch = (plan as MemoryEditPlanner)(memories[0])
      memoryPatches.push(patch)
      memories[0] = { ...memories[0], ...patch } as typeof before
      return { ok: true } as never
    })

    await runCharacterRename(
      character,
      renameDaciana({ dryRun: false, additionalReplacements: [{ oldValue: 'Dac', newValue: 'Mo', caseSensitive: true }] }),
      'user-1',
      repos
    )

    expect(memoryPatches).toEqual([{ content: 'Morgan, called Dac' }, { content: 'Morgan, called Mo' }])
    expect(replaceInMessagesMock.mock.calls.map((call) => [call[1], call[2]])).toEqual([['Daciana', 'Morgan'], ['Dac', 'Mo']])
  })

  it('reports a memory whose new text could not be embedded', async () => {
    const character = createMockCharacter({ id: 'char-1', name: 'Daciana' })
    const memory = createMockMemory({ id: 'mem-1', characterId: 'char-1', content: 'Daciana', summary: 'x', keywords: [] })
    const { repos } = buildRepos({ character, memories: [memory] })
    updateMemoryMock.mockResolvedValue({ ok: false, reason: 'embedding-failed', message: 'down' } as never)

    const result = await runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', repos)

    expect(result.errors).toEqual([expect.stringContaining('mem-1')])
  })

  it('says how many messages were changed in a chat that failed partway (#1078)', async () => {
    const character = createMockCharacter({ id: 'char-1', name: 'Daciana' })
    const { repos } = buildRepos({
      character,
      chats: [createMockChat({ id: 'chat-1', title: 'A talk' })],
      messagesByChat: { 'chat-1': [createMockMessage({ id: 'm1', content: 'Hi Daciana' })] },
    })
    replaceInMessagesMock.mockRejectedValueOnce(new PartialMessageReplaceError(new Error('disk full'), {
      spoken: { messages: 2, occurrences: 2 },
      staff: { messages: 0, occurrences: 0 },
    }))

    const result = await runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', repos)

    expect(result.errors).toEqual([
      'Failed to update messages in chat chat-1: disk full (2 messages in this chat had already been changed)',
    ])
    expect(enqueueRenderMock).toHaveBeenCalledWith({ chatId: 'chat-1' }, { lane: 'backfill' })
  })

  it('refuses to execute while the Library\'s Search & Replace is running', async () => {
    const character = createMockCharacter({ id: 'char-1', name: 'Daciana' })
    const { repos, characterUpdate } = buildRepos()
    const run = beginGlobalReplace({
      progressId: null, startedAt: 'now', searchText: 'a', replaceText: 'b',
      caseSensitive: true, wholeWord: false, targets: [],
    })

    await expect(runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', repos))
      .rejects.toBeInstanceOf(ReplaceInProgressError)
    expect(characterUpdate).not.toHaveBeenCalled()

    // A preview is not a write and is not held up.
    await expect(runCharacterRename(character, renameDaciana(), 'user-1', repos)).resolves.toMatchObject({ dryRun: true })
    endGlobalReplace(run, { outcome: 'completed', result: null, error: null })
  })

  it('does not write when nothing matches', async () => {
    const character = createMockCharacter({ name: 'Daciana' })
    const { repos, characterUpdate } = buildRepos()

    const result = await runCharacterRename(
      character,
      { additionalReplacements: [{ oldValue: 'Nonexistent', newValue: 'X', caseSensitive: false }], dryRun: false },
      'user-1',
      repos
    )

    expect(result.summary.total).toBe(0)
    expect(characterUpdate).not.toHaveBeenCalled()
    expect(enqueueRenderMock).not.toHaveBeenCalled()
  })
})

// #966: every read and write is a synchronous SQLite call, so without a yield
// the whole run resolves in microtasks and the server answers nothing else.
describe('runCharacterRename — giving the server a turn', () => {
  slowRowsInEachTest()
  const character = createMockCharacter({ id: 'char-1', name: 'Daciana', description: 'Daciana the brave' })
  const chats = ['chat-1', 'chat-2', 'chat-3'].map((id) => createMockChat({ id, title: `Daciana in ${id}` }))
  const messagesByChat = Object.fromEntries(
    chats.map((chat) => [chat.id, [createMockMessage({ id: `m-${chat.id}`, content: 'Hi Daciana' })]])
  )

  it('lets waiting work in between the chats of a preview', async () => {
    const { repos } = buildRepos({ character, chats, messagesByChat })
    // Time passes only as a chat is read, before the walk over its messages
    // begins, so only the walk over the chats owes a turn.
    const clock = clockByHand()
    jest.mocked(repos.chats.getMessages).mockImplementation(async (chatId) => {
      clock.pass()
      return messagesByChat[chatId] as never
    })
    let chatsReadWhenServed = -1
    setImmediate(() => {
      chatsReadWhenServed = jest.mocked(repos.chats.getMessages).mock.calls.length
    })

    await runCharacterRename(character, renameDaciana(), 'user-1', repos)

    expect(chatsReadWhenServed).toBeGreaterThanOrEqual(0)
    expect(chatsReadWhenServed).toBeLessThan(chats.length)
  })

  it('lets waiting work in between the chats of an executed run', async () => {
    const { repos, chatUpdate } = buildRepos({ character, chats, messagesByChat })
    let titlesWrittenWhenServed = -1
    // Queued as the first title is written, so only a yield in the commit loop serves it in time.
    chatUpdate.mockImplementationOnce(async () => {
      setImmediate(() => { titlesWrittenWhenServed = chatUpdate.mock.calls.length })
      return null
    })

    await runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', repos)

    expect(chatUpdate).toHaveBeenCalledTimes(3)
    expect(titlesWrittenWhenServed).toBe(1)
  })

  it('lets waiting work in while it scans one very large chat (#1077)', async () => {
    let messagesReached = 0
    const messages = Array.from({ length: 300 }, (_unused, i) =>
      Object.defineProperty(createMockMessage({ id: `m-${i}` }), 'content', {
        enumerable: true,
        get: () => { messagesReached = i + 1; return 'Hi Daciana' },
      }))
    const { repos } = buildRepos({ character, chats: [chats[0]] })
    let reachedWhenServed = -1
    // The walk over the chats gives a turn too, once all 300 have been read.
    jest.mocked(repos.chats.getMessages).mockImplementationOnce(async () => {
      setImmediate(() => { reachedWhenServed = messagesReached })
      return messages as never
    })

    const result = await runCharacterRename(character, renameDaciana(), 'user-1', repos)

    expect(reachedWhenServed).toBeGreaterThan(0)
    expect(reachedWhenServed).toBeLessThan(300)
    expect(result.summary.chatMessages).toBe(300)
  })

  it('lets waiting work in while it scans the memories', async () => {
    const memories = Array.from({ length: 450 }, (_unused, i) => createMockMemory({ id: `mem-${i}`, content: 'Daciana' }))
    const { repos } = buildRepos({ memories })
    let served = false
    setImmediate(() => { served = true })

    await runCharacterRename(character, renameDaciana(), 'user-1', repos)

    expect(served).toBe(true)
  })

  it('keeps an edit made to a memory while the run was going', async () => {
    const memories = [createMockMemory({ id: 'mem-1', characterId: 'char-1', content: 'Daciana sings', summary: 'x', keywords: [] })]
    const { repos, characterUpdate } = buildRepos({ character, memories })
    // Edited once the pass has listed its memories and yielded before the first.
    characterUpdate.mockImplementationOnce(async () => {
      setImmediate(() => { memories[0] = { ...memories[0], content: 'Daciana sings alto' } })
      return null
    })

    await runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', repos)

    expect(updateMemoryMock).toHaveBeenCalledTimes(1)
    expect((updateMemoryMock.mock.calls[0][2] as MemoryEditPlanner)(memories[0])).toEqual({ content: 'Morgan sings alto' })
  })

  it('rewrites a title as it stands when written, and leaves one that no longer matches or is gone', async () => {
    const { repos, chatUpdate } = buildRepos({ character, chats, messagesByChat: {} })
    jest.mocked(repos.chats.findById).mockImplementation(async (id: string) => {
      if (id === 'chat-1') return createMockChat({ id, title: 'Supper with Daciana' })
      if (id === 'chat-2') return createMockChat({ id, title: 'Renamed by hand' })
      return null
    })

    const result = await runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', repos)

    expect(chatUpdate.mock.calls).toEqual([['chat-1', { title: 'Supper with Morgan' }]])
    expect(result.errors).toEqual([])
  })

  it('keeps an edit made to the character while the chats were scanned', async () => {
    const edited = { ...character, description: 'Daciana the bold' }
    const { repos, characterUpdate } = buildRepos({ character: edited, chats, messagesByChat })

    await runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', repos)

    expect(characterUpdate).toHaveBeenCalledWith('char-1', expect.objectContaining({
      name: 'Morgan',
      description: 'Morgan the bold',
    }))
  })

  it('reports a character that cannot be read again and still rewrites its chats', async () => {
    const { repos, characterUpdate, chatUpdate } = buildRepos({ chats, messagesByChat })

    const result = await runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', repos)

    expect(characterUpdate).not.toHaveBeenCalled()
    expect(chatUpdate).toHaveBeenCalledTimes(3)
    expect(result.errors).toEqual([expect.stringContaining('could not be read again')])
  })

  it('reports a character who went between the read and the write', async () => {
    const { repos, characterUpdate } = buildRepos({ character, chats, messagesByChat })
    characterUpdate.mockResolvedValue(null)

    const result = await runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', repos)

    expect(result.errors).toEqual([expect.stringContaining('no longer there')])
  })

  it.each([
    ['a chat title', { chats: [createMockChat({ id: 'chat-1', title: 'Tea with Dacey' })] }],
    ['a message', {
      chats: [createMockChat({ id: 'chat-1', title: 'Tea' })],
      messagesByChat: { 'chat-1': [createMockMessage({ id: 'm1', content: 'Good evening, Dacey.' })] },
    }],
    ['a memory', { memories: [createMockMemory({ id: 'mem-1', content: 'Dacey likes tea', summary: 'tea' })] }],
  ])('reports no error when the text is only in %s and in none of the character\'s own fields', async (where, found) => {
    const { repos, characterUpdate, chatUpdate } = buildRepos({ character, ...found })

    const result = await runCharacterRename(character, {
      additionalReplacements: [{ oldValue: 'Dacey', newValue: 'Mo', caseSensitive: false }],
      dryRun: false,
    }, 'user-1', repos)

    expect(result.summary.total).toBeGreaterThan(0)
    expect(result.errors).toEqual([])
    expect(characterUpdate).not.toHaveBeenCalled()
    expect(chatUpdate).toHaveBeenCalledTimes(where === 'a chat title' ? 1 : 0)
    expect(replaceInMessagesMock).toHaveBeenCalledTimes(where === 'a message' ? 1 : 0)
    expect(updateMemoryMock).toHaveBeenCalledTimes(where === 'a memory' ? 1 : 0)
  })

  it('reports no error when the character was edited meanwhile and nothing in it matches any more', async () => {
    const edited = createMockCharacter({ ...character, name: 'Morgan', description: 'Edited.' })
    const { repos, characterUpdate, chatUpdate } = buildRepos({ character: edited, chats, messagesByChat })

    const result = await runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', repos)

    expect(result.errors).toEqual([])
    expect(characterUpdate).not.toHaveBeenCalled()
    expect(chatUpdate).toHaveBeenCalledTimes(3)
  })
})

describe('runCharacterRename — case sensitivity', () => {
  it('respects case-sensitive matching', async () => {
    const character = createMockCharacter({ name: 'Voss', description: 'voss and Voss' })
    const { repos } = buildRepos()

    const result = await runCharacterRename(
      character,
      { additionalReplacements: [{ oldValue: 'Voss', newValue: 'Morariu', caseSensitive: true }], dryRun: true },
      'user-1',
      repos
    )

    // name 'Voss' (1) + description 'Voss' only, not 'voss' (1) = 2
    expect(result.summary.characterFields).toBe(2)
  })
})

describe('runCharacterRename — a read that fails half-way (S1.P20)', () => {
  // `strictly` makes the finders throw that S1.P25 and S1.P26 have yet to flip.
  it('says what was not changed and goes on with the rest', async () => {
    const character = createMockCharacter({ name: 'Daciana' })
    const memory = createMockMemory({ content: 'Daciana lit the lamp.', summary: '', keywords: [] })
    const fake = useFakeRepositories({
      characters: {
        findById: async () => character,
        // Its own fields are written; every read made again after that fails.
        update: async (_id, patch) => {
          fake.failReads('memories', 'findByCharacterId')
          fake.failReads('chats', 'findById')
          return { ...character, ...patch } as never
        },
      },
      memories: { findByCharacterId: async () => [memory] },
      chats: {
        findByCharacterId: async () => [createMockChat({ id: 'chat-1', title: 'Daciana at the mill' })],
        getMessages: async () => [createMockMessage({ role: 'USER', content: 'Daciana, the lamp!' })] as never,
        replaceInMessages: replaceInMessagesMock,
      },
    })

    const result = await strictly(() => runCharacterRename(character, renameDaciana({ dryRun: false }), 'user-1', fake.container))

    expect(fake.mocks.characters.update).toHaveBeenCalled()
    expect(replaceInMessagesMock).toHaveBeenCalled()
    expect(result.errors).toEqual([
      expect.stringContaining('memories could not be read again'),
      expect.stringContaining('title of chat chat-1 could not be read again'),
    ])
  })
})
