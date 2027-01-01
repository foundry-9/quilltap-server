/**
 * The consolidate phase end to end with the I/O mocked
 * (memory-consolidation-and-tiers.md §C3–C6), driven through `runMaintenance`
 * with the consolidate and mirror phases (memory refactor §3.9).
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({
  // The real reader, over this file's repository mock.
  MODEL_ROUTE_PREFERENCES: jest.requireActual('@/lib/instance-settings/keys').MODEL_ROUTE_PREFERENCES,
  getInstanceSettings: (...args: never[]) => jest.requireActual('@/lib/instance-settings').getInstanceSettings(...args),
  getMemoryConsolidationSettings: jest.fn(),
  getMemoryMaintenanceSettings: jest.fn(async () => ({
    enabled: false,
    perCharacterCap: 2000,
    perCharacterCapOverrides: {},
    phases: { foldNearDuplicates: true, demote: true, retire: true },
  })),
  getMemoryExtractionLimits: jest.fn(async () => ({})),
  getMemoryExtractionModeSettings: jest.fn(async () => ({})),
  getMemoryRecallSettings: jest.fn(async () => ({})),
}))
jest.mock('@/lib/embedding/embedding-service', () => ({
  __esModule: true,
  EmbeddingError: class EmbeddingError extends Error {},
  generateEmbeddingForUser: jest.fn(),
}))
jest.mock('@/lib/memory/index-store', () => ({
  memoryIndex: {
    search: jest.fn(),
    shape: jest.fn(),
    upsert: jest.fn(),
    indexInserted: jest.fn(),
    setTier: jest.fn(),
    remove: jest.fn(),
    reload: jest.fn(),
    reloadAll: jest.fn(),
    entries: jest.fn(),
  },
  embeddingTextFor: jest.requireActual('@/lib/memory/index-store/embedding-text').embeddingTextFor,
  lexicalEmbeddingTextFor: jest.requireActual('@/lib/memory/index-store/embedding-text').lexicalEmbeddingTextFor,
}))
jest.mock('@/lib/background-jobs/activity-registry', () => ({
  __esModule: true,
  trackActivity: (_kind: string, fn: () => unknown) => fn(),
}))
jest.mock('../commonplace-mirror', () => ({
  mirrorCommonplaceForSubjects: jest.fn(),
}))
jest.mock('@/lib/llm/cheap-llm-user-selection', () => ({ selectCheapLLMFromProfiles: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('../recall/archive', () => ({ invalidateFrozenArchive: jest.fn() }))
jest.mock('@/lib/characters/vault/readers', () => ({
  readVaultFile: jest.fn(async () => null),
}))
jest.mock('@/lib/background-jobs/host/processor-host', () => ({ notifyChild: jest.fn() }))
// The job child reaches the writer over host-RPC; the parent runs it with the flag unset.
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({
  callHost: jest.fn(async (method: string, request: unknown) => {
    if (method !== 'applyConsolidation') throw new Error(`unexpected host-rpc ${method}`)
    const { applyConsolidationPlan } = jest.requireActual('../admission/consolidation-writes')
    const flag = process.env.QUILLTAP_JOB_CHILD
    delete process.env.QUILLTAP_JOB_CHILD
    try {
      return await applyConsolidationPlan(request)
    } finally {
      if (flag !== undefined) process.env.QUILLTAP_JOB_CHILD = flag
    }
  }),
}))
jest.mock('../cheap-llm-tasks/consolidation-tasks', () => ({
  ...jest.requireActual('../cheap-llm-tasks/consolidation-tasks'),
  consolidateMemoryCluster: jest.fn(),
}))

jest.mock('../maintenance/apply-tiers', () => ({
  demoteUnderCap: jest.fn(async ({ rows }: { rows: Array<{ id: string }> }) => rows.map((r) => r.id)),
  retireExpired: jest.fn(async ({ rows }: { rows: Array<{ id: string }> }) => rows.map((r) => r.id)),
}))

import { runMaintenance } from '../maintenance/run'
import { demoteUnderCap, retireExpired } from '../maintenance/apply-tiers'
import { rawQuery } from '@/lib/database/manager'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '@/__tests__/helpers/instance-settings-table'
import type { RunConsolidationOptions, ConsolidationReport } from '../consolidation'
import { getRepositories } from '@/lib/repositories/factory'
import { getMemoryConsolidationSettings } from '@/lib/instance-settings'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { memoryIndex } from '../index-store'
import { mirrorCommonplaceForSubjects } from '../commonplace-mirror'
import { selectCheapLLMFromProfiles } from '@/lib/llm/cheap-llm-user-selection'
import { consolidateMemoryCluster, validateConsolidationOutput, CONSOLIDATION_MAX_DIGEST_CHARS } from '../cheap-llm-tasks/consolidation-tasks'
import type { Memory } from '@/lib/schemas/types'

const HOLDER = 'holder-1'
const LAURA = 'laura-1'
const NOW = new Date('2026-10-08T12:00:00.000Z')
const OLD = '2026-08-01T00:00:00.000Z'

function at(deg: number): Float32Array {
  const r = (deg * Math.PI) / 180
  return new Float32Array([Math.cos(r), Math.sin(r), 0])
}

function mem(id: string, overrides: Partial<Memory> = {}): Memory {
  return {
    id,
    characterId: HOLDER,
    aboutCharacterId: LAURA,
    content: `content ${id}`,
    summary: `summary ${id}`,
    keywords: [],
    tags: [],
    importance: 0.6,
    source: 'AUTO',
    entities: [],
    kind: 'semantic',
    reinforcementCount: 1,
    relatedMemoryIds: [],
    reinforcedImportance: 0.6,
    tier: 'hot',
    supersededById: null,
    consolidatedFrom: [],
    consolidatedAt: null,
    chatId: null,
    projectId: null,
    embedding: at(0),
    createdAt: OLD,
    updatedAt: OLD,
    ...overrides,
  } as Memory
}

const corpus: Memory[] = [
  mem('l1', { embedding: at(0) }),
  mem('l2', { embedding: at(2) }),
  mem('l3', { embedding: at(4) }),
  mem('manual', { embedding: at(1), source: 'MANUAL' }), // never a candidate
  mem('young', { embedding: at(1), createdAt: '2026-10-07T00:00:00.000Z' }), // immature
  mem('cold', { embedding: at(1), tier: 'cold', supersededById: 'old-digest' }), // superseded: belongs to its digest
  mem('self-1', { aboutCharacterId: HOLDER, embedding: at(90) }),
]

let repos: any

/** The rows the corpus read returns, as the writer's re-read sees them. */
let liveRows: () => Memory[] = () => corpus

