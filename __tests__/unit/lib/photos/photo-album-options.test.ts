/**
 * listAllPhotoAlbumOptions — every store with an album, a frozen one marked.
 */

import { listAllPhotoAlbumOptions, takesPictures } from '@/lib/photos/photo-album-options'
import { fakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { getGeneralMountPointId } from '@/lib/instance-settings'
import { getArchivedCharacterVaultMountPointIds } from '@/lib/mount-index/character-vault'

jest.mock('@/lib/logger', () => {
  const base: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  base.child = jest.fn(() => base)
  return { logger: base }
})

jest.mock('@/lib/instance-settings', () => ({
  getGeneralMountPointId: jest.fn(),
}))

jest.mock('@/lib/mount-index/character-vault', () => ({
  getArchivedCharacterVaultMountPointIds: jest.fn(),
}))

const mockGeneralId = getGeneralMountPointId as jest.Mock
const mockArchived = getArchivedCharacterVaultMountPointIds as jest.Mock

function repos(mountPoints: Array<{ id: string; name: string; storeType?: string; enabled?: boolean }>) {
  return fakeRepositories({
    docMountPoints: { findReadable: async () => mountPoints.map((store) => ({ enabled: true, ...store })) as never },
    characters: {
      findAllRaw: async () => [
        { id: 'char-ada', name: 'Ada', controlledBy: 'user', characterDocumentMountPointId: 'mp-ada' },
        { id: 'char-bea', name: 'Bea', controlledBy: 'llm', characterDocumentMountPointId: 'mp-bea' },
        {
          id: 'char-old',
          name: 'Old',
          controlledBy: 'llm',
          characterDocumentMountPointId: 'mp-old',
          archivedAt: '2026-01-01T00:00:00.000Z',
        },
      ] as never,
    },
    projects: { findAllRaw: async () => [{ id: 'proj-1', officialMountPointId: 'mp-project' }] as never },
  }).container
}

beforeEach(() => {
  jest.clearAllMocks()
  mockGeneralId.mockResolvedValue('mp-general')
  mockArchived.mockResolvedValue(['mp-old'])
})

describe('listAllPhotoAlbumOptions', () => {
  it('classifies every store, skips archived vaults, and defaults to General', async () => {
    const options = await listAllPhotoAlbumOptions(
      repos([
        { id: 'mp-notes', name: 'Notes', storeType: 'documents' },
        { id: 'mp-general', name: 'Quilltap General', storeType: 'documents' },
        { id: 'mp-bea', name: 'Bea Character Vault', storeType: 'character' },
        { id: 'mp-old', name: 'Old Character Vault', storeType: 'character' },
        { id: 'mp-project', name: 'Thornfield', storeType: 'documents' },
        { id: 'mp-ada', name: 'Ada Character Vault', storeType: 'character' },
      ]),
    )

    expect(options).toEqual([
      { mountPointId: 'mp-ada', name: 'Ada', kind: 'character', characterId: 'char-ada', isUserCharacter: true },
      { mountPointId: 'mp-bea', name: 'Bea', kind: 'character', characterId: 'char-bea', isUserCharacter: false },
      { mountPointId: 'mp-project', name: 'Thornfield', kind: 'project' },
      { mountPointId: 'mp-notes', name: 'Notes', kind: 'document-store' },
      { mountPointId: 'mp-general', name: 'Quilltap General', kind: 'general', isDefault: true },
    ])
  })

  it('defaults to the first option when there is no General store', async () => {
    mockGeneralId.mockResolvedValue(null)
    const options = await listAllPhotoAlbumOptions(repos([{ id: 'mp-notes', name: 'Notes' }]))
    expect(options).toEqual([{ mountPointId: 'mp-notes', name: 'Notes', kind: 'document-store', isDefault: true }])
  })

  it('marks the album of a frozen store, which is never the default', async () => {
    const options = await listAllPhotoAlbumOptions(repos([
      { id: 'mp-general', name: 'Quilltap General', enabled: false },
      { id: 'mp-ada', name: 'Ada Character Vault', enabled: false },
      { id: 'mp-notes', name: 'Notes' },
    ]))
    expect(options.filter((o) => o.frozen).map((o) => o.mountPointId)).toEqual(['mp-ada', 'mp-general'])
    expect(options.filter(takesPictures)).toEqual([{ mountPointId: 'mp-notes', name: 'Notes', kind: 'document-store', isDefault: true }])
    expect((await listAllPhotoAlbumOptions(repos([{ id: 'mp-notes', name: 'Notes', enabled: false }]))).some((o) => o.isDefault)).toBe(false)
  })

  it('files a leading "The" under its next word, and the first album becomes the default', async () => {
    mockGeneralId.mockResolvedValue(null)
    const options = await listAllPhotoAlbumOptions(
      repos([
        { id: 'mp-zephyr', name: 'Zephyr Notes' },
        { id: 'mp-the-atelier', name: 'The Atelier' },
        { id: 'mp-boathouse', name: 'Boathouse' },
      ]),
    )
    expect(options.map((o) => o.name)).toEqual(['The Atelier', 'Boathouse', 'Zephyr Notes'])
    expect(options.find((o) => o.isDefault)?.mountPointId).toBe('mp-the-atelier')
  })
})
