/**
 * @jest-environment node
 *
 * GET /api/v1/chats/[id]?action=run-tool-choices — the choices Run Tool
 * offers for a tool's parameters: the query is validated, the running
 * character is resolved by the rule `run-tool` itself applies, and the
 * resolver's answer is returned as `fields`.
 */

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/chat/tool-executor', () => ({ executeToolCallWithContext: jest.fn() }))
jest.mock('@/lib/tools/operator-form/resolve', () => ({ resolveToolFormChoices: jest.fn() }))

import { NextRequest } from 'next/server'
import { handleRunToolChoices } from '@/app/api/v1/chats/[id]/actions/run-tool-choices'
import { resolveRunCharacter } from '@/app/api/v1/chats/[id]/actions/run-tool'
import { resolveToolFormChoices } from '@/lib/tools/operator-form/resolve'
import type { RequestContext } from '@/lib/api/middleware'

const resolver = resolveToolFormChoices as jest.Mock

const chat = {
  id: 'chat-1',
  participants: [
    { id: 'p-1', type: 'CHARACTER', isActive: true, characterId: 'c-viv' },
    { id: 'p-2', type: 'CHARACTER', isActive: true, characterId: 'c-marcus' },
    { id: 'p-3', type: 'CHARACTER', isActive: false, characterId: 'c-gone' },
  ],
}

function ctxFor(found: unknown = chat): RequestContext {
  return {
    user: { id: 'user-1' },
    repos: { chats: { findById: jest.fn(async () => found) } },
  } as unknown as RequestContext
}

const req = (query: string) => new NextRequest(`http://localhost:3000/api/v1/chats/chat-1?action=run-tool-choices${query}`)

beforeEach(() => {
  resolver.mockReset()
  resolver.mockResolvedValue({ ref: { options: [{ value: 'lantern', label: 'lantern' }], allowCustom: false } })
})

describe('handleRunToolChoices', () => {
  it('answers the resolver\'s fields for the character asked for', async () => {
    const ctx = ctxFor()
    const res = await handleRunToolChoices(req('&tool=inventory_give&characterId=c-marcus'), 'chat-1', ctx)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ fields: { ref: { options: [{ value: 'lantern', label: 'lantern' }], allowCustom: false } } })
    expect(resolver).toHaveBeenCalledWith(ctx.repos, chat, {
      chatId: 'chat-1',
      userId: 'user-1',
      toolName: 'inventory_give',
      characterId: 'c-marcus',
      args: {},
    })
  })

  it('falls back to the first active character, as a run does', async () => {
    await handleRunToolChoices(req('&tool=inventory_give'), 'chat-1', ctxFor())
    expect(resolver.mock.calls[0][2].characterId).toBe('c-viv')
    // A character who is not an active seat is not run as.
    await handleRunToolChoices(req('&tool=inventory_give&characterId=c-gone'), 'chat-1', ctxFor())
    expect(resolver.mock.calls[1][2].characterId).toBeNull()
  })

  it('passes the form\'s values a list depends on', async () => {
    const args = encodeURIComponent(JSON.stringify({ mount_point: 'Field Notes' }))
    await handleRunToolChoices(req(`&tool=doc_read_file&args=${args}`), 'chat-1', ctxFor())
    expect(resolver.mock.calls[0][2].args).toEqual({ mount_point: 'Field Notes' })
  })

  it('refuses a missing tool and args that are not a JSON object', async () => {
    expect((await handleRunToolChoices(req(''), 'chat-1', ctxFor())).status).toBe(400)
    expect((await handleRunToolChoices(req('&tool=state&args=%7Bnot-json'), 'chat-1', ctxFor())).status).toBe(400)
    // An array is not a set of form values: read as none.
    await handleRunToolChoices(req('&tool=state&args=%5B1%5D'), 'chat-1', ctxFor())
    expect(resolver.mock.calls[0][2].args).toEqual({})
  })

  it('answers 404 for a chat that is not there', async () => {
    expect((await handleRunToolChoices(req('&tool=state'), 'chat-1', ctxFor(null))).status).toBe(404)
    expect(resolver).not.toHaveBeenCalled()
  })
})

describe('resolveRunCharacter', () => {
  it('is the one rule for who a run is attributed to', () => {
    expect(resolveRunCharacter(chat.participants, 'c-marcus')?.id).toBe('p-2')
    expect(resolveRunCharacter(chat.participants, undefined)?.id).toBe('p-1')
    expect(resolveRunCharacter(chat.participants, 'c-gone')).toBeUndefined()
    expect(resolveRunCharacter([], undefined)).toBeUndefined()
  })
})
