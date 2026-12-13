/**
 * The setup wizard reuses a key it already stored (#646).
 *
 * The wizard remembered the keys it stored only in the browser tab that
 * stored them, so a second wizard session (another tab, another browser)
 * stored the same key again under the same label. The wizard's store step now
 * asks `POST /api/v1/api-keys` with `reuseMatching: true`: an active stored key
 * of the same provider and value is answered (200, `reused: true`) and nothing
 * is written; a different value, or no flag, stores a new row (201). Either
 * way, embedding jobs held for a key are offered release (#648).
 *
 * The route and the store door are the real ones; the key repository is a
 * list the test reads.
 */

import { describe, it, expect, beforeEach } from '@jest/globals'

jest.mock('@/lib/api-keys/auto-associate', () => ({
  autoAssociateApiKeys: jest.fn(async () => ({ associations: [], errors: [] })),
  autoAssociateAllKeys: jest.fn(async () => ({ associations: [], errors: [] })),
}))
jest.mock('@/lib/background-jobs/embedding-key-hold', () => ({
  releaseEmbeddingJobsAwaitingKey: jest.fn(async () => 0),
}))

import { POST } from '../../../../../../app/api/v1/api-keys/route'
import { getServerSession } from '../../../../../../lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '../../../../../../lib/repositories/factory'
import { releaseEmbeddingJobsAwaitingKey } from '../../../../../../lib/background-jobs/embedding-key-hold'
import { autoAssociateApiKeys } from '../../../../../../lib/api-keys/auto-associate'
import { createMockRepositoryContainer, setupAuthMocks } from '../../../../lib/fixtures/mock-repositories'

interface StoredKey {
  id: string
  provider: string
  label: string
  key_value: string
  isActive: boolean
  createdAt: string
  updatedAt: string
}

const mockRepos = createMockRepositoryContainer() as any
let stored: StoredKey[]

function createReq(body: unknown) {
  const url = 'http://localhost/api/v1/api-keys'
  return { url, nextUrl: new URL(url), method: 'POST', headers: new Headers(), json: async () => body } as any
}

async function store(body: Record<string, unknown>) {
  const res = await POST(createReq(body))
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  jest.clearAllMocks()
  stored = []
  jest.mocked(getRepositories).mockReturnValue(mockRepos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos)
  mockRepos.connections.getApiKeysOrThrow = jest.fn(async () => stored.map((key) => ({ ...key })))
  mockRepos.connections.createApiKey = jest.fn(async (data: Omit<StoredKey, 'id' | 'createdAt' | 'updatedAt'>) => {
    const now = new Date().toISOString()
    const key = { ...data, id: `key-${stored.length + 1}`, createdAt: now, updatedAt: now }
    stored.push(key)
    return { ...key }
  })
})

const WIZARD = { provider: 'OPENAI', label: 'OpenAI (Setup Wizard)', reuseMatching: true }

describe('POST /api/v1/api-keys with reuseMatching (the setup wizard)', () => {
  it('stores the key once: a second wizard session with the same key gets the same row', async () => {
    const first = await store({ ...WIZARD, apiKey: 'sk-invented-one' })
    expect(first.status).toBe(201)
    expect(first.body.apiKey).toMatchObject({ id: 'key-1', provider: 'OPENAI', reused: false })

    const second = await store({ ...WIZARD, apiKey: 'sk-invented-one' })
    expect(second.status).toBe(200)
    expect(second.body.apiKey).toMatchObject({ id: 'key-1', label: 'OpenAI (Setup Wizard)', reused: true })

    expect(stored).toHaveLength(1)
    // The reused key is still offered to profiles that need one, so the profiles point at the one row.
    expect(autoAssociateApiKeys).toHaveBeenLastCalledWith(['key-1'])
  })

  it('never answers with the key itself', async () => {
    await store({ ...WIZARD, apiKey: 'sk-invented-one' })
    const second = await store({ ...WIZARD, apiKey: 'sk-invented-one' })
    expect(JSON.stringify(second.body)).not.toContain('sk-invented-one')
  })

  it('stores a new row for a different value of the same provider', async () => {
    await store({ ...WIZARD, apiKey: 'sk-invented-one' })
    const second = await store({ ...WIZARD, apiKey: 'sk-invented-two' })
    expect(second.status).toBe(201)
    expect(second.body.apiKey).toMatchObject({ id: 'key-2', reused: false })
    expect(stored).toHaveLength(2)
  })

  it('stores a new row for the same value saved for another provider', async () => {
    await store({ ...WIZARD, apiKey: 'sk-invented-one' })
    const other = await store({ provider: 'DEEPSEEK', label: 'DeepSeek (Setup Wizard)', apiKey: 'sk-invented-one', reuseMatching: true })
    expect(other.status).toBe(201)
    expect(stored.map((key) => key.provider)).toEqual(['OPENAI', 'DEEPSEEK'])
  })

  it('does not reuse a key that was switched off', async () => {
    await store({ ...WIZARD, apiKey: 'sk-invented-one' })
    stored[0].isActive = false
    const second = await store({ ...WIZARD, apiKey: 'sk-invented-one' })
    expect(second.status).toBe(201)
    expect(stored).toHaveLength(2)
  })

  it('without the flag, stores a second copy as before', async () => {
    await store({ provider: 'OPENAI', label: 'Work', apiKey: 'sk-invented-one' })
    const second = await store({ provider: 'OPENAI', label: 'Work', apiKey: 'sk-invented-one' })
    expect(second.status).toBe(201)
    expect(stored).toHaveLength(2)
    // The plain create never reads every key to compare.
    expect(mockRepos.connections.getApiKeysOrThrow).not.toHaveBeenCalled()
  })

  it('refuses to guess when the stored keys cannot be read', async () => {
    mockRepos.connections.getApiKeysOrThrow = jest.fn(async () => {
      throw new Error('database is locked')
    })
    const res = await POST(createReq({ ...WIZARD, apiKey: 'sk-invented-one' }))
    expect(res.status).toBe(500)
    expect(stored).toHaveLength(0)
  })

  it('offers held embedding jobs release after every store', async () => {
    await store({ ...WIZARD, apiKey: 'sk-invented-one' })
    await store({ ...WIZARD, apiKey: 'sk-invented-one' })
    expect(releaseEmbeddingJobsAwaitingKey).toHaveBeenCalledTimes(2)
  })
})
