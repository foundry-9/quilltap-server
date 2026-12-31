import {
  findRollsForCharacter,
  listAvatarRolls,
  saveAvatarRollToAlbum,
  setAvatarRollAsPortrait,
  deleteAvatarRoll,
} from '@/lib/photos/avatar-rolls-service'
import { getCharacterVaultStore } from '@/lib/file-storage/character-vault-bridge'
import { getPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary'
import { saveToCharacterGallery } from '@/lib/photos/character-gallery-service'
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache'
import { readStoredFileBytes } from '@/lib/files/stored-file-ref'
import { deleteStoredFile } from '@/lib/files/delete-stored-file'
import { fakeRepositories } from '../../../helpers/fake-repositories'

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn())
jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn(() => ({
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    })),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}))

jest.mock('@/lib/photos/photo-link-summary', () => ({
  getPhotoLinkSummaryBySha256: jest.fn(),
}))

jest.mock('@/lib/photos/character-gallery-service', () => ({
  saveToCharacterGallery: jest.fn(),
}))

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
}))

jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: jest.fn(),
}))

jest.mock('@/lib/files/stored-file-ref', () => ({
  ...jest.requireActual('@/lib/files/stored-file-ref'),
  readStoredFileBytes: jest.fn(),
}))

const VAULT_MOUNT = 'mp-vault-1'
const PROJECT_MOUNT = 'mp-project-1'
const CHARACTER_ID = 'char-1'

/** A roll's link meta: keyed, tagged with the character. */
function makeMeta(overrides: Record<string, unknown> = {}) {
  return {
    linkId: 'link-roll-1',
    category: 'IMAGE',
    source: 'GENERATED',
    width: 512,
    height: 768,
    generationKey: 'key-abc',
    generationPrompt: 'a portrait',
    generationModel: 'some-model',
    generationModeration: null,
    tags: [CHARACTER_ID],
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  }
}

/** A live link with its content. */
function makeLink(overrides: Record<string, unknown> = {}) {
  return {
    id: 'link-roll-1',
    mountPointId: PROJECT_MOUNT,
    relativePath: 'character-avatars/avatar_Mirabel_1.webp',
    fileName: 'avatar_Mirabel_1.webp',
    originalFileName: 'avatar_Mirabel_1.webp',
    originalMimeType: 'image/webp',
    sha256: 'sha-roll-1',
    fileSizeBytes: 1234,
    ...overrides,
  }
}

/** The album copy of the roll's bytes in this character's vault. */
const ALBUM_LINK = makeLink({
  id: 'link-album-1',
  mountPointId: VAULT_MOUNT,
  relativePath: 'photos/kept.webp',
  fileName: 'kept.webp',
})

/** One roll: its meta and its link (the link's id is the meta's). */
function roll(meta: Record<string, unknown> = {}, link: Record<string, unknown> = {}) {
  const m = makeMeta(meta)
  return { meta: m, link: makeLink({ id: m.linkId, ...link }) }
}

function makeLinker(overrides: Record<string, unknown> = {}) {
  return {
    linkId: 'link-roll-1',
    mountPointId: PROJECT_MOUNT,
    mountPointName: 'Project store',
    mountStoreType: 'documents',
    relativePath: 'character-avatars/avatar_Mirabel_1.webp',
    isPhotoAlbum: false,
    linkedAt: '2026-09-01T00:00:00.000Z',
    linkedBy: null,
    linkedById: null,
    caption: null,
    tags: [],
    ...overrides,
  }
}

const ALBUM_LINKER = makeLinker({
  linkId: 'link-album-1',
  mountPointId: VAULT_MOUNT,
  relativePath: 'photos/kept.webp',
  isPhotoAlbum: true,
})

