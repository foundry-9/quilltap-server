/**
 * #523: GET /api/v1/characters/[id]?action=chats read every message of every
 * chat the character is in, then sorted, searched and sliced a page of ten.
 * A character with hundreds of long chats paid for all of them on every visit
 * to its Conversations tab.
 *
 * The page is now cut from the chat rows alone (sorted on stored activity),
 * and only the page's chats have their messages read. A search term matches
 * titles from the rows and message text through one scoped query, so a search
 * reads no transcript to decide what matches.
 */

import { describe, it, expect, beforeEach } from '@jest/globals'

jest.mock('@/lib/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    child: jest.fn(() => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() })),
  },
}))

jest.mock('@/lib/sillytavern/character', () => ({
  exportSTCharacter: jest.fn(),
  createSTCharacterPNG: jest.fn(),
}))

jest.mock('@/lib/photos/resolve-character-avatar', () => ({
  readCharacterAvatarBuffer: jest.fn(async () => null),
}))

const { handleGet } = require('@/app/api/v1/characters/[id]/handlers/get')

const CHARACTER = { id: 'char-1', name: 'Ottoline Fenwick', archivedAt: null, defaultImageId: null }
const CHAT_COUNT = 50

interface FixtureChat {
  id: string
  userId: string
  title: string
  createdAt: string
  updatedAt: string
  lastMessageAt: string | null
  tags: string[]
  projectId: string | null
}

interface FixtureMessage {
  id: string
  type: string
  role: string
  content: string
  createdAt: string
}

function iso(day: number, hour = 0): string {
  return new Date(Date.UTC(2026, 0, 1 + day, hour)).toISOString()
}

/**
 * Fifty chats in an order unrelated to their activity, with ties (several share
 * a `lastMessageAt`), a few with no `lastMessageAt` (dated by `createdAt`), and
 * two that belong to another user id.
 */
function buildChats(): FixtureChat[] {
  const chats: FixtureChat[] = []
  for (let i = 0; i < CHAT_COUNT; i++) {
    const n = (i * 17) % CHAT_COUNT
    chats.push({
      id: `chat-${String(i).padStart(2, '0')}`,
      userId: i === 7 || i === 31 ? 'user-other' : 'user-1',
      title: i % 9 === 0 ? `The Lantern affair ${i}` : `Tea at the club ${i}`,
      createdAt: iso(n),
      updatedAt: iso(n, 5),
      lastMessageAt: i % 11 === 0 ? null : iso(Math.floor(n / 2), 12),
      tags: [],
      projectId: null,
    })
  }
  return chats
}

/** Each chat's transcript: spoken lines, a system row, a tool row and a staff event. */
function buildMessages(chatId: string, index: number): FixtureMessage[] {
  const base = Date.UTC(2026, 2, 1) + index * 3_600_000
  const at = (k: number) => new Date(base + k * 60_000).toISOString()
  const messages: FixtureMessage[] = [
    { id: `${chatId}-m1`, type: 'message', role: 'USER', content: `Hello ${index}`, createdAt: at(1) },
    { id: `${chatId}-m2`, type: 'message', role: 'ASSISTANT', content: `Good evening ${index}`, createdAt: at(2) },
    { id: `${chatId}-m3`, type: 'message', role: 'SYSTEM', content: 'A note from the management', createdAt: at(3) },
    { id: `${chatId}-m4`, type: 'message', role: 'TOOL', content: '{"result":1}', createdAt: at(4) },
    { id: `${chatId}-e1`, type: 'context-summary', role: 'SYSTEM', content: 'summary', createdAt: at(5) },
  ]
  for (let k = 0; k < index % 4; k++) {
    messages.push({ id: `${chatId}-x${k}`, type: 'message', role: 'USER', content: `More ${k}`, createdAt: at(10 + k) })
  }
  return messages
}

/**
 * What the page held before the change, computed the old way: every user chat
 * with its messages, stably sorted newest activity first, then sliced.
 */
function oldPage(chats: FixtureChat[], messagesOf: Map<string, FixtureMessage[]>, offset: number, limit: number) {
  const time = (c: FixtureChat) => new Date(c.lastMessageAt ?? c.createdAt).getTime()
  const rows = chats.filter((c) => c.userId === 'user-1').sort((a, b) => time(b) - time(a))
  return {
    total: rows.length,
    page: rows.slice(offset, offset + limit).map((chat) => {
      const messages = messagesOf.get(chat.id) ?? []
      return {
        id: chat.id,
        title: chat.title,
        lastMessageAt: chat.lastMessageAt ?? chat.createdAt,
        count: messages.filter((m) => m.type === 'message' && m.role !== 'SYSTEM' && m.role !== 'TOOL').length,
        recent: messages
          .filter((m) => m.type === 'message')
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
          .slice(0, 3)
          .map((m) => m.id),
      }
    }),
  }
}

