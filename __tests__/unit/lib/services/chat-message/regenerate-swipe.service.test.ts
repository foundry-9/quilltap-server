jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))

// The regeneration reads its one provider call as a stream, so the fake
// provider hands back chunks: prose in pieces, then a terminal chunk carrying
// the usage/raw/reasoning the swipe persists.
const streamChunks: Array<Record<string, unknown>> = [
  { content: 'A freshly ', done: false },
  { content: 'regenerated line.', done: false },
  {
    content: '',
    done: true,
    usage: { totalTokens: 12, promptTokens: 8, completionTokens: 4 },
    rawResponse: {},
  },
]

// The re-roll goes through the shared `streamMessage`, which owns the stall
// watchdog and the LLM log row; the test stands in for it and records what it
// was asked so the log linkage can be checked.
const streamMessage = jest.fn(async function* (_options: Record<string, unknown>) {
  for (const chunk of streamChunks) yield chunk
})

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  streamMessage: (options: Record<string, unknown>) => streamMessage(options),
}))

jest.mock('@/lib/services/chat-message/participant-resolver.service', () => ({
  resolveRespondingParticipant: jest.fn(async () => ({
    characterParticipant: { id: 'p-abigail', status: 'active' },
    character: { id: 'char-abigail', name: 'Abigail' },
    connectionProfile: { provider: 'openai', modelName: 'gpt-x', baseUrl: null, parameters: {} },
    apiKey: 'key',
    isMultiCharacter: true,
  })),
  loadAllParticipantData: jest.fn(async () => ({ participantCharacters: new Map() })),
  getRoleplayTemplate: jest.fn(async () => null),
}))

jest.mock('@/lib/services/chat-message/context-builder.service', () => ({
  buildMessageContext: jest.fn(async () => ({
    formattedMessages: [{ role: 'system', content: 'system prompt for Abigail' }],
    builtContext: {},
    isInitialMessage: false,
  })),
}))

jest.mock('@/lib/services/chat-message/user-identity-resolver.service', () => ({
  resolveUserIdentity: jest.fn(async () => ({ name: 'Revenant', description: '' })),
}))

const regenerateEditedMessageMemories = jest.fn(async (..._args: unknown[]) => ({ memoriesRetired: 1, jobId: 'job-1' as string | null }))
jest.mock('@/lib/services/chat-message/message-edit-impact', () => ({
  ...jest.requireActual('@/lib/services/chat-message/message-edit-impact'),
  regenerateEditedMessageMemories: (...args: unknown[]) => regenerateEditedMessageMemories(...args),
}))

const enqueueConversationRender = jest.fn(async (..._args: unknown[]) => ({ jobId: 'render-1', isNew: true }))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  ...jest.requireActual('@/lib/background-jobs/queue-service'),
  enqueueConversationRender: (...args: unknown[]) => enqueueConversationRender(...args),
}))

const retireMemories = jest.fn(async (..._args: unknown[]) => ({ retired: 1 }))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/memory/retire', () => ({
  retireMemories: (...args: unknown[]) => retireMemories(...args),
}))

import { regenerateMessageAsSwipe } from '@/lib/services/chat-message/regenerate-swipe.service'
import { runSwipeRegeneration } from '@/lib/services/chat-message/regenerate-swipe-stream'
import { stopActiveTurns } from '@/lib/chat/turn-control'
import { allowRunsAfterUnlock, stopRunsForLock } from '@/lib/process/stoppable-runs'
import { resolveRespondingParticipant } from '@/lib/services/chat-message/participant-resolver.service'
import type { StoredLineMemory } from '@/lib/database/repositories/memories.repository'
import { useFakeRepositories } from '@/__tests__/helpers/fake-repositories'
import type { MessageEvent, ChatMetadataBase } from '@/lib/schemas/types'
import { getRepositories } from '@/lib/repositories/factory'
import { getInstanceSettings } from '@/lib/instance-settings'
import { InvalidSettingError } from '@/lib/instance-settings/errors'

const now = Date.now()
const iso = (ms: number) => new Date(ms).toISOString()

/** The settings are read through getInstanceSettings(); everything else comes from getRepositories(). */
const wireInstanceSettings = (repos: object): never => {
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  return repos as never
}

