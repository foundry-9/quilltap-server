/**
 * The stand-in for the repositories tells the truth about the real ones
 * (`__tests__/helpers/fake-repositories.ts`).
 *
 * The first half builds a real instance, breaks one repository's tables at a
 * time and calls every read of it, then makes the same call through
 * `failReads`. The two have to agree: a value for a value, the same error for
 * an error. When a repository starts to throw where it used to fall back, both
 * sides change together and nothing here is edited. When a repository starts
 * to get its connection somewhere else, the failure no longer reaches it, and
 * this suite names the reads: change `handOverConnection` in the helper.
 */

// The manager and the factory start as `jest.setup.ts` has them, standing in
// front of the real ones and knowing nothing, and answer as the real ones only
// while the real instance is up.
let mockRealIsUp = false
jest.mock('@/lib/database/manager', () => {
  const actual = jest.requireActual<Record<string, unknown>>('@/lib/database/manager')
  return Object.fromEntries(Object.entries(actual).map(([name, real]) => [
    name,
    jest.fn((...args: unknown[]) => (mockRealIsUp ? (real as (...a: unknown[]) => unknown)(...args) : undefined)),
  ]))
})
jest.mock('@/lib/repositories/factory', () => {
  const actual = jest.requireActual<Record<string, unknown>>('@/lib/repositories/factory')
  return Object.fromEntries(Object.entries(actual).map(([name, real]) => [name, jest.fn(real as () => unknown)]))
})
jest.unmock('@/lib/plugins/provider-validation')
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}))
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}))
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}))
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}))
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}))
// Counts the statements the failing connection refused.
jest.mock('../../helpers/sqlite-fault', () => {
  const actual = jest.requireActual<typeof import('../../helpers/sqlite-fault')>('../../helpers/sqlite-fault')
  return { sqliteError: jest.fn(actual.sqliteError) }
})

import { isDeepStrictEqual } from 'node:util'
import type { Database } from 'better-sqlite3'
import ts from 'typescript'
import { rawQuery } from '@/lib/database/manager'
import { createRepositories } from '@/lib/database/repositories'
import { getRawDatabase } from '@/lib/database/backends/sqlite/client'
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client'
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client'
import { getRepositories, getRepositoriesSafe, type RepositoryContainer } from '@/lib/repositories/factory'
import { classifyRepositoryMethod } from '@/lib/repositories/method-classification'
import { fakeRepositories, NotStubbedError, useFakeRepositories } from '../../helpers/fake-repositories'
import { startRealInstance } from '../../helpers/real-instance'
import { readSourceFiles } from '../../helpers/source-tree'
import { sqliteError } from '../../helpers/sqlite-fault'

const ID = '00000000-0000-4000-8000-000000000001'

// ---------------------------------------------------------------------------
// Every public read, and something to call it with
// ---------------------------------------------------------------------------

