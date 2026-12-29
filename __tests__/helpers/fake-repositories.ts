/**
 * The one stand-in for the repository container.
 *
 *     const repos = useFakeRepositories({ chats: { findById: async () => chat } })
 *     repos.mocks.chats.update.mockResolvedValue(chat)
 *     repos.failReads('characters', 'findById')
 *
 * - **Typed.** A stub of a method the repository does not have does not compile.
 * - **Loud.** A method with no stub throws {@link NotStubbedError}. It never
 *   answers empty: "nothing there" is an answer a test has to give.
 * - **A failed read fails as the real one does.** `failReads` runs the real
 *   method over a connection on which every statement fails, so whatever the
 *   real code makes of that (a throw, or today's fallback) is what the subject
 *   sees. Never make a read reject by hand.
 *
 * Make a new one in `beforeEach`. `jest.resetAllMocks()` strips every mock,
 * these too: a stripped method answers `undefined` and is no longer loud.
 *
 * Which code is tested with this and which on a real database is in
 * docs/developer/TESTING_GUIDE.md.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { ChildWritePayload } from '@/lib/background-jobs/ipc-types'
import type { DatabaseBackend } from '@/lib/database/interfaces'
import { classifyRepositoryMethod } from '@/lib/repositories/method-classification'
import { sqliteError, type SqliteErrorCode } from './sqlite-fault'

type PublicMethods<R> = { [K in keyof R as R[K] extends (...args: never[]) => unknown ? K : never]: R[K] }

export type Stubs = { [K in keyof RepositoryContainer]?: Partial<PublicMethods<RepositoryContainer[K]>> }

export interface FakeRepositories {
  /** What `getRepositories()` answers. Typed as the real container. */
  readonly container: RepositoryContainer
  /** The mocks, typed: `repos.mocks.chats.findById.mockResolvedValue(chat)`. */
  readonly mocks: { readonly [K in keyof RepositoryContainer]: jest.MockedObject<PublicMethods<RepositoryContainer[K]>> }
  /** Make reads fail as the real ones do when the database fails. No method: every read of that repository. */
  failReads<K extends keyof RepositoryContainer>(key: K, ...methods: (keyof PublicMethods<RepositoryContainer[K]>)[]): void
  /** Make one write fail with the driver's error (a disk I/O error unless `code` says another). */
  failWrite<K extends keyof RepositoryContainer>(key: K, method: keyof PublicMethods<RepositoryContainer[K]>, code?: SqliteErrorCode): void
  /**
   * Run `work` with this container behind the real job-child proxy. Answers the buffered
   * writes, and in `atOnce` those the child sends outside the batch (`travelsAtOnce`).
   * It is the proxy only: `isJobChild()` still answers for the test's process,
   * so a suite whose subject asks it sets `QUILLTAP_JOB_CHILD` itself.
   */
  inJobChild<T>(work: () => Promise<T>): Promise<{ result: T; writes: ChildWritePayload[]; atOnce: ChildWritePayload[] }>
}

/** A method was called that the test gave no stub. */
export class NotStubbedError extends Error {
  constructor(readonly method: string) {
    super(`${method} was called and has no stub. Give it one in fakeRepositories({ … }) or through repos.mocks.${method}.`)
    this.name = 'NotStubbedError'
  }
}

// ---------------------------------------------------------------------------
// The live container
// ---------------------------------------------------------------------------

type Fn = (...args: unknown[]) => unknown
type Repo = Record<string, unknown>

/** The real repositories, even in a suite that mocks the module that holds them. */
function createRealRepositories(): RepositoryContainer {
  return jest
    .requireActual<typeof import('@/lib/database/repositories')>('@/lib/database/repositories')
    .createRepositories()
}

/** Each repository's method names, its bases' included, and its database; read once from the live container. */
let shapes: Map<string, { methods: string[]; dbTarget: string }> | undefined

