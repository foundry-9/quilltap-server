/**
 * /api/v1/memories — consolidation surfaces:
 *  - POST ?action=maintain naming consolidate (dry run runs in-process and is
 *    bounded; a real run enqueues a job with the mirror; input is validated)
 *  - GET/POST ?action=consolidation-config and ?action=extraction-mode-config
 *  - GET list honours ?tier= and ?source=CONSOLIDATED
 *  - a real consolidate carries clusterThreshold into the job (bug 223)
 *  - a one-field settings write leaves the other fields alone (bug 244)
 *  - GET ?action=character-memory-counts reports the cap breakdown (bug 210)
 *  - POST ?action=repair scans, and scrubs only on a live run
 *  - POST ?action=maintain (dry run in-process; real runs enqueue per character)
 *  - GET ?action=maintenance-status reads the parent's ledger
 *
 * Since Phase F every one of these runs through `runMaintenance` / the one
 * MEMORY_MAINTENANCE job.
 */

let mockCtx: any
let mockAction: string | null = null

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler: (handler: (req: any, ctx: any) => Promise<any>) => async (req: any) => handler(req, mockCtx),
  dispatchAction: (_req: unknown, _spec: unknown, handlers: Record<string, () => Promise<unknown>>, fallback?: () => Promise<unknown>) => {
    if (mockAction === null) return fallback ? fallback() : { status: 400 }
    const h = handlers[mockAction]
    return h ? h() : { status: 400 }
  },
}))

jest.mock('@/lib/api/responses', () => ({
  notFound: (what: string) => ({ status: 404, body: { error: `${what} not found` } }),
  badRequest: (msg: string) => ({ status: 400, body: { error: msg } }),
  serverError: (msg: string) => ({ status: 500, body: { error: msg } }),
  validationError: (err: unknown) => ({ status: 400, body: { error: 'Validation error', err } }),
  successResponse: (data: any) => ({ status: 200, body: data }),
}))

const mockRunMaintenance = jest.fn()
const mockLedger = jest.fn()
jest.mock('@/lib/memory/maintenance', () => ({
  runMaintenance: (...args: unknown[]) => mockRunMaintenance(...args),
  getMaintenanceLedgerStatus: (...args: unknown[]) => mockLedger(...args),
  MAINTENANCE_PHASES: ['fold-near-duplicates', 'consolidate', 'demote', 'retire', 'mirror'],
  withImpliedPhases: jest.requireActual('@/lib/memory/maintenance/types').withImpliedPhases,
}))

const mockRepair = jest.fn()
jest.mock('@/lib/memory/repair', () => ({
  repairMemoryGraph: (...args: unknown[]) => mockRepair(...args),
}))

const mockEnqueue = jest.fn()
const mockSweep = jest.fn()
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueMemoryMaintenance: (...args: unknown[]) => mockEnqueue(...args),
  enqueueEmbeddingGenerate: jest.fn(),
  enqueueMemoryMaintenanceForUser: (...args: unknown[]) => mockSweep(...args),
  enqueueMemoryRegenerateAll: jest.fn(),
}))

let storedConsolidation: any
let storedMode: any
jest.mock('@/lib/instance-settings', () => ({
  getMemoryExtractionConcurrency: jest.fn(),
  setMemoryExtractionConcurrency: jest.fn(),
  getMemoryExtractionLimits: jest.fn(),
  setMemoryExtractionLimits: jest.fn(),
  getMemoryRecallSettings: jest.fn(),
  setMemoryRecallSettings: jest.fn(),
  getMemoryConsolidationSettings: jest.fn(async () => storedConsolidation),
  setMemoryConsolidationSettings: jest.fn(async (patch: any) => { storedConsolidation = { ...storedConsolidation, ...patch }; return storedConsolidation }),
  getMemoryExtractionModeSettings: jest.fn(async () => storedMode),
  setMemoryExtractionModeSettings: jest.fn(async (patch: any) => { storedMode = { ...storedMode, ...patch }; return storedMode }),
}))