/** Arguments for the parameter types {@link argumentFor} cannot make up. */
const ARGUMENTS: Record<string, unknown[]> = {
  'characters.assertCreatable': [{ name: 'Ada' }],
  'projects.assertCreatable': [{ name: 'Lighthouse' }],
  'groups.assertCreatable': [{ name: 'Keepers' }],
  'chats.assertCreatable': [{ title: 'Low tide', participants: [] }],
  'backgroundJobs.countByTypes': [['MEMORY_EXTRACTION'], ['PENDING']],
  'backgroundJobs.findAbsorbers': ['MEMORY_EXTRACTION', ['PENDING']],
  'backgroundJobs.findQueuedOffLane': [[1]],
  'chats.findByTypes': [['help']],
  'chats.findRecentSummarizedByCharacter': [ID, { limit: 5 }],
  'llmLogs.findPage': [{ kind: 'recent' }, 5],
  'llmLogs.countByScope': [{ kind: 'recent' }],
  'llmLogs.getStatsByProfile': ['provider'],
  'llmLogs.getMedianDurationByProfile': ['provider'],
  'llmLogs.getCacheStats': ['provider'],
  'logEntries.findEntries': [{}],
  'memories.findByCharacterIdPaginated': [ID, { offset: 0 }],
  'memories.findIdsInEventWindow': [ID, { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' }, { hotOnly: false }],
  'memories.countByContent': [ID, 'tide', { hotOnly: false }],
  'memories.findByContent': [ID, 'tide', { hotOnly: false, limit: 5 }],
  'memories.findIdsByContent': [ID, 'tide', { hotOnly: false }],
  'memories.findKeystones': [ID, 'self'],
  'memories.searchSummaries': [{ query: 'tide', limit: 5 }],
  'wardrobe.readSharedTiers': [[ID], false, () => 'project'],
  'docMountFileLinks.scanForResearch': [[ID], { withText: false }],
}

/** Reads that ask the database nothing, and why. */
const ASKS_NOTHING: Record<string, string> = {
  'characters.assertCreatable': 'checks the payload in memory',
  'projects.assertCreatable': 'checks the payload in memory',
  'groups.assertCreatable': 'checks the payload in memory',
  'chats.assertCreatable': 'checks the payload in memory',
  'characters.assertUpdatable': 'a patch of row fields alone names no store',
  'projects.assertUpdatable': 'a patch of row fields alone names no store',
  'groups.assertUpdatable': 'a patch of row fields alone names no store',
}

function argumentFor(type: string): unknown {
  if (/^(readonly )?string\[\]$/.test(type)) return [ID]
  if (type === 'number') return 1
  if (type === 'boolean') return false
  return ID
}

interface Read { key: keyof RepositoryContainer; name: string; fqn: string; args: unknown[] }

/** The methods of each class in the source, by the class's name. */
type ParsedClasses = Map<string, Map<string, { isPublic: boolean; args: unknown[] }>>

function parsedClasses(): ParsedClasses {
  const classes: ParsedClasses = new Map()
  for (const { abs, text } of readSourceFiles({ roots: ['lib/database/repositories'], extensions: ['.ts'] })) {
    const source = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node): void => {
      if (ts.isClassDeclaration(node) && node.name) {
        const methods = new Map<string, { isPublic: boolean; args: unknown[] }>()
        for (const member of node.members) {
          if (!ts.isMethodDeclaration(member) || !member.body) continue
          methods.set(member.name.getText(source), {
            isPublic: !(ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)),
            args: member.parameters
              .filter((p) => !p.questionToken && !p.initializer)
              .map((p) => argumentFor(p.type?.getText(source) ?? '')),
          })
        }
        classes.set(node.name.text, methods)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return classes
}

/**
 * Every public read of the repositories, and the reads this walk cannot call
 * because the source gives no declaration for them: a method of a class that
 * was not parsed, and a function held in a property of the object.
 */
function readsOf(classes: ParsedClasses, repositories: Record<string, object>): { reads: Read[]; unseen: string[] } {
  const reads: Read[] = []
  const unseen: string[] = []
  for (const [key, repo] of Object.entries(repositories)) {
    for (const [name, value] of Object.entries(repo)) {
      if (typeof value === 'function' && classifyRepositoryMethod(key, name) === 'read') {
        unseen.push(`${key}: ${repo.constructor.name}.${name} (a property)`)
      }
    }
    const seen = new Set<string>()
    for (let proto = Object.getPrototypeOf(repo); proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === 'constructor' || seen.has(name)) continue
        seen.add(name)
        if (classifyRepositoryMethod(key, name) !== 'read') continue
        const method = classes.get(proto.constructor.name)?.get(name)
        if (!method) unseen.push(`${key}: ${proto.constructor.name}.${name}`)
        if (!method?.isPublic) continue
        const fqn = `${key}.${name}`
        reads.push({ key: key as keyof RepositoryContainer, name, fqn, args: ARGUMENTS[fqn] ?? method.args })
      }
    }
  }
  return { reads, unseen }
}

/** What a call gave: its value, all its batches, or which error. */
async function outcomeOf(call: () => unknown): Promise<unknown> {
  try {
    const answer = call()
    if (answer && typeof (answer as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
      const batches: unknown[] = []
      for await (const batch of answer as AsyncIterable<unknown>) batches.push(batch)
      return { batches }
    }
    return { value: await answer }
  } catch (error) {
    const names: string[] = []
    for (let e = error; e instanceof Error || (e as Error)?.name; e = (e as Error).cause) names.push((e as Error).name)
    return { threw: names }
  }
}

/** The arguments, so that a method that changes one does not change the next call's. */
const freshCopy = (args: unknown[]) => args.map((a) => (typeof a === 'function' ? a : structuredClone(a)))

type Callable = Record<string, Record<string, (...args: unknown[]) => unknown>>
const call = (repos: RepositoryContainer, read: Read) =>
  outcomeOf(() => (repos as unknown as Callable)[read.key][read.name](...freshCopy(read.args)))

/**
 * Every table of the database damaged on disk, until the returned function
 * mends it: a table's root page is taken for an index's and the other way
 * round, so any read of either is a real `SQLITE_CORRUPT`. The schema stays
 * whole, which a dropped table would not leave it: a repository that ensures
 * a table when it reads it would make a dropped one again and find it empty.
 */
function damageTables(db: Database): () => void {
  const reread = () => { db.pragma('writable_schema = RESET') }
  db.unsafeMode(true)
  db.pragma('writable_schema = ON')
  db.exec('BEGIN')
  const { tablePage, indexPage } = db.prepare(`
    SELECT max(CASE WHEN type = 'table' THEN rootpage END) AS tablePage,
           max(CASE WHEN type = 'index' THEN rootpage END) AS indexPage
      FROM sqlite_master`).get() as { tablePage: number; indexPage: number }
  db.prepare("UPDATE sqlite_master SET rootpage = CASE type WHEN 'table' THEN ? ELSE ? END WHERE rootpage > 0").run(indexPage, tablePage)
  reread()
  return () => {
    db.exec('ROLLBACK')
    reread()
    db.unsafeMode(false)
  }
}

describe('failReads', () => {
  const { reads, unseen } = readsOf(parsedClasses(), createRepositories() as unknown as Record<string, object>)
  const onRealInstance = new Map<string, unknown>()

  beforeAll(async () => {
    mockRealIsUp = true
    const instance = await startRealInstance('qt-fake-repositories')
    try {
      const repos = getRepositories()
      for (const key of Object.keys(repos) as Array<keyof RepositoryContainer>) {
        const db = {
          main: getRawDatabase, mountIndex: getRawMountIndexDatabase, llmLogs: getRawLLMLogsDatabase,
        }[repos[key].dbTarget]()
        const mend = damageTables(db!)
        try {
          for (const read of reads.filter((r) => r.key === key)) onRealInstance.set(read.fqn, await call(repos, read))
        } finally {
          mend()
        }
      }
    } finally {
      await instance.stop()
      mockRealIsUp = false
    }
  }, 120_000)

  it('sees every read of every repository', () => {
    expect(unseen).toEqual([])
  })

  it('names a read that the source has no declaration for', () => {
    class Lamps {
      findLit() { return [] }
      findOne() { return null }
      update() { return null }
    }
    class Buoys {
      findAdrift = async () => []
      findLimit = 5
      update = async () => null
    }
    const parsed: ParsedClasses = new Map([
      ['Lamps', new Map([['findOne', { isPublic: false, args: [] }]])],
      ['Buoys', new Map()],
    ])
    expect(readsOf(parsed, { lamps: new Lamps(), buoys: new Buoys() })).toEqual({
      reads: [],
      unseen: ['lamps: Lamps.findLit', 'buoys: Buoys.findAdrift (a property)'],
    })
  })

  it('gives, for every read of every repository, what the real one gives with its tables damaged', async () => {
    expect(reads.length).toBeGreaterThan(400)
    const differs: Record<string, unknown> = {}
    const neverAsked: string[] = []
    const fake = fakeRepositories()
    for (const key of new Set(reads.map((r) => r.key))) fake.failReads(key)
    for (const read of reads) {
      jest.mocked(sqliteError).mockClear()
      const outcome = await call(fake.container, read)
      const real = onRealInstance.get(read.fqn)
      if (!isDeepStrictEqual(outcome, real)) differs[read.fqn] = { fake: outcome, real }
      if (jest.mocked(sqliteError).mock.calls.length === 0) neverAsked.push(read.fqn)
    }
    expect(differs).toEqual({})
    // The damage was real: an undamaged, empty instance throws nothing.
    expect([...onRealInstance.values()].filter((outcome) => 'threw' in (outcome as object)).length).toBeGreaterThan(50)
    // A read here got past the failing connection: `handOverConnection` in the
    // helper no longer reaches it, or it needs an argument in ARGUMENTS.
    expect(neverAsked.sort()).toEqual(Object.keys(ASKS_NOTHING).sort())
  })

  it('fails the reads it names and no others', async () => {
    const repos = fakeRepositories({ chats: { findAll: async () => [] } })
    repos.failReads('chats', 'findAllOrThrow')
    await expect(repos.container.chats.findAllOrThrow()).rejects.toThrow()
    await expect(repos.container.chats.findAll()).resolves.toEqual([])
    expect(() => repos.container.chats.findById(ID)).toThrow(NotStubbedError)
    expect(repos.mocks.chats.findAllOrThrow).toHaveBeenCalledTimes(1)
  })

  it('refuses a method that is not a read, and one that is not there', () => {
    const repos = fakeRepositories()
    expect(() => repos.failReads('chats', 'update')).toThrow('chats.update is not a read')
    expect(() => repos.failReads('chats', 'openTheDoor' as 'findById')).toThrow('chats has no method "openTheDoor"')
  })

  it('fails a read in batches at the step that reads', async () => {
    const repos = fakeRepositories()
    repos.failReads('memories', 'findByCharacterIdInBatches')
    const batches = repos.container.memories.findByCharacterIdInBatches(ID, 10)
    await expect((async () => { for await (const batch of batches) void batch })()).rejects.toThrow()
  })

  it("leaves everything else its own database while a read fails, and gives the suite's mocks back", async () => {
    const repos = useFakeRepositories()
    repos.failReads('chats', 'findAllOrThrow')
    repos.failReads('docMountPoints', 'findById')
    jest.mocked(rawQuery).mockResolvedValue([{ mine: true }])
    const mocked = rawQuery
    // Descriptors, so that a getter left behind shows; a slot holding nothing is as good as none.
    const databaseSlots = () => Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(globalThis))
      .filter(([name, slot]) => name.startsWith('__quilltap') && (slot.get !== undefined || slot.value !== undefined)))
    const slotsBefore = databaseSlots()

    const reads = [repos.container.chats.findAllOrThrow(), repos.container.docMountPoints.findById(ID)]
    // Both reads are under way, and this code is not one of them.
    await expect(rawQuery('SELECT 1')).resolves.toEqual([{ mine: true }])
    expect(getRawDatabase()).toBeNull()
    expect(getRepositories()).toBe(repos.container)

    await Promise.allSettled(reads)
    expect(rawQuery).toBe(mocked)
    expect(getRepositories()).toBe(repos.container)
    expect(databaseSlots()).toEqual(slotsBefore)
  })
})

