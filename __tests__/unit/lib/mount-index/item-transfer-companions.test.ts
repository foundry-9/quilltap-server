/**
 * The item transfer kernel's companions (`createItemTransfer`): items that
 * travel with the one transferred, as a wardrobe outfit's components do.
 * Every traveller is planned before anything is written, references are
 * rewritten to the ids the travellers land as, companions land first, and a
 * refusal part-way takes back what had landed.
 *
 * The kernel is bound here over in-memory locations, so the rules under test
 * are the kernel's own and not any one family's.
 */

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})

import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { ItemWriteGuard } from '@/lib/mount-index/item-store'
import { createItemTransfer, type ItemTransferLocation } from '@/lib/mount-index/item-transfer'
import { DomainError } from '@/lib/domain-error'
import { StoppedPartWayError } from '@/lib/mount-index/file-op-error'
import { fakeRepositories } from '../../../helpers/fake-repositories'
import { sqliteError } from '../../../helpers/sqlite-fault'
import { ItemMovedElsewhereError, ItemRefusal } from '@/lib/mount-index/item-refusals'

interface Rec {
  id: string
  name: string
  refs: string[]
  folder?: string | null
  archivedAt?: string | null
  createdAt: string
  updatedAt: string
  imageFileId?: string | null
}

interface MemLocation extends ItemTransferLocation<Rec> {
  records: Rec[]
  /** Run before the guard on the next create (a concurrent writer landing first). */
  beforeCreate?: (record: Rec) => void
}

function memLocation(scope: string, records: Rec[] = []): MemLocation {
  const location: MemLocation = {
    scope,
    mountPointId: `mp-${scope}`,
    records,
    writableMountPointId: async () => `mp-${scope}`,
    assertDeletable: async () => undefined,
    async create(record: Rec, opts: { guard?: ItemWriteGuard<Rec> } = {}) {
      location.beforeCreate?.(record)
      opts.guard?.(location.records)
      location.records.push(record)
      return record
    },
    async delete(ids: readonly string[], opts: { guard?: ItemWriteGuard<Rec> } = {}) {
      opts.guard?.(location.records)
      const removed = location.records.filter((r) => ids.includes(r.id)).map((r) => r.id)
      location.records = location.records.filter((r) => !ids.includes(r.id))
      return removed
    },
  } as MemLocation
  return location
}

function rec(id: string, overrides: Partial<Rec> = {}): Rec {
  return {
    id,
    name: id,
    refs: [],
    folder: '',
    archivedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    imageFileId: null,
    ...overrides,
  }
}

const carry = jest.fn()
const commitMoved = jest.fn(async () => undefined)
const discardMoved = jest.fn(async () => undefined)
const cleanup = jest.fn(async () => undefined)
const repos = fakeRepositories({ docMountPoints: { findById: async () => null } }).container

class IdTaken extends Error {}
class NameTaken extends DomainError {
  constructor() { super('The name is taken.', { status: 409, code: null }) }
}

function bind(opts: { nameRule?: boolean; remap?: boolean } = {}) {
  return createItemTransfer<Rec, MemLocation, Rec>({
    tag: '[Test]',
    context: 'test',
    noun: { label: 'Thing', short: 'thing', idKey: 'thingId' },
    readAll: async (location) => [...location.records],
    normalizeFolder: (folder) => folder ?? '',
    errors: {
      sameLocation: () => new Error('same'),
      idTaken: (id) => new IdTaken(id),
      ...(opts.nameRule && { nameTaken: () => new NameTaken() }),
    },
    ...(opts.nameRule && { nameOf: (record: Rec) => record.name }),
    ...(opts.remap !== false && {
      remapReferences: (planned: Rec, idMap: ReadonlyMap<string, string>) => ({
        ...planned,
        refs: planned.refs.map((id) => idMap.get(id) ?? id),
      }),
    }),
    images: { carry, commitMoved, discardMoved, cleanup },
    landed: (_repos, _destination, stored) => stored,
  })
}

let uuid = 0
jest.mock('crypto', () => ({ ...jest.requireActual('crypto'), randomUUID: () => `fresh-${++uuid}` }))