function liveShapes() {
  if (!shapes) {
    shapes = new Map()
    for (const [repoKey, repo] of Object.entries(createRealRepositories())) {
      const names = new Set<string>()
      for (let proto = Object.getPrototypeOf(repo); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
        for (const name of Object.getOwnPropertyNames(proto)) {
          if (name !== 'constructor' && typeof Object.getOwnPropertyDescriptor(proto, name)?.value === 'function') names.add(name)
        }
      }
      shapes.set(repoKey, { methods: [...names], dbTarget: repo.dbTarget })
    }
  }
  return shapes
}

function shapeOf(key: string) {
  const shape = liveShapes().get(key)
  if (!shape) throw new Error(`fakeRepositories: the repository container has no "${key}"`)
  return shape
}

// ---------------------------------------------------------------------------
// The failing connection
// ---------------------------------------------------------------------------

/**
 * A better-sqlite3 handle on a disk that stopped answering: open, with every
 * statement failing. It says it is read-only so that a repository's first
 * access skips its DDL, as it would have been run long before the failure, and
 * the statement that fails is the read's own.
 */
function failingConnection() {
  const fail = (): never => {
    throw sqliteError('SQLITE_IOERR')
  }
  return {
    open: true,
    readonly: true,
    inTransaction: false,
    memory: false,
    name: 'failing-connection',
    prepare: fail,
    exec: fail,
    pragma: fail,
    transaction: () => Object.assign(() => fail(), { deferred: fail, immediate: fail, exclusive: fail }),
    function() { return this },
    close() { return this },
  }
}

/** One `fakeRepositories()`'s real repositories and the connection they fail over. */
interface FailingDatabase {
  repositories: RepositoryContainer
  connection: ReturnType<typeof failingConnection>
  backend: DatabaseBackend
}

function createFailingDatabase(): FailingDatabase {
  const connection = failingConnection()
  const { SQLiteBackend } = jest.requireActual<typeof import('@/lib/database/backends/sqlite/backend')>(
    '@/lib/database/backends/sqlite/backend',
  )
  // Connected already, to this connection: `connect()` would open files.
  const backend = Object.assign(
    new SQLiteBackend({ path: connection.name } as ConstructorParameters<typeof SQLiteBackend>[0]) as DatabaseBackend,
    { db: connection, _state: 'connected' },
  )
  return { repositories: createRealRepositories(), connection, backend }
}

/** Set while the real code of a failed read runs, and in nothing else that runs meanwhile. */
const failing = new AsyncLocalStorage<FailingDatabase>()
let openings = 0
let close: (() => void) | undefined

/**
 * Where a repository gets its connection: **the one function to change when
 * that changes.** `fake-repositories.test.ts` walks every read and says
 * whether the failure still reaches it.
 *
 * The database manager and the three clients keep their handles on
 * `globalThis`, so those slots answer the failing connection to code inside
 * {@link failing} and what they held to all other code. A suite that mocks a
 * module between the repositories and those slots (`jest.setup.ts` mocks the
 * manager and the factory for every suite) would cut the real code off from
 * them, so inside `failing` such a mock hands over to the real module.
 *
 * @returns puts everything back
 */
