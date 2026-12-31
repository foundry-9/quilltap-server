/**
 * The Commonplace mirror is written from committed rows, in the parent only
 * (bug 208): which buckets the written rows touch, and the digests read back
 * from the database.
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
jest.mock('@/lib/file-storage/commonplace-digest-vault-bridge', () => ({
  writeCommonplaceDigestsToVault: jest.fn(),
}))

import {
  mirrorCommonplaceForRows,
  mirrorCommonplaceForSubjects,
  rewriteCommonplaceMirror,
} from '../commonplace-mirror'
import { getRepositories } from '@/lib/repositories/factory'
import { writeCommonplaceDigestsToVault } from '@/lib/file-storage/commonplace-digest-vault-bridge'

const HOLDER = 'friday-1'
const LAURA = 'laura-1'
const GONE = 'gone-1'

let repos: any

beforeEach(() => {
  jest.clearAllMocks()
  delete process.env.QUILLTAP_JOB_CHILD
  repos = {
    memories: {
      findHotDigests: jest.fn(async (_holder: string, subject: string) =>
        subject === 'self'
          ? [{ id: 's1', content: 'I keep the ledgers.', kind: 'semantic', occurredAt: null, reinforcedImportance: 0.7, importance: 0.7 }]
          : [{ id: 'd1', content: 'Laura keeps the charts.', kind: 'semantic', occurredAt: null, reinforcedImportance: 0.8, importance: 0.8 }],
      ),
    },
    characters: {
      findByIdRaw: jest.fn(async (id: string) =>
        id === HOLDER ? { id: HOLDER, name: 'Friday', archivedAt: null } : id === LAURA ? { id: LAURA, name: 'Laura' } : null,
      ),
      findById: jest.fn(async (id: string) => (id === LAURA ? { id: LAURA, name: 'Laura' } : null)),
    },
  }
  jest.mocked(getRepositories).mockReturnValue(repos)
  ;(writeCommonplaceDigestsToVault as jest.Mock).mockResolvedValue({ written: 2, unchanged: 0, skipped: 0 })
})

afterAll(() => {
  delete process.env.QUILLTAP_JOB_CHILD
})

describe('mirrorCommonplaceForSubjects', () => {
  it('writes each bucket from the committed hot digests', async () => {
    const written = await mirrorCommonplaceForSubjects(HOLDER, [LAURA, HOLDER, GONE], '2026-10-12T00:00:00.000Z')
    expect(written).toBe(2)
    expect(repos.memories.findHotDigests).toHaveBeenCalledWith(HOLDER, LAURA, expect.any(Number), { strict: true })
    expect(repos.memories.findHotDigests).toHaveBeenCalledWith(HOLDER, 'self', expect.any(Number), { strict: true })
    const input = (writeCommonplaceDigestsToVault as jest.Mock).mock.calls[0][0]
    expect(input.holderCharacterId).toBe(HOLDER)
    expect(input.updatedAt).toBe('2026-10-12T00:00:00.000Z')
    // A subject that no longer exists gets no file.
    expect(input.files.map((f: any) => [f.subjectCharacterId, f.subjectName, f.isSelf])).toEqual([
      [LAURA, 'Laura', false],
      [HOLDER, 'Friday', true],
    ])
    expect(input.files[0].digests).toEqual([
      { content: 'Laura keeps the charts.', kind: 'semantic', occurredAt: null, reinforcedImportance: 0.8 },
    ])
  })

  it('does nothing in the job child', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1'
    expect(await mirrorCommonplaceForSubjects(HOLDER, [LAURA])).toBe(0)
    expect(repos.memories.findHotDigests).not.toHaveBeenCalled()
    expect(writeCommonplaceDigestsToVault).not.toHaveBeenCalled()
  })

  it('never throws when the read fails', async () => {
    repos.memories.findHotDigests.mockRejectedValue(new Error('db gone'))
    await expect(mirrorCommonplaceForSubjects(HOLDER, [LAURA])).resolves.toBe(0)
  })

  it('leaves the file of a bucket it cannot read alone, and counts it as failed (#969)', async () => {
    repos.memories.findHotDigests.mockRejectedValue(new Error('disk I/O error'))

    expect(await rewriteCommonplaceMirror(HOLDER, [LAURA])).toEqual({ written: 0, failed: 1, waiting: 0 })

    // The bridge deletes the file of a bucket handed to it with no digests.
    expect(writeCommonplaceDigestsToVault).not.toHaveBeenCalled()
  })

  it('still writes the other buckets when one cannot be read (#969)', async () => {
    const answer = repos.memories.findHotDigests.getMockImplementation()
    repos.memories.findHotDigests.mockImplementation(async (holder: string, subject: string) => {
      if (subject === LAURA) throw new Error('disk I/O error')
      return answer(holder, subject)
    })
    ;(writeCommonplaceDigestsToVault as jest.Mock).mockResolvedValue({ written: 1, unchanged: 0, skipped: 0, failed: 1 })

    expect(await rewriteCommonplaceMirror(HOLDER, [LAURA, HOLDER])).toEqual({ written: 1, failed: 2, waiting: 0 })

    const input = (writeCommonplaceDigestsToVault as jest.Mock).mock.calls[0][0]
    expect(input.files.map((f: any) => f.subjectCharacterId)).toEqual([HOLDER])
  })

  it('hands an empty bucket to the bridge, so its file is removed', async () => {
    repos.memories.findHotDigests.mockResolvedValue([])
    await rewriteCommonplaceMirror(HOLDER, [LAURA])
    const input = (writeCommonplaceDigestsToVault as jest.Mock).mock.calls[0][0]
    expect(input.files).toEqual([expect.objectContaining({ subjectCharacterId: LAURA, digests: [] })])
  })
})

describe('mirrorCommonplaceForRows', () => {
  it('mirrors the bucket of every digest among the written rows, once each', async () => {
    const written = await mirrorCommonplaceForRows(HOLDER, [
      { source: 'CONSOLIDATED', aboutCharacterId: LAURA },
      { source: 'CONSOLIDATED', aboutCharacterId: LAURA },
      { source: 'CONSOLIDATED', aboutCharacterId: HOLDER },
      { source: 'CONSOLIDATED', aboutCharacterId: null }, // no subject: no mirror
      { source: 'AUTO', aboutCharacterId: GONE }, // a member, not a digest
    ])
    expect(written).toBe(2)
    expect(repos.memories.findHotDigests.mock.calls.map((c: unknown[]) => c[1])).toEqual([LAURA, 'self'])
    expect(writeCommonplaceDigestsToVault).toHaveBeenCalledTimes(1)
  })

  it('writes nothing when no digest was touched', async () => {
    expect(await mirrorCommonplaceForRows(HOLDER, [{ source: 'AUTO', aboutCharacterId: LAURA }])).toBe(0)
    expect(writeCommonplaceDigestsToVault).not.toHaveBeenCalled()
  })
})