beforeEach(() => {
  jest.clearAllMocks()
  uuid = 0
  carry.mockImplementation(async (_repos, args: { sourceItemId: string; destinationItemId: string }) => ({
    fileIdMap: new Map([[`pic-${args.sourceItemId}`, `pic-${args.destinationItemId}`]]),
    pendingMove: { repoints: [] },
  }))
})

it('a copy with copied companions mints every id, rewires the references and lands the companions first', async () => {
  const outfit = rec('outfit', { refs: ['coat', 'hat', 'elsewhere'], imageFileId: 'pic-outfit' })
  const source = memLocation('source', [outfit, rec('coat', { refs: ['hat'] }), rec('hat')])
  const destination = memLocation('destination')

  const { stored, companions } = await bind()(repos, {
    action: 'copy',
    source,
    destination,
    record: outfit,
    userId: 'u',
    companions: { records: [source.records[1], source.records[2]], mode: 'copy' },
  })

  expect(companions.map((c) => c.id)).toEqual(['fresh-1', 'fresh-2'])
  expect(stored.id).toBe('fresh-3')
  expect(destination.records.map((r) => r.id)).toEqual(['fresh-1', 'fresh-2', 'fresh-3'])
  // A reference to an item that did not travel is left as it was.
  expect(stored.refs).toEqual(['fresh-1', 'fresh-2', 'elsewhere'])
  expect(companions[0].refs).toEqual(['fresh-2'])
  expect(stored.imageFileId).toBe('pic-fresh-3')
  expect(source.records).toHaveLength(3)
})

it('a move with moved companions keeps every id and leaves the source in one delete', async () => {
  const outfit = rec('outfit', { refs: ['coat'] })
  const coat = rec('coat')
  const source = memLocation('source', [outfit, coat])
  const destination = memLocation('destination')
  const deleteSpy = jest.spyOn(source, 'delete')

  const { stored } = await bind()(repos, {
    action: 'move',
    source,
    destination,
    record: outfit,
    userId: 'u',
    companions: { records: [coat], mode: 'move' },
  })

  expect(stored.id).toBe('outfit')
  expect(stored.refs).toEqual(['coat'])
  expect(deleteSpy).toHaveBeenCalledTimes(1)
  expect(deleteSpy).toHaveBeenCalledWith(['coat', 'outfit'], { guard: expect.any(Function) })
  expect(source.records).toEqual([])
  expect(commitMoved).toHaveBeenCalledTimes(2)
})

it('a move whose companions are copied points the moved item at the copies and leaves the originals', async () => {
  const outfit = rec('outfit', { refs: ['coat'] })
  const coat = rec('coat')
  const source = memLocation('source', [outfit, coat])
  const destination = memLocation('destination')

  const { stored } = await bind()(repos, {
    action: 'move',
    source,
    destination,
    record: outfit,
    userId: 'u',
    companions: { records: [coat], mode: 'copy' },
  })

  expect(stored.id).toBe('outfit')
  expect(stored.refs).toEqual(['fresh-1'])
  expect(source.records.map((r) => r.id)).toEqual(['coat'])
  expect(commitMoved).toHaveBeenCalledTimes(1)
})

it('a companion id already at the destination refuses before any picture is carried', async () => {
  const outfit = rec('outfit', { refs: ['coat'] })
  const coat = rec('coat')
  const source = memLocation('source', [outfit, coat])
  const destination = memLocation('destination', [rec('coat')])

  await expect(
    bind()(repos, { action: 'move', source, destination, record: outfit, userId: 'u', companions: { records: [coat], mode: 'move' } }),
  ).rejects.toBeInstanceOf(IdTaken)
  expect(carry).not.toHaveBeenCalled()
  expect(destination.records).toHaveLength(1)
})

