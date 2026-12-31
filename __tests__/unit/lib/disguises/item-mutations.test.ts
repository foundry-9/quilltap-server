/**
 * Disguise mutations, the shelf location and the file reference (disguises
 * spec, "Modules"): the per-shelf name rule run inside the write chain, the
 * `disguises` topic on every write and never on a read, deleting held mail,
 * Copy from a Character, `lookupDisguiseRef` and the snapshot.
 */

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn())
jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/repositories/factory', () => require('@/__tests__/helpers/inventory-fake-store').factoryModule())
jest.mock('@/lib/mount-index/database-store', () => require('@/__tests__/helpers/inventory-fake-store').databaseStoreModule())
jest.mock('@/lib/mount-index/folder-paths', () => require('@/__tests__/helpers/inventory-fake-store').folderPathsModule())
jest.mock('@/lib/instance-settings', () => require('@/__tests__/helpers/inventory-fake-store').instanceSettingsModule())
jest.mock('@/lib/mount-index/tiered-mount-pool', () => require('@/__tests__/helpers/inventory-fake-store').tieredPoolModule())
jest.mock('@/lib/mount-index/ensure-owner-store', () => ({ ensureOwnerOfficialStore: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/disguises/item-images', () => ({ cleanupDisguiseImages: jest.fn(async () => undefined) }))
jest.mock('@/lib/post-office/held-mail', () => ({ deleteHeldMailForDisguises: jest.fn() }))

import { addCharacter, GENERAL_MP, getFakeRepos, pathsIn, resetStore, state } from '@/__tests__/helpers/inventory-fake-store'
import { publishRealtime } from '@/lib/realtime/bus'
import { cleanupDisguiseImages } from '@/lib/disguises/item-images'
import { lookupDisguiseRef, resolveDisguiseLocation, type DisguiseLocation } from '@/lib/disguises/location'
import {
  copyDisguiseFromCharacter,
  copyDisguisesToFolder,
  createDisguise,
  deleteDisguise,
  disguiseBodyFromCharacter,
  duplicateDisguise,
  moveDisguisesToFolder,
  updateDisguise,
} from '@/lib/disguises/item-mutations'
import { deleteHeldMailForDisguises } from '@/lib/post-office/held-mail'
import { DisguiseNameTakenError } from '@/lib/disguises/errors'
import { snapshotDisguise } from '@/lib/disguises/snapshot'
import { DisguiseSnapshotSchema } from '@/lib/schemas/disguise.types'

const repos = () => getFakeRepos() as never
let general: DisguiseLocation

const body = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, aliases: [], outfit: [], metadata: {}, ...extra }) as never

beforeEach(async () => {
  resetStore()
  jest.clearAllMocks()
  general = (await resolveDisguiseLocation('general', null, repos())) as DisguiseLocation
})

describe('create and the name rule', () => {
  it('creates a disguise with normalised aliases, empty fields empty, and publishes the disguises topic', async () => {
    const d = await createDisguise(general, body(' Count Orlov ', { aliases: ['Orlov', 'orlov', 'COUNT ORLOV', ' the Count '], identity: '  ' }))
    expect(d.name).toBe('Count Orlov')
    expect(d.aliases).toEqual(['Orlov', 'the Count'])
    expect(d.identity).toBeNull()
    expect(d.pronouns).toBeNull()
    expect(d.age).toBeNull()
    expect(publishRealtime).toHaveBeenCalledWith('disguises')
    expect(pathsIn(GENERAL_MP)).toEqual(['Disguises/Count Orlov.md'])
  })

  it('refuses a second live disguise of the same name on a shelf, case-insensitively (NAME_TAKEN)', async () => {
    await createDisguise(general, body('Count Orlov'))
    await expect(createDisguise(general, body('count orlov'))).rejects.toBeInstanceOf(DisguiseNameTakenError)
  })

  it('checks the name inside the write chain: two concurrent creates of one name, one lands', async () => {
    const results = await Promise.allSettled([createDisguise(general, body('Orlov')), createDisguise(general, body('ORLOV'))])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const [refused] = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(refused.reason).toBeInstanceOf(DisguiseNameTakenError)
    expect(pathsIn(GENERAL_MP)).toHaveLength(1)
  })

  it('allows the same name on another shelf', async () => {
    addCharacter('c-a', 'Agatha')
    const own = (await resolveDisguiseLocation('character', 'c-a', repos())) as DisguiseLocation
    await createDisguise(general, body('Orlov'))
    await expect(createDisguise(own, body('Orlov'))).resolves.toMatchObject({ name: 'Orlov' })
  })

  it('refuses a rename into a taken name and a restore into one', async () => {
    const a = await createDisguise(general, body('Orlov'))
    const b = await createDisguise(general, body('Bertrand'))
    await expect(updateDisguise(general, b, { name: 'ORLOV' })).rejects.toBeInstanceOf(DisguiseNameTakenError)
    await updateDisguise(general, a, { archived: true })
    expect((await updateDisguise(general, b, { name: 'Orlov' }))?.name).toBe('Orlov')
    const archivedA = (await general.findDisguise(a.id))!
    await expect(updateDisguise(general, archivedA, { archived: false })).rejects.toBeInstanceOf(DisguiseNameTakenError)
  })

  it('clears a field set to empty', async () => {
    const d = await createDisguise(general, body('Orlov', { identity: 'A count.', pronouns: { subject: 'he', object: 'him', possessive: 'his' } }))
    const cleared = await updateDisguise(general, d, { identity: '', pronouns: null })
    expect(cleared?.identity).toBeNull()
    expect(cleared?.pronouns).toBeNull()
  })
})

describe('reads publish nothing', () => {
  it('a read through the location never publishes', async () => {
    await createDisguise(general, body('Orlov'))
    jest.clearAllMocks()
    await general.readDisguises(true)
    await general.findDisguise('nope')
    await general.listFolders()
    await resolveDisguiseLocation('general', null, repos())
    expect(publishRealtime).not.toHaveBeenCalled()
  })
})

describe('copies and filing', () => {
  it('duplicates beside itself as (copy) and files into folders', async () => {
    const d = await createDisguise(general, body('Orlov'))
    const copy = await duplicateDisguise(general, d)
    expect(copy.name).toBe('Orlov (copy)')
    const moved = await moveDisguisesToFolder(general, [d.id], 'Nobility')
    expect(moved[0].folder).toBe('Nobility')
    const copies = await copyDisguisesToFolder(general, [d.id], 'Spares')
    expect(copies[0]).toMatchObject({ folder: 'Spares', name: 'Orlov (copy 2)' })
  })
})

describe('delete and the held mail', () => {
  beforeEach(() => {
    jest.mocked(deleteHeldMailForDisguises).mockResolvedValue(undefined)
  })

  it('deletes the file and portraits, then the letters held for it', async () => {
    const d = await createDisguise(general, body('Orlov'))
    const result = await deleteDisguise(repos(), general, d)
    expect(result.deleted).toBe(true)
    expect(pathsIn(GENERAL_MP)).toEqual([])
    expect(cleanupDisguiseImages).toHaveBeenCalledWith(expect.anything(), d.id, expect.any(String), expect.any(Object))
    expect(deleteHeldMailForDisguises).toHaveBeenCalledWith([d.id])
  })

  it('deletes the disguise all the same when the held mail cannot be deleted', async () => {
    jest.mocked(deleteHeldMailForDisguises).mockRejectedValue(new Error('post office closed'))
    const d = await createDisguise(general, body('Orlov'))
    await expect(deleteDisguise(repos(), general, d)).resolves.toEqual({ deleted: true })
    expect(pathsIn(GENERAL_MP)).toEqual([])
  })

  it('touches no held mail when nothing was deleted', async () => {
    const ghost = await createDisguise(general, body('Ghost'))
    await general.delete([ghost.id])
    await deleteDisguise(repos(), general, ghost)
    expect(deleteHeldMailForDisguises).not.toHaveBeenCalled()
  })
})

describe('Copy from a Character', () => {
  const agatha = {
    id: 'c-a',
    name: 'Agatha',
    aliases: ['Aggie'],
    pronouns: { subject: 'she', object: 'her', possessive: 'her' },
    birthday: '1990-06-15',
    identity: 'A detective.',
    description: 'Sharp.',
    physicalDescription: {
      id: 'p1',
      fullDescription: 'Small, quick, grey eyes.',
      headAndShouldersPrompt: 'grey-eyed woman',
      shortPrompt: '',
      humanoid: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  }

  it('copies the outward fields once, with age from the birthday', () => {
    const made = disguiseBodyFromCharacter(agatha as never, { nowMs: Date.parse('2026-12-02T12:00:00Z'), timeZone: 'UTC' })
    expect(made).toMatchObject({
      name: 'Agatha',
      aliases: ['Aggie'],
      pronouns: agatha.pronouns,
      age: 36,
      identity: 'A detective.',
      description: 'Sharp.',
      physicalDescription: 'Small, quick, grey eyes.',
      physicalPrompts: { headAndShoulders: 'grey-eyed woman' },
      humanoid: true,
      wearerNotes: null,
    })
  })

  it('takes a new name and writes a new disguise', async () => {
    const c = addCharacter('c-a', 'Agatha')
    Object.assign(c, agatha)
    const d = await copyDisguiseFromCharacter(repos(), general, { characterId: 'c-a', userId: 'user-1', name: 'Mrs Smith' })
    expect(d).toMatchObject({ name: 'Mrs Smith', aliases: ['Aggie'], identity: 'A detective.' })
    expect(pathsIn(GENERAL_MP)).toEqual(['Disguises/Mrs Smith.md'])
  })

  it('answers null for a character that is not there', async () => {
    await expect(copyDisguiseFromCharacter(repos(), general, { characterId: 'nobody', userId: 'user-1' })).resolves.toBeNull()
  })
})

describe('lookupDisguiseRef and the snapshot', () => {
  it('finds the file, its shelf and its hash, and snapshots it', async () => {
    const d = await createDisguise(general, body('Orlov', { identity: 'A count.', age: 54 }))
    const found = await lookupDisguiseRef({ mountPointId: GENERAL_MP, path: 'Disguises/Orlov.md' }, repos(), 'user-1')
    expect(found.status).toBe('ok')
    if (found.status !== 'ok') return
    expect(found.record.id).toBe(d.id)
    expect(found.origin).toEqual({ scope: 'general', id: null, name: 'Quilltap General' })
    expect(found.location?.mountPointId).toBe(GENERAL_MP)
    expect(found.bodySha256).toMatch(/^[0-9a-f]{64}$/)

    const snap = snapshotDisguise(found.record, found, new Date(STAMP_NOW))
    expect(DisguiseSnapshotSchema.parse(snap)).toEqual(snap)
    expect(snap).toMatchObject({
      disguiseId: d.id,
      name: 'Orlov',
      age: 54,
      identity: 'A count.',
      portraitImageId: null,
      source: { mountPointId: GENERAL_MP, path: 'Disguises/Orlov.md', bodySha256: found.bodySha256 },
      takenAt: STAMP_NOW,
    })
  })

  it('refuses a path outside Disguises/ and misses a file that is not there', async () => {
    await expect(lookupDisguiseRef({ mountPointId: GENERAL_MP, path: 'Notes/x.md' }, repos(), 'user-1')).resolves.toMatchObject({ status: 'refused' })
    await expect(lookupDisguiseRef({ mountPointId: GENERAL_MP, path: 'Disguises/../Notes/x.md' }, repos(), 'user-1')).resolves.toMatchObject({ status: 'refused' })
    await expect(lookupDisguiseRef({ mountPointId: GENERAL_MP, path: 'Disguises/Nobody.md' }, repos(), 'user-1')).resolves.toMatchObject({ status: 'missing' })
    expect(state.docs.size).toBe(0)
  })
})

const STAMP_NOW = '2026-12-02T10:00:00.000Z'