function makeRepos(opts: {
  rolls?: Array<ReturnType<typeof roll>>
  /** Link ids whose link is gone (the meta read answers them; the link read does not). */
  goneLinks?: string[]
  subjects?: Record<string, string[]>
} = {}) {
  const rolls = opts.rolls ?? []
  const subjectsOf = async (ids: string[]) =>
    new Map(Object.entries(opts.subjects ?? {}).filter(([id]) => ids.includes(id)))
  const repos: any = {
    characters: {
      findByIdRaw: jest.fn().mockResolvedValue({
        id: CHARACTER_ID,
        name: 'Mirabel',
        defaultImageId: null,
        avatarOverrides: [],
      }),
      update: jest.fn().mockResolvedValue(undefined),
    },
    chats: {
      findByCharacterId: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue(undefined),
    },
    docMountLinkMeta: {
      findByTag: jest.fn(async (tag: string) =>
        rolls.map(r => r.meta).filter(m => (m.tags as string[]).includes(tag))),
      findByLinkIds: jest.fn(async (ids: string[]) =>
        new Map(rolls.filter(r => ids.includes(r.meta.linkId)).map(r => [r.meta.linkId, r.meta]))),
      findSubjectsByLinkIdsOrThrow: jest.fn(subjectsOf),
      findModerationBySha256s: jest.fn().mockResolvedValue([]),
      upsertLinkMeta: jest.fn().mockResolvedValue(undefined),
    },
    docMountFileLinks: {
      deleteWithGC: jest.fn().mockResolvedValue({ fileId: 'f-1', fileGC: true }),
      // Which links still hold the bytes once the roll has gone (none: the blob went too).
      count: jest.fn().mockResolvedValue(0),
      findByIdsWithContent: jest.fn(async (ids: string[]) =>
        rolls.map(r => r.link).filter(l => ids.includes(l.id) && !(opts.goneLinks ?? []).includes(l.id))),
    },
    docMountPoints: {
      refreshStats: jest.fn().mockResolvedValue(undefined),
    },
    disguiseTimeline: {
      findDisguiseIdsWornBy: jest.fn().mockResolvedValue([]),
    },
  }
  return repos
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getCharacterVaultStore).mockResolvedValue({ mountPointId: VAULT_MOUNT } as any)
  jest.mocked(getPhotoLinkSummaryBySha256).mockResolvedValue({ count: 0, linkers: [] })
})

