/**
 * Unit tests for lib/mount-index/scan-runner.ts
 *
 * Tests the orchestration logic that scans all enabled mount points
 * sequentially and enqueues embeddings. Whether a store's folder is reachable
 * is `scanMountPoint`'s own check (scanner-safety.test.ts).
 */

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}))

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/mount-index/scanner', () => ({
  scanMountPoint: jest.fn(),
  emptyScanResult: (mountPointId: string, errors: string[] = []) => ({
    mountPointId,
    filesScanned: 0,
    filesNew: 0,
    filesModified: 0,
    filesDeleted: 0,
    filesInCloud: 0,
    chunksCreated: 0,
    errors,
  }),
}))

jest.mock('@/lib/startup/progress', () => ({
  startupProgress: {
    setCurrent: jest.fn(),
    setSubProgress: jest.fn(),
    publish: jest.fn(),
  },
}))

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(),
}))

import { scanAllMountPoints } from '@/lib/mount-index/scan-runner'
import { getRepositories } from '@/lib/repositories/factory'
import { scanMountPoint } from '@/lib/mount-index/scanner'
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler'
import { startupProgress } from '@/lib/startup/progress'
import { enabledStores } from '../../../helpers/enabled-stores'

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>
const mockScanMountPoint = scanMountPoint as jest.MockedFunction<typeof scanMountPoint>
const mockEnqueueEmbeddingJobsForMountPoint = enqueueEmbeddingJobsForMountPoint as jest.MockedFunction<typeof enqueueEmbeddingJobsForMountPoint>

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeMountPoint(
  id: string,
  basePath = '/archive',
  mountType: 'filesystem' | 'database' = 'filesystem',
) {
  return {
    id,
    name: `Mount ${id}`,
    basePath,
    mountType,
    enabled: true,
  }
}

function makeOkScanResult(mountPointId: string, chunksCreated = 0) {
  return {
    mountPointId,
    filesScanned: 1,
    filesNew: 1,
    filesModified: 0,
    filesDeleted: 0,
    filesInCloud: 0,
    chunksCreated,
    errors: [],
  }
}

type StoreRow = ReturnType<typeof makeMountPoint> & { scanStatus?: string; conversionStatus?: string }

/**
 * The store list the run starts from, and the rows as they are now (which a
 * test may change after the list was read). `beginScan` is the repository's
 * compare-and-set.
 */