function handOverConnection(): () => void {
  const undo: Array<() => void> = []

  const slots: Record<string, (db: FailingDatabase) => unknown> = {
    __quilltapDatabaseBackend: (db) => db.backend,
    __quilltapDatabaseInitialized: () => true,
    __quilltapMainDatabase: (db) => db.connection,
    __quilltapMainDatabaseInitialized: () => true,
    __quilltapMountIndexDatabase: (db) => db.connection,
    __quilltapMountIndexDegraded: () => false,
    __quilltapLLMLogsDatabase: (db) => db.connection,
    __quilltapLLMLogsDegraded: () => false,
  }
  const globals = globalThis as unknown as Record<string, unknown>
  for (const [slot, answer] of Object.entries(slots)) {
    let held = globals[slot]
    Object.defineProperty(globalThis, slot, {
      configurable: true,
      enumerable: true,
      get: () => {
        const db = failing.getStore()
        return db ? answer(db) : held
      },
      set: (value) => { held = value },
    })
    undo.push(() => {
      delete globals[slot]
      if (held !== undefined) globals[slot] = held
    })
  }

  const handOver = (seen: Record<string, unknown>, real: Record<string, unknown>) => {
    if (seen === real) return
    for (const [name, answer] of Object.entries(real)) {
      if (typeof answer !== 'function') continue
      const before = Object.getOwnPropertyDescriptor(seen, name)
      Object.defineProperty(seen, name, {
        configurable: true,
        enumerable: true,
        writable: true,
        value(this: unknown, ...args: unknown[]) {
          const mocked = before?.get ? before.get.call(seen) : before?.value
          return (failing.getStore() ? answer as Fn : mocked as Fn).apply(this, args)
        },
      })
      undo.push(() => {
        if (before) Object.defineProperty(seen, name, before)
        else delete seen[name]
      })
    }
  }
  handOver(require('@/lib/database/manager'), jest.requireActual('@/lib/database/manager'))
  handOver(require('@/lib/database/backends/sqlite/client'), jest.requireActual('@/lib/database/backends/sqlite/client'))
  handOver(require('@/lib/database/backends/sqlite/mount-index-client'), jest.requireActual('@/lib/database/backends/sqlite/mount-index-client'))
  handOver(require('@/lib/database/backends/sqlite/mount-index-guard'), jest.requireActual('@/lib/database/backends/sqlite/mount-index-guard'))
  handOver(require('@/lib/database/backends/sqlite/llm-logs-client'), jest.requireActual('@/lib/database/backends/sqlite/llm-logs-client'))
  handOver(require('@/lib/database/backends/sqlite/llm-logs-guard'), jest.requireActual('@/lib/database/backends/sqlite/llm-logs-guard'))
  // A read that goes on to another repository finds the same failed database.
  const real = () => failing.getStore()!.repositories
  handOver(require('@/lib/repositories/factory'), { getRepositories: real, getRepositoriesSafe: async () => real() })

  return () => { for (const step of undo.reverse()) step() }
}

function openFailing(): () => void {
  if (openings++ === 0) close = handOverConnection()
  let open = true
  return () => {
    if (!open) return
    open = false
    if (--openings === 0) close?.()
  }
}