describe('listAvatarRolls', () => {
  it('keeps only keyed image links and orders them newest first', async () => {
    const repos = makeRepos({
      rolls: [
        roll({ linkId: 'old', createdAt: '2026-01-01T00:00:00.000Z' }),
        roll({ linkId: 'new', createdAt: '2026-08-01T00:00:00.000Z' }),
        // A kept album photo: its copied meta carries no generationKey, so not a roll.
        roll({ linkId: 'album-photo', generationKey: null }),
        // A non-image attachment that happens to carry the tag.
        roll({ linkId: 'not-an-image', category: 'DOCUMENT' }),
      ],
    })

    const result = await listAvatarRolls({ characterId: CHARACTER_ID, repos: repos as any })

    expect(result.total).toBe(2)
    expect(result.entries.map(e => e.linkId)).toEqual(['new', 'old'])
  })

  it('leaves out pictures drawn while the character wore a disguise', async () => {
    const repos = makeRepos({
      rolls: [roll({ linkId: 'own-face' }), roll({ linkId: 'disguised-face' })],
      subjects: {
        'own-face': ['chat-1', CHARACTER_ID],
        'disguised-face': ['chat-1', CHARACTER_ID, 'disguise-1'],
      },
    })
    repos.disguiseTimeline.findDisguiseIdsWornBy.mockResolvedValue(['disguise-1'])

    const result = await listAvatarRolls({ characterId: CHARACTER_ID, repos: repos as any })

    expect(repos.disguiseTimeline.findDisguiseIdsWornBy).toHaveBeenCalledWith(CHARACTER_ID)
    expect(result.entries.map(e => e.linkId)).toEqual(['own-face'])
  })

  it('fails when it cannot be read what the pictures are filed for: one may show a disguise', async () => {
    const meta = { ...makeMeta({ linkId: 'disguised-face' }) }
    const repos = fakeRepositories({
      docMountLinkMeta: { findByTag: async () => [meta] as never },
      disguiseTimeline: { findDisguiseIdsWornBy: async () => ['disguise-1'] },
    })
    repos.failReads('docMountLinkMeta', 'findSubjectsByLinkIds', 'findSubjectsByLinkIdsOrThrow')

    await expect(findRollsForCharacter(CHARACTER_ID, repos.container)).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('reports the album link when the bytes are already kept, and the roll link otherwise', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    jest.mocked(getPhotoLinkSummaryBySha256).mockResolvedValue({
      count: 2,
      linkers: [makeLinker(), ALBUM_LINKER],
    } as any)

    const [entry] = (await listAvatarRolls({ characterId: CHARACTER_ID, repos: repos as any })).entries

    expect(entry.rollLinkId).toBe('link-roll-1')
    // The roll as a stored file: its own link is what a chat binds and what
    // promote, keep and delete send (refactor 4.17).
    expect(entry.linkId).toBe('link-roll-1')
    expect(entry.albumLinkId).toBe('link-album-1')
    // The roll's own link is what renders — the album copy is the same bytes.
    expect(entry.url).toBe(
      `/api/v1/mount-points/${PROJECT_MOUNT}/blobs/character-avatars/avatar_Mirabel_1.webp`
    )
  })

  it('reads what the gallery shows from the link and its meta', async () => {
    const repos = makeRepos({ rolls: [roll()] })

    const [entry] = (await listAvatarRolls({ characterId: CHARACTER_ID, repos: repos as any })).entries

    expect(entry).toEqual(expect.objectContaining({
      fileName: 'avatar_Mirabel_1.webp',
      mimeType: 'image/webp',
      fileSizeBytes: 1234,
      width: 512,
      height: 768,
      createdAt: '2026-09-01T00:00:00.000Z',
      generationPrompt: 'a portrait',
      generationModel: 'some-model',
      sha256: 'sha-roll-1',
    }))
  })

  it('lists a roll whose own link is its album copy (the backfill put its meta there) by that link', async () => {
    const albumRoll = { meta: makeMeta({ linkId: 'link-album-1' }), link: ALBUM_LINK }
    const repos = makeRepos({ rolls: [albumRoll] })
    jest.mocked(getPhotoLinkSummaryBySha256).mockResolvedValue({ count: 1, linkers: [ALBUM_LINKER] } as any)

    const [entry] = (await listAvatarRolls({ characterId: CHARACTER_ID, repos: repos as any })).entries

    expect(entry.linkId).toBe('link-album-1')
    expect(entry.rollLinkId).toBeNull()
    expect(entry.albumLinkId).toBe('link-album-1')
    expect(entry.url).toBe(`/api/v1/mount-points/${VAULT_MOUNT}/blobs/photos/kept.webp`)
  })

  it('leaves out a roll whose link is gone', async () => {
    // Its bytes went with its last link; the meta read answers live links
    // only, and the link read here agrees.
    const repos = makeRepos({ rolls: [roll()], goneLinks: ['link-roll-1'] })

    const result = await listAvatarRolls({ characterId: CHARACTER_ID, repos: repos as any })

    expect(result.entries).toEqual([])
    expect(result.total).toBe(0)
  })

  it('flags the portrait through the album link, not just the roll link', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    repos.characters.findByIdRaw.mockResolvedValue({
      id: CHARACTER_ID,
      name: 'Mirabel',
      defaultImageId: 'link-album-1',
      avatarOverrides: [],
    })
    jest.mocked(getPhotoLinkSummaryBySha256).mockResolvedValue({ count: 1, linkers: [ALBUM_LINKER] } as any)

    const [entry] = (await listAvatarRolls({ characterId: CHARACTER_ID, repos: repos as any })).entries

    expect(entry.isPortrait).toBe(true)
  })

  it('counts the chats currently displaying each plate', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    repos.chats.findByCharacterId.mockResolvedValue([
      { id: 'chat-1', characterAvatars: { [CHARACTER_ID]: { imageId: 'link-roll-1' } } },
      { id: 'chat-2', characterAvatars: { [CHARACTER_ID]: { imageId: 'link-roll-1' } } },
      { id: 'chat-3', characterAvatars: { [CHARACTER_ID]: { imageId: 'other' } } },
      { id: 'chat-4', characterAvatars: null },
    ])

    const [entry] = (await listAvatarRolls({ characterId: CHARACTER_ID, repos: repos as any })).entries

    expect(entry.usedInChatCount).toBe(2)
  })
})