const buildRepos = (overrides: Record<string, unknown> = {}) => wireInstanceSettings({
  chats: {
    addMessage: jest.fn(async () => {}),
    updateMessage: jest.fn(async () => {}),
    update: jest.fn(async () => {}),
    getMessages: jest.fn(async () => []),
  },
  memories: {
  },
  memoryExtractionCursors: { updateForSwipeGroup: jest.fn(async () => 0) },
  ...overrides,
}) as never

const chat = {
  id: 'chat-1',
  participants: [],
  activeTypingParticipantId: null,
} as unknown as ChatMetadataBase

const makeMessage = (id: string, role: 'USER' | 'ASSISTANT', createdMs: number, participantId: string | null, extra: Partial<MessageEvent> = {}): MessageEvent => ({
  type: 'message',
  id,
  role,
  content: `${role} content`,
  attachments: [],
  createdAt: iso(createdMs),
  participantId,
  ...extra,
}) as MessageEvent

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getInstanceSettings).mockResolvedValue({ memoryCascadePreferences: { onSwipeRegenerate: 'DELETE_MEMORIES' } } as never)
})

describe('a regeneration cut short', () => {
  const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail')
  const cutShortBy = async (cut: () => void) => {
    const addMessage = jest.fn(async () => {})
    const repos = buildRepos({ chats: { addMessage, updateMessage: jest.fn(), update: jest.fn(), getMessages: jest.fn(async () => []) } })
    // The shared stream ends quietly at a stop, with what had arrived.
    streamMessage.mockImplementationOnce(async function* () {
      yield { content: 'A freshly ', done: false }
      cut()
    })
    const run = runSwipeRegeneration({ repos, userId: 'user-1', chat, targetMessage: target, allMessages: [target] })
    const error = await run.then(() => null, (e: Error) => e)
    expect(addMessage).not.toHaveBeenCalled()
    expect(retireMemories).not.toHaveBeenCalled()
    expect(enqueueConversationRender).not.toHaveBeenCalled()
    return error
  }

  it('by the operator’s Stop files nothing: the original line stands', async () => {
    expect((await cutShortBy(() => void stopActiveTurns('chat-1')))?.name).toBe('SwipeStoppedError')
  })

  it('by the lock files nothing, and says why', async () => {
    let locked: Promise<void> | undefined
    expect((await cutShortBy(() => { locked = stopRunsForLock() }))?.message).toContain('Quilltap was locked')
    await locked
    allowRunsAfterUnlock()
  })
})

