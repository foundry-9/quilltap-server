/**
 * Two embedding re-apply passes never overlap, whichever bundle copy starts
 * them (docs/developer/features/complete/refactor-4-17-layering.md §5.4, §7).
 *
 * `reapply-profile.ts` can be evaluated once per bundle: before the 5.0 port
 * the host-RPC dispatcher lived in the instrumentation copy, and a route held
 * another. With the
 * queue in a module-level `let`, a pass started through a second copy did not
 * wait for one running through the first, and both rewrote the same tables.
 * These tests load the module twice, as two bundles would.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

/**
 * One main connection for both copies. The test holds its turn, so a pass waits
 * before its backup; the backup itself then fails, which ends the pass.
 */
const mockDb = {
  prepares: 0,
  prepare() {
    this.prepares++
    return { get: () => ({ maxDim: 8 }) }
  },
  exec() {
    throw new Error('backup refused by the test')
  },
}

jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: () => mockDb }))
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({ getRawMountIndexDatabase: () => null, isMountIndexDegraded: () => false }))
jest.mock('@/lib/database/backends/sqlite/introspection', () => ({
  tableExists: (_db: unknown, table: string) => table === 'memories',
}))
jest.mock('@/lib/paths', () => ({
  getSQLiteDatabasePath: () => '/nonexistent/qt-reapply-process-wide/quilltap.db',
  getMountIndexDatabasePath: () => '/nonexistent/qt-reapply-process-wide/mount-index.db',
}))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: () => ({}) }))
jest.mock('@/lib/embedding/default-profile', () => ({
  readDefaultEmbeddingProfile: async () => ({ id: 'profile-1', truncateToDimensions: 4, normalizeL2: true }),
}))
jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({ invalidateAll: jest.fn() }))
jest.mock('@/lib/memory/index-store', () => ({ memoryIndex: { reloadAll: jest.fn() } }))

import { withConnectionTurn } from '@/lib/database/connection-turn'

type ReapplyModule = typeof import('@/lib/embedding/reapply-profile')

/** A fresh copy of the module, as a second bundle would evaluate it. */
function freshCopy(): ReapplyModule {
  let loaded: ReapplyModule | undefined
  jest.isolateModules(() => {
    loaded = require('@/lib/embedding/reapply-profile') as ReapplyModule
  })
  return loaded as ReapplyModule
}

const profile = { id: 'profile-1', truncateToDimensions: 4, normalizeL2: true } as never

const turn = () => new Promise((resolve) => setImmediate(resolve))

describe('reapplyEmbeddingProfile across bundle copies', () => {
  it('starts a pass through one copy only after a pass through the other has finished', async () => {
    const dispatcherCopy = freshCopy()
    const routeCopy = freshCopy()

    let letGo: () => void = () => {}
    const held = withConnectionTurn('main', 'a job', () => new Promise<void>((resolve) => { letGo = resolve }))
    const first = dispatcherCopy.reapplyEmbeddingProfile(profile)
    const firstSettled = first.catch((error: Error) => error)
    await turn()
    // The first pass has read the corpus and is waiting for the connection.
    expect(mockDb.prepares).toBe(1)

    const order: string[] = []
    firstSettled.then(() => order.push('first'))
    const second = routeCopy.reapplyEmbeddingProfile(profile).catch((error: Error) => {
      order.push('second')
      return error
    })
    await turn()
    await turn()
    expect(mockDb.prepares).toBe(1)

    letGo()
    await held
    expect(await firstSettled).toEqual(new Error('backup refused by the test'))
    expect(await second).toEqual(new Error('backup refused by the test'))
    expect(mockDb.prepares).toBe(2)
    expect(order).toEqual(['first', 'second'])
  })
})