it('with a name rule, two travellers of one name refuse before any picture is carried', async () => {
  const outfit = rec('outfit', { name: 'Sunday Best', refs: ['coat'] })
  const coat = rec('coat', { name: 'sunday best' })
  const source = memLocation('source', [outfit, coat])
  const destination = memLocation('destination')

  await expect(
    bind({ nameRule: true })(repos, {
      action: 'copy',
      source,
      destination,
      record: outfit,
      userId: 'u',
      companions: { records: [coat], mode: 'copy' },
    }),
  ).rejects.toBeInstanceOf(NameTaken)
  expect(carry).not.toHaveBeenCalled()
})

it('a refusal inside the write chain part-way takes back what had landed and drops the copies\' pictures', async () => {
  const outfit = rec('outfit', { refs: ['coat'] })
  const coat = rec('coat')
  const source = memLocation('source', [outfit, coat])
  const destination = memLocation('destination')
  // A concurrent writer lands the outfit's id after the early check passed.
  destination.beforeCreate = (record) => {
    if (record.id === 'outfit') destination.records.push(rec('outfit', { name: 'someone else' }))
  }

  await expect(
    bind()(repos, { action: 'move', source, destination, record: outfit, userId: 'u', companions: { records: [coat], mode: 'copy' } }),
  ).rejects.toBeInstanceOf(IdTaken)

  // The copied coat that had landed is gone again; the concurrent writer's item stays.
  expect(destination.records.map((r) => [r.id, r.name])).toEqual([['outfit', 'someone else']])
  // Only the copy carried pictures to drop; the move's are still the source's.
  expect(cleanup).toHaveBeenCalledTimes(1)
  expect(cleanup).toHaveBeenCalledWith(repos, 'fresh-1', '[Test]', expect.any(Object))
  // The source is whole.
  expect(source.records.map((r) => r.id)).toEqual(['outfit', 'coat'])
  expect(commitMoved).not.toHaveBeenCalled()
})

// I1 (4.16 bug hunt): two moves of one item to different tiers both landed;
// the loser's source delete removed nothing and it threw a bare Error (a
// 500), leaving the same id in two tiers and its carried pictures orphaned.
it('of two concurrent moves of one item to different tiers, the loser takes back what it landed and refuses with a 409', async () => {
  const outfit = rec('outfit', { refs: ['coat'] })
  const coat = rec('coat')
  const source = memLocation('source', [outfit, coat])
  const parlour = memLocation('parlour')
  const attic = memLocation('attic')

  // Neither carry returns until both moves have reached it.
  let arrived = 0
  let releaseAll: () => void = () => {}
  const bothArrived = new Promise<void>((resolve) => { releaseAll = resolve })
  carry.mockImplementation(async (_repos, args: { sourceItemId: string }) => {
    arrived++
    if (arrived === 2) releaseAll()
    await bothArrived
    return { fileIdMap: new Map([[`pic-${args.sourceItemId}`, `pic-${args.sourceItemId}`]]), pendingMove: { repoints: [] } }
  })

  const move = (destination: MemLocation) =>
    bind()(repos, { action: 'move', source, destination, record: outfit, userId: 'u', companions: { records: [coat], mode: 'move' } })
  const results = await Promise.allSettled([move(parlour), move(attic)])

  const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(refused).toHaveLength(1)
  expect(refused[0].reason).toBeInstanceOf(ItemMovedElsewhereError)
  expect(refused[0].reason).toMatchObject({ code: 'MOVED_ELSEWHERE', status: 409 })
  // Each item is in exactly one tier.
  const everywhere = [...source.records, ...parlour.records, ...attic.records].map((r) => r.id).sort()
  expect(everywhere).toEqual(['coat', 'outfit'])
  // The loser's carried picture links went; only the winner's were committed.
  expect(discardMoved).toHaveBeenCalledTimes(2)
  expect(commitMoved).toHaveBeenCalledTimes(2)
})

