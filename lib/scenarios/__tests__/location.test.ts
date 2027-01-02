/**
 * The scenario location — the one address for "a scenario somewhere".
 *
 * Pinned here: every scope resolves to its mount; `ensure` provisions a store
 * only for a writer (a read probe never does); the archived-character
 * tombstone holds for both resolution and classification; a mount that is not
 * one of the four kinds of owner is refused, as is a path outside
 * `Scenarios/` (before any store is read); and the character tier's path →
 * id derivation agrees with the vault overlay's own file naming, which is
 * what lets a `{ mountPointId, path }` ref name a character scenario at all.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

const mockGetGeneralMountPointId = jest.fn()
jest.mock('@/lib/instance-settings', () => ({
  getGeneralMountPointId: () => mockGetGeneralMountPointId(),
}))

const mockEnsureFolderPath = jest.fn()
jest.mock('@/lib/mount-index/folder-paths', () => ({
  ensureFolderPath: (...args: unknown[]) => mockEnsureFolderPath(...args),
}))

const mockEnsureOwnerOfficialStore = jest.fn()
jest.mock('@/lib/mount-index/ensure-owner-store', () => ({
  ensureOwnerOfficialStore: (...args: unknown[]) => mockEnsureOwnerOfficialStore(...args),
}))

const mockWrite = jest.fn()
const mockMove = jest.fn()
jest.mock('@/lib/mount-index/database-store', () => ({
  guardDocumentWrites: async () => undefined,
  writeDatabaseDocument: (...args: unknown[]) => mockWrite(...args),
  editDatabaseDocument: (mount: string, path: string, change: never) => editOverFiles(stores, mockWrite, mount, path, change),
  deleteDatabaseDocument: jest.fn(async () => true),
  moveDatabaseDocument: (...args: unknown[]) => mockMove(...args),
  readDatabaseDocument: jest.fn(),
}))

let mockRepos: unknown
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => mockRepos,
}))

import { stableUuidFromString } from '@/lib/utils/stable-uuid'
import {
  lookupScenarioRef,
  resolveScenarioLocation,
  ScenarioConflictError,
} from '@/lib/scenarios/location'
import { parseScenarioFile } from '@/lib/characters/vault/parsers'
import { sanitizeFileName } from '@/lib/mount-index/character-vault'
import { editOverFiles, makeScenarioStores, type FakeScenarioStores } from '../../../__tests__/helpers/scenario-stores'

const GENERAL_MOUNT = '00000000-0000-4000-8000-000000000001'
const PROJECT_MOUNT = '00000000-0000-4000-8000-000000000002'
const GROUP_MOUNT = '00000000-0000-4000-8000-000000000003'
const VAULT = '00000000-0000-4000-8000-000000000004'
const ARCHIVED_VAULT = '00000000-0000-4000-8000-000000000005'
const LINKED_STORE = '00000000-0000-4000-8000-000000000006'

let stores: FakeScenarioStores

beforeEach(() => {
  jest.clearAllMocks()
  mockGetGeneralMountPointId.mockResolvedValue(GENERAL_MOUNT)
  mockEnsureFolderPath.mockResolvedValue('folder-1')
  mockEnsureOwnerOfficialStore.mockImplementation(async () => ({ mountPointId: 'fresh-mount', created: true }))
  mockWrite.mockImplementation(async (mountPointId: string, path: string, content: string) => {
    stores.put(mountPointId, path, content)
  })
  mockMove.mockImplementation(async (mountPointId: string, from: string, to: string) => {
    const content = stores.files.get(`${mountPointId}|${from}`)
    if (content === undefined) throw new Error(`Source document not found: ${from}`)
    stores.files.delete(`${mountPointId}|${from}`)
    stores.put(mountPointId, to, content)
  })
  stores = makeScenarioStores({
    characters: [
      { id: 'char-1', name: 'Ada', characterDocumentMountPointId: VAULT },
      { id: 'char-old', name: 'Retired', characterDocumentMountPointId: ARCHIVED_VAULT, archivedAt: '2026-01-01T00:00:00.000Z' },
    ],
    projects: [
      { id: 'proj-1', name: 'Blackwood', officialMountPointId: PROJECT_MOUNT },
      { id: 'proj-bare', name: 'Storeless', officialMountPointId: null },
    ],
    groups: [{ id: 'group-1', name: 'The Club', officialMountPointId: GROUP_MOUNT }],
  })
  mockRepos = stores.repos
})

describe('resolveScenarioLocation', () => {
  it.each([
    ['general', null, GENERAL_MOUNT, 'Quilltap General'],
    ['project', 'proj-1', PROJECT_MOUNT, 'Blackwood'],
    ['group', 'group-1', GROUP_MOUNT, 'The Club'],
    ['character', 'char-1', VAULT, 'Ada'],
  ] as const)('resolves the %s scope to its mount', async (scope, id, mountPointId, ownerName) => {
    const location = await resolveScenarioLocation(scope, id, stores.repos)
    expect(location).toMatchObject({ scope, id, mountPointId, ownerName })
  })

  it('answers null for a non-General scope without an id', async () => {
    await expect(resolveScenarioLocation('project', null, stores.repos)).resolves.toBeNull()
  })

  it('never provisions on a read probe', async () => {
    const location = await resolveScenarioLocation('project', 'proj-bare', stores.repos)
    expect(location).toBeNull()
    expect(mockEnsureOwnerOfficialStore).not.toHaveBeenCalled()
    expect(mockEnsureFolderPath).not.toHaveBeenCalled()
  })

  it('provisions the store and heals the folder when a writer asks', async () => {
    const location = await resolveScenarioLocation('project', 'proj-bare', stores.repos, { ensure: true })
    expect(mockEnsureOwnerOfficialStore).toHaveBeenCalledWith('project', 'proj-bare', 'Storeless')
    expect(mockEnsureFolderPath).toHaveBeenCalledWith('fresh-mount', 'Scenarios')
    expect(location?.mountPointId).toBe('fresh-mount')
  })

  it('treats an archived character as a tombstone', async () => {
    await expect(resolveScenarioLocation('character', 'char-old', stores.repos)).resolves.toBeNull()
  })
})

describe('lookupScenarioRef', () => {
  it('refuses a path outside Scenarios/ before reading any store', async () => {
    const lookup = await lookupScenarioRef({ mountPointId: PROJECT_MOUNT, path: 'Scenarios/../secrets.md' }, stores.repos)
    expect(lookup.status).toBe('refused')
    expect(stores.repos.docMountDocuments.findByMountPointAndPath).not.toHaveBeenCalled()
    expect(stores.repos.projects.findHoldersOfStores).not.toHaveBeenCalled()
  })

  it('refuses a nested path', async () => {
    const lookup = await lookupScenarioRef({ mountPointId: PROJECT_MOUNT, path: 'Scenarios/deep/x.md' }, stores.repos)
    expect(lookup.status).toBe('refused')
  })

  it('refuses an archived character’s vault', async () => {
    const lookup = await lookupScenarioRef({ mountPointId: ARCHIVED_VAULT, path: 'Scenarios/x.md' }, stores.repos)
    expect(lookup.status).toBe('refused')
  })

  it('refuses a mount that holds no scenarios', async () => {
    const lookup = await lookupScenarioRef({ mountPointId: LINKED_STORE, path: 'Scenarios/x.md' }, stores.repos)
    expect(lookup.status).toBe('refused')
  })

  it('reports a missing file as missing, not refused', async () => {
    const lookup = await lookupScenarioRef({ mountPointId: PROJECT_MOUNT, path: 'Scenarios/gone.md' }, stores.repos)
    expect(lookup.status).toBe('missing')
  })

  it('resolves a project scenario by ref', async () => {
    stores.put(PROJECT_MOUNT, 'Scenarios/reading-room.md', '---\nname: The Reading Room\n---\nDust and lamplight.')
    const lookup = await lookupScenarioRef({ mountPointId: PROJECT_MOUNT, path: 'Scenarios/reading-room.md' }, stores.repos)
    expect(lookup).toMatchObject({
      status: 'ok',
      location: { scope: 'project', id: 'proj-1' },
      scenario: { name: 'The Reading Room', body: 'Dust and lamplight.' },
    })
  })
})

describe('the character tier', () => {
  it('reads the character row once for a ref lookup', async () => {
    stores.put(VAULT, 'Scenarios/Rooftop.md', '# Rooftop\n\nRain.')
    const lookup = await lookupScenarioRef({ mountPointId: VAULT, path: 'Scenarios/Rooftop.md' }, stores.repos)
    expect(lookup.status).toBe('ok')
    expect(stores.repos.characters.findByIdRaw).toHaveBeenCalledTimes(1)
  })

  it("gives a legacy scenario the path-derived id the vault overlay does", async () => {
    // The overlay names a character scenario's file `Scenarios/<sanitizeFileName(title)>.md`.
    const path = `Scenarios/${sanitizeFileName('A Tavern: at Dusk')}.md`
    expect(path).toBe('Scenarios/A Tavern_ at Dusk.md')
    stores.put(VAULT, path, '# A Tavern: at Dusk\n\nSmoke and fiddles.')

    const location = await resolveScenarioLocation('character', 'char-1', stores.repos)
    const { scenarios } = await location!.list()
    expect(scenarios).toHaveLength(1)
    expect(scenarios[0]).toMatchObject({ path, name: 'A Tavern: at Dusk', body: 'Smoke and fiddles.' })

    const overlayDoc = { content: stores.files.get(`${VAULT}|${path}`)!, mountPointId: VAULT, relativePath: path, fileName: 'A Tavern_ at Dusk.md', createdAt: '', updatedAt: '' }
    const overlayId = parseScenarioFile(overlayDoc as never, 'char-1')!.id
    expect(scenarios[0].id).toBe(overlayId)
    expect(stableUuidFromString(`scenario:${VAULT}:${path}`)).toBe(overlayId)
  })

  it("reads the character's default from the column", async () => {
    const path = 'Scenarios/Rooftop.md'
    stores.put(VAULT, path, '# Rooftop\n\nRain.')
    stores.characters[0].defaultScenarioId = stableUuidFromString(`scenario:${VAULT}:${path}`)
    const location = await resolveScenarioLocation('character', 'char-1', stores.repos)
    const { scenarios } = await location!.list()
    expect(scenarios[0].isDefault).toBe(true)
  })

  it('is read-only: character scenarios are written through the characters repository', async () => {
    const location = await resolveScenarioLocation('character', 'char-1', stores.repos)
    expect(location).not.toHaveProperty('create')
    expect(location).not.toHaveProperty('update')
  })
})

describe('the store tiers', () => {
  it('refuses to create over an existing file', async () => {
    stores.put(GROUP_MOUNT, 'Scenarios/tea.md', 'Tea.')
    const location = await resolveScenarioLocation('group', 'group-1', stores.repos)
    await expect(location!.create({ filename: 'tea', body: 'More tea.' })).rejects.toBeInstanceOf(ScenarioConflictError)
  })

  describe('rename', () => {
    it.each([
      ['general', null, GENERAL_MOUNT],
      ['project', 'proj-1', PROJECT_MOUNT],
      ['group', 'group-1', GROUP_MOUNT],
    ] as const)('changes only the case of a %s scenario’s name (#938)', async (scope, id, mountPointId) => {
      stores.put(mountPointId, 'Scenarios/beach.md', 'Sand.')
      const location = await resolveScenarioLocation(scope, id, stores.repos)
      const renamed = await location!.rename('Scenarios/beach.md', 'Beach')
      expect(mockMove).toHaveBeenCalledWith(mountPointId, 'Scenarios/beach.md', 'Scenarios/Beach.md')
      expect(renamed).toMatchObject({ path: 'Scenarios/Beach.md', filename: 'Beach', body: 'Sand.' })
      expect([...stores.files.keys()]).toEqual([`${mountPointId}|Scenarios/Beach.md`])
    })

    it.each([
      ['the same case', 'harbor'],
      ['another case', 'HARBOR'],
    ])('refuses the name of a different scenario, given in %s', async (_label, filename) => {
      stores.put(GENERAL_MOUNT, 'Scenarios/beach.md', 'Sand.')
      stores.put(GENERAL_MOUNT, 'Scenarios/harbor.md', 'Boats.')
      const location = await resolveScenarioLocation('general', null, stores.repos)
      await expect(location!.rename('Scenarios/beach.md', filename)).rejects.toBeInstanceOf(ScenarioConflictError)
      expect(mockMove).not.toHaveBeenCalled()
    })

    it('refuses a name that differs beyond ASCII case, which the store keeps as two files', async () => {
      stores.put(GENERAL_MOUNT, 'Scenarios/Café.md', 'Coffee.')
      stores.put(GENERAL_MOUNT, 'Scenarios/CAFÉ.md', 'More coffee.')
      const location = await resolveScenarioLocation('general', null, stores.repos)
      await expect(location!.rename('Scenarios/Café.md', 'CAFÉ')).rejects.toBeInstanceOf(ScenarioConflictError)
      expect(mockMove).not.toHaveBeenCalled()
    })

    it('moves nothing when the name is unchanged', async () => {
      stores.put(GENERAL_MOUNT, 'Scenarios/beach.md', 'Sand.')
      const location = await resolveScenarioLocation('general', null, stores.repos)
      await expect(location!.rename('Scenarios/beach.md', 'beach')).resolves.toMatchObject({ path: 'Scenarios/beach.md' })
      expect(mockMove).not.toHaveBeenCalled()
    })
  })

  it('leaves the text of somebody’s newer edit when only the default is set', async () => {
    stores.put(GENERAL_MOUNT, 'Scenarios/tea.md', '---\nname: Tea\n---\nTea.')
    const location = await resolveScenarioLocation('general', null, stores.repos)
    await location!.list()
    stores.put(GENERAL_MOUNT, 'Scenarios/tea.md', '---\nname: Tea\n---\nTea, and a caller.')
    await expect(location!.update('Scenarios/tea.md', { isDefault: true })).resolves.toMatchObject({
      name: 'Tea', isDefault: true, body: 'Tea, and a caller.',
    })
  })

  it('keeps the name, the description and both flags when only the text is updated', async () => {
    stores.put(GENERAL_MOUNT, 'Scenarios/tea.md', '---\nname: High Tea\ndescription: At four\nisDefault: true\narchived: true\n---\nTea.')
    const location = await resolveScenarioLocation('general', null, stores.repos)
    await expect(location!.update('Scenarios/tea.md', { body: 'Stronger tea.' })).resolves.toMatchObject({
      name: 'High Tea', description: 'At four', rawIsDefault: true, archived: true, body: 'Stronger tea.',
    })
  })

  it('keeps the old default when the new one has front matter that cannot be read', async () => {
    stores.put(GENERAL_MOUNT, 'Scenarios/a.md', '---\nisDefault: true\n---\nA.')
    stores.put(GENERAL_MOUNT, 'Scenarios/b.md', '---\nname: B: the second\n---\nB.')
    const location = await resolveScenarioLocation('general', null, stores.repos)
    await expect(location!.update('Scenarios/b.md', { isDefault: true })).rejects.toMatchObject({ name: 'FrontmatterUnreadableError' })
    expect(mockWrite).not.toHaveBeenCalled()
    // One that is not chosen is no obstacle to the others.
    stores.put(GENERAL_MOUNT, 'Scenarios/c.md', 'C.')
    await location!.update('Scenarios/c.md', { isDefault: true })
    expect(mockWrite.mock.calls.map(([, path]) => path)).toEqual(['Scenarios/c.md', 'Scenarios/a.md'])
  })

  it('clears the default when asked to', async () => {
    stores.put(GENERAL_MOUNT, 'Scenarios/a.md', '---\nisDefault: true\n---\nA.')
    const location = await resolveScenarioLocation('general', null, stores.repos)
    await location!.update('Scenarios/a.md', { isDefault: false })
    const { scenarios } = await location!.list()
    expect(scenarios[0]).toMatchObject({ isDefault: false, rawIsDefault: false })
  })
})
