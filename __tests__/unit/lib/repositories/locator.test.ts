/**
 * The repository locator and its composition root
 * (docs/developer/features/complete/refactor-4-17-layering.md §5.3, Phase 12).
 *
 * `lib/repositories/locator.ts` owns `getRepositories()` and
 * `getRepositoriesSafe()` but not the container's construction: the factory
 * registers a builder when it is evaluated. Before that, the server path
 * throws `RepositoriesNotComposedError`; the dry scope and the job child's
 * proxy behave as they did when the factory held them.
 *
 * The locator is imported by relative path: the Jest configs map
 * `@/lib/repositories/locator` to a shim over the factory. Each case loads a
 * fresh copy with `jest.isolateModules`, so a builder registered in one case
 * is not seen by the next.
 */

import type * as LocatorModule from '../../../../lib/repositories/locator'
import type * as FactoryModule from '@/lib/repositories/factory'
import type * as DryScopeModule from '../../../../lib/repositories/dry-scope'

jest.unmock('@/lib/repositories/factory')

jest.mock('@/lib/database/repositories', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    areMigrationsComplete: jest.fn(),
    getPhase: jest.fn(),
    waitForMigrations: jest.fn(),
  },
}))

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() },
}))

interface Loaded {
  locator: typeof LocatorModule
  factory?: typeof FactoryModule
  dryScope: typeof DryScopeModule
  buildDatabaseRepos: jest.Mock
  startupState: { areMigrationsComplete: jest.Mock; getPhase: jest.Mock; waitForMigrations: jest.Mock }
}

/** A fresh copy of the locator, with the factory loaded first when asked. */
function load(withFactory: boolean): Loaded {
  let loaded: Loaded | undefined
  jest.isolateModules(() => {
    const factory = withFactory ? (require('@/lib/repositories/factory') as typeof FactoryModule) : undefined
    loaded = {
      locator: require('../../../../lib/repositories/locator') as typeof LocatorModule,
      factory,
      dryScope: require('../../../../lib/repositories/dry-scope') as typeof DryScopeModule,
      buildDatabaseRepos: require('@/lib/database/repositories').getRepositories as jest.Mock,
      startupState: require('@/lib/startup/startup-state').startupState,
    }
  })
  return loaded as Loaded
}

/** What the job child's entry registers: the repositories proxy, here a stand-in. */
function childProxyMock(): jest.Mock {
  return jest.fn()
}

class FakeRepo {
  writes = 0
  async findById(id: string) {
    return { id }
  }
  async update(id: string) {
    this.writes++
    return { id }
  }
}

function fakeContainer() {
  return { chats: new FakeRepo() } as unknown as LocatorModule.RepositoryContainer & { chats: FakeRepo }
}

const savedChildFlag = process.env.QUILLTAP_JOB_CHILD

beforeEach(() => {
  delete process.env.QUILLTAP_JOB_CHILD
})

afterAll(() => {
  if (savedChildFlag === undefined) delete process.env.QUILLTAP_JOB_CHILD
  else process.env.QUILLTAP_JOB_CHILD = savedChildFlag
})

describe('before a builder is registered', () => {
  it('getRepositories throws RepositoriesNotComposedError naming the factory', () => {
    const { locator, buildDatabaseRepos } = load(false)
    expect(() => locator.getRepositories()).toThrow(locator.RepositoriesNotComposedError)
    expect(() => locator.getRepositories()).toThrow(/lib\/repositories\/factory\.ts/)
    expect(buildDatabaseRepos).not.toHaveBeenCalled()
  })

  it('getRepositoriesSafe rejects with the same error', async () => {
    const { locator, startupState } = load(false)
    startupState.areMigrationsComplete.mockReturnValue(true)
    await expect(locator.getRepositoriesSafe()).rejects.toBeInstanceOf(locator.RepositoriesNotComposedError)
  })
})

