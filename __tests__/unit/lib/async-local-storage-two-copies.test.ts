/**
 * @jest-environment node
 *
 * An AsyncLocalStorage scope is process-wide (#643).
 *
 * Next may evaluate one module once per bundle. With a bare module-level
 * `new AsyncLocalStorage()`, a scope entered through one copy (`run()`) was
 * invisible to a reader in another copy (`getStore()`): no dry-run scope, no
 * round, no autonomous run. Each module here is loaded twice with
 * `jest.isolateModules`, as two bundles would load it; the scope entered in
 * the first copy must be seen by the second.
 */

jest.mock('@/lib/logger', () => {
  const quiet = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { logger: { ...quiet, child: jest.fn(() => quiet) } }
})

/** A fresh copy of a module, as a second bundle would evaluate it. */
function freshCopy<T>(modulePath: string): T {
  let loaded: T | undefined
  jest.isolateModules(() => {
    loaded = require(modulePath) as T
  })
  return loaded as T
}

type DryScopeModule = typeof import('@/lib/repositories/dry-scope')
type RoundModule = typeof import('@/lib/storyteller/round-context')
type AutonomousModule = typeof import('@/lib/background-jobs/autonomous-run-context')
type StrictModule = typeof import('@/lib/database/repositories/strict-failures')
type FolderCacheModule = typeof import('@/lib/background-jobs/child/job-folder-cache')

describe('AsyncLocalStorage scopes across bundle copies', () => {
  it('a dry scope entered in one copy is seen by the other', async () => {
    const a = freshCopy<DryScopeModule>('@/lib/repositories/dry-scope')
    const b = freshCopy<DryScopeModule>('@/lib/repositories/dry-scope')
    expect(a).not.toBe(b)

    expect(b.isInDryScope()).toBe(false)
    const seen = await a.runDry('two-copy test', async () => b.isInDryScope())
    expect(seen).toBe(true)
  })

  it('a storyteller round entered in one copy is seen by the other', async () => {
    const a = freshCopy<RoundModule>('@/lib/storyteller/round-context')
    const b = freshCopy<RoundModule>('@/lib/storyteller/round-context')

    const seen = await a.runWithStorytellerRoundId('round-1', async () => b.getStorytellerRoundId())
    expect(seen).toBe('round-1')
    expect(b.getStorytellerRoundId()).toBeNull()
  })

  it('an autonomous run entered in one copy is seen by the other', async () => {
    const a = freshCopy<AutonomousModule>('@/lib/background-jobs/autonomous-run-context')
    const b = freshCopy<AutonomousModule>('@/lib/background-jobs/autonomous-run-context')

    const seen = await a.runWithAutonomousRunId('run-1', async () => b.getAutonomousRunId())
    expect(seen).toBe('run-1')
  })

  it('strict repository failures entered in one copy are seen by the other', async () => {
    const a = freshCopy<StrictModule>('@/lib/database/repositories/strict-failures')
    const b = freshCopy<StrictModule>('@/lib/database/repositories/strict-failures')

    const seen = await a.withStrictRepositoryFailures(async () => b.strictRepositoryFailuresActive())
    expect(seen).toBe(true)
  })

  it('a job folder cache entered in one copy is seen by the other', async () => {
    const a = freshCopy<FolderCacheModule>('@/lib/background-jobs/child/job-folder-cache')
    const b = freshCopy<FolderCacheModule>('@/lib/background-jobs/child/job-folder-cache')

    const seen = await a.runWithJobFolderCache(async () => b.getJobFolderEnsureCache())
    expect(seen).toBeInstanceOf(Map)
  })
})
