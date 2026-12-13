/**
 * @jest-environment node
 *
 * The browser's pre-upload content check (#659): hash the file, ask the
 * server where those bytes are stored; never block an upload on a failure.
 */
import { createHash } from 'crypto'

const mockApiFetch = jest.fn()
jest.mock('@/lib/query/fetcher', () => ({ apiFetch: (...args: unknown[]) => mockApiFetch(...args) }))

import { findStoredCopies, sha256OfBlob } from '@/lib/library/stored-copies'

const BYTES = Buffer.from('a ledger of tides')
const SHA = createHash('sha256').update(BYTES).digest('hex')

beforeEach(() => mockApiFetch.mockReset())

it('hashes a file as lowercase hex SHA-256', async () => {
  expect(await sha256OfBlob(new Blob([BYTES]))).toBe(SHA)
})

it('asks the content lookup with the file\'s hash', async () => {
  mockApiFetch.mockResolvedValue({ sha256: SHA, matches: [{ linkId: 'link-1', mountPointId: 'mp-1' }] })
  const copies = await findStoredCopies(new Blob([BYTES]))
  expect(mockApiFetch).toHaveBeenCalledWith(`/api/v1/files?action=find-by-sha256&sha256=${SHA}`)
  expect(copies).toEqual([{ linkId: 'link-1', mountPointId: 'mp-1' }])
})

it('answers no copies when the lookup fails', async () => {
  mockApiFetch.mockRejectedValue(new Error('offline'))
  expect(await findStoredCopies(new Blob([BYTES]))).toEqual([])
})
