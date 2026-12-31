/**
 * `lookup_pictures` (#660): one picture by its link id or an older alias id,
 * and lists narrowed by owner, place and date, read through the album, Avatar
 * Rolls, My Photos and chat-gallery doors.
 */

const mockResolveStoredFile = jest.fn()
const mockByLinkIds = jest.fn()
const mockBySha = jest.fn()
const mockSubjects = jest.fn()
const mockFindChat = jest.fn()
const mockChatForMessage = jest.fn()
const mockMountPoint = jest.fn()
const mockClassifyMount = jest.fn()
const mockAlbum = jest.fn()
const mockRolls = jest.fn()
const mockMyPhotos = jest.fn()
const mockChatGallery = jest.fn()
const mockCharacterRef = jest.fn()
const mockEmbedding = jest.fn()

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    characters: {
      findAllRaw: async () => [
        { id: 'char-mara', name: 'Mara' },
        { id: 'char-tobias', name: 'Tobias' },
      ],
    },
    chats: {
      findById: (...a: unknown[]) => mockFindChat(...a),
      findChatIdForMessage: (...a: unknown[]) => mockChatForMessage(...a),
    },
    docMountLinkMeta: { findSubjectsByLinkIds: (...a: unknown[]) => mockSubjects(...a) },
    docMountPoints: { findById: (...a: unknown[]) => mockMountPoint(...a), findReadableWithUnread: async () => ({ stores: [], unread: [] }) },
    tags: { findByIds: async (ids: string[]) => (ids.includes('tag-sea') ? [{ id: 'tag-sea', name: 'seaside' }] : []) },
  }),
}))
jest.mock('@/lib/files/stored-file-ref', () => ({ resolveStoredFile: (...a: unknown[]) => mockResolveStoredFile(...a) }))
jest.mock('@/lib/files/stored-file-records', () => ({
  findStoredFilesByLinkIds: (...a: unknown[]) => mockByLinkIds(...a),
  findStoredFilesBySha256: (...a: unknown[]) => mockBySha(...a),
  storedFileNameOf: (link: { fileName: string }) => link.fileName,
}))
jest.mock('@/lib/mount-index/reach', () => ({ classifyMount: (...a: unknown[]) => mockClassifyMount(...a) }))
jest.mock('@/lib/mount-index/document-search', () => ({ searchDocumentChunks: jest.fn(async () => []) }))
jest.mock('@/lib/embedding/embedding-service', () => ({ generateEmbeddingForUser: (...a: unknown[]) => mockEmbedding(...a) }))
jest.mock('@/lib/photos/character-gallery-service', () => ({ listCharacterGallery: (...a: unknown[]) => mockAlbum(...a) }))
jest.mock('@/lib/photos/avatar-rolls-service', () => ({ findRollsForCharacter: (...a: unknown[]) => mockRolls(...a) }))
jest.mock('@/lib/photos/user-gallery-service', () => ({ listUserGallery: (...a: unknown[]) => mockMyPhotos(...a) }))
jest.mock('@/lib/photos/chat-gallery', () => ({ listChatGallery: (...a: unknown[]) => mockChatGallery(...a) }))
jest.mock('../characters', () => ({ resolveCharacterRef: (...a: unknown[]) => mockCharacterRef(...a) }))
jest.mock('../conversations', () => ({ resolveConversationRef: jest.fn(async () => null) }))
jest.mock('../records', () => ({
  windowOf: async (since?: string, until?: string) =>
    since || until
      ? { from: since ? `${since}T00:00:00.000Z` : '0000-01-01T00:00:00.000Z', to: until ? `${until}T23:59:59.999Z` : '9999-12-31T23:59:59.999Z' }
      : null,
}))

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { failedRead } from '../../../__tests__/helpers/failed-read'
import { lookupPictures } from '../pictures'

const VAULT = 'mp-mara-vault'
const UPLOADS = 'mp-uploads'

function link(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    mountPointId: VAULT,
    relativePath: `photos/${id}.webp`,
    fileName: `${id}.webp`,
    sha256: `sha-${id}`,
    createdAt: '2026-03-04T10:00:00.000Z',
    extractedText: null,
    description: null,
    ...over,
  }
}