beforeEach(() => {
  jest.clearAllMocks()
  liveRows = () => corpus
  ;(memoryIndex.indexInserted as jest.Mock).mockResolvedValue(undefined)
  ;(memoryIndex.upsert as jest.Mock).mockResolvedValue([])
  ;(memoryIndex.setTier as jest.Mock).mockResolvedValue(0)
  repos = {
    memories: {
      findByCharacterIdInBatches: jest.fn(async function* () {
        yield corpus
      }),
      create: jest.fn(async (data: any, opts: any) => ({ ...data, id: opts.id })),
      // The writer re-reads its rows inside the lock (A9).
      findByIds: jest.fn(async (ids: string[]) => liveRows().filter((m) => ids.includes(m.id))),
      findIdsLinkingTo: jest.fn(async () => []),
      updateForCharacter: jest.fn(),
      updateTierBulk: jest.fn(),
      markConsidered: jest.fn(),
      incrementReinforcement: jest.fn(),
      addConsolidatedMembers: jest.fn(),
      addRelatedMemoryIds: jest.fn(),
      removeRelatedMemoryIds: jest.fn(),
    },
    characters: {
      findByIdRaw: jest.fn(async (id: string) =>
        id === HOLDER
          ? { id: HOLDER, name: 'Friday', userId: 'user-1', archivedAt: null, characterDocumentMountPointId: 'mp-1' }
          : id === LAURA
            ? { id: LAURA, name: 'Laura', userId: 'user-1' }
            : null,
      ),
      findById: jest.fn(async (id: string) => (id === HOLDER ? { id: HOLDER, name: 'Friday', characterDocumentMountPointId: 'mp-1' } : { id: LAURA, name: 'Laura', identity: 'A cartographer.' })),
    },
    connections: { findAll: jest.fn(async () => []) },
    chats: { findById: jest.fn(async () => null) },
    embeddingProfiles: { findDefault: jest.fn(async () => null) },
  }
  ;(getRepositories as jest.Mock).mockReturnValue(repos)
  ;(getMemoryConsolidationSettings as jest.Mock).mockResolvedValue({
    enabled: true,
    connectionProfileId: null,
    clusterThreshold: 0.9,
    minClusterSize: 3,
    maxClusterSize: 30,
    matureAfterDays: 7,
    maxClustersPerRun: 40,
    watermark: 150,
    coldRetentionDays: null,
  })
  ;(selectCheapLLMFromProfiles as jest.Mock).mockReturnValue({
    selection: { provider: 'OPENAI', modelName: 'cheap', isLocal: false },
    defaultProfile: {},
    allProfiles: [],
  })
  ;(generateEmbeddingForUser as jest.Mock).mockResolvedValue({ embedding: new Float32Array([0, 0, 1]) })
  ;(consolidateMemoryCluster as jest.Mock).mockImplementation(async (input: any) => {
    const handles = input.members.map((m: any) => m.handle)
    return {
      success: true,
      result: validateConsolidationOutput(
        {
          digests: [
            {
              content: 'Laura keeps the charts.',
              summary: 'laura keeps charts',
              keywords: ['charts'],
              importance: 0.6,
              kind: 'semantic',
              memberIds: handles.slice(0, 2),
            },
          ],
          keepStandalone: handles.slice(2),
        },
        handles,
      ),
    }
  })
  ;(mirrorCommonplaceForSubjects as jest.Mock).mockResolvedValue(1)
  delete process.env.QUILLTAP_JOB_CHILD
})