it('a move whose companion another move did not take leaves that companion at the source', async () => {
  const outfit = rec('outfit', { refs: ['coat'] })
  const coat = rec('coat')
  const source = memLocation('source', [outfit, coat])
  const destination = memLocation('destination')
  // Another move takes the outfit alone out of the source just before this one's delete.
  const realDelete = source.delete.bind(source)
  source.delete = async (ids, opts) => {
    source.records = source.records.filter((r) => r.id !== 'outfit')
    return realDelete(ids, opts)
  }

  const failure = await bind()(repos, {
    action: 'move', source, destination, record: outfit, userId: 'u', companions: { records: [coat], mode: 'move' },
  }).catch((e) => e)

  expect(failure).toBeInstanceOf(ItemMovedElsewhereError)
  expect((failure as ItemMovedElsewhereError).itemIds).toEqual(['outfit'])
  expect(source.records.map((r) => r.id)).toEqual(['coat'])
  expect(destination.records).toEqual([])
  expect(discardMoved).toHaveBeenCalledTimes(2)
  expect(commitMoved).not.toHaveBeenCalled()
})

describe('an item that is edited at the source while it moves', () => {
  /** An outfit and its coat, both moving; `edit` renames one of them at the source, as a save does. */
  function world() {
    const source = memLocation('source', [rec('outfit', { refs: ['coat'] }), rec('coat')])
    const destination = memLocation('destination')
    const edit = (id: string) => {
      source.records = source.records.map((r) => (r.id === id ? { ...r, name: `${id}, mended`, updatedAt: '2026-01-02T00:00:00.000Z' } : r))
    }
    const move = () => bind()(repos, {
      action: 'move', source, destination, record: rec('outfit', { refs: ['coat'] }), userId: 'u',
      companions: { records: [rec('coat')], mode: 'move' },
    })
    const names = () => source.records.map((r) => r.name)
    return { source, destination, edit, move, names }
  }

  it.each(['outfit', 'coat'])('its pictures being carried: the edit of the %s stays, and nothing is left at the destination', async (id) => {
    const { destination, edit, move, names } = world()
    const real = carry.getMockImplementation()!
    carry.mockImplementation(async (...args) => { edit(id); return real(...args) })

    const failure = await move().catch((e) => e)

    expect(failure).toBeInstanceOf(ItemRefusal)
    expect(failure).toMatchObject({ code: 'CHANGED_MEANWHILE', status: 409, details: { itemIds: [id] } })
    expect(names()).toEqual(['outfit', 'coat'].map((name) => (name === id ? `${name}, mended` : name)))
    expect(destination.records).toEqual([])
    expect(discardMoved).toHaveBeenCalledTimes(2)
    expect(commitMoved).not.toHaveBeenCalled()
  })

  it('once it has landed: the same', async () => {
    const { destination, edit, move, names } = world()
    destination.beforeCreate = (record) => { if (record.id === 'outfit') edit('outfit') }
    await expect(move()).rejects.toMatchObject({ code: 'CHANGED_MEANWHILE' })
    expect(names()).toEqual(['outfit, mended', 'coat'])
    expect(destination.records).toEqual([])
  })

  it('before the move had begun, after its caller had read it: it arrives as edited', async () => {
    const { source, destination, edit, move } = world()
    edit('coat')
    await move()
    expect(destination.records.map((r) => r.name)).toEqual(['coat, mended', 'outfit'])
    expect(source.records).toEqual([])
  })

  it('written again with nothing changed: it moves', async () => {
    const { source, destination, move } = world()
    destination.beforeCreate = () => { source.records = source.records.map((r) => ({ ...r, updatedAt: '2026-01-02T00:00:00.000Z' })) }
    await move()
    expect(source.records).toEqual([])
  })
})

// I2: a carry that threw on a later traveller left the earlier travellers'
// pictures at the destination, and a refused move's carried links were never
// dropped (only a copy's were).
it('what could not be taken back is told with the refusal, and the pictures of the rest are dropped', async () => {
  const source = memLocation('source', [rec('outfit', { refs: ['coat', 'hat'] }), rec('coat'), rec('hat')])
  const destination = memLocation('destination')
  // The outfit's name is taken as it lands, and the coat that landed before it is held.
  destination.beforeCreate = (record) => { if (record.id === 'outfit') destination.records.push(rec('other', { name: 'outfit' })) }
  destination.delete = async () => {
    destination.records = destination.records.filter(({ id }) => id !== 'hat')
    throw sqliteError('SQLITE_IOERR_WRITE')
  }
  const [outfit, coat, hat] = source.records

  const failure = await bind({ nameRule: true })(repos, {
    action: 'move', source, destination, record: outfit, userId: 'u', companions: { records: [coat, hat], mode: 'move' },
  }).catch((e) => e)

  expect(failure).toBeInstanceOf(StoppedPartWayError)
  expect(failure.message).toBe('The name is taken. The move had begun by then and could not be taken back, so part of what was moving is now in both the source tier and the destination tier.')
  expect(source.records.map((r) => r.id)).toEqual(['outfit', 'coat', 'hat'])
  // The coat is there and keeps its picture.
  expect(discardMoved.mock.calls.map(([id]: unknown[]) => id).sort()).toEqual(['hat', 'outfit'])
})