describe('the factory', () => {
  it('registers the builder when it is imported, and re-exports the locator', () => {
    const { locator, factory, buildDatabaseRepos } = load(true)
    const container = fakeContainer()
    buildDatabaseRepos.mockReturnValue(container)

    expect(factory?.getRepositories).toBe(locator.getRepositories)
    expect(factory?.getRepositoriesSafe).toBe(locator.getRepositoriesSafe)
    expect(locator.getRepositories()).toBe(container)
  })

  it('builds the container once and caches it', () => {
    const { locator, buildDatabaseRepos } = load(true)
    buildDatabaseRepos.mockReturnValue(fakeContainer())

    const first = locator.getRepositories()
    expect(locator.getRepositories()).toBe(first)
    expect(buildDatabaseRepos).toHaveBeenCalledTimes(1)
  })

  it('getRepositoriesSafe waits for migrations once, then returns the container', async () => {
    const { locator, buildDatabaseRepos, startupState } = load(true)
    const container = fakeContainer()
    buildDatabaseRepos.mockReturnValue(container)
    startupState.areMigrationsComplete.mockReturnValue(false)
    startupState.getPhase.mockReturnValue('migrations')
    startupState.waitForMigrations.mockResolvedValue(true)

    await expect(locator.getRepositoriesSafe()).resolves.toBe(container)
    await expect(locator.getRepositoriesSafe()).resolves.toBe(container)
    expect(startupState.waitForMigrations).toHaveBeenCalledTimes(1)
    expect(startupState.waitForMigrations).toHaveBeenCalledWith(30000)
  })
})

describe('the dry scope', () => {
  it('wraps the container inside runDry and discards its writes', async () => {
    const { locator, dryScope, buildDatabaseRepos } = load(true)
    const container = fakeContainer()
    buildDatabaseRepos.mockReturnValue(container)

    expect(locator.getRepositories()).toBe(container)
    await dryScope.runDry('locator-test', async () => {
      const dry = locator.getRepositories() as typeof container
      expect(dry).not.toBe(container)
      await expect(dry.chats.findById('a')).resolves.toEqual({ id: 'a' })
      await dry.chats.update('a')
    })
    expect(container.chats.writes).toBe(0)
  })
})

describe('in the job child', () => {
  it('hands back the registered repositories proxy, with no builder needed', () => {
    process.env.QUILLTAP_JOB_CHILD = '1'
    const { locator, buildDatabaseRepos } = load(false)
    const childProxy = childProxyMock()
    const proxy = fakeContainer()
    childProxy.mockReturnValue(proxy)
    locator.provideChildRepositories(childProxy)

    expect(locator.getRepositories()).toBe(proxy)
    expect(locator.getRepositories()).toBe(proxy)
    expect(childProxy).toHaveBeenCalledTimes(1)
    expect(buildDatabaseRepos).not.toHaveBeenCalled()
  })

  it('prefers the proxy over a registered builder', () => {
    process.env.QUILLTAP_JOB_CHILD = '1'
    const { locator, factory, buildDatabaseRepos } = load(true)
    const childProxy = childProxyMock()
    const proxy = fakeContainer()
    childProxy.mockReturnValue(proxy)
    // The child's entry registers it through the factory, which re-exports it.
    factory!.provideChildRepositories(childProxy)

    expect(locator.getRepositories()).toBe(proxy)
    expect(childProxy).toHaveBeenCalledTimes(1)
    expect(buildDatabaseRepos).not.toHaveBeenCalled()
  })

  it('throws when the child asks before its entry registered the proxy', () => {
    process.env.QUILLTAP_JOB_CHILD = '1'
    const { locator, buildDatabaseRepos } = load(true)

    expect(() => locator.getRepositories()).toThrow(locator.ChildRepositoriesNotProvidedError)
    expect(buildDatabaseRepos).not.toHaveBeenCalled()
  })
})

describe('the Jest mapping', () => {
  it('hands the store modules a mocked factory, through the alias and the rewritten import', async () => {
    const container = {
      docMountFolders: { findChildren: jest.fn().mockResolvedValue([{ id: 'child' }]) },
      docMountFileLinks: { findByMountPointId: jest.fn().mockResolvedValue([]) },
    }
    const mockedGetRepositories = jest.fn(() => container)
    let viaAlias: unknown
    let folderHasContents: ((mountPointId: string, folderId: string) => Promise<boolean>) | undefined
    jest.isolateModules(() => {
      jest.doMock('@/lib/repositories/factory', () => ({
        getRepositories: mockedGetRepositories,
        getRepositoriesSafe: jest.fn(),
      }))
      viaAlias = require('@/lib/repositories/locator').getRepositories
      // folder-paths imports '@/lib/repositories/locator'; next/jest's SWC
      // transform turns that into '../repositories/locator' before Jest sees it.
      folderHasContents = require('@/lib/mount-index/folder-paths').folderHasContents
    })

    expect(viaAlias).toBe(mockedGetRepositories)
    await expect(folderHasContents?.('mp-1', 'folder-1')).resolves.toBe(true)
    expect(mockedGetRepositories).toHaveBeenCalledTimes(1)
    expect(container.docMountFolders.findChildren).toHaveBeenCalledWith('mp-1', 'folder-1')
  })
})
