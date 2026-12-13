/**
 * Help chats: which connection profile a help character runs on is one
 * answer (`lib/services/help-chat/help-profile.ts`), and eligibility and
 * creation both give it. A help character with no default profile — the
 * seeded ones — used to be listed as eligible yet created with a null
 * profile, and the first message failed with "No connection profile for help
 * character".
 */

jest.mock('@/lib/logging/create-logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { createServiceLogger: jest.fn(() => logger) }
})
jest.mock('@/lib/api/middleware', () => ({
  createContextHandler: (handler: (req: unknown, ctx: unknown) => Promise<unknown>) => handler,
}))
jest.mock('@/lib/services/chat-enrichment.service', () => ({
  enrichParticipantSummary: jest.fn(async (p: unknown) => p),
}))
jest.mock('@/lib/files/stored-file-records', () => ({ findStoredFilesBySubject: jest.fn(async () => []) }))

import { NextRequest } from 'next/server'
import { GET, POST } from '@/app/api/v1/help-chats/route'

const CHAR_ID = '11111111-1111-4111-8111-111111111111'

type Profile = { id: string; isDefault?: boolean; allowToolUse?: boolean }

function makeRepos(character: Record<string, unknown>, profiles: Profile[]) {
  return {
    characters: {
      findAll: jest.fn(async () => [character]),
      findById: jest.fn(async (id: string) => (id === character.id ? character : null)),
    },
    connections: { findAll: jest.fn(async () => profiles) },
    chats: {
      create: jest.fn(async (data: Record<string, unknown>) => ({ id: 'chat-1', ...data })),
      addMessage: jest.fn(async () => undefined),
    },
  }
}

type Handler = (req: NextRequest, context: unknown) => Promise<Response>

async function eligibility(repos: ReturnType<typeof makeRepos>) {
  const res = await (GET as unknown as Handler)(
    new NextRequest('http://localhost/api/v1/help-chats?action=eligibility'),
    { user: { id: 'user-1' }, repos },
  )
  expect(res.status).toBe(200)
  return res.json()
}

async function create(repos: ReturnType<typeof makeRepos>) {
  const res = await (POST as unknown as Handler)(
    new NextRequest('http://localhost/api/v1/help-chats', {
      method: 'POST',
      body: JSON.stringify({ characterIds: [CHAR_ID], pageUrl: '/salon' }),
    }),
    { user: { id: 'user-1' }, repos },
  )
  expect(res.status).toBe(201)
  const createdWith = repos.chats.create.mock.calls[0][0] as { participants: Array<{ connectionProfileId: string | null }> }
  return createdWith.participants[0].connectionProfileId
}

const HELPER = { id: CHAR_ID, name: 'Dorothea', defaultHelpToolsEnabled: true, avatarUrl: '/a.webp' }

describe('help chat profile: eligibility and creation agree', () => {
  it('creates a help chat for a character with no default profile on the default tool-capable profile', async () => {
    const repos = makeRepos({ ...HELPER, defaultConnectionProfileId: null }, [
      { id: 'p-first', allowToolUse: true },
      { id: 'p-default', isDefault: true, allowToolUse: true },
    ])

    const body = await eligibility(repos)
    expect(body.eligible).toBe(true)
    expect(body.characters[0].hasToolCapableProfile).toBe(true)
    expect(body.characters[0].connectionProfileId).toBe('p-default')

    expect(await create(repos)).toBe('p-default')
  })

  it('falls back to the first tool-capable profile when the default disallows tools', async () => {
    const repos = makeRepos({ ...HELPER }, [
      { id: 'p-default', isDefault: true, allowToolUse: false },
      { id: 'p-tools', allowToolUse: true },
    ])

    const body = await eligibility(repos)
    expect(body.characters[0].connectionProfileId).toBe('p-tools')
    expect(await create(repos)).toBe('p-tools')
  })

  it("falls back when the character's own default profile disallows tools, as eligibility says", async () => {
    const repos = makeRepos({ ...HELPER, defaultConnectionProfileId: 'p-own' }, [
      { id: 'p-own', allowToolUse: false },
      { id: 'p-default', isDefault: true, allowToolUse: true },
    ])

    const body = await eligibility(repos)
    expect(body.eligible).toBe(true)
    expect(body.characters[0].hasToolCapableProfile).toBe(true)
    expect(body.characters[0].connectionProfileId).toBe('p-default')
    expect(await create(repos)).toBe('p-default')
  })

  it("keeps the character's own default profile when it allows tools", async () => {
    const repos = makeRepos({ ...HELPER, defaultConnectionProfileId: 'p-own' }, [
      { id: 'p-default', isDefault: true, allowToolUse: true },
      { id: 'p-own', allowToolUse: true },
    ])

    const body = await eligibility(repos)
    expect(body.characters[0].connectionProfileId).toBe('p-own')
    expect(await create(repos)).toBe('p-own')
  })

  it('is not eligible, and stores no profile, when no profile allows tools', async () => {
    const repos = makeRepos({ ...HELPER, defaultConnectionProfileId: 'p-own' }, [
      { id: 'p-own', allowToolUse: false },
      { id: 'p-default', isDefault: true, allowToolUse: false },
    ])

    const body = await eligibility(repos)
    expect(body.eligible).toBe(false)
    expect(body.characters[0].hasToolCapableProfile).toBe(false)
    expect(body.characters[0].connectionProfileId).toBeNull()
    expect(body.reasons).toContain('No tool-capable connection profiles available')
    expect(await create(repos)).toBeNull()
  })
})
