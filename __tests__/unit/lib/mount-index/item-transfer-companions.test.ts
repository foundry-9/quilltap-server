/**
 * @jest-environment node
 *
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
    async create(record: Rec, opts: { guard?: ItemWriteGuard<Rec> } = {}) {
      location.beforeCreate?.(record)
      opts.guard?.(location.records)
      location.records.push(record)
      return record
    },
    async delete(ids: readonly string[]) {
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
const cleanup = jest.fn(async () => undefined)
const repos = {} as RepositoryContainer

class IdTaken extends Error {}
class NameTaken extends Error {}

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
      ...(opts.nameRule && { nameTaken: (name: string) => new NameTaken(name) }),
    },
    ...(opts.nameRule && { nameOf: (record: Rec) => record.name }),
    ...(opts.remap !== false && {
      remapReferences: (planned: Rec, idMap: ReadonlyMap<string, string>) => ({
        ...planned,
        refs: planned.refs.map((id) => idMap.get(id) ?? id),
      }),
    }),
    images: { carry, commitMoved, cleanup },
    landed: (_repos, _destination, stored) => stored,
  })
}

let uuid = 0
jest.mock('crypto', () => ({ randomUUID: () => `fresh-${++uuid}` }))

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
  expect(deleteSpy).toHaveBeenCalledWith(['coat', 'outfit'])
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