function chatsRequest(query: string): any {
  const url = `http://localhost/api/v1/characters/${CHARACTER.id}?action=chats${query}`
  return { url, nextUrl: new URL(url) }
}

describe('GET /api/v1/characters/[id]?action=chats (#523)', () => {
  let chats: FixtureChat[]
  let messagesOf: Map<string, FixtureMessage[]>
  let ctx: any

  beforeEach(() => {
    chats = buildChats()
    messagesOf = new Map(chats.map((c, i) => [c.id, buildMessages(c.id, i)]))
    ctx = {
      user: { id: 'user-1' },
      repos: {
        characters: {
          findByIdRaw: jest.fn(async () => CHARACTER),
          findById: jest.fn(async () => CHARACTER),
        },
        chats: {
          findByCharacterId: jest.fn(async () => chats.map((c) => ({ ...c }))),
          getMessages: jest.fn(async (chatId: string) => (messagesOf.get(chatId) ?? []).map((m) => ({ ...m }))),
          findChatIdsWithMessageText: jest.fn(async () => [] as string[]),
        },
        projects: { findById: jest.fn(async () => null) },
        conversationChunks: { countByChatIds: jest.fn(async () => new Map()) },
        tags: { findById: jest.fn(async () => null) },
        memories: { countByChatId: jest.fn(async () => 0) },
        files: { findById: jest.fn(async () => null) },
      },
    }
  })

  it('reads the messages of the page only: 50 chats, limit=10, at most 10 transcripts', async () => {
    const res = await handleGet(chatsRequest('&limit=10'), ctx, CHARACTER.id)

    expect(res.status).toBe(200)
    expect(ctx.repos.chats.getMessages.mock.calls.length).toBeLessThanOrEqual(10)
  })

  it('serves the same page, in the same order, with the same counts as before', async () => {
    for (const [offset, limit] of [[0, 10], [10, 10], [40, 10], [5, 200]]) {
      ctx.repos.chats.getMessages.mockClear()
      const res = await handleGet(chatsRequest(`&limit=${limit}&offset=${offset}`), ctx, CHARACTER.id)
      const body = await res.json()
      const expected = oldPage(chats, messagesOf, offset, limit)

      expect(body.total).toBe(expected.total)
      expect(
        body.chats.map((c: any) => ({
          id: c.id,
          title: c.title,
          lastMessageAt: c.lastMessageAt,
          count: c._count.messages,
          recent: c.messages.map((m: any) => m.id),
        })),
      ).toEqual(expected.page)
      // Never a transcript outside the page.
      const read = ctx.repos.chats.getMessages.mock.calls.map((call: any[]) => call[0]).sort()
      expect(read).toEqual(expected.page.map((p) => p.id).sort())
    }
  })

  it('a search matches titles from the rows and message text through the scoped query, reading no transcript to search', async () => {
    const userChatIds = chats.filter((c) => c.userId === 'user-1').map((c) => c.id)
    // Two chats hold the term in a message; one of them also matches by title.
    ctx.repos.chats.findChatIdsWithMessageText.mockResolvedValue(['chat-03', 'chat-18'])

    const res = await handleGet(chatsRequest('&search=LANTERN&limit=200'), ctx, CHARACTER.id)
    const body = await res.json()

    expect(ctx.repos.chats.findChatIdsWithMessageText).toHaveBeenCalledTimes(1)
    const [term, scope] = ctx.repos.chats.findChatIdsWithMessageText.mock.calls[0]
    expect(term).toBe('LANTERN')
    expect([...scope.chatIds].sort()).toEqual([...userChatIds].sort())

    const titleMatches = chats.filter((c) => c.userId === 'user-1' && c.title.toLowerCase().includes('lantern'))
    const expectedIds = new Set([...titleMatches.map((c) => c.id), 'chat-03', 'chat-18'])
    const time = (c: FixtureChat) => new Date(c.lastMessageAt ?? c.createdAt).getTime()
    const expectedOrder = chats
      .filter((c) => expectedIds.has(c.id))
      .sort((a, b) => time(b) - time(a))
      .map((c) => c.id)

    expect(body.total).toBe(expectedIds.size)
    expect(body.chats.map((c: any) => c.id)).toEqual(expectedOrder)
    // The only transcripts read are the matched page's own, for its counts.
    const read = ctx.repos.chats.getMessages.mock.calls.map((call: any[]) => call[0]).sort()
    expect(read).toEqual([...expectedOrder].sort())
  })

  it('a search that matches nothing reads no transcript at all', async () => {
    const res = await handleGet(chatsRequest('&search=zeppelin'), ctx, CHARACTER.id)
    const body = await res.json()

    expect(body).toEqual({ chats: [], total: 0 })
    expect(ctx.repos.chats.getMessages).not.toHaveBeenCalled()
    expect(ctx.repos.chats.findChatIdsWithMessageText).toHaveBeenCalledTimes(1)
  })
})
