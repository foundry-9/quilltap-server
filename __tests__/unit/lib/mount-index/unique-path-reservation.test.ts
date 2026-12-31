/**
 * `reserveUniquePath`: a free path is claimed until it is released, for every
 * writer into the store. The path picker is the real one; the store itself
 * reports every path free, so only a claim can keep two writers apart.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))

import { getRepositories } from '@/lib/repositories/factory'
import { reserveUniquePath } from '@/lib/mount-index/unique-path-reservation'

beforeEach(() => {
  jest.mocked(getRepositories).mockReturnValue({
    docMountPoints: { findById: async () => ({ id: 'store', mountType: 'database' }) },
    docMountFolders: { findByMountPointAndPath: async () => null },
    docMountFileLinks: { findByMountPointAndPath: async () => null },
  } as never)
})

it('gives two simultaneous callers different paths, and the path back once released', async () => {
  const [a, b] = await Promise.all([
    reserveUniquePath('store', 'photos/cover.webp'),
    reserveUniquePath('store', 'photos/cover.webp'),
  ])
  expect([a.relativePath, b.relativePath].sort()).toEqual(['photos/cover (2).webp', 'photos/cover.webp'])

  a.release()
  b.release()
  const again = await reserveUniquePath('store', 'photos/cover.webp')
  expect(again.relativePath).toBe('photos/cover.webp')
  again.release()
})

it('claims a path whatever its ASCII casing, as the store compares paths', async () => {
  const a = await reserveUniquePath('store', 'photos/Cover.webp')
  const b = await reserveUniquePath('store', 'photos/cover.webp')
  expect(b.relativePath).toBe('photos/cover (2).webp')
  a.release()
  b.release()
})

it('claims a path in one store only', async () => {
  const a = await reserveUniquePath('store', 'photos/cover.webp')
  const b = await reserveUniquePath('other', 'photos/cover.webp')
  expect(b.relativePath).toBe('photos/cover.webp')
  a.release()
  b.release()
})