describe('regenerateMessageAsSwipe', () => {
  it('clears a running summary that covers any version of the line', async () => {
    const update = jest.fn(async (_id: string, _changes: Record<string, unknown>) => {})
    const repos = buildRepos({
      chats: {
        addMessage: jest.fn(async () => {}),
        updateMessage: jest.fn(async () => {}),
        update,
        getMessages: jest.fn(async () => []),
        findById: jest.fn(async () => ({
          id: 'chat-1', contextSummary: 'Abigail refused.', summaryAnchorMessageIds: ['msg-user', 'msg-abigail-2'], compactionGeneration: 3,
        })),
      },
    })
    const swipe = (id: string, swipeIndex: number) =>
      makeMessage(id, 'ASSISTANT', now + 100, 'p-abigail', { swipeGroupId: 'swipe-msg-abigail', swipeIndex })
    const target = swipe('msg-abigail', 0)
    // The summary was folded from the second version; the third replaces both.
    await regenerateMessageAsSwipe({
      repos, userId: 'user-1', chat, targetMessage: target,
      allMessages: [makeMessage('msg-user', 'USER', now, 'p-revenant'), target, swipe('msg-abigail-2', 1)],
    })
    expect(update).toHaveBeenCalledWith('chat-1', expect.objectContaining({ contextSummary: null, summaryAnchorMessageIds: [], lastSummaryTurn: 0 }))
  })

  // Informs re-apply on a swipe and are never consumed by one. A swipe re-rolls
  // a line that was already spoken, so it must see exactly the passages that
  // line's generation saw — and it must not spend a brand-new passage that was
  // meant for the character's next real turn.
  describe('inform re-apply', () => {
    it('hands the memory cursors on the replaced line to the new version, once it is filed (#1122)', async () => {
      const order: string[] = []
      const updateForSwipeGroup = jest.fn(async (..._args: unknown[]) => { order.push('cursors'); return 1 })
      const addMessage = jest.fn(async () => { order.push('swipe') })
      const repos = buildRepos({
        chats: { addMessage, updateMessage: jest.fn(async () => {}), update: jest.fn(async () => {}), getMessages: jest.fn(async () => []) },
        memoryExtractionCursors: { updateForSwipeGroup },
      })
      const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail')

      await regenerateMessageAsSwipe({ repos, userId: 'user-1', chat, targetMessage: target, allMessages: [target] })

      expect(updateForSwipeGroup).toHaveBeenCalledWith('chat-1', 'swipe-msg-abigail')
      expect(order).toEqual(['swipe', 'cursors'])
    })

    it('passes the target and its whole swipe group to the context builder', async () => {
      const { buildMessageContext } = require('@/lib/services/chat-message/context-builder.service')
      const repos = buildRepos()
      const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail', {
        swipeGroupId: 'swipe-msg-abigail',
        swipeIndex: 0,
      })
      const sibling = makeMessage('msg-abigail-2', 'ASSISTANT', now + 100, 'p-abigail', {
        swipeGroupId: 'swipe-msg-abigail',
        swipeIndex: 1,
      })
      const allMessages = [makeMessage('msg-user', 'USER', now, 'p-revenant'), target, sibling]

      await regenerateMessageAsSwipe({ repos, userId: 'user-1', chat, targetMessage: target, allMessages })

      const passedOptions = buildMessageContext.mock.calls[0][0]
      expect(passedOptions.regenerationOfMessageIds).toEqual(
        expect.arrayContaining(['msg-abigail', 'msg-abigail-2']),
      )
      expect(passedOptions.regenerationOfMessageIds).toHaveLength(2)
    })

    it('passes just the target when it has no group yet', async () => {
      const { buildMessageContext } = require('@/lib/services/chat-message/context-builder.service')
      const repos = buildRepos()
      const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail')
      const allMessages = [makeMessage('msg-user', 'USER', now, 'p-revenant'), target]

      await regenerateMessageAsSwipe({ repos, userId: 'user-1', chat, targetMessage: target, allMessages })

      expect(buildMessageContext.mock.calls[0][0].regenerationOfMessageIds).toEqual(['msg-abigail'])
    })

    it('never consumes an inform', async () => {
      const markConsumed = jest.fn()
      const repos = buildRepos({ chatInforms: { markConsumed } })
      const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail')
      const allMessages = [makeMessage('msg-user', 'USER', now, 'p-revenant'), target]

      await regenerateMessageAsSwipe({ repos, userId: 'user-1', chat, targetMessage: target, allMessages })

      expect(markConsumed).not.toHaveBeenCalled()
    })
  })

  // A re-roll is filed like a turn's reply: the seat's own name tag stripped
  // and the line cut where the model began another participant's turn.
  it('strips its own name tag and cuts at a foreign speaker before filing', async () => {
    const { buildMessageContext } = require('@/lib/services/chat-message/context-builder.service')
    buildMessageContext.mockResolvedValueOnce({
      formattedMessages: [{ role: 'system', content: 'system prompt for Abigail' }],
      builtContext: { seatNames: { ownTerms: ['Abigail'], foreignTerms: ['Bram'], anchorName: 'Abigail' } },
      isInitialMessage: false,
    })
    const saved = streamChunks.splice(0, streamChunks.length,
      { content: '[Abigail] I pour the tea and wait.', done: false },
      { content: '\n\n[Bram] I drink it all and leave.', done: false },
      { content: '', done: true, rawResponse: {} },
    )
    try {
      const repos = buildRepos()
      const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail')
      const allMessages = [makeMessage('msg-user', 'USER', now, 'p-revenant'), target]

      const newSwipe = await regenerateMessageAsSwipe({ repos, userId: 'user-1', chat, targetMessage: target, allMessages })

      expect(newSwipe.content).toBe('I pour the tea and wait.')
      expect((repos as any).chats.addMessage).toHaveBeenCalledWith(
        'chat-1', expect.objectContaining({ content: 'I pour the tea and wait.' }),
      )
    } finally {
      streamChunks.splice(0, streamChunks.length, ...saved)
    }
  })

  it('attributes the new swipe to the original message participant and groups it in place', async () => {
    const repos = buildRepos()
    const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail')
    const allMessages = [
      makeMessage('msg-user', 'USER', now, 'p-revenant'),
      target,
    ]

    const newSwipe = await regenerateMessageAsSwipe({
      repos,
      userId: 'user-1',
      chat,
      targetMessage: target,
      allMessages,
    })

    // Attributed to Abigail (the original's participant), not the user / first participant.
    expect(newSwipe.participantId).toBe('p-abigail')
    expect(newSwipe.content).toBe('A freshly regenerated line.')
    expect(newSwipe.swipeGroupId).toBe('swipe-msg-abigail')
    expect(newSwipe.swipeIndex).toBe(1)
    // Same timestamp as the original so it stays in place.
    expect(newSwipe.createdAt).toBe(target.createdAt)

    // The responder was resolved from the target's own participant.
    expect(resolveRespondingParticipant).toHaveBeenCalledWith(
      repos, chat, 'p-abigail', true
    )

    // The original is anchored at index 0 of the new group (persisted, not just in-memory).
    expect((repos as any).chats.updateMessage).toHaveBeenCalledWith(
      'chat-1', 'msg-abigail', { swipeGroupId: 'swipe-msg-abigail', swipeIndex: 0 }
    )
    expect((repos as any).chats.addMessage).toHaveBeenCalledTimes(1)
  })

  it('logs the re-roll against the chat and the swipe it produced, so the Inspector can find it', async () => {
    const repos = buildRepos()
    const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail')
    const allMessages = [makeMessage('msg-user', 'USER', now, 'p-revenant'), target]

    const newSwipe = await regenerateMessageAsSwipe({
      repos, userId: 'user-1', chat, targetMessage: target, allMessages,
    })

    expect(streamMessage).toHaveBeenCalledTimes(1)
    expect(streamMessage.mock.calls[0][0]).toMatchObject({
      userId: 'user-1',
      chatId: 'chat-1',
      characterId: 'char-abigail',
      messageId: newSwipe.id,
      tools: [],
    })
  })

  it('appends to an existing swipe group without re-anchoring the original', async () => {
    const repos = buildRepos()
    const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail', { swipeGroupId: 'swipe-msg-abigail', swipeIndex: 0 })
    const sibling = makeMessage('msg-swipe-1', 'ASSISTANT', now + 100, 'p-abigail', { swipeGroupId: 'swipe-msg-abigail', swipeIndex: 1 })
    const allMessages = [makeMessage('msg-user', 'USER', now, 'p-revenant'), target, sibling]

    const newSwipe = await regenerateMessageAsSwipe({
      repos, userId: 'user-1', chat, targetMessage: target, allMessages,
    })

    expect(newSwipe.swipeIndex).toBe(2) // max(0,1) + 1
    expect(newSwipe.participantId).toBe('p-abigail')
    // Original already grouped → no re-anchor write.
    expect((repos as any).chats.updateMessage).not.toHaveBeenCalled()
  })

  it('reports each step to onProgress and streams the new line in pieces', async () => {
    const repos = buildRepos()
    const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail')
    const allMessages = [makeMessage('msg-user', 'USER', now, 'p-revenant'), target]
    const events: Array<Record<string, unknown>> = []

    const newSwipe = await regenerateMessageAsSwipe({
      repos,
      userId: 'user-1',
      chat,
      targetMessage: target,
      allMessages,
      onProgress: (e) => { events.push(e as unknown as Record<string, unknown>) },
    })

    // The prose arrives as deltas, in order, and concatenates to the saved line.
    const deltas = events.filter(e => e.kind === 'delta').map(e => e.content)
    expect(deltas).toEqual(['A freshly ', 'regenerated line.'])
    expect(newSwipe.content).toBe('A freshly regenerated line.')

    // Every status the Salon narrates says "Regenerating", so the strip above
    // the composer never reads like an ordinary first-time turn.
    const statuses = events.filter(e => e.kind === 'status')
    expect(statuses.length).toBeGreaterThan(0)
    for (const status of statuses) {
      expect(String(status.message)).toMatch(/regenerating/i)
    }
    expect(statuses.map(s => s.stage)).toContain('regenerating')
  })

  it('refuses an empty reply before any write or memory cascade (#183)', async () => {
    streamMessage.mockImplementationOnce(async function* () {
      yield { content: '', reasoningContent: 'thinking only', done: false }
      yield { content: '', done: true, usage: { totalTokens: 3, promptTokens: 3, completionTokens: 0 } }
    })
    const findBySourceMessageIds = jest.fn(async () => [{ id: 'mem-1' }])
    const repos = buildRepos({ memories: { findBySourceMessageIds } })
    const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail')

    await expect(regenerateMessageAsSwipe({
      repos,
      userId: 'user-1',
      chat,
      targetMessage: target,
      allMessages: [makeMessage('msg-user', 'USER', now, 'p-revenant'), target],
    })).rejects.toThrow(/empty reply/)

    expect((repos as any).chats.addMessage).not.toHaveBeenCalled()
    expect((repos as any).chats.updateMessage).not.toHaveBeenCalled()
    expect(findBySourceMessageIds).not.toHaveBeenCalled()
    expect(enqueueConversationRender).not.toHaveBeenCalled()
  })

  // #954: the search chunks held the replaced line until the chat's next turn.
  describe('the conversation render', () => {
    const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail')
    const run = (repos: never) => regenerateMessageAsSwipe({
      repos, userId: 'user-1', chat, targetMessage: target,
      allMessages: [makeMessage('msg-user', 'USER', now, 'p-revenant'), target],
    })

    it('is queued once the new line is stored', async () => {
      const repos = buildRepos()
      await run(repos)
      expect(enqueueConversationRender).toHaveBeenCalledTimes(1)
      expect(enqueueConversationRender).toHaveBeenCalledWith({ chatId: 'chat-1' })
      expect(enqueueConversationRender.mock.invocationCallOrder[0])
        .toBeGreaterThan((repos as any).chats.addMessage.mock.invocationCallOrder[0])
    })

    it('does not cost the swipe when it cannot be queued', async () => {
      enqueueConversationRender.mockRejectedValueOnce(new Error('queue is shut'))
      expect((await run(buildRepos())).content).toBe('A freshly regenerated line.')
    })
  })

  // #236: a swipe retired the replaced line's memories and formed none for
  // the new one. It now re-extracts the turn with the new line in its place.
  describe('memory cascade', () => {
    const opener = makeMessage('msg-user', 'USER', now, 'p-revenant')
    const target = makeMessage('msg-abigail', 'ASSISTANT', now + 100, 'p-abigail')
    const cascade = (onSwipeRegenerate: string) => {
      jest.mocked(getInstanceSettings).mockResolvedValue({ memoryCascadePreferences: { onSwipeRegenerate } } as never)
      return {}
    }

    it('retires the replaced line\'s memories and enqueues extraction over the stored transcript', async () => {
      const findBySourceMessageIds = jest.fn(async () => [{ id: 'mem-1' }])
      const repos = buildRepos({ memories: { findBySourceMessageIds } }) as any
      let stored: MessageEvent[] = [opener, target]
      repos.chats.addMessage.mockImplementation(async (_chatId: string, m: MessageEvent) => { stored = [...stored, m] })
      repos.chats.getMessages.mockImplementation(async () => stored)

      const newSwipe = await regenerateMessageAsSwipe({
        repos, userId: 'user-1', chat, targetMessage: target, allMessages: [opener, target],
      })

      expect(regenerateEditedMessageMemories).toHaveBeenCalledTimes(1)
      const [passedChat, transcript, passedTarget, options] = regenerateEditedMessageMemories.mock.calls[0] as any[]
      expect(passedChat).toBe(chat)
      expect(transcript.map((m: MessageEvent) => m.id)).toEqual(['msg-user', 'msg-abigail', newSwipe.id])
      expect(passedTarget).toMatchObject({ id: 'msg-abigail', swipeGroupId: 'swipe-msg-abigail', swipeIndex: 0 })
      expect(options).toEqual({ reason: 'swipe-regenerate' })
      // The helper retired them; no second retire beside it.
      expect(retireMemories).not.toHaveBeenCalled()
      expect(findBySourceMessageIds).not.toHaveBeenCalled()
    })

    it('treats REGENERATE_MEMORIES the same way', async () => {
      const repos = buildRepos(cascade('REGENERATE_MEMORIES'))
      await regenerateMessageAsSwipe({ repos, userId: 'user-1', chat, targetMessage: target, allMessages: [opener, target] })
      expect(regenerateEditedMessageMemories).toHaveBeenCalledTimes(1)
    })

    // The default removes them, whatever was chosen (S1.P15).
    it('keeps the memories, and the new line, when the saved choice is damaged', async () => {
      jest.mocked(getInstanceSettings).mockImplementation((async (options?: { require?: string[] }) => {
        if (options?.require?.includes('memoryCascadePreferences')) throw new InvalidSettingError('memoryCascadePreferences', 40, ['onMessageDelete'])
        return { memoryCascadePreferences: { onSwipeRegenerate: 'DELETE_MEMORIES' } }
      }) as never)
      const newSwipe = await regenerateMessageAsSwipe({ repos: buildRepos(), userId: 'user-1', chat, targetMessage: target, allMessages: [opener, target] })
      expect(newSwipe.content).toBe('A freshly regenerated line.')
      expect(regenerateEditedMessageMemories).not.toHaveBeenCalled()
      expect(retireMemories).not.toHaveBeenCalled()
    })

    it('neither retires nor extracts under KEEP_MEMORIES', async () => {
      const findBySourceMessageIds = jest.fn(async () => [{ id: 'mem-1' }])
      const repos = buildRepos({ ...cascade('KEEP_MEMORIES'), memories: { findBySourceMessageIds } })
      await regenerateMessageAsSwipe({ repos, userId: 'user-1', chat, targetMessage: target, allMessages: [opener, target] })
      expect(regenerateEditedMessageMemories).not.toHaveBeenCalled()
      expect(retireMemories).not.toHaveBeenCalled()
      expect(findBySourceMessageIds).not.toHaveBeenCalled()
    })

    it('still retires the replaced line\'s memories when nothing can extract the new one', async () => {
      regenerateEditedMessageMemories.mockResolvedValueOnce({ memoriesRetired: 0, jobId: null })
      const row = (id: string, extra: Partial<StoredLineMemory> = {}): StoredLineMemory => ({
        id, sourceMessageId: 'msg-abigail', characterId: 'char-1', kind: 'semantic', source: 'AUTO', tier: 'hot',
        sceneCloseId: null, keystone: false, keywords: [], ...extra,
      })
      const fake = useFakeRepositories({
        chats: { addMessage: jest.fn(), updateMessage: jest.fn(), update: jest.fn(), getMessages: async () => [] },
        memoryExtractionCursors: { updateForSwipeGroup: async () => 0 },
        memories: {
          findBySourceMessageIds: async () => [
            row('mem-1'), row('mem-2'), row('from-a-close', { sceneCloseId: 'close-1' }), row('keystone', { keystone: true }),
          ],
        },
      })
      await regenerateMessageAsSwipe({ repos: fake.container, userId: 'user-1', chat, targetMessage: target, allMessages: [opener, target] })
      expect(fake.mocks.memories.findBySourceMessageIds).toHaveBeenCalledWith(['msg-abigail'])
      expect(retireMemories).toHaveBeenCalledWith(['mem-1', 'mem-2'], { reason: 'swipe-regenerate' })
    })

    it('keeps the swipe when the cascade fails', async () => {
      regenerateEditedMessageMemories.mockRejectedValueOnce(new Error('boom'))
      const repos = buildRepos()
      const newSwipe = await regenerateMessageAsSwipe({ repos, userId: 'user-1', chat, targetMessage: target, allMessages: [opener, target] })
      expect(newSwipe.content).toBe('A freshly regenerated line.')
    })
  })

  it('refuses to regenerate staff/system messages', async () => {
    const repos = buildRepos()
    const staff = makeMessage('msg-host', 'ASSISTANT', now + 100, null, { systemSender: 'host' } as Partial<MessageEvent>)

    await expect(regenerateMessageAsSwipe({
      repos, userId: 'user-1', chat, targetMessage: staff, allMessages: [staff],
    })).rejects.toThrow(/staff and system/i)
    expect((repos as any).chats.addMessage).not.toHaveBeenCalled()
  })
})
