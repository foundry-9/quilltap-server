/**
 * A Built-in embedding profile embeds nothing until its vocabulary is fitted.
 * A full re-embed queued before that clears the help pages' vectors and makes
 * none (refactor 5.1, L102), so every way to ask for one goes through
 * `queueFullReembed`, which queues the fit first. The real routes and the real
 * queue service run here; only the repositories are fakes.
 */

jest.mock('@/lib/repositories/factory')
jest.mock('@/lib/auth/session', () => ({
  getServerSession: async () => ({ user: { id: 'ffffffff-ffff-ffff-ffff-ffffffffffff' } }),
}))
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    getPhase: () => 'complete',
    isPepperResolved: () => true,
    getPepperState: () => 'resolved',
    isLockedMode: () => false,
    getStartupStop: () => null,
  },
}))
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }))
// The suite's setup file mocks it whole; the mark it makes is part of the subject.
jest.mock('@/lib/embedding/embedding-service', () => jest.requireActual('@/lib/embedding/embedding-service'))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/plugins/provider-validation', () => ({
  ...jest.requireActual('@/lib/plugins/provider-validation'),
  embeddingProviderRefusal: () => null,
}))

import { POST as createProfile } from '@/server/routes/v1/embedding-profiles/route'
import { POST as profileAction, PUT as updateProfile } from '@/server/routes/v1/embedding-profiles/[id]/route'
import { POST as startJob } from '@/server/routes/v1/system/jobs/route'
import { queueFullReembed } from '@/lib/background-jobs/reembed-all'
import type { EmbeddingProfile } from '@/lib/schemas/types'

import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const PROFILE_ID = '3f1c2a4e-8b7d-4c6e-9a1f-2b3c4d5e6f70'
const AT = '2026-06-01T12:00:00.000Z'

let repos: FakeRepositories
let stored: EmbeddingProfile
let fitted: boolean
let memories: number
let queued: Array<{ type: string; payload: unknown }>
/** What reached the repositories, in order. */
let acts: string[]

function profileOf(changes: Partial<EmbeddingProfile> = {}): EmbeddingProfile {
  return {
    id: PROFILE_ID,
    userId: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
    name: 'Word Matcher',
    provider: 'BUILTIN',
    modelName: 'tfidf-bm25-v1',
    normalizeL2: true,
    isDefault: true,
    tags: [],
    createdAt: AT,
    updatedAt: AT,
    ...changes,
  } as EmbeddingProfile
}

beforeEach(() => {
  stored = profileOf()
  fitted = false
  memories = 3
  queued = []
  acts = []
  repos = useFakeRepositories({
    users: { findById: async (id: string) => ({ id }) as never },
    embeddingProfiles: {
      findAll: async () => [],
      findByName: async () => null,
      isNameTaken: async () => false,
      findById: async () => stored,
      findDefault: async () => stored,
      create: async (data) => (stored = { ...profileOf(), ...data } as EmbeddingProfile),
      update: async (_id, patch) => (stored = { ...stored, ...patch } as EmbeddingProfile),
      makeDefault: async () => (stored = { ...stored, isDefault: true }) as never,
    },
    tfidfVocabularies: { findByProfileId: async () => (fitted ? ({ fittedAt: AT } as never) : null) },
    memories: { countCorpusSince: async () => ({ total: memories, createdSince: 0 }) },
    embeddingStatus: { markAllPendingByProfileId: async () => { acts.push('marked pending'); return 7 } },
    backgroundJobs: {
      findAbsorbers: async () => [],
      create: async (row) => {
        queued.push({ type: row.type, payload: row.payload })
        acts.push(row.type)
        return { id: `job-${queued.length}`, ...row } as never
      },
    },
  })
})