function meta(linkId: string, over: Record<string, unknown> = {}) {
  return {
    linkId,
    category: 'IMAGE',
    source: 'GENERATED',
    generationPrompt: 'A lighthouse keeper on the rocks at dusk',
    generationModel: 'pixel-model',
    generationKey: null,
    tags: [],
    createdAt: '2026-03-02T09:00:00.000Z',
    updatedAt: '2026-03-02T09:00:00.000Z',
    ...over,
  }
}

const CHAT = { id: 'chat-harbour', title: 'The Harbour Lights', createdAt: '2026-03-01T08:00:00.000Z' }

const ALBUM_LINK = link('pic-album', {
  extractedText: '---\ntags:\n  - dusk\nlinkedBy: Mara\n---\n\nMara saved this image at 2026-03-04 with this caption: The keeper waves.',
})
const ROLL_LINK = link('roll-1', { relativePath: 'images/history/r.webp', createdAt: '2026-04-10T12:00:00.000Z' })
const ROLL_META = meta('roll-1', {
  generationKey: 'k',
  tags: ['char-mara'],
  generationPrompt: 'Portrait of Mara in a grey coat',
  createdAt: '2026-04-10T12:00:00.000Z',
})
const CHAT_LINK = link('pic-chat-copy', { mountPointId: UPLOADS, relativePath: 'chat-files/pic.webp', createdAt: '2026-03-02T09:00:00.000Z' })

beforeEach(() => {
  jest.clearAllMocks()
  mockMountPoint.mockImplementation(async (id: string) => ({ id, name: id === VAULT ? 'Mara Vault' : 'Quilltap Uploads' }))
  mockClassifyMount.mockImplementation(async (id: string) =>
    id === VAULT ? { scope: 'character', ownerId: 'char-mara', ownerName: 'Mara', archived: false } : null,
  )
  mockFindChat.mockImplementation(async (id: string) => (id === CHAT.id ? CHAT : null))
  mockChatForMessage.mockResolvedValue(null)
  mockEmbedding.mockRejectedValue(new Error('no embedding profile'))
  mockCharacterRef.mockImplementation(async (name: string) =>
    name.toLowerCase() === 'mara' ? { kind: 'found', character: { id: 'char-mara', name: 'Mara' } } : { kind: 'none' },
  )
  // The album copy has no subjects; the chat's copy of the same bytes is filed for the chat and Mara.
  mockSubjects.mockImplementation(async (ids: string[]) =>
    new Map(ids.includes('pic-chat-copy') ? [['pic-chat-copy', ['chat-harbour', 'char-mara']]] : []),
  )
  mockBySha.mockImplementation(async (sha: string) =>
    sha === 'sha-pic-album'
      ? [
          { linkId: 'pic-chat-copy', link: { ...CHAT_LINK, sha256: 'sha-pic-album' }, meta: meta('pic-chat-copy') },
          { linkId: 'pic-album', link: ALBUM_LINK, meta: meta('pic-album', { createdAt: '2026-03-04T10:00:00.000Z' }) },
        ]
      : [],
  )
  mockByLinkIds.mockImplementation(async (ids: string[]) =>
    ids.flatMap((id): Array<{ linkId: string; link: ReturnType<typeof link>; meta: ReturnType<typeof meta> | null }> => {
      if (id === 'pic-album') return [{ linkId: id, link: ALBUM_LINK, meta: meta(id, { tags: ['tag-sea'], createdAt: '2026-03-04T10:00:00.000Z' }) }]
      if (id === 'roll-1') return [{ linkId: id, link: ROLL_LINK, meta: ROLL_META }]
      if (id === 'mine-1') return [{ linkId: id, link: link(id, { mountPointId: UPLOADS }), meta: null }]
      return []
    }),
  )
  mockAlbum.mockImplementation(async ({ characterId }: { characterId: string }) => ({
    entries: characterId === 'char-mara'
      ? [{ linkId: 'pic-album', keptAt: '2026-03-04T10:00:00.000Z', caption: 'The keeper waves.', tags: ['dusk'], mountPointId: VAULT, relativePath: 'photos/pic-album.webp' }]
      : [{ linkId: 'tobias-1', keptAt: '2026-03-05T10:00:00.000Z', caption: 'A kite', tags: [], mountPointId: 'mp-tobias', relativePath: 'photos/t.webp' }],
    total: 1,
    hasMore: false,
  }))
  mockRolls.mockImplementation(async (characterId: string) =>
    characterId === 'char-mara'
      ? [{ linkId: 'roll-1', link: ROLL_LINK, meta: ROLL_META }]
      : [],
  )
  mockMyPhotos.mockResolvedValue({
    entries: [{ linkId: 'mine-1', keptAt: '2026-02-01T10:00:00.000Z', caption: 'Postcard', tags: [], mountPointId: UPLOADS, relativePath: 'photos/mine.webp' }],
    total: 1,
    hasMore: false,
  })
  mockChatGallery.mockResolvedValue([])
})