/** Run a real repository method with the failing connection under it. */
function overFailingConnection(db: FailingDatabase, run: () => unknown): unknown {
  const release = openFailing()
  let answer: unknown
  try {
    answer = failing.run(db, run)
  } catch (error) {
    release()
    throw error
  }
  if (answer && typeof (answer as PromiseLike<unknown>).then === 'function') {
    return Promise.resolve(answer as PromiseLike<unknown>).finally(release)
  }
  release()
  // A read in batches is an async generator: its code runs at each step.
  if (answer && typeof (answer as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
    return stepsOverFailingConnection(db, answer as AsyncIterable<unknown>)
  }
  return answer
}

async function* stepsOverFailingConnection(db: FailingDatabase, batches: AsyncIterable<unknown>): AsyncGenerator<unknown> {
  const steps = batches[Symbol.asyncIterator]()
  for (;;) {
    const step = await (overFailingConnection(db, () => steps.next()) as Promise<IteratorResult<unknown>>)
    if (step.done) return
    yield step.value
  }
}

// ---------------------------------------------------------------------------
// The fake
// ---------------------------------------------------------------------------

export function fakeRepositories(stubs: Stubs = {}): FakeRepositories {
  const repositories = new Map<string, Repo>()
  let failingDatabase: FailingDatabase | undefined

  /** The mocks of one repository, made when it is first asked for. */
  const repository = (key: string): Repo => {
    let repo = repositories.get(key)
    if (!repo) {
      const { methods, dbTarget } = shapeOf(key)
      repo = { dbTarget }
      const given = (stubs[key as keyof RepositoryContainer] ?? {}) as Repo
      for (const name of methods) {
        const stub = given[name] as Fn | undefined
        repo[name] = stub && jest.isMockFunction(stub)
          ? stub
          : jest.fn(stub ?? (() => { throw new NotStubbedError(`${key}.${name}`) }))
      }
      repositories.set(key, repo)
    }
    return repo
  }

  const mockOf = (key: string, method: string): jest.Mock => {
    if (!shapeOf(key).methods.includes(method)) throw new Error(`fakeRepositories: ${key} has no method "${method}"`)
    return repository(key)[method] as jest.Mock
  }

  // Past the types (a cast, a JavaScript suite), a stub nobody could call is still refused.
  for (const [key, given] of Object.entries(stubs)) {
    for (const name of Object.keys(given ?? {})) mockOf(key, name)
  }

  // Inside `inJobChild` the container is the proxied one, whichever way the
  // subject came by it: `getRepositories()` or an argument.
  const jobChild = new AsyncLocalStorage<RepositoryContainer>()
  const mocks: Repo = {}
  const container: Repo = {}
  for (const key of liveShapes().keys()) {
    Object.defineProperty(mocks, key, { enumerable: true, get: () => repository(key) })
    Object.defineProperty(container, key, {
      enumerable: true,
      get: () => jobChild.getStore()?.[key as keyof RepositoryContainer] ?? repository(key),
    })
  }

  const fake = {
    container,
    mocks,

    failReads(key: string, ...methods: string[]) {
      const chosen = methods.length > 0 ? methods : shapeOf(key).methods.filter((name) => classifyRepositoryMethod(key, name) === 'read')
      for (const method of chosen) {
        const mock = mockOf(key, method)
        if (classifyRepositoryMethod(key, method) !== 'read') {
          throw new Error(`failReads: ${key}.${method} is not a read. Use failWrite.`)
        }
        failingDatabase ??= createFailingDatabase()
        const db = failingDatabase
        const real = db.repositories[key as keyof RepositoryContainer] as unknown as Record<string, Fn>
        mock.mockImplementation((...args: unknown[]) => overFailingConnection(db, () => real[method](...args)))
      }
    },

    failWrite(key: string, method: string, code: SqliteErrorCode = 'SQLITE_IOERR') {
      const mock = mockOf(key, method)
      if (classifyRepositoryMethod(key, method) === 'read') {
        throw new Error(`failWrite: ${key}.${method} is a read. Use failReads.`)
      }
      mock.mockImplementation(async () => { throw sqliteError(code) })
    },

    async inJobChild<T>(work: () => Promise<T>) {
      const { wrapForJobChild, runWithJobScope, flushPendingWrites } = jest.requireActual<
        typeof import('@/lib/background-jobs/child/child-repositories-proxy')
      >('@/lib/background-jobs/child/child-repositories-proxy')
      const proxied = wrapForJobChild(mocks as unknown as RepositoryContainer)
      const atOnce: ChildWritePayload[] = []
      return runWithJobScope('fake-job', async () => {
        const result = await jobChild.run(proxied, work)
        return { result, writes: flushPendingWrites(), atOnce }
      }, undefined, (write) => { atOnce.push(write) })
    },
  }
  // The one cast: everything above goes by names read from the live container.
  return fake as unknown as FakeRepositories
}

/** Also makes the mocked factory answer it, for `getRepositories` and `getRepositoriesSafe`. */
export function useFakeRepositories(stubs?: Stubs): FakeRepositories {
  const factory = require('@/lib/repositories/factory') as typeof import('@/lib/repositories/factory')
  if (!jest.isMockFunction(factory.getRepositories)) {
    throw new Error('useFakeRepositories: @/lib/repositories/factory is not mocked in this suite (jest.setup.ts mocks it; the suite must not unmock it)')
  }
  const fake = fakeRepositories(stubs)
  jest.mocked(factory.getRepositories).mockImplementation(() => fake.container)
  if (jest.isMockFunction(factory.getRepositoriesSafe)) {
    jest.mocked(factory.getRepositoriesSafe).mockImplementation(async () => fake.container)
  }
  return fake
}