const send = (handler: unknown, method: string, path: string, body?: unknown, id?: string): Promise<Response> =>
  (handler as (req: Request, ctx?: unknown) => Promise<Response>)(
    new Request(`http://localhost:3000/api/v1/${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve(id ? { id } : {}) },
  )

const create = (changes: object = {}) =>
  send(createProfile, 'POST', 'embedding-profiles', { name: 'Word Matcher', provider: 'BUILTIN', modelName: 'tfidf-bm25-v1', isDefault: true, ...changes })
const update = (patch: object) => send(updateProfile, 'PUT', `embedding-profiles/${PROFILE_ID}`, patch, PROFILE_ID)
const reindex = (body?: object) => send(profileAction, 'POST', `embedding-profiles/${PROFILE_ID}?action=reindex`, body, PROFILE_ID)

const REFIT = { type: 'EMBEDDING_REFIT', payload: { profileId: PROFILE_ID, triggerReindex: true } }
const REINDEX = { type: 'EMBEDDING_REINDEX_ALL', payload: { profileId: PROFILE_ID } }

describe('a Built-in profile with no vocabulary yet', () => {
  it('created as the default, queues one refit and no re-embed', async () => {
    expect((await create()).status).toBe(201)
    expect(queued).toEqual([REFIT])
  })

  it('re-embedded by hand, queues one refit and no re-embed, and says so', async () => {
    const res = await reindex()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ message: expect.stringContaining('refit'), jobId: 'job-1', scope: 'all', invalidatedCount: 7 })
    expect(queued).toEqual([REFIT])
    expect(acts).toEqual(['marked pending', 'EMBEDDING_REFIT'])
  })

  it('is refused by the jobs route, which would start the re-embed as it is', async () => {
    const start = (type: string) => send(startJob, 'POST', 'system/jobs', { type, payload: { profileId: PROFILE_ID } })
    const res = await start('EMBEDDING_REINDEX_ALL')
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('EMBEDDING_REFIT')
    expect(queued).toEqual([])

    expect((await start('EMBEDDING_REFIT')).status).toBe(201)
    fitted = true
    expect((await start('EMBEDDING_REINDEX_ALL')).status).toBe(201)
  })

  describe('and no memories to make one from', () => {
    beforeEach(() => { memories = 0 })

    it('created as the default, queues nothing and marks nothing', async () => {
      expect((await create()).status).toBe(201)
      expect(acts).toEqual([])
    })

    it('made the default, queues nothing, and the answer says that nothing was', async () => {
      stored = profileOf({ isDefault: false })
      const res = await update({ isDefault: true })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ isDefault: true, reembeddingTriggered: false })
      expect(acts).toEqual([])
    })

    it('re-embedded by hand, queues nothing and says why', async () => {
      const res = await reindex()
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ message: expect.stringMatching(/no memories/), jobId: null, invalidatedCount: 0 })
      expect(acts).toEqual([])
    })
  })

  it('whose vocabulary or memories cannot be read is not taken for one without them', async () => {
    repos.failReads('tfidfVocabularies', 'findByProfileId')
    await expect(queueFullReembed(stored)).rejects.toMatchObject({ code: 'READ_FAILED' })
    repos.mocks.tfidfVocabularies.findByProfileId.mockResolvedValue(null)
    repos.failReads('memories', 'countCorpusSince')
    await expect(queueFullReembed(stored)).rejects.toMatchObject({ code: 'READ_FAILED' })
    expect(acts).toEqual([])
  })
})

describe('a profile that can embed', () => {
  it('fitted Built-in, re-embedded by hand: the re-embed itself', async () => {
    fitted = true
    await reindex()
    expect(acts).toEqual(['marked pending', 'EMBEDDING_REINDEX_ALL'])
    expect(queued).toEqual([REINDEX])
  })

  it('from a provider, created as the default: the re-embed itself, memories or none', async () => {
    memories = 0
    expect((await create({ provider: 'OLLAMA', modelName: 'nomic' })).status).toBe(201)
    expect(queued).toEqual([REINDEX])
  })

  it('fitted Built-in, its output changed: refitted all the same', async () => {
    fitted = true
    expect(await (await update({ modelName: 'tfidf-2' })).json()).toMatchObject({ reembeddingTriggered: true })
    expect(queued).toEqual([REFIT])
  })

  it('fitted Built-in made the default with no memories left: re-embeds the help pages with the vocabulary it has', async () => {
    fitted = true
    memories = 0
    stored = profileOf({ isDefault: false })
    expect(await (await update({ isDefault: true })).json()).toMatchObject({ reembeddingTriggered: true })
    expect(queued).toEqual([REINDEX])
  })
})