afterAll(() => {
  delete process.env.QUILLTAP_JOB_CHILD
})

/** One run of the consolidate (and mirror) phases; the consolidation report and the run's. */
async function runConsolidation(
  characterId: string,
  opts: Pick<RunConsolidationOptions, 'dryRun' | 'now' | 'timeBudgetMs'> = {},
): Promise<ConsolidationReport & { run: Awaited<ReturnType<typeof runMaintenance>> }> {
  const run = await runMaintenance(
    { characterId, reason: 'manual', phases: ['consolidate', 'mirror'], dryRun: opts.dryRun },
    { now: opts.now, timeBudgetMs: opts.timeBudgetMs },
  )
  return { ...(run.consolidation as ConsolidationReport), run }
}

describe('the consolidate phase', () => {
  it('dry run: clusters, calls the model, reports — and writes nothing', async () => {
    const report = await runConsolidation(HOLDER, { dryRun: true, now: NOW })

    expect(report.dryRun).toBe(true)
    expect(report.stats.candidates).toBe(4) // l1, l2, l3, self-1
    expect(report.stats.immatureSkipped).toBe(1)
    expect(consolidateMemoryCluster).toHaveBeenCalledTimes(1)
    const call = (consolidateMemoryCluster as jest.Mock).mock.calls[0][0]
    expect(call.subjectName).toBe('Laura')
    expect(call.bucket).toBe('other')
    expect(call.members).toHaveLength(3)

    expect(report.clusters).toHaveLength(1)
    const cluster = report.clusters[0]
    expect(cluster.status).toBe('planned')
    expect(cluster.memberIds.sort()).toEqual(['l1', 'l2', 'l3'])
    expect(cluster.digests).toHaveLength(1)
    expect(cluster.digests[0].memberIds).toHaveLength(2)
    expect(cluster.keepStandalone).toHaveLength(1)

    expect(repos.memories.create).not.toHaveBeenCalled()
    expect(repos.memories.updateForCharacter).not.toHaveBeenCalled()
    expect(memoryIndex.setTier).not.toHaveBeenCalled()
    expect(repos.memories.markConsidered).not.toHaveBeenCalled()
    expect(generateEmbeddingForUser).not.toHaveBeenCalled()
    expect(mirrorCommonplaceForSubjects).not.toHaveBeenCalled()
  })

  it("bug 246: each cluster call carries the routed profile's output budget", async () => {
    repos.connections.findAll.mockResolvedValue([{ id: 'p-cheap', maxTokens: 9000 }])
    ;(selectCheapLLMFromProfiles as jest.Mock).mockReturnValue({
      selection: { provider: 'DEEPSEEK', modelName: 'deepseek-v4-flash', isLocal: false, connectionProfileId: 'p-cheap' },
      defaultProfile: {},
      allProfiles: [],
    })
    await runConsolidation(HOLDER, { dryRun: true, now: NOW })
    expect((consolidateMemoryCluster as jest.Mock).mock.calls[0][3].profileMaxTokens).toBe(9000)
  })

  it('bug 246: a selection naming no known profile leaves the budget to the task floor', async () => {
    await runConsolidation(HOLDER, { dryRun: true, now: NOW })
    expect((consolidateMemoryCluster as jest.Mock).mock.calls[0][3].profileMaxTokens).toBeUndefined()
  })

  it('real run: inserts the digest with its vector, sends members cold, marks the rest considered, mirrors', async () => {
    const report = await runConsolidation(HOLDER, { now: NOW })

    expect(repos.memories.create).toHaveBeenCalledTimes(1)
    const [data, opts] = repos.memories.create.mock.calls[0]
    expect(data.source).toBe('CONSOLIDATED')
    expect(data.aboutCharacterId).toBe(LAURA)
    expect(data.consolidatedFrom).toHaveLength(2)
    expect(opts.id).toBe(report.clusters[0].digests[0].id)
    // The vector rides in the create itself; the index only caches it — no second write.
    expect(data.embedding).toEqual(new Float32Array([0, 0, 1]))
    expect(repos.memories.updateForCharacter).not.toHaveBeenCalledWith(HOLDER, opts.id, expect.objectContaining({ embedding: expect.anything() }))
    expect(memoryIndex.upsert).not.toHaveBeenCalled()
    expect(memoryIndex.indexInserted).toHaveBeenCalledWith(HOLDER, [
      { id: opts.id, embedding: data.embedding, tier: 'hot' },
    ])

    // Members go cold through the index, which owns the tier column and the cache.
    expect(memoryIndex.setTier).toHaveBeenCalledWith(
      HOLDER,
      data.consolidatedFrom,
      'cold',
      { supersededById: opts.id, consolidatedAt: NOW.toISOString() },
    )
    expect(repos.memories.updateTierBulk).not.toHaveBeenCalled()

    // The Laura standalone, plus the lone self row (a cluster of one).
    const considered = repos.memories.markConsidered.mock.calls[0][1].sort()
    expect(considered).toHaveLength(2)
    expect(considered).toContain('self-1')

    // In-process: the writes have landed, so the mirror is written from them.
    expect(mirrorCommonplaceForSubjects).toHaveBeenCalledWith(HOLDER, [LAURA], NOW.toISOString())
    expect(report.run.mirror).toEqual({ subjects: [LAURA], filesWritten: 1, deferredToCommit: false })
    expect(report.stats.digestsCreated).toBe(1)
    expect(report.stats.membersSuperseded).toBe(2)
    expect(report.clusters[0].status).toBe('written')
  })

  it('bug 208: in the job child the mirror waits for the parent commit hook', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1'
    const report = await runConsolidation(HOLDER, { now: NOW })
    // Written by the parent over host-RPC (A9).
    const { callHost } = jest.requireMock('@/lib/background-jobs/child/host-rpc-client') as { callHost: jest.Mock }
    expect(callHost).toHaveBeenCalledWith('applyConsolidation', expect.objectContaining({ characterId: HOLDER }))
    expect(repos.memories.create).toHaveBeenCalledTimes(1)
    expect(mirrorCommonplaceForSubjects).not.toHaveBeenCalled()
    expect(report.run.mirror).toEqual({ subjects: [LAURA], filesWritten: 0, deferredToCommit: true })
  })

  it('bug 211: a cold row demoted with no successor re-enters as a candidate and is superseded', async () => {
    // Oldest event in the cluster, so it is handle m1 and the mock folds it into the digest.
    const demoted = mem('demoted', { embedding: at(3), tier: 'cold', supersededById: null, createdAt: '2026-07-01T00:00:00.000Z' })
    repos.memories.findByCharacterIdInBatches.mockImplementation(async function* () {
      yield [...corpus, demoted]
    })
    liveRows = () => [...corpus, demoted]
    const report = await runConsolidation(HOLDER, { now: NOW })

    expect(report.stats.candidates).toBe(5) // l1, l2, l3, demoted, self-1
    expect(report.stats.demotedCandidates).toBe(1)
    const cluster = report.clusters[0]
    expect(cluster.memberIds).toContain('demoted')
    expect(cluster.memberIds).not.toContain('cold') // superseded cold rows stay with their digest

    // Folded into the digest and superseded by it — so retention can retire it later.
    const [data, opts] = repos.memories.create.mock.calls[0]
    expect(data.consolidatedFrom).toContain('demoted')
    expect(memoryIndex.setTier).toHaveBeenCalledWith(
      HOLDER,
      data.consolidatedFrom,
      'cold',
      { supersededById: opts.id, consolidatedAt: NOW.toISOString() },
    )
  })

  it('A9: skips a cluster whose member was retired between the read and the write, and retries it later', async () => {
    // The corpus read sees l1–l3; by the write, digest member l1 is gone.
    liveRows = () => corpus.filter((m) => m.id !== 'l1')
    const report = await runConsolidation(HOLDER, { now: NOW })
    expect(report.clusters[0].status).toBe('changed')
    expect(report.stats.clustersChangedBeforeWrite).toBe(1)
    expect(report.stats.digestsCreated).toBe(0)
    expect(repos.memories.create).not.toHaveBeenCalled()
    expect(memoryIndex.setTier).not.toHaveBeenCalled()
    // Only the lone self row is stamped: the changed cluster's rows stay unconsidered.
    expect(repos.memories.markConsidered.mock.calls[0][1]).toEqual(['self-1'])
  })

  it('skips a cluster whose answer fails validation, writing nothing for it', async () => {
    ;(consolidateMemoryCluster as jest.Mock).mockResolvedValue({
      success: true,
      result: { ok: false, reason: 'digest 1 names unknown member "m9"' },
    })
    const report = await runConsolidation(HOLDER, { now: NOW })
    expect(report.clusters[0].status).toBe('invalid')
    expect(repos.memories.create).not.toHaveBeenCalled()
    expect(memoryIndex.setTier).not.toHaveBeenCalled()
    // The lone self row is still stamped; the failed cluster's rows are not.
    expect(repos.memories.markConsidered.mock.calls[0][1]).toEqual(['self-1'])
  })

  describe('a cluster around an existing digest', () => {
    function withDigest(content: string): Memory {
      const digest = mem('digest-1', { source: 'CONSOLIDATED', content, embedding: at(2), consolidatedFrom: ['cold'] })
      repos.memories.findByCharacterIdInBatches.mockImplementation(async function* () {
        yield [...corpus, digest]
      })
      liveRows = () => [...corpus, digest]
      return digest
    }

    it('#904: a digest too long to revise is not sent, and nothing is written for its cluster', async () => {
      withDigest('x'.repeat(CONSOLIDATION_MAX_DIGEST_CHARS + 1))
      const report = await runConsolidation(HOLDER, { now: NOW })
      expect(consolidateMemoryCluster).not.toHaveBeenCalled()
      expect(report.clusters[0]).toMatchObject({ existingDigestId: 'digest-1', status: 'failed', error: expect.stringContaining('too long to revise') })
      expect(report.stats).toMatchObject({ clustersFailed: 1, clustersAttempted: 0 })
      expect(repos.memories.create).not.toHaveBeenCalled()
      expect(repos.memories.updateForCharacter).not.toHaveBeenCalled()
      expect(memoryIndex.setTier).not.toHaveBeenCalled()
      expect(repos.memories.markConsidered.mock.calls[0][1]).toEqual(['self-1'])
    })

    describe('#1011: a digest too long to revise', () => {
      const second = ['s1', 's2', 's3'].map((id, i) =>
        mem(id, { aboutCharacterId: HOLDER, embedding: at(150 + i), reinforcedImportance: 0.3 }),
      )

      beforeEach(async () => {
        const digest = withDigest('x'.repeat(CONSOLIDATION_MAX_DIGEST_CHARS + 1))
        const rows = [...corpus, digest, ...second]
        repos.memories.findByCharacterIdInBatches.mockImplementation(async function* () {
          yield rows
        })
        liveRows = () => rows
        const settings = await getMemoryConsolidationSettings()
        ;(getMemoryConsolidationSettings as jest.Mock).mockResolvedValue({ ...settings, maxClustersPerRun: 1 })
      })

      const tooLong = {
        existingDigestId: 'digest-1',
        status: 'failed',
        error: expect.stringContaining('too long to revise'),
        bucket: expect.objectContaining({ subjectName: 'Laura' }),
      }

      it("does not take the run's place from a cluster that can be folded", async () => {
        const report = await runConsolidation(HOLDER, { now: NOW })
        expect(consolidateMemoryCluster).toHaveBeenCalledTimes(1)
        expect((consolidateMemoryCluster as jest.Mock).mock.calls[0][0].members.map((m: any) => m.content)).toEqual([
          'content s1', 'content s2', 'content s3',
        ])
        expect(report.clusters).toHaveLength(2)
        expect(report.clusters[0]).toMatchObject(tooLong)
        // The digest lands on its own cluster's report, not the set-aside one's.
        expect(report.clusters[0].digests).toEqual([])
        expect(report.clusters[1]).toMatchObject({ status: 'written', memberIds: ['s1', 's2', 's3'] })
        expect(report.clusters[1].digests).toHaveLength(1)
        expect(report.stats).toMatchObject({
          clustersQualified: 2, clustersSelected: 1, clustersDeferred: 0, clustersAttempted: 1, clustersSucceeded: 1, clustersFailed: 1,
        })
        // Its notes stay unconsidered, so the next run takes them up again.
        const considered = repos.memories.markConsidered.mock.calls.flatMap((c: any[]) => c[1])
        expect(considered).toContain('self-1')
        expect(considered.filter((id: string) => ['l1', 'l2', 'l3', 'digest-1'].includes(id))).toEqual([])
      })

      it('is still reported by subject when there is no model', async () => {
        ;(selectCheapLLMFromProfiles as jest.Mock).mockReturnValue(null)
        const report = await runConsolidation(HOLDER, { now: NOW })
        expect(report.skippedReason).toBe('no-llm')
        expect(report.clusters).toHaveLength(1)
        expect(report.clusters[0]).toMatchObject(tooLong)
      })

      it('is still reported when the time budget is spent', async () => {
        const report = await runConsolidation(HOLDER, { now: NOW, timeBudgetMs: -1 })
        expect(consolidateMemoryCluster).not.toHaveBeenCalled()
        expect(report.stats).toMatchObject({ budgetExhausted: true, clustersDeferred: 1, clustersFailed: 1 })
        expect(report.clusters).toHaveLength(1)
        expect(report.clusters[0]).toMatchObject(tooLong)
      })
    })

    const answer = (revisesExisting: boolean, contradictions: unknown[] = []) =>
      (consolidateMemoryCluster as jest.Mock).mockImplementation(async (input: any) => {
        const handles = input.members.map((m: any) => m.handle)
        return {
          success: true,
          result: validateConsolidationOutput(
            {
              revisesExisting,
              digests: [{ content: 'Laura sails on Sundays.', summary: 'laura sails', importance: 0.6, memberIds: handles.slice(0, 1) }],
              contradictions,
            },
            handles,
          ),
        }
      })

    it('#905: an answer about new notes only leaves the digest text alone', async () => {
      withDigest('Laura keeps the charts.')
      answer(false)
      const report = await runConsolidation(HOLDER, { now: NOW })
      expect((consolidateMemoryCluster as jest.Mock).mock.calls[0][0].existingDigest).toBe('Laura keeps the charts.')
      expect(repos.memories.create).toHaveBeenCalledTimes(1)
      expect(repos.memories.updateForCharacter).not.toHaveBeenCalled()
      expect(memoryIndex.upsert).not.toHaveBeenCalled()
      expect(report.stats).toMatchObject({ digestsCreated: 1, digestsUpdated: 0 })
    })

    it('an answer that revises the digest still lands on its row', async () => {
      withDigest('Laura keeps the charts.')
      answer(true)
      await runConsolidation(HOLDER, { now: NOW })
      expect(repos.memories.create).not.toHaveBeenCalled()
      const [written] = (memoryIndex.upsert as jest.Mock).mock.calls[0][1]
      expect(written).toMatchObject({ id: 'digest-1', madeFrom: 'written-together' })
      // So it must set every field the vector was made from (`embeddedMemoryHash`).
      expect(Object.keys(written.alongside)).toEqual(
        expect.arrayContaining(['summary', 'content', 'occurredAt', 'narrativeTime', 'entities']),
      )
    })

    it('#906: contradictions left alone are neither counted nor reported as applied', async () => {
      withDigest('Laura keeps the charts.')
      answer(true, [{ olderId: 'm2', newerId: 'm3' }, { olderId: 'm3', newerId: 'm2' }])
      const report = await runConsolidation(HOLDER, { now: NOW })
      expect(report.stats.contradictionsApplied).toBe(0)
      expect(report.clusters[0].contradictions).toEqual([])
      expect(report.stats.membersSuperseded).toBe(1)
    })
  })

  it('drops a cluster whose digest cannot be embedded', async () => {
    ;(generateEmbeddingForUser as jest.Mock).mockRejectedValue(new Error('provider down'))
    const report = await runConsolidation(HOLDER, { now: NOW })
    expect(report.clusters[0].status).toBe('embedding-failed')
    expect(repos.memories.create).not.toHaveBeenCalled()
    expect(memoryIndex.setTier).not.toHaveBeenCalled()
  })

  it('leaves archived characters alone', async () => {
    repos.characters.findByIdRaw.mockResolvedValue({ id: HOLDER, name: 'Friday', userId: 'user-1', archivedAt: '2026-09-01T00:00:00.000Z' })
    const run = await runMaintenance({ characterId: HOLDER, reason: 'manual', phases: ['consolidate'] }, { now: NOW })
    expect(run.skippedReason).toBe('archived')
    expect(run.consolidation).toBeUndefined()
    expect(repos.memories.findByCharacterIdInBatches).not.toHaveBeenCalled()
    expect(consolidateMemoryCluster).not.toHaveBeenCalled()
  })

  it('stops issuing calls when the time budget is spent', async () => {
    const report = await runConsolidation(HOLDER, { now: NOW, timeBudgetMs: -1 })
    expect(consolidateMemoryCluster).not.toHaveBeenCalled()
    expect(report.stats.budgetExhausted).toBe(true)
    expect(report.stats.clustersDeferred).toBe(1)
  })
})