describe('saveAvatarRollToAlbum', () => {
  it('copies the roll\'s bytes, read through its link, into the album when it is not there yet', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    jest.mocked(readStoredFileBytes).mockResolvedValue({ bytes: Buffer.from('webp bytes') } as any)
    jest.mocked(saveToCharacterGallery).mockResolvedValue({ linkId: 'link-new' } as any)

    const result = await saveAvatarRollToAlbum({
      characterId: CHARACTER_ID,
      linkId: 'link-roll-1',
      repos: repos as any,
    })

    expect(readStoredFileBytes).toHaveBeenCalledWith(expect.objectContaining({ id: 'link-roll-1' }))
    expect(saveToCharacterGallery).toHaveBeenCalledWith(
      expect.objectContaining({
        characterId: CHARACTER_ID,
        data: Buffer.from('webp bytes'),
        filename: 'avatar_Mirabel_1.webp',
        mimeType: 'image/webp',
      })
    )
    expect(result).toEqual({ linkId: 'link-new', alreadyInAlbum: false })
  })

  it('is idempotent: a roll already in the album reports its existing link', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    jest.mocked(getPhotoLinkSummaryBySha256).mockResolvedValue({ count: 1, linkers: [ALBUM_LINKER] } as any)

    const result = await saveAvatarRollToAlbum({
      characterId: CHARACTER_ID,
      linkId: 'link-roll-1',
      repos: repos as any,
    })

    expect(saveToCharacterGallery).not.toHaveBeenCalled()
    expect(result).toEqual({ linkId: 'link-album-1', alreadyInAlbum: true })
  })

  it('refuses a link that is not one of this character’s rolls', async () => {
    const repos = makeRepos({ rolls: [roll({ tags: ['someone-else'] })] })

    await expect(
      saveAvatarRollToAlbum({ characterId: CHARACTER_ID, linkId: 'link-roll-1', repos: repos as any })
    ).rejects.toThrow('Avatar roll not found')
  })

  it('refuses a retired files row id: the path takes the roll\'s link id', async () => {
    const repos = makeRepos({ rolls: [roll()] })

    await expect(
      saveAvatarRollToAlbum({ characterId: CHARACTER_ID, linkId: 'roll-1', repos: repos as any })
    ).rejects.toThrow('Avatar roll not found')
  })
})

describe('setAvatarRollAsPortrait', () => {
  it('points defaultImageId at the album link, never at the roll', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    jest.mocked(readStoredFileBytes).mockResolvedValue({ bytes: Buffer.from('webp bytes') } as any)
    jest.mocked(saveToCharacterGallery).mockResolvedValue({ linkId: 'link-new' } as any)

    const result = await setAvatarRollAsPortrait({
      characterId: CHARACTER_ID,
      linkId: 'link-roll-1',
      repos: repos as any,
    })

    expect(repos.characters.update).toHaveBeenCalledWith(CHARACTER_ID, {
      defaultImageId: 'link-new',
    })
    expect(result).toEqual({ linkId: 'link-new', addedToAlbum: true })
  })

  it('fails for a character who has gone meanwhile', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    repos.characters.update.mockResolvedValue(null)
    jest.mocked(readStoredFileBytes).mockResolvedValue({ bytes: Buffer.from('webp bytes') } as any)
    jest.mocked(saveToCharacterGallery).mockResolvedValue({ linkId: 'link-new' } as any)

    await expect(setAvatarRollAsPortrait({ characterId: CHARACTER_ID, linkId: 'link-roll-1', repos: repos as any }))
      .rejects.toThrow('Character not found')
  })
})