jest.mock('@/lib/memory/recall/search', () => ({}))
jest.mock('@/lib/memory/index-store/backfill', () => ({}))
jest.mock('@/lib/memory/retire', () => ({}))
jest.mock('@/lib/memory/anchor-gate-probe', () => ({}))
jest.mock('@/lib/embedding/embedding-job-scheduler', () => ({}))
jest.mock('@/lib/embedding/embedding-service', () => ({}))
jest.mock('@/lib/background-jobs/processor', () => ({}))
jest.mock('@/lib/concierge/resolver', () => ({}))

import { GET, POST } from '@/server/routes/v1/memories/route'

const CHAR_ID = '11111111-1111-4111-8111-111111111111'

/** The mocked `successResponse` answers `{ status, body }`; a raw `Response.json` is a real Response. */
async function bodyOf(res: any): Promise<any> {
  return typeof res.json === 'function' ? res.json() : res.body
}

function req(body?: unknown, search = ''): any {
  return {
    url: `http://localhost/api/test?${new URLSearchParams(search)}`,
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
    text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockAction = null
  storedConsolidation = { enabled: false, connectionProfileId: null, clusterThreshold: 0.72, coldRetentionDays: null }
  storedMode = { otherPass: 'hybrid', perTurnOtherFloor: 0.75, foldCandidatesPerSubject: 3 }
  mockCtx = {
    user: { id: 'user-1' },
    repos: {
      characters: { findById: jest.fn(async (id: string) => (id === CHAR_ID ? { id, name: 'Ariadne' } : null)) },
      memories: {
        findByCharacterIdPaginated: jest.fn(async () => ({ memories: [], totalCount: 0 })),
      },
      tags: { findAll: jest.fn(async () => []) },
    },
  }
})

describe('POST ?action=maintain, the consolidate phase', () => {
  it('dry run runs in-process with a bounded cluster count and returns the report', async () => {
    mockAction = 'maintain'
    mockRunMaintenance.mockResolvedValue({ consolidation: { clusters: [], dryRun: true } })
    const res: any = await POST(
      req({ characterId: CHAR_ID, dryRun: true, phases: ['consolidate'], settings: { consolidation: { clusterThreshold: 0.8 } } }),
    )
    expect(res.body).toEqual({ success: true, dryRun: true, report: { consolidation: { clusters: [], dryRun: true } } })
    expect(mockEnqueue).not.toHaveBeenCalled()
    const [request, ctx] = mockRunMaintenance.mock.calls[0]
    expect(request).toEqual({
      characterId: CHAR_ID,
      reason: 'manual',
      dryRun: true,
      phases: ['consolidate', 'mirror'],
      settings: { maxClustersPerRun: 10, consolidation: { clusterThreshold: 0.8 } },
    })
    expect(ctx).toEqual({ userId: 'user-1', timeBudgetMs: 120000 })
  })

  it('caps a dry run at 40 clusters', async () => {
    mockAction = 'maintain'
    mockRunMaintenance.mockResolvedValue({ consolidation: { clusters: [] } })
    await POST(req({ characterId: CHAR_ID, dryRun: true, phases: ['consolidate'], settings: { maxClustersPerRun: 500 } }))
    expect(mockRunMaintenance.mock.calls[0][0].settings.maxClustersPerRun).toBe(40)
  })

  it('a real run enqueues a job with the mirror and returns its id', async () => {
    mockAction = 'maintain'
    mockEnqueue.mockResolvedValue('job-9')
    const res: any = await POST(req({ characterId: CHAR_ID, phases: ['consolidate'], settings: { maxClustersPerRun: 100 } }))
    expect(res.body).toEqual({ success: true, dryRun: false, jobId: 'job-9', jobIds: ['job-9'] })
    expect(mockEnqueue).toHaveBeenCalledWith({
      characterId: CHAR_ID,
      reason: 'manual',
      phases: ['consolidate', 'mirror'],
      settings: { maxClustersPerRun: 100 },
    })
    expect(mockRunMaintenance).not.toHaveBeenCalled()
  })

  it('bug 223: a real run carries the requested clusterThreshold, and only it, into the job', async () => {
    mockAction = 'maintain'
    mockEnqueue.mockResolvedValue('job-10')
    await POST(req({ characterId: CHAR_ID, phases: ['consolidate'], settings: { consolidation: { clusterThreshold: 0.65 } } }))
    // Bug 244: no other consolidation knob rides along at its default.
    expect(mockEnqueue).toHaveBeenCalledWith({
      characterId: CHAR_ID,
      reason: 'manual',
      phases: ['consolidate', 'mirror'],
      settings: { consolidation: { clusterThreshold: 0.65 } },
    })
  })

  it('rejects a malformed body', async () => {
    mockAction = 'maintain'
    const res: any = await POST(req({ characterId: 'not-a-uuid' }))
    expect(res.status).toBe(400)
    const res2: any = await POST(req({ characterId: CHAR_ID, settings: { consolidation: { clusterThreshold: 3 } } }))
    expect(res2.status).toBe(400)
    expect(mockEnqueue).not.toHaveBeenCalled()
    expect(mockRunMaintenance).not.toHaveBeenCalled()
  })

  it('404s an unknown character', async () => {
    mockAction = 'maintain'
    const res: any = await POST(req({ characterId: '22222222-2222-4222-8222-222222222222' }))
    expect(res.status).toBe(404)
  })

  it('the retired alias actions are gone', async () => {
    for (const action of ['consolidate', 'housekeep', 'housekeep-sweep', 'housekeeping-config']) {
      mockAction = action
      const res: any = await POST(req({ characterId: CHAR_ID }))
      expect(res.status).toBe(400)
    }
  })
})

