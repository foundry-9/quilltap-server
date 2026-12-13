/**
 * Help chats eligibility: a help character with no avatar URL shows the
 * picture filed for it (refactor 4.17 Phase 8: its link subjects, not
 * `files.linkedTo`): the first, served at `/api/v1/files/<linkId>`. Tags are
 * tag ids, so the old preference for one tagged 'avatar' never matched and is
 * gone.
 */

jest.mock('@/lib/logging/create-logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { createServiceLogger: jest.fn(() => logger) }
})
jest.mock('@/lib/api/middleware', () => ({
  createContextHandler: (handler: (req: unknown, ctx: unknown) => Promise<unknown>) => handler,
}))
jest.mock('@/lib/services/chat-enrichment.service', () => ({ enrichParticipantSummary: jest.fn() }))
jest.mock('@/lib/files/stored-file-records', () => ({ findStoredFilesBySubject: jest.fn() }))

import { NextRequest } from 'next/server'
import { GET } from '@/app/api/v1/help-chats/route'
import { findStoredFilesBySubject } from '@/lib/files/stored-file-records'

const mockFiled = findStoredFilesBySubject as jest.Mock

function record(linkId: string, tags: string[] | null) {
  return { linkId, link: { id: linkId }, meta: tags ? { linkId, tags } : null }
}

function ctx(character: Record<string, unknown>) {
  return {
    user: { id: 'user-1' },
    repos: {
      characters: { findAll: jest.fn(async () => [character]) },
      connections: { findAll: jest.fn(async () => []) },
    },
  }
}

async function eligibility(character: Record<string, unknown>) {
  const handler = GET as unknown as (req: NextRequest, context: unknown) => Promise<Response>
  const repoCtx = ctx(character)
  const res = await handler(new NextRequest('http://localhost/api/v1/help-chats?action=eligibility'), repoCtx)
  expect(res.status).toBe(200)
  return { body: await res.json(), repoCtx }
}

const HELPER = { id: 'char-1', name: 'Dorothea', defaultHelpToolsEnabled: true, avatarUrl: null }

beforeEach(() => {
  mockFiled.mockReset()
})

it('shows the first picture filed for the character, by its link id', async () => {
  mockFiled.mockResolvedValue([record('link-a', null), record('link-b', [])])
  const { body, repoCtx } = await eligibility(HELPER)
  expect(mockFiled).toHaveBeenCalledWith('char-1', repoCtx.repos)
  expect(body.characters[0].avatarUrl).toBe('/api/v1/files/link-a')
})

it('answers null when nothing is filed for the character', async () => {
  mockFiled.mockResolvedValue([])
  const { body } = await eligibility(HELPER)
  expect(body.characters[0].avatarUrl).toBeNull()
})

it("keeps the character's own avatar URL without reading its files", async () => {
  const { body } = await eligibility({ ...HELPER, avatarUrl: '/own.webp' })
  expect(body.characters[0].avatarUrl).toBe('/own.webp')
  expect(mockFiled).not.toHaveBeenCalled()
})