describe('the container', () => {
  it('throws the name of a method that has no stub', () => {
    const { container } = fakeRepositories()
    expect(() => container.chats.findById(ID)).toThrow(new NotStubbedError('chats.findById'))
    expect(() => container.connections.makeDefault(ID)).toThrow('connections.makeDefault was called and has no stub')
  })

  it('has every repository of the real one, on its own database', () => {
    const { container } = fakeRepositories()
    const real = createRepositories()
    expect(Object.keys(container)).toEqual(Object.keys(real))
    expect(container.docMountPoints.dbTarget).toBe('mountIndex')
  })

  it("answers from a stub, a mock or the suite's own mock function", async () => {
    const findAll = jest.fn().mockResolvedValue([])
    const repos = fakeRepositories({ chats: { findById: async () => null, findAll } })
    repos.mocks.chats.count.mockResolvedValue(3)
    await expect(repos.container.chats.findById(ID)).resolves.toBeNull()
    await expect(repos.container.chats.count()).resolves.toBe(3)
    await repos.container.chats.findAll()
    expect(findAll).toHaveBeenCalledTimes(1)
    expect(repos.container.chats.findById).toHaveBeenCalledWith(ID)
  })

  it('does not compile, or run, with a stub of a method the repository does not have', () => {
    // @ts-expect-error `findByOwner` is a method of another repository.
    expect(() => fakeRepositories({ chats: { findByOwner: async () => [] } })).toThrow('chats has no method "findByOwner"')
    // @ts-expect-error there is no such repository.
    expect(() => fakeRepositories({ syncInstances: { findAll: async () => [] } })).toThrow('has no "syncInstances"')
  })
})

