/**
 * A `.qtap` bundle carrying a retired `context-summary` row (4.17
 * data-model leftovers, Phase 4).
 *
 * Versions before 4.17 wrote a `context-summary` row beside every summary
 * fold. The current export never carries one, but a bundle from a version
 * that did may. `ChatEventSchema` no longer admits the type, so the importer
 * must skip the row (with a debug log) rather than try to insert it and
 * report a failed message. Both message paths are covered: a chat imported
 * under its own id (source message ids kept) and one reminted under a fresh id.
 *
 * The chats repository stub validates through the real `ChatEventSchema`, as
 * `addMessage` does, so an attempted insert of the row would surface as a
 * warning.
 */

import { createMockExportManifest, generateId } from '../../fixtures/test-factories'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/logger', () => {
  const child = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return {
    logger: {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      child: jest.fn().mockReturnValue(child),
    },
  }
})

import { executeImport } from '@/lib/import/quilltap-import-service'
import { remintChatMessageIds } from '@/lib/import/quilltap-import/message-id-remap'
import { getRepositories } from '@/lib/repositories/factory'
import { plainRepositoryMocks } from '../../../../helpers/plain-repository-mocks'
import { logger } from '@/lib/logger'
import { ChatEventSchema, isRetiredChatEventType } from '@/lib/schemas/types'

const childLogger = (logger.child as jest.Mock)() as Record<'debug' | 'info' | 'warn' | 'error', jest.Mock>

function repoStub(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>()
  return new Proxy(overrides, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop]
      if (!cache.has(prop)) cache.set(prop, jest.fn().mockResolvedValue(null))
      return cache.get(prop)
    },
  })
}

const SOURCE_CHAT_ID = '51111111-1111-4111-8111-111111111111'
const USER_MSG = '52222222-2222-4222-8222-222222222221'
const SUMMARY_ROW = '52222222-2222-4222-8222-222222222222'
const REPLY = '52222222-2222-4222-8222-222222222223'
const SEAT = '53333333-3333-4333-8333-333333333333'

function bundleChat() {
  return {
    id: SOURCE_CHAT_ID,
    userId: 'someone',
    title: 'The Brass Orrery',
    participants: [{ id: SEAT }],
    tags: [],
    summaryAnchorMessageIds: [USER_MSG, SUMMARY_ROW],
    messages: [
      { type: 'message', id: USER_MSG, role: 'USER', content: 'Wind the orrery, please.', attachments: [], createdAt: '2026-04-02T09:00:00.000Z' },
      { type: 'context-summary', id: SUMMARY_ROW, context: 'Mabel asked for the orrery to be wound.', createdAt: '2026-04-02T09:00:01.000Z' },
      { type: 'message', id: REPLY, role: 'ASSISTANT', participantId: SEAT, content: 'Gears turn; Saturn swings past.', attachments: [], createdAt: '2026-04-02T09:00:02.000Z' },
    ],
    createdAt: '2026-04-02T09:00:00.000Z',
    updatedAt: '2026-04-02T09:05:00.000Z',
  }
}

describe('import — a bundle carrying a retired context-summary row', () => {
  let chats: Map<string, Record<string, unknown>>
  let inserted: Array<{ chatId: string; message: Record<string, unknown> }>

  beforeEach(() => {
    jest.clearAllMocks()
    chats = new Map()
    inserted = []

    const chatsRepo = repoStub({
      findById: jest.fn(async (id: string) => chats.get(id) ?? null),
      create: jest.fn(async (data: Record<string, unknown>, opts?: { id?: string }) => {
        const id = opts?.id ?? generateId()
        const row = { ...data, id }
        chats.set(id, row)
        return row
      }),
      addMessage: jest.fn(async (chatId: string, msg: Record<string, unknown>) => {
        const validated = ChatEventSchema.parse(msg)
        inserted.push({ chatId, message: validated as Record<string, unknown> })
        return validated
      }),
    })
    const userRepos = new Proxy({} as Record<string, unknown>, {
      get(_t, prop: string) {
        if (prop === 'chats') return chatsRepo
        return repoStub()
      },
    })
    ;(getRepositories as jest.Mock).mockReturnValue(
      plainRepositoryMocks(new Proxy({} as Record<string, unknown>, { get: () => repoStub() }), userRepos)
    )
  })

  function archive() {
    return {
      manifest: createMockExportManifest({ exportType: 'chats' }),
      data: { chats: [bundleChat()] },
    }
  }

  it.each([
    ['under its own id (source message ids kept)', true],
    ['under a fresh id (message ids reminted)', false],
  ])('imports the chat %s without the row and without a warning', async (_label, preserveIds) => {
    const result = await executeImport(generateId(), archive() as never, {
      conflictStrategy: 'skip',
      includeMemories: false,
      includeRelatedEntities: true,
      preserveIds,
    })

    // (The stubbed repositories trip an unrelated open-documents step; only
    // message warnings concern this test.)
    expect(result.warnings.filter((w) => /message/i.test(w))).toEqual([])
    expect(result.imported.chats).toBe(1)
    expect(result.imported.messages).toBe(2)
    expect(inserted.map((m) => m.message.type)).toEqual(['message', 'message'])
    expect(inserted.map((m) => m.message.content)).toEqual([
      'Wind the orrery, please.',
      'Gears turn; Saturn swings past.',
    ])
    if (preserveIds) expect(inserted.map((m) => m.message.id)).toEqual([USER_MSG, REPLY])

    expect(childLogger.warn).not.toHaveBeenCalledWith('Failed to import chat message', expect.anything())
    expect(childLogger.debug).toHaveBeenCalledWith(
      'Skipping retired chat event rows in the bundle',
      expect.objectContaining({ sourceChatId: SOURCE_CHAT_ID, skipped: 1 }),
    )
  })

  it('remint gives the row no id, so a summary anchor naming it is dropped', () => {
    const chat = bundleChat()
    const reminted = remintChatMessageIds(
      { summaryAnchorMessageIds: chat.summaryAnchorMessageIds },
      chat.messages as never,
    )

    expect(reminted.messages).toHaveLength(2)
    expect(reminted.messages.some((m) => isRetiredChatEventType(m.type))).toBe(false)
    expect(reminted.idMap.has(SUMMARY_ROW)).toBe(false)
    expect(reminted.chatPatch.summaryAnchorMessageIds).toEqual([reminted.idMap.get(USER_MSG)])
    expect(reminted.droppedRefs).toBe(1)
  })
})