it('an edit during a move that could not be taken back is told in one true sentence', async () => {
  const source = memLocation('source', [rec('coat')])
  const destination = memLocation('destination')
  destination.beforeCreate = () => { source.records = [rec('coat', { name: 'coat, mended' })] }
  destination.delete = async () => { throw sqliteError('SQLITE_IOERR_WRITE') }
  const failure = await bind()(repos, { action: 'move', source, destination, record: rec('coat'), userId: 'u' }).catch((e) => e)
  expect(failure.message).toBe('That thing was changed while it was being moved. The move had begun by then and could not be taken back, so the thing is now in both the source tier and the destination tier.')
})

it('a picture carry that fails part-way drops what it had carried, for a move and a copy alike', async () => {
  const outfit = rec('outfit', { refs: ['coat', 'hat'] })
  const coat = rec('coat')
  const hat = rec('hat')
  const source = memLocation('source', [outfit, coat, hat])
  const destination = memLocation('destination')
  let calls = 0
  carry.mockImplementation(async (_repos, args: { sourceItemId: string; destinationItemId: string }) => {
    if (++calls === 3) throw new Error('disk full')
    return { fileIdMap: new Map([[`pic-${args.sourceItemId}`, `pic-${args.destinationItemId}`]]), pendingMove: { repoints: [] } }
  })

  await expect(
    bind()(repos, { action: 'move', source, destination, record: outfit, userId: 'u', companions: { records: [coat, hat], mode: 'move' } }),
  ).rejects.toThrow('disk full')
  expect(discardMoved).toHaveBeenCalledTimes(2)
  expect(discardMoved).toHaveBeenCalledWith('coat', { repoints: [] })
  expect(discardMoved).toHaveBeenCalledWith('hat', { repoints: [] })

  calls = 0
  await expect(
    bind()(repos, { action: 'copy', source, destination, record: outfit, userId: 'u', companions: { records: [coat, hat], mode: 'copy' } }),
  ).rejects.toThrow('disk full')
  expect(cleanup).toHaveBeenCalledTimes(2)
  expect(destination.records).toEqual([])
  expect(source.records.map((r) => r.id)).toEqual(['outfit', 'coat', 'hat'])
})

it('a move refused inside the write chain drops its carried picture links', async () => {
  const outfit = rec('outfit', { name: 'Sunday Best' })
  const source = memLocation('source', [outfit])
  const destination = memLocation('destination')
  // A concurrent writer lands an item of the same name after the early check.
  destination.beforeCreate = () => { destination.records.push(rec('other', { name: 'sunday best' })) }

  await expect(
    bind({ nameRule: true })(repos, { action: 'move', source, destination, record: outfit, userId: 'u' }),
  ).rejects.toBeInstanceOf(NameTaken)

  expect(discardMoved).toHaveBeenCalledWith('outfit', { repoints: [] })
  expect(source.records.map((r) => r.id)).toEqual(['outfit'])
})

it('companions without remapReferences are refused as a programming error', async () => {
  const outfit = rec('outfit')
  const coat = rec('coat')
  const source = memLocation('source', [outfit, coat])

  await expect(
    bind({ remap: false })(repos, {
      action: 'copy',
      source,
      destination: memLocation('destination'),
      record: outfit,
      userId: 'u',
      companions: { records: [coat], mode: 'copy' },
    }),
  ).rejects.toThrow('Companions need remapReferences')
})