describe('consolidation / extraction-mode settings round-trip', () => {
  it('writes a partial patch and reads the merged result back', async () => {
    mockAction = 'consolidation-config'
    const written: any = await POST(req({ enabled: true, coldRetentionDays: 90 }))
    expect(written.body.settings).toMatchObject({ enabled: true, coldRetentionDays: 90, clusterThreshold: 0.72 })
    const read: any = await GET(req(undefined))
    expect(read.body.settings.enabled).toBe(true)
    // null clears a nullable field
    await POST(req({ coldRetentionDays: null }))
    expect(storedConsolidation.coldRetentionDays).toBeNull()
  })

  it('bug 244: a one-field write leaves every other stored field alone', async () => {
    mockAction = 'consolidation-config'
    storedConsolidation = { ...storedConsolidation, enabled: true, connectionProfileId: 'profile-1', coldRetentionDays: 90 }
    await POST(req({ watermark: 200 }))
    expect(storedConsolidation).toMatchObject({ enabled: true, connectionProfileId: 'profile-1', coldRetentionDays: 90, watermark: 200 })

    mockAction = 'extraction-mode-config'
    storedMode = { otherPass: 'fold', perTurnOtherFloor: 0.5, foldCandidatesPerSubject: 7 }
    await POST(req({ perTurnOtherFloor: 0.6 }))
    expect(storedMode).toEqual({ otherPass: 'fold', perTurnOtherFloor: 0.6, foldCandidatesPerSubject: 7 })
  })

  it('rejects out-of-range consolidation values', async () => {
    mockAction = 'consolidation-config'
    const res: any = await POST(req({ clusterThreshold: 2 }))
    expect(res.status).toBe(400)
  })

  it('round-trips the extraction grain and rejects an unknown mode', async () => {
    mockAction = 'extraction-mode-config'
    const ok: any = await POST(req({ otherPass: 'fold', foldCandidatesPerSubject: 5 }))
    expect(ok.body.settings).toMatchObject({ otherPass: 'fold', foldCandidatesPerSubject: 5, perTurnOtherFloor: 0.75 })
    const read: any = await GET(req(undefined))
    expect(read.body.settings.otherPass).toBe('fold')
    const bad: any = await POST(req({ otherPass: 'sometimes' }))
    expect(bad.status).toBe(400)
  })
})