describe('one picture', () => {
  it('by link id: owner, place, made and kept dates, caption, tags and the chat it was made in', async () => {
    mockResolveStoredFile.mockResolvedValue({ linkId: 'pic-album', link: ALBUM_LINK, via: 'link' })
    const r = await lookupPictures({ picture: 'pic-album' }, { userId: 'u' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(mockResolveStoredFile).toHaveBeenCalledWith('pic-album', expect.anything(), { fromText: true })
    expect(r.text).toContain('Picture pic-album (pic-album.webp)')
    expect(r.text).toContain('Owner: Mara')
    expect(r.text).toContain("Lives in: Mara's album (\"Mara Vault\" photos/pic-album.webp)")
    expect(r.text).toContain('Made: 2026-03-02 by pixel-model (generated); kept here: 2026-03-04 by Mara')
    expect(r.text).toContain('Made in: "The Harbour Lights" (chat-harbour, 2026-03-01)')
    expect(r.text).toContain('Caption: The keeper waves.')
    expect(r.text).toContain('Tags: dusk, seaside')
    expect(r.text).toContain('Linked to: "The Harbour Lights" (conversation chat-harbour); Mara (character)')
    expect(r.text).toContain('Prompt: A lighthouse keeper on the rocks at dusk')
    expect(r.text).toContain('pic-chat-copy: "Quilltap Uploads" chat-files/pic.webp')
    expect(r.text).toContain('describe_image with uuid pic-album')
  })

  it('by an older alias id: answers for the link and names its id', async () => {
    mockResolveStoredFile.mockResolvedValue({ linkId: 'pic-album', link: ALBUM_LINK, via: 'alias' })
    const r = await lookupPictures({ picture: 'old-file-id' }, { userId: 'u' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.text).toContain('Picture pic-album (pic-album.webp) — "old-file-id" is an older id for it; use pic-album')
    expect(r.text).toContain('Owner: Mara')
    expect(r.text).toContain('Caption: The keeper waves.')
  })

  it('names a conversation it could not read, and does not call it an item', async () => {
    mockResolveStoredFile.mockResolvedValue({ linkId: 'pic-album', link: ALBUM_LINK, via: 'link' })
    mockFindChat.mockImplementation(() => failedRead(null))
    const r = await withStrictRepositoryFailures(() => lookupPictures({ picture: 'pic-album' }, { userId: 'u' }))
    expect(r.ok && r.text).toContain('Made in: chat-harbour (could not be read)')
    expect(r.ok && r.text).toContain('Linked to: chat-harbour (could not be read); Mara (character)')
  })

  it('does not say that a picture is the operator\'s when its owner could not be read', async () => {
    mockResolveStoredFile.mockResolvedValue({ linkId: 'pic-album', link: ALBUM_LINK, via: 'link' })
    mockClassifyMount.mockImplementation(() => failedRead(null))
    const r = await withStrictRepositoryFailures(() => lookupPictures({ picture: 'pic-album' }, { userId: 'u' }))
    expect(r.ok && r.text).toContain('Owner: (could not be read)')
  })

  it('fails, and does not leave the picture\'s other places out, when they cannot be read', async () => {
    mockResolveStoredFile.mockResolvedValue({ linkId: 'pic-album', link: ALBUM_LINK, via: 'link' })
    mockBySha.mockImplementation(() => failedRead([]))
    await expect(withStrictRepositoryFailures(() => lookupPictures({ picture: 'pic-album' }, { userId: 'u' }))).rejects.toThrow('disk I/O error')
  })

  it('an unknown id says so in one line', async () => {
    mockResolveStoredFile.mockResolvedValue(null)
    const r = await lookupPictures({ picture: 'nope' }, { userId: 'u' })
    expect(r).toEqual({ ok: false, error: 'No picture has the id "nope". List pictures with `owner`, `place` or `query` instead.' })
  })
})

describe('lists', () => {
  it("by owner: that character's album and Avatar Rolls, and no one else's", async () => {
    const r = await lookupPictures({ owner: 'Mara' }, { userId: 'u' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(mockAlbum).toHaveBeenCalledTimes(1)
    expect(mockAlbum).toHaveBeenCalledWith(expect.objectContaining({ characterId: 'char-mara' }))
    expect(mockMyPhotos).not.toHaveBeenCalled()
    expect(r.text).toContain('2 of 2 pictures of Mara:')
    expect(r.text).toContain("- roll-1 — Mara's Avatar Rolls; made 2026-04-10, kept 2026-04-10\n  prompt: Portrait of Mara in a grey coat")
    expect(r.text).toContain("- pic-album — Mara's album; made 2026-03-02, kept 2026-03-04; \"The keeper waves.\"; tags: dusk, seaside; from \"The Harbour Lights\" (chat-harbour, 2026-03-01)")
    expect(r.text).not.toContain('tobias-1')
    expect(r.text).not.toContain('mine-1')
    // Newest first.
    expect(r.text.indexOf('roll-1')).toBeLessThan(r.text.indexOf('pic-album'))
  })

  it('`character:Name` names the same owner', async () => {
    await lookupPictures({ owner: 'character:Mara' }, { userId: 'u' })
    expect(mockCharacterRef).toHaveBeenCalledWith('Mara')
  })

  it('with no owner, reads every album, every roll and My Photos', async () => {
    const r = await lookupPictures({}, { userId: 'u' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.text).toContain('4 of 4 pictures:')
    expect(r.text).toContain("- tobias-1 — Tobias's album")
    expect(r.text).toContain("- mine-1 — the operator's My Photos")
  })

  it('"operator" is My Photos alone', async () => {
    const r = await lookupPictures({ owner: 'operator' }, { userId: 'u' })
    expect(mockAlbum).not.toHaveBeenCalled()
    expect(mockRolls).not.toHaveBeenCalled()
    expect(r.ok && r.text).toContain('1 of 1 picture of the operator:')
  })

  it('a place narrows', async () => {
    const r = await lookupPictures({ owner: 'Mara', place: 'avatar-rolls' }, { userId: 'u' })
    expect(mockAlbum).not.toHaveBeenCalled()
    expect(r.ok && r.text).toContain('1 of 1 picture of Mara in Avatar Rolls:')
  })

  it('a date window narrows', async () => {
    const r = await lookupPictures({ owner: 'Mara', since: '2026-03-01', until: '2026-03-31' }, { userId: 'u' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.text).toContain('1 of 1 picture of Mara in that window:')
    expect(r.text).toContain('pic-album')
    expect(r.text).not.toContain('roll-1')
  })

  it('a query ranks by words when embeddings cannot answer', async () => {
    const r = await lookupPictures({ query: 'keeper waves' }, { userId: 'u' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.text).toContain('1 of 1 picture matching "keeper waves":')
    expect(r.text).toContain('pic-album')
    expect(r.text).toContain('could not be searched by meaning, only by their words')
  })

  it('says so beside "No pictures" too', async () => {
    const r = await lookupPictures({ query: 'zeppelin' }, { userId: 'u' })
    expect(r.ok && r.text).toMatch(/^No pictures matching "zeppelin"\.\n\(the pictures could not be searched by meaning/)
  })

  it('an unknown owner says so', async () => {
    const r = await lookupPictures({ owner: 'Nobody' }, { userId: 'u' })
    expect(r).toEqual({ ok: false, error: 'No character matches "Nobody". For the operator\'s own pictures pass owner "operator".' })
  })

  it('place "chat" needs a conversation', async () => {
    const r = await lookupPictures({ place: 'chat' }, { userId: 'u' })
    expect(r.ok).toBe(false)
  })

  it('a source that fails is reported and the rest still answer', async () => {
    mockRolls.mockRejectedValueOnce(new Error('meta table unreadable'))
    const r = await lookupPictures({ owner: 'Mara' }, { userId: 'u' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.text).toContain("(Mara's Avatar Rolls could not be read (meta table unreadable).)")
    expect(r.text).toContain('pic-album')
  })
})
