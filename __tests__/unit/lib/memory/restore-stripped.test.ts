/**
 * `restoreStrippedMemories` when a later batch fails: the rows already written
 * will look right to the next run, so their copies are refreshed now or never
 * (refactor 5.1, S14.P28, L316).
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/memory/recall/archive', () => ({ invalidateFrozenArchive: jest.fn() }))
jest.mock('@/lib/memory/commonplace-mirror', () => ({ rewriteCommonplaceMirror: jest.fn() }))

import { getRepositories } from '@/lib/repositories/factory'
import { publishRealtime } from '@/lib/realtime/bus'
import { invalidateFrozenArchive } from '@/lib/memory/recall/archive'
import { rewriteCommonplaceMirror } from '@/lib/memory/commonplace-mirror'
import { restoreStrippedMemories } from '@/lib/memory/restore-stripped'

const restoreStrippedFields = jest.fn()
const bundled = Array.from({ length: 501 }, (_, i) => ({ id: `m-${i}` }))

beforeEach(() => {
  restoreStrippedFields.mockReset()
  jest.mocked(getRepositories).mockReturnValue({ memories: { restoreStrippedFields } } as never)
  jest.mocked(rewriteCommonplaceMirror).mockReset().mockResolvedValue({ written: 1, failed: 0, waiting: 0 })
  jest.mocked(publishRealtime).mockClear()
  jest.mocked(invalidateFrozenArchive).mockClear()
})

it('announces the rows written before a batch failed, and fails', async () => {
  restoreStrippedFields.mockResolvedValueOnce({ changed: 3, digestSubjects: ['about'] }).mockRejectedValueOnce(new Error('disk I/O error'))
  await expect(restoreStrippedMemories('holder', bundled)).rejects.toThrow('disk I/O error')
  expect(invalidateFrozenArchive).toHaveBeenCalledWith('holder')
  expect(publishRealtime).toHaveBeenCalledTimes(1)
  expect(jest.mocked(rewriteCommonplaceMirror).mock.calls.map(([holder, subjects]) => [holder, [...subjects]])).toEqual([['holder', ['about']]])
})

it('announces nothing when no row changed', async () => {
  restoreStrippedFields.mockResolvedValue({ changed: 0, digestSubjects: [] })
  expect(await restoreStrippedMemories('holder', bundled)).toBe(0)
  expect(restoreStrippedFields).toHaveBeenCalledTimes(2)
  expect(invalidateFrozenArchive).not.toHaveBeenCalled()
  expect(publishRealtime).not.toHaveBeenCalled()
})