describe('GET list: tier and source filters', () => {
  it('passes tier=cold and source=CONSOLIDATED to the paginated query', async () => {
    mockAction = null
    await GET(req(undefined, `characterId=${CHAR_ID}&limit=20&tier=cold&source=CONSOLIDATED`))
    expect(mockCtx.repos.memories.findByCharacterIdPaginated).toHaveBeenCalledWith(
      CHAR_ID,
      expect.objectContaining({ tier: 'cold', source: 'CONSOLIDATED' }),
    )
  })

  it('ignores an unknown tier value', async () => {
    mockAction = null
    await GET(req(undefined, `characterId=${CHAR_ID}&limit=20&tier=lukewarm`))
    expect(mockCtx.repos.memories.findByCharacterIdPaginated.mock.calls[0][1].tier).toBeUndefined()
  })
})

describe('GET ?action=character-memory-counts (bug 210)', () => {
  it('reports hotTotal / demotable / protected / cold and sorts by the demotable count', async () => {
    mockAction = 'character-memory-counts'
    mockCtx.repos.characters.findAll = jest.fn(async () => [
      { id: 'a', name: 'Ariadne' },
      { id: 'b', name: 'Bertram' },
    ])
    mockCtx.repos.memories.countCapBreakdown = jest.fn(async (id: string) =>
      id === 'a'
        ? { hotTotal: 2300, demotable: 1400, protected: 900, cold: 50 }
        : { hotTotal: 1600, demotable: 1600, protected: 0, cold: 0 },
    )
    const res: any = await GET(req(undefined, 'action=character-memory-counts'))
    const body = await bodyOf(res)
    expect(body.characters).toEqual([
      { id: 'b', name: 'Bertram', memoryCount: 1600, hotTotal: 1600, demotable: 1600, protected: 0, cold: 0 },
      { id: 'a', name: 'Ariadne', memoryCount: 2350, hotTotal: 2300, demotable: 1400, protected: 900, cold: 50 },
    ])
  })
})

describe('POST ?action=maintain', () => {
  it('a dry run for one character runs in-process and returns the report', async () => {
    mockAction = 'maintain'
    mockRunMaintenance.mockResolvedValue({ characterId: CHAR_ID, phases: [] })
    const res: any = await POST(req({ characterId: CHAR_ID, dryRun: true, phases: ['demote'] }))
    const body = await bodyOf(res)
    expect(body).toEqual({ success: true, dryRun: true, report: { characterId: CHAR_ID, phases: [] } })
    expect(mockRunMaintenance.mock.calls[0][0]).toMatchObject({ characterId: CHAR_ID, dryRun: true, phases: ['demote'], reason: 'manual' })
    expect(mockEnqueue).not.toHaveBeenCalled()
  })

  it('a user-wide dry run is allowed for LLM-free phases and refused when it would consolidate', async () => {
    mockAction = 'maintain'
    mockCtx.repos.characters.findAll = jest.fn(async () => [{ id: 'a' }, { id: 'b', archivedAt: '2026-01-01' }, { id: 'c' }])
    mockRunMaintenance.mockImplementation(async (r: { characterId: string }) => ({ characterId: r.characterId }))
    const ok: any = await POST(req({ dryRun: true, phases: ['fold-near-duplicates'] }))
    const body = ok.body ?? (await ok.json())
    expect(body.reports.map((r: { characterId: string }) => r.characterId)).toEqual(['a', 'c'])

    const refused: any = await POST(req({ dryRun: true }))
    expect(refused.status).toBe(400)
  })

  it('a real run enqueues one job, or one per character when none is named', async () => {
    mockAction = 'maintain'
    mockEnqueue.mockResolvedValue('job-1')
    const one: any = await POST(req({ characterId: CHAR_ID, phases: ['consolidate'] }))
    expect((one.body ?? (await one.json())).jobIds).toEqual(['job-1'])
    expect(mockEnqueue).toHaveBeenCalledWith({ characterId: CHAR_ID, reason: 'manual', phases: ['consolidate', 'mirror'] })

    mockSweep.mockResolvedValue(['j-a', 'j-b'])
    const all: any = await POST(req({}))
    expect((all.body ?? (await all.json())).jobIds).toEqual(['j-a', 'j-b'])
    expect(mockSweep).toHaveBeenCalledWith({ reason: 'manual' })
  })

  it('rejects an unknown phase', async () => {
    mockAction = 'maintain'
    const res: any = await POST(req({ characterId: CHAR_ID, phases: ['tidy-up'] }))
    expect(res.status).toBe(400)
  })
})