describe('deleteAvatarRoll', () => {
  const mockDeleteStoredFile = jest.mocked(deleteStoredFile)
  const DELETED = {
    status: 'deleted' as const,
    linkId: 'link-roll-1',
    mountPointId: PROJECT_MOUNT,
    relativePath: 'character-avatars/avatar_Mirabel_1.webp',
    dissociated: true,
  }

  beforeEach(() => {
    // The door runs the caller's own step once the link is gone, as the real one does.
    mockDeleteStoredFile.mockImplementation(async (_linkId, opts) => {
      await opts?.afterRemove?.()
      return DELETED
    })
  })

  it('deletes the roll link through deleteStoredFile, unbinding the chat seats', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    repos.chats.findByCharacterId.mockResolvedValue([
      {
        id: 'chat-1',
        characterAvatars: {
          [CHARACTER_ID]: { imageId: 'link-roll-1' },
          'other-char': { imageId: 'untouched' },
        },
      },
    ])
    jest.mocked(getPhotoLinkSummaryBySha256).mockResolvedValue({ count: 1, linkers: [makeLinker()] } as any)

    const result = await deleteAvatarRoll({
      characterId: CHARACTER_ID,
      linkId: 'link-roll-1',
      dissociate: true,
      repos: repos as any,
    })

    expect(mockDeleteStoredFile).toHaveBeenCalledWith(
      'link-roll-1',
      { dissociate: true, afterRemove: expect.any(Function) },
      repos,
    )
    expect(repos.chats.update).toHaveBeenCalledWith('chat-1', {
      characterAvatars: { 'other-char': { imageId: 'untouched' } },
    })
    // The portrait and overrides are the door's (its association check and dissociation), not the service's.
    expect(repos.characters.update).not.toHaveBeenCalled()
    expect(repos.docMountFileLinks.deleteWithGC).not.toHaveBeenCalled()
    expect(invalidateMountPoint).toHaveBeenCalledWith(PROJECT_MOUNT)
    expect(result).toEqual({
      deleted: true,
      blobRemoved: true,
      chatsScrubbed: 1,
      keptInAlbum: false,
    })
  })

  it('deletes nothing and unbinds nothing when the roll is in use and dissociate was not asked for', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    repos.chats.findByCharacterId.mockResolvedValue([
      { id: 'chat-1', characterAvatars: { [CHARACTER_ID]: { imageId: 'link-roll-1' } } },
    ])
    const associations = { characters: [{ id: CHARACTER_ID, name: 'Mirabel', usage: 'override' as const }], messages: [] }
    mockDeleteStoredFile.mockResolvedValue({ status: 'in-use', linkId: 'link-roll-1', associations })

    const result = await deleteAvatarRoll({ characterId: CHARACTER_ID, linkId: 'link-roll-1', repos: repos as any })

    expect(mockDeleteStoredFile).toHaveBeenCalledWith('link-roll-1', expect.objectContaining({ dissociate: undefined }), repos)
    expect(result).toEqual({ deleted: false, blobRemoved: false, chatsScrubbed: 0, keptInAlbum: false, inUse: associations })
    expect(repos.chats.update).not.toHaveBeenCalled()
  })

  it('unbinds a seat that names the roll by its link id (4.17)', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    repos.chats.findByCharacterId.mockResolvedValue([
      { id: 'chat-1', characterAvatars: { [CHARACTER_ID]: { imageId: 'link-roll-1' } } },
    ])

    const result = await deleteAvatarRoll({ characterId: CHARACTER_ID, linkId: 'link-roll-1', repos: repos as any })

    expect(repos.chats.update).toHaveBeenCalledWith('chat-1', { characterAvatars: {} })
    expect(result.deleted).toBe(true)
  })

  it('unbinds the other chats, and reports the roll deleted, when one chat cannot be updated', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    repos.chats.findByCharacterId.mockResolvedValue(['chat-1', 'chat-2', 'chat-3'].map((id) => (
      { id, characterAvatars: { [CHARACTER_ID]: { imageId: 'link-roll-1' } } }
    )))
    repos.chats.update.mockImplementation(async (id: string) => {
      if (id === 'chat-2') throw new Error('database is locked')
      return { id }
    })

    const result = await deleteAvatarRoll({ characterId: CHARACTER_ID, linkId: 'link-roll-1', repos: repos as any })

    expect(result).toMatchObject({ deleted: true, chatsScrubbed: 2 })
    expect(repos.chats.update).toHaveBeenCalledWith('chat-3', { characterAvatars: {} })
  })

  it('leaves a seat that names the roll by a retired row id alone (refactor 4.17 Phase 11)', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    repos.chats.findByCharacterId.mockResolvedValue([
      { id: 'chat-1', characterAvatars: { [CHARACTER_ID]: { imageId: 'roll-1' } } },
    ])

    const result = await deleteAvatarRoll({ characterId: CHARACTER_ID, linkId: 'link-roll-1', repos: repos as any })

    expect(result.deleted).toBe(true)
    expect(mockDeleteStoredFile).toHaveBeenCalledWith('link-roll-1', expect.anything(), repos)
    expect(repos.chats.update).not.toHaveBeenCalled()
  })

  it('never takes the album copy with it', async () => {
    const repos = makeRepos({ rolls: [roll()] })
    jest.mocked(getPhotoLinkSummaryBySha256).mockResolvedValue({
      count: 2,
      linkers: [makeLinker(), ALBUM_LINKER],
    } as any)
    // The album copy still holds the bytes.
    repos.docMountFileLinks.count.mockResolvedValue(1)

    const result = await deleteAvatarRoll({
      characterId: CHARACTER_ID,
      linkId: 'link-roll-1',
      repos: repos as any,
    })

    expect(mockDeleteStoredFile).toHaveBeenCalledTimes(1)
    expect(mockDeleteStoredFile).toHaveBeenCalledWith('link-roll-1', expect.anything(), repos)
    expect(result.keptInAlbum).toBe(true)
    expect(result.blobRemoved).toBe(false)
  })

  it('leaves the album link alone when it is the roll’s own link, and it stops being a roll', async () => {
    const albumRoll = { meta: makeMeta({ linkId: 'link-album-1' }), link: ALBUM_LINK }
    const repos = makeRepos({ rolls: [albumRoll] })
    repos.characters.findByIdRaw.mockResolvedValue({
      id: CHARACTER_ID,
      name: 'Mirabel',
      defaultImageId: 'link-album-1',
      avatarOverrides: [],
    })
    repos.chats.findByCharacterId.mockResolvedValue([
      { id: 'chat-1', characterAvatars: { [CHARACTER_ID]: { imageId: 'link-album-1' } } },
    ])

    const result = await deleteAvatarRoll({
      characterId: CHARACTER_ID,
      linkId: 'link-album-1',
      repos: repos as any,
    })

    expect(mockDeleteStoredFile).not.toHaveBeenCalled()
    expect(repos.docMountFileLinks.deleteWithGC).not.toHaveBeenCalled()
    // The album photo and every pointer at it stay; its meta loses the key.
    expect(repos.chats.update).not.toHaveBeenCalled()
    expect(repos.characters.update).not.toHaveBeenCalled()
    expect(repos.docMountLinkMeta.upsertLinkMeta).toHaveBeenCalledWith('link-album-1', {
      meta: expect.objectContaining({ generationKey: null, tags: [CHARACTER_ID], generationPrompt: 'a portrait' }),
    })
    expect(result).toEqual({
      deleted: true,
      blobRemoved: false,
      chatsScrubbed: 0,
      keptInAlbum: true,
    })
  })

  it('reports a miss rather than deleting a link that is not a roll', async () => {
    const repos = makeRepos({ rolls: [roll({ generationKey: null })] })

    const result = await deleteAvatarRoll({
      characterId: CHARACTER_ID,
      linkId: 'link-roll-1',
      repos: repos as any,
    })

    expect(result.deleted).toBe(false)
    expect(mockDeleteStoredFile).not.toHaveBeenCalled()
  })
})