describe('useFakeRepositories', () => {
  it('is what the mocked factory answers', async () => {
    const repos = useFakeRepositories()
    expect(getRepositories()).toBe(repos.container)
    await expect(getRepositoriesSafe()).resolves.toBe(repos.container)
  })
})

describe('failWrite', () => {
  it("rejects with the driver's error, and with the one asked for", async () => {
    const repos = fakeRepositories()
    repos.failWrite('chats', 'update')
    repos.failWrite('tags', 'create', 'SQLITE_CONSTRAINT_UNIQUE')
    await expect(repos.container.chats.update(ID, {})).rejects.toMatchObject({ name: 'SqliteError', code: 'SQLITE_IOERR' })
    await expect(repos.mocks.tags.create({ name: 'Fog', nameLower: 'fog', quickHide: false })).rejects.toMatchObject({
      code: 'SQLITE_CONSTRAINT_UNIQUE',
      message: 'UNIQUE constraint failed',
    })
    expect(() => repos.failWrite('chats', 'findById')).toThrow('chats.findById is a read')
  })
})

describe('inJobChild', () => {
  it('buffers an update, answers nothing for it, and runs none of the mocks', async () => {
    const repos = useFakeRepositories({ chats: { findById: async () => null } })
    const { result, writes } = await repos.inJobChild(async () => ({
      read: await getRepositories().chats.findById(ID),
      throughFactory: await getRepositories().chats.update(ID, { title: 'High tide' }),
      throughArgument: await repos.container.chats.update(ID, { title: 'Low tide' }),
    }))
    expect(result).toEqual({ read: null, throughFactory: undefined, throughArgument: undefined })
    expect(writes).toEqual([
      { method: 'chats.update', args: [ID, { title: 'High tide' }] },
      { method: 'chats.update', args: [ID, { title: 'Low tide' }] },
    ])
    expect(repos.mocks.chats.update).not.toHaveBeenCalled()
    // Outside it the container is the server's again.
    expect(() => repos.container.chats.update(ID, {})).toThrow(NotStubbedError)
  })

  it('is as loud, and fails a read the same way', async () => {
    const repos = fakeRepositories()
    repos.failReads('chats', 'findAllOrThrow')
    await expect(repos.inJobChild(async () => repos.container.chats.findById(ID))).rejects.toThrow(NotStubbedError)
    await expect(repos.inJobChild(async () => repos.container.chats.findAllOrThrow())).rejects.toThrow()
  })
})

describe('sqliteError', () => {
  it("is the driver's error in name, code and message", () => {
    const Driver = jest.requireActual<new (file: string) => Database>(`${process.cwd()}/node_modules/better-sqlite3`)
    const db = new Driver(':memory:')
    db.exec('CREATE TABLE lamps (id TEXT PRIMARY KEY)')
    const thrownBy = (sql: string): Error => {
      try { db.exec(sql) } catch (error) { return error as Error }
      throw new Error(`nothing thrown by ${sql}`)
    }
    const facts = (e: Error) => ({
      name: e.name, className: e.constructor.name, code: (e as { code?: string }).code, message: e.message, keys: Object.keys(e),
    })

    const missing = thrownBy('SELECT * FROM lighthouses')
    expect(facts(sqliteError('SQLITE_ERROR', 'no such table: lighthouses'))).toEqual(facts(missing))
    db.pragma('query_only = ON')
    expect(facts(sqliteError('SQLITE_READONLY'))).toEqual(facts(thrownBy("INSERT INTO lamps VALUES ('a')")))
    db.close()
  })
})
