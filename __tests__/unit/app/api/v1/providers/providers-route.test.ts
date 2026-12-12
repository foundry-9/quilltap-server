/**
 * @jest-environment node
 *
 * `GET /api/v1/providers` is built from the provider catalogue
 * (`lib/plugins/provider-catalogue.ts`). The rebuild keeps every field the
 * route answered before it (pinned from the bundled plugins in
 * `__tests__/fixtures/providers/head-provider-responses.json`), adds the
 * catalogue's own facts, and takes `?capability=`. The image and embedding
 * `?action=list-providers` answers, now adapters over the same catalogue, keep
 * their shapes and values.
 */

jest.mock('@/lib/plugins/provider-validation', () => jest.requireActual('@/lib/plugins/provider-validation'))

import crypto from 'crypto'
import { GET } from '@/app/api/v1/providers/route'
import { GET as imageProfilesGET } from '@/app/api/v1/image-profiles/route'
import { GET as embeddingProfilesGET } from '@/app/api/v1/embedding-profiles/route'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { searchProviderRegistry } from '@/lib/plugins/search-provider-registry'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '../../../../lib/fixtures/mock-repositories'
import { loadBundledProviderPlugins } from '../../../../../helpers/bundled-provider-plugins'
import pinned from '../../../../../fixtures/providers/head-provider-responses.json'
import { scanBundledLocalProviders } from '../../../../../helpers/bundled-local-providers'

type Entry = Record<string, unknown> & { id: string }

const mockRepos = createMockRepositoryContainer() as any

function get(handler: unknown, path: string) {
  const url = `http://localhost${path}`
  return (handler as (req: unknown) => Promise<Response>)({ url, nextUrl: new URL(url), method: 'GET', headers: new Headers() })
}

/** The fixture's stand-in for a large JSON value. */
function digest(value: unknown): string | null {
  return value == null ? null : crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
}

async function listProviders(query = ''): Promise<{ status: number; body: { providers: Entry[]; count: number } }> {
  const res = await get(GET, `/api/v1/providers${query}`)
  return { status: res.status, body: await res.json() }
}

// Which providers run locally is read from the scanned plugin manifests;
// this file scans none, so it is told what the bundled ones declare.
beforeAll(() => {
  scanBundledLocalProviders()
})

beforeAll(async () => {
  const { providers, searchProviders } = loadBundledProviderPlugins()
  await providerRegistry.initialize(providers)
  await searchProviderRegistry.initialize(searchProviders)
})

afterAll(async () => {
  await providerRegistry.initialize([])
  await searchProviderRegistry.initialize([])
})

beforeEach(() => {
  ;(getRepositories as jest.Mock).mockReturnValue(mockRepos)
  ;(getRepositoriesSafe as jest.Mock).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos)
})

describe('GET /api/v1/providers keeps every field it answered before the catalogue', () => {
  it('answers the same providers, in the same order, with the same count', async () => {
    const { status, body } = await listProviders()
    expect(status).toBe(200)
    expect(body.count).toBe(pinned.providers.count)
    expect(body.providers.map((p) => p.id)).toEqual(pinned.providers.providers.map((p) => p.id))
  })

  it.each(pinned.providers.providers.map((p) => [p.id, p] as const))('%s keeps each pinned field and value', async (id, before) => {
    const { body } = await listProviders()
    const entry = body.providers.find((p) => p.id === id) as Entry
    const comparable: Record<string, unknown> = {}
    for (const key of Object.keys(before)) {
      comparable[key] = key === 'icon' || key === 'optionsSchema' ? digest(entry[key]) : entry[key]
    }
    expect(comparable).toEqual(before)
  })
})

describe('GET /api/v1/providers adds the catalogue facts', () => {
  it('gives every entry kinds, runsLocally, legacyNames, attachmentSupport and model lists', async () => {
    const { body } = await listProviders()
    for (const entry of body.providers) {
      expect(entry).toEqual(expect.objectContaining({
        kinds: expect.any(Array),
        runsLocally: expect.any(Boolean),
        legacyNames: expect.any(Array),
        imageModels: expect.any(Array),
        embeddingModels: expect.any(Array),
      }))
      expect(entry).toHaveProperty('attachmentSupport')
    }
    const byId = Object.fromEntries(body.providers.map((p) => [p.id, p]))
    expect(byId.GOOGLE.kinds).toEqual(['chat', 'image'])
    expect(byId.GOOGLE.legacyNames).toEqual(['GOOGLE_IMAGEN'])
    expect(byId.BUILTIN.kinds).toEqual(['embedding'])
    expect(byId.BRAVE.kinds).toEqual(['search'])
    expect(byId.BRAVE.attachmentSupport).toBeNull()
    expect(byId.OLLAMA.runsLocally).toBe(true)
    expect(byId.LLAMA_CPP.runsLocally).toBe(true)
    expect(byId.OPENAI_COMPATIBLE.runsLocally).toBe(false)
    expect((byId.GROK.imageModels as Array<{ id: string }>).map((m) => m.id)).toEqual(
      pinned.imageListProviders.providers.find((p) => p.value === 'GROK')?.defaultModels,
    )
  })
})

describe('GET /api/v1/providers?capability=', () => {
  it.each([
    ['chat', ['LLAMA_CPP', 'OLLAMA', 'DEEPSEEK', 'NANOGPT', 'OPENAI_COMPATIBLE', 'Z_AI', 'ANTHROPIC', 'GOOGLE', 'GROK', 'OPENAI', 'OPENROUTER']],
    ['image', ['NANOGPT', 'Z_AI', 'GOOGLE', 'GROK', 'OPENAI', 'OPENROUTER']],
    ['embedding', ['BUILTIN', 'LLAMA_CPP', 'OLLAMA', 'NANOGPT', 'OPENAI', 'OPENROUTER']],
    ['search', ['BRAVE', 'SERPER']],
  ])('%s lists only the providers that serve it', async (capability, ids) => {
    const { status, body } = await listProviders(`?capability=${capability}`)
    expect(status).toBe(200)
    expect(body.providers.map((p) => p.id)).toEqual(ids)
    expect(body.count).toBe(ids.length)
  })

  it('refuses a capability it does not know', async () => {
    const { status } = await listProviders('?capability=telepathy')
    expect(status).toBe(400)
  })
})

describe('the list-providers actions keep their shapes', () => {
  it('image-profiles answers what it answered before', async () => {
    const res = await get(imageProfilesGET, '/api/v1/image-profiles?action=list-providers')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(pinned.imageListProviders)
  })

  it('embedding-profiles answers what it answered before', async () => {
    const res = await get(embeddingProfilesGET, '/api/v1/embedding-profiles?action=list-providers')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(pinned.embeddingListProviders)
  })
})