describe('while a preference that chooses the model is damaged (refactor 5.1, S1.P15)', () => {
  let table: InstanceSettingsTable
  const damage = {
    cheapLLMSettings: { strategy: 'USER_DEFINED', fallbackToLocal: 'perhaps' },
    conciergeSettings: { enabled: false, autoSwitchAfterRefusals: 'two' },
  }

  beforeEach(() => {
    table = openInstanceSettingsTable()
  })
  afterEach(() => {
    table.close()
    ;(rawQuery as jest.Mock).mockResolvedValue([])
  })

  it.each(['cheapLLMSettings', 'conciergeSettings'] as const)(
    '%s: no notes are sent to a model, and the rest of the maintenance runs',
    async (key) => {
      table.store(key, damage[key])
      const settings = await getMemoryConsolidationSettings()
      ;(getMemoryConsolidationSettings as jest.Mock).mockResolvedValue({ ...settings, coldRetentionDays: 30 })

      const run = await runMaintenance(
        // Not the near-duplicate fold: these vectors are all alike to it.
        { characterId: HOLDER, reason: 'manual', phases: ['consolidate', 'demote', 'retire', 'mirror'], settings: { cap: 1 } },
        { now: NOW },
      )

      expect(consolidateMemoryCluster).not.toHaveBeenCalled()
      expect(run.consolidation).toMatchObject({ skippedReason: 'setting-damaged', stats: { digestsCreated: 0, membersSuperseded: 0 } })
      expect(demoteUnderCap).toHaveBeenCalledTimes(1)
      expect(retireExpired).toHaveBeenCalledTimes(1)
      // The notes of the cluster are not stamped, so the next run takes them up again.
      const considered = repos.memories.markConsidered.mock.calls.flatMap((c: any[]) => c[1])
      expect(considered.filter((id: string) => ['l1', 'l2', 'l3'].includes(id))).toEqual([])
    },
  )

  it('a profile named for consolidation is used although the background model is damaged', async () => {
    table.store('cheapLLMSettings', damage.cheapLLMSettings)
    repos.connections.findAll.mockResolvedValue([{ id: 'archivist', provider: 'OPENAI', modelName: 'archivist-model' }])
    const settings = await getMemoryConsolidationSettings()
    ;(getMemoryConsolidationSettings as jest.Mock).mockResolvedValue({ ...settings, connectionProfileId: 'archivist' })

    await runConsolidation(HOLDER, { now: NOW })

    expect((consolidateMemoryCluster as jest.Mock).mock.calls[0][1]).toMatchObject({ modelName: 'archivist-model' })
  })

  it('a failed read of the settings still fails the run', async () => {
    table.failNextReads(1)
    await expect(runConsolidation(HOLDER, { now: NOW })).rejects.toMatchObject({ code: 'READ_FAILED' })
    expect(consolidateMemoryCluster).not.toHaveBeenCalled()
  })
})