function makeRepos(mountPoints: ReturnType<typeof makeMountPoint>[]) {
  const rows = new Map<string, StoreRow>(mountPoints.map(mp => [mp.id, { ...mp }]))
  return {
    rows,
    docMountPoints: {
      ...enabledStores(jest.fn().mockResolvedValue(mountPoints)),
      findById: jest.fn(async (id: string) => (rows.has(id) ? { ...rows.get(id)! } : null)),
      beginScan: jest.fn(async (id: string) => {
        const row = rows.get(id)
        if (!row || row.scanStatus === 'scanning') return false
        if (row.conversionStatus === 'converting' || row.conversionStatus === 'deconverting') return false
        row.scanStatus = 'scanning'
        return true
      }),
      updateScanStatus: jest.fn().mockResolvedValue(undefined),
    },
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('scanAllMountPoints', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockScanMountPoint.mockResolvedValue(makeOkScanResult('mp-1'))
    mockEnqueueEmbeddingJobsForMountPoint.mockResolvedValue(0)
  })

  it('returns an empty array when there are no enabled mount points', async () => {
    mockGetRepositories.mockReturnValue(makeRepos([]) as unknown as ReturnType<typeof getRepositories>)

    const results = await scanAllMountPoints()

    expect(results).toEqual([])
    expect(mockScanMountPoint).not.toHaveBeenCalled()
  })

  it('calls scanMountPoint for each enabled mount point', async () => {
    const mps = [makeMountPoint('mp-1'), makeMountPoint('mp-2')]
    mockGetRepositories.mockReturnValue(makeRepos(mps) as unknown as ReturnType<typeof getRepositories>)
    mockScanMountPoint.mockImplementation(mp => Promise.resolve(makeOkScanResult(mp.id)))

    const results = await scanAllMountPoints()

    expect(mockScanMountPoint).toHaveBeenCalledTimes(2)
    expect(results).toHaveLength(2)
  })

  it('returns one result per mount point', async () => {
    const mps = [makeMountPoint('mp-1'), makeMountPoint('mp-2'), makeMountPoint('mp-3')]
    mockGetRepositories.mockReturnValue(makeRepos(mps) as unknown as ReturnType<typeof getRepositories>)
    mockScanMountPoint.mockImplementation(mp => Promise.resolve(makeOkScanResult(mp.id)))

    const results = await scanAllMountPoints()

    expect(results).toHaveLength(3)
    const ids = results.map(r => r.mountPointId)
    expect(ids).toContain('mp-1')
    expect(ids).toContain('mp-2')
    expect(ids).toContain('mp-3')
  })

  it('enqueues embedding jobs when scan creates new chunks', async () => {
    const mps = [makeMountPoint('mp-1')]
    mockGetRepositories.mockReturnValue(makeRepos(mps) as unknown as ReturnType<typeof getRepositories>)
    mockScanMountPoint.mockResolvedValue(makeOkScanResult('mp-1', 5)) // 5 chunks created

    await scanAllMountPoints()

    expect(mockEnqueueEmbeddingJobsForMountPoint).toHaveBeenCalledWith('mp-1')
  })

  it('does not enqueue embedding jobs when scan creates no new chunks', async () => {
    const mps = [makeMountPoint('mp-1')]
    mockGetRepositories.mockReturnValue(makeRepos(mps) as unknown as ReturnType<typeof getRepositories>)
    mockScanMountPoint.mockResolvedValue(makeOkScanResult('mp-1', 0)) // 0 chunks

    await scanAllMountPoints()

    expect(mockEnqueueEmbeddingJobsForMountPoint).not.toHaveBeenCalled()
  })

  it('passes on the scanner\'s refusal of an unreachable folder as that store\'s result', async () => {
    const mps = [makeMountPoint('mp-1', '/bad/path')]
    mockGetRepositories.mockReturnValue(makeRepos(mps) as unknown as ReturnType<typeof getRepositories>)
    mockScanMountPoint.mockResolvedValue({
      ...makeOkScanResult('mp-1'),
      filesScanned: 0,
      filesNew: 0,
      errors: ["The path '/bad/path' does not exist."],
      unavailable: "The path '/bad/path' does not exist.",
    })

    const results = await scanAllMountPoints()

    expect(results).toHaveLength(1)
    expect(results[0].errors).toEqual(["The path '/bad/path' does not exist."])
    expect(results[0].filesScanned).toBe(0)
    expect(mockEnqueueEmbeddingJobsForMountPoint).not.toHaveBeenCalled()
  })

  it('continues scanning other mount points after one fails', async () => {
    const mps = [makeMountPoint('mp-1'), makeMountPoint('mp-2')]
    mockGetRepositories.mockReturnValue(makeRepos(mps) as unknown as ReturnType<typeof getRepositories>)
    // First scan throws
    mockScanMountPoint
      .mockRejectedValueOnce(new Error('Scan failed'))
      .mockResolvedValueOnce(makeOkScanResult('mp-2'))

    const results = await scanAllMountPoints()

    expect(results).toHaveLength(2)
    // mp-1 should have an error
    expect(results.find(r => r.mountPointId === 'mp-1')?.errors.length).toBeGreaterThan(0)
    // mp-2 should succeed
    expect(results.find(r => r.mountPointId === 'mp-2')?.errors).toHaveLength(0)
  })

  it('hands a database-backed mount point to the scanner like any other', async () => {
    const mps = [makeMountPoint('mp-db', '', 'database')]
    const repos = makeRepos(mps)
    mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
    mockScanMountPoint.mockResolvedValue(makeOkScanResult('mp-db'))

    const results = await scanAllMountPoints()

    expect(mockScanMountPoint).toHaveBeenCalledTimes(1)
    expect(results[0].errors).toHaveLength(0)
    expect(repos.docMountPoints.updateScanStatus).not.toHaveBeenCalledWith(
      'mp-db',
      'error',
      expect.any(String)
    )
  })

  describe('only', () => {
    const mixed = () => [
      makeMountPoint('fs-1', '/Users/me/Documents'),
      makeMountPoint('db-1', '', 'database'),
      makeMountPoint('fs-2', '/srv/notes'),
      makeMountPoint('db-2', '', 'database'),
    ]

    beforeEach(() => {
      mockScanMountPoint.mockImplementation(mp => Promise.resolve(makeOkScanResult(mp.id)))
    })

    it("scans only database-backed stores with only: 'database'", async () => {
      mockGetRepositories.mockReturnValue(makeRepos(mixed()) as unknown as ReturnType<typeof getRepositories>)

      const results = await scanAllMountPoints({ only: 'database' })

      expect(results.map(r => r.mountPointId)).toEqual(['db-1', 'db-2'])
    })

    it("scans only folders on disk with only: 'filesystem'", async () => {
      mockGetRepositories.mockReturnValue(makeRepos(mixed()) as unknown as ReturnType<typeof getRepositories>)

      const results = await scanAllMountPoints({ only: 'filesystem' })

      expect(results.map(r => r.mountPointId)).toEqual(['fs-1', 'fs-2'])
    })

    it('scans everything when only is omitted', async () => {
      mockGetRepositories.mockReturnValue(makeRepos(mixed()) as unknown as ReturnType<typeof getRepositories>)

      const results = await scanAllMountPoints()

      expect(results).toHaveLength(4)
    })
  })

  it('reports to the startup screen by default', async () => {
    mockGetRepositories.mockReturnValue(makeRepos([makeMountPoint('mp-1')]) as unknown as ReturnType<typeof getRepositories>)

    await scanAllMountPoints()

    expect(startupProgress.setCurrent).toHaveBeenCalledWith('subsystem:mount-index:start', expect.anything())
    expect(startupProgress.publish).toHaveBeenCalled()
  })

  it('stays off the startup screen with reportStartupProgress: false', async () => {
    mockGetRepositories.mockReturnValue(makeRepos([makeMountPoint('mp-1')]) as unknown as ReturnType<typeof getRepositories>)

    await scanAllMountPoints({ reportStartupProgress: false })

    expect(startupProgress.setCurrent).not.toHaveBeenCalled()
    expect(startupProgress.setSubProgress).not.toHaveBeenCalled()
    expect(startupProgress.publish).not.toHaveBeenCalled()
  })

  // D3 (4.16 bug hunt): the list is read once, before the first scan. A store
  // converted while an earlier one was being scanned was walked as the folder
  // it had been, with the stale row and no claim.
  describe('a store that changed after the list was read', () => {
    it('is scanned as it is now, under a claim', async () => {
      const repos = makeRepos([makeMountPoint('mp-1')])
      repos.rows.get('mp-1')!.basePath = '/moved'
      mockGetRepositories.mockReturnValue(repos as unknown as unknown as ReturnType<typeof getRepositories>)

      await scanAllMountPoints()

      expect(repos.docMountPoints.beginScan).toHaveBeenCalledWith('mp-1')
      expect(mockScanMountPoint).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'mp-1', basePath: '/moved' }),
        { claimed: true },
      )
    })

    it('is skipped once it has become database-backed', async () => {
      const repos = makeRepos([makeMountPoint('mp-1'), makeMountPoint('mp-2')])
      // mp-1 is converted while the run is under way.
      mockScanMountPoint.mockImplementation(async mp => {
        if (mp.id === 'mp-1') Object.assign(repos.rows.get('mp-2')!, { mountType: 'database', basePath: '' })
        return makeOkScanResult(mp.id)
      })
      mockGetRepositories.mockReturnValue(repos as unknown as unknown as ReturnType<typeof getRepositories>)

      const results = await scanAllMountPoints({ only: 'filesystem' })

      expect(results.map(r => r.mountPointId)).toEqual(['mp-1'])
      expect(mockScanMountPoint).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['being converted', { conversionStatus: 'converting' }],
      ['already being scanned', { scanStatus: 'scanning' }],
    ])('is skipped while %s', async (_what, state) => {
      const repos = makeRepos([makeMountPoint('mp-1')])
      Object.assign(repos.rows.get('mp-1')!, state)
      mockGetRepositories.mockReturnValue(repos as unknown as unknown as ReturnType<typeof getRepositories>)

      const results = await scanAllMountPoints()

      expect(results).toEqual([])
      expect(mockScanMountPoint).not.toHaveBeenCalled()
    })

    it('is skipped once deleted or disabled', async () => {
      const repos = makeRepos([makeMountPoint('mp-1'), makeMountPoint('mp-2')])
      repos.rows.delete('mp-1')
      repos.rows.get('mp-2')!.enabled = false
      mockGetRepositories.mockReturnValue(repos as unknown as unknown as ReturnType<typeof getRepositories>)

      expect(await scanAllMountPoints()).toEqual([])
      expect(repos.docMountPoints.beginScan).not.toHaveBeenCalled()
    })

    it('has its claim released when the scanner throws', async () => {
      const repos = makeRepos([makeMountPoint('mp-1')])
      mockGetRepositories.mockReturnValue(repos as unknown as unknown as ReturnType<typeof getRepositories>)
      mockScanMountPoint.mockRejectedValueOnce(new Error('disk on fire'))

      await scanAllMountPoints()

      expect(repos.docMountPoints.updateScanStatus).toHaveBeenCalledWith('mp-1', 'error', 'disk on fire')
    })
  })

  it('gracefully handles embedding enqueue failures without propagating error', async () => {
    const mps = [makeMountPoint('mp-1')]
    mockGetRepositories.mockReturnValue(makeRepos(mps) as unknown as ReturnType<typeof getRepositories>)
    mockScanMountPoint.mockResolvedValue(makeOkScanResult('mp-1', 3))
    mockEnqueueEmbeddingJobsForMountPoint.mockRejectedValue(new Error('Queue unavailable'))

    // Should not throw; scan result is still returned
    const results = await scanAllMountPoints()
    expect(results).toHaveLength(1)
  })
})