/** A script's slip must not turn a rehearsal for one character into a live run for all of them (L083). */
describe.each(['maintain', 'repair'])('POST ?action=%s with a body that does not say what was meant', (action) => {
  beforeEach(() => { mockAction = action })

  const nothingRan = () => {
    for (const act of [mockEnqueue, mockSweep, mockRunMaintenance, mockRepair]) expect(act).not.toHaveBeenCalled()
  }

  it('leaves an unreadable body to the middleware, whose answer is a 400, and does nothing', async () => {
    const outcome = await POST(req('{"characterId": ')).catch((error: unknown) => error)
    nothingRan()
    expect(outcome).toMatchObject({ name: 'RequestBodyParseError' })
  })

  it.each([
    ['dryrun for dryRun', { dryrun: true }],
    ['characterID for characterId', { characterID: CHAR_ID, dryRun: false }],
  ])('refuses %s', async (_what, body) => {
    expect((await POST(req(body)) as any).status).toBe(400)
    nothingRan()
  })
})

describe('POST ?action=maintain, a misspelled setting', () => {
  it.each([
    ['beside the others', { characterId: CHAR_ID, settings: { maxClusters: 5 } }],
    ['of the consolidation', { characterId: CHAR_ID, settings: { consolidation: { clusterTreshold: 0.9 } } }],
  ])('%s is refused', async (_where, body) => {
    mockAction = 'maintain'
    expect((await POST(req(body)) as any).status).toBe(400)
    expect(mockEnqueue).not.toHaveBeenCalled()
  })
})

describe('GET ?action=maintenance-status', () => {
  it('returns the ledger, for one character or all', async () => {
    mockAction = 'maintenance-status'
    mockLedger.mockResolvedValue([{ characterId: CHAR_ID, lastRun: {} }])
    const res: any = await GET(req(undefined, `action=maintenance-status&characterId=${CHAR_ID}`))
    const body = await bodyOf(res)
    expect(mockLedger).toHaveBeenCalledWith(CHAR_ID)
    expect(body).toEqual({ success: true, ledger: [{ characterId: CHAR_ID, lastRun: {} }] })
  })
})

describe('POST ?action=repair', () => {
  it('passes the scope and dry-run flag through, defaulting to a live run', async () => {
    mockAction = 'repair'
    mockRepair.mockResolvedValue({ dryRun: true, found: {} })
    const dry: any = await POST(req({ characterId: CHAR_ID, dryRun: true }))
    expect(dry.body).toEqual({ success: true, report: { dryRun: true, found: {} } })
    expect(mockRepair).toHaveBeenLastCalledWith({ userId: 'user-1', characterId: CHAR_ID, dryRun: true })

    await POST(req({}))
    expect(mockRepair).toHaveBeenLastCalledWith({ userId: 'user-1', characterId: undefined, dryRun: false })
  })

  it('404s an unknown character and 400s a malformed body', async () => {
    mockAction = 'repair'
    expect((await POST(req({ characterId: '22222222-2222-4222-8222-222222222222' })) as any).status).toBe(404)
    expect((await POST(req({ dryRun: 'yes' })) as any).status).toBe(400)
    expect(mockRepair).not.toHaveBeenCalled()
  })
})
