/**
 * `deleteStoredFile` (refactor 4.17 file identity spec §5.8): the one door
 * every stored-file delete goes through.
 *
 *  - It asks what uses the file first (portraits, overrides, attachments the
 *    file is filed for) and, without `dissociate`, deletes nothing and answers
 *    the uses.
 *  - With `dissociate` it deletes the file, then takes it out of those uses. A
 *    delete the store refuses or fails leaves every use as it was (#1139).
 *  - It deletes the link it is named, through the store's delete, by path; a
 *    second link to the same bytes (an album keep, a copy) is a different
 *    link and stays. Associations are asked over the link id alone (every
 *    reference holds a link id), and no `files` row is read or deleted.
 *  - `deleteStoredFiles` (a recursive folder delete) does the same for several
 *    files at once, asking about their uses once.
 *  - `deleteStoreFileAtPath` (the store browser's delete) sends an indexed
 *    file through the door and an unindexed one to the store's own delete.
 *
 * The store is an in-memory stand-in: `file-ops.deleteFile` removes the link
 * at a path, and the content goes only when no link holds it, as
 * `removeLinkTx` / `gcOrphanedFileRow` do.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

jest.mock('@/lib/files/thumbnail-utils', () => ({
  canGenerateThumbnail: (mime: string) => mime.startsWith('image/'),
  cleanupThumbnails: jest.fn(async () => undefined),
}))

const mockDeleteFile = jest.fn()
jest.mock('@/lib/mount-index/file-ops', () => ({
  deleteFile: (...args: unknown[]) => mockDeleteFile(...args),
}))

let mockRepos: any
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => mockRepos,
}))

import { deleteStoredFile, deleteStoredFiles, deleteStoreFileAtPath } from '@/lib/files/delete-stored-file'
import { cleanupThumbnails } from '@/lib/files/thumbnail-utils'
import { randomUUID } from 'crypto'
import { characterRows } from '../../../helpers/character-rows'
import { fakeRepositories } from '../../../helpers/fake-repositories'

interface Link {
  id: string
  fileId: string
  mountPointId: string
  relativePath: string
  fileName: string
  originalFileName: string | null
  originalMimeType: string | null
  sha256: string
  fileSizeBytes: number
}

const T = '2026-12-01T00:00:00.000Z'

function link(id: string, relativePath: string, fileId = 'content-1', mountPointId = 'mp-uploads'): Link {
  return {
    id,
    fileId,
    mountPointId,
    relativePath,
    fileName: relativePath.split('/').pop()!,
    originalFileName: null,
    originalMimeType: 'image/webp',
    sha256: 'a'.repeat(64),
    fileSizeBytes: 10,
  }
}

function setup(opts: {
  links: Link[]
  subjects?: Record<string, string[]>
  characters?: Array<{ id: string; name: string; defaultImageId: string | null; avatarOverrides: Array<{ chatId: string; imageId: string }> }>
  messages?: Array<{ id: string; type: string; content: string; attachments: string[] }>
}) {
  const links = new Map(opts.links.map((l) => [l.id, l]))
  const contents = new Set(opts.links.map((l) => l.fileId))
  const subjects = new Map(Object.entries(opts.subjects ?? {}))
  const characters = opts.characters ?? []
  const messages = opts.messages ?? []
  const subjectsNow = (ids: readonly string[]) => new Map(ids.filter((id) => subjects.has(id)).map((id) => [id, subjects.get(id)!]))

  mockDeleteFile.mockReset()
  mockDeleteFile.mockImplementation(async ({ mountPointId, relativePath }: { mountPointId: string; relativePath: string }) => {
    const target = Array.from(links.values()).find((l) => l.mountPointId === mountPointId && l.relativePath === relativePath)
    if (!target) return { deleted: false, mountPointId, path: relativePath }
    links.delete(target.id)
    subjects.delete(target.id)
    // The content goes only with its last link.
    if (!Array.from(links.values()).some((l) => l.fileId === target.fileId)) contents.delete(target.fileId)
    return { deleted: true, mountPointId, path: relativePath }
  })

  mockRepos = {
    docMountPoints: { findById: jest.fn(async (id: string) => ({ id, mountType: 'database', basePath: '' })) },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => links.get(id) ?? null),
      findByIdsWithContentOrThrow: jest.fn(async (ids: string[]) => ids.map((id) => links.get(id)).filter(Boolean)),
      findByMountPointAndPath: jest.fn(async (mp: string, p: string) =>
        Array.from(links.values()).find((l) => l.mountPointId === mp && l.relativePath === p) ?? null),
      removeSubjects: jest.fn(async (id: string) => {
        const had = subjects.get(id)?.length ?? 0
        subjects.delete(id)
        return had
      }),
    },
    docMountLinkMeta: {
      findSubjectsByLinkIds: jest.fn(async (ids: readonly string[]) => subjectsNow(ids)),
      findSubjectsByLinkIdsOrThrow: jest.fn(async (ids: readonly string[]) => subjectsNow(ids)),
    },
    characters: {
      findPictureUsers: jest.fn(async (ids: readonly string[]) => characters.flatMap((c) => {
        const use = (linkId: string, usage: string) => ({ linkId, characterId: c.id, name: c.name, usage })
        return [
          ...ids.filter((id) => id === c.defaultImageId).map((id) => use(id, 'default')),
          ...ids.filter((id) => c.avatarOverrides.some((o) => o.imageId === id)).map((id) => use(id, 'override')),
        ]
      })),
      findByIdRaw: jest.fn(async (id: string) => characters.find((c) => c.id === id) ?? null),
      update: jest.fn(async (id: string, patch: Record<string, unknown>) => {
        const c = characters.find((x) => x.id === id)
        if (c) Object.assign(c, patch)
        return c
      }),
    },
    chats: {
      findAll: jest.fn(async () => [{ id: 'chat-1', title: 'Tea at the Orangery' }]),
      getMessages: jest.fn(async () => messages),
      updateMessage: jest.fn(async (_chatId: string, messageId: string, patch: Record<string, unknown>) => {
        const m = messages.find((x) => x.id === messageId)
        return m ? Object.assign(m, patch) : null
      }),
    },
  }
  return { links, contents, subjects, characters, messages }
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('deleteStoredFile', () => {
  it('answers not-found for an id that names no link, and deletes nothing', async () => {
    setup({ links: [] })
    expect(await deleteStoredFile('link-none', {}, mockRepos)).toEqual({ status: 'not-found' })
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it('refuses a file in use without dissociate, naming the uses, and deletes nothing', async () => {
    const state = setup({
      links: [link('link-1', 'chat/map.webp')],
      subjects: { 'link-1': ['msg-1'] },
      characters: [{ id: 'char-1', name: 'Ottoline', defaultImageId: 'link-1', avatarOverrides: [] }],
      messages: [{ id: 'msg-1', type: 'message', content: 'Here is the map.', attachments: ['link-1'] }],
    })

    const result = await deleteStoredFile('link-1', {}, mockRepos)

    expect(result).toEqual({
      status: 'in-use',
      linkId: 'link-1',
      associations: {
        characters: [{ id: 'char-1', name: 'Ottoline', usage: 'default' }],
        messages: [{ chatId: 'chat-1', chatName: 'Tea at the Orangery', messageId: 'msg-1' }],
      },
    })
    expect(mockDeleteFile).not.toHaveBeenCalled()
    expect(state.links.has('link-1')).toBe(true)
    expect(state.characters[0].defaultImageId).toBe('link-1')
  })

  it('with dissociate, deletes the link, then takes the file out of its uses', async () => {
    const state = setup({
      links: [link('link-1', 'chat/map.webp')],
      subjects: { 'link-1': ['msg-1'] },
      characters: [
        { id: 'char-1', name: 'Ottoline', defaultImageId: 'link-1', avatarOverrides: [{ chatId: 'chat-1', imageId: 'link-1' }] },
      ],
      messages: [{ id: 'msg-1', type: 'message', content: 'Here is the map.', attachments: ['link-1', 'link-keep'] }],
    })
    const order: string[] = []
    mockRepos.characters.update.mockImplementation(async () => {
      order.push('dissociate')
    })
    const afterRemove = jest.fn(async () => {
      order.push('afterRemove')
    })
    const realDeleteFile = mockDeleteFile.getMockImplementation()!
    mockDeleteFile.mockImplementation(async (input: unknown) => {
      order.push('delete')
      return realDeleteFile(input)
    })

    const result = await deleteStoredFile('link-1', { dissociate: true, afterRemove }, mockRepos)

    expect(result).toMatchObject({ status: 'deleted', linkId: 'link-1', dissociated: true })
    expect(state.messages[0]).toMatchObject({
      attachments: ['link-keep'],
      content: expect.stringContaining('[Attachment "map.webp" deleted'),
    })
    expect(mockRepos.characters.update).toHaveBeenCalledWith('char-1', { defaultImageId: null })
    expect(mockRepos.characters.update).toHaveBeenCalledWith('char-1', { avatarOverrides: [] })
    expect(mockRepos.docMountFileLinks.removeSubjects).toHaveBeenCalledWith('link-1')
    expect(mockDeleteFile).toHaveBeenCalledWith({ mountPointId: 'mp-uploads', relativePath: 'chat/map.webp' })
    expect(state.links.has('link-1')).toBe(false)
    // The link goes, then its uses are cleared, then the caller's own step.
    expect(order).toEqual(['delete', 'dissociate', 'dissociate', 'afterRemove'])
    expect(cleanupThumbnails).toHaveBeenCalledWith('link-1', 'a'.repeat(64))
  })

  it('leaves every use as it was when the store fails the delete (#1139)', async () => {
    const state = setup({
      links: [link('link-1', 'portraits/elspeth.webp')],
      subjects: { 'link-1': ['chat-1'] },
      characters: [
        { id: 'char-1', name: 'Elspeth Varrow', defaultImageId: 'link-1', avatarOverrides: [{ chatId: 'chat-1', imageId: 'link-1' }] },
      ],
      messages: [{ id: 'msg-1', type: 'message', content: 'My likeness.', attachments: ['link-1'] }],
    })
    mockDeleteFile.mockRejectedValue(new Error('EACCES: permission denied'))
    const afterRemove = jest.fn(async () => undefined)

    await expect(deleteStoredFile('link-1', { dissociate: true, afterRemove }, mockRepos)).rejects.toThrow('EACCES')

    expect(state.characters[0]).toMatchObject({
      defaultImageId: 'link-1', avatarOverrides: [{ chatId: 'chat-1', imageId: 'link-1' }],
    })
    expect(state.messages[0]).toMatchObject({ content: 'My likeness.', attachments: ['link-1'] })
    expect(state.subjects.get('link-1')).toEqual(['chat-1'])
    expect(afterRemove).not.toHaveBeenCalled()
  })

  it('clears the uses of a file that was gone before its delete reached it', async () => {
    const state = setup({
      links: [link('link-1', 'portraits/elspeth.webp')],
      characters: [{ id: 'char-1', name: 'Elspeth Varrow', defaultImageId: 'link-1', avatarOverrides: [] }],
    })
    mockDeleteFile.mockImplementation(async () => {
      state.links.delete('link-1')
      return { deleted: false, mountPointId: 'mp-uploads', path: 'portraits/elspeth.webp' }
    })

    expect(await deleteStoredFile('link-1', { dissociate: true }, mockRepos)).toEqual({ status: 'not-found' })
    expect(state.characters[0].defaultImageId).toBeNull()
  })

  it('deletes a file moved from under its delete at its new path', async () => {
    const state = setup({
      links: [link('link-1', 'portraits/elspeth.webp')],
      characters: [{ id: 'char-1', name: 'Elspeth Varrow', defaultImageId: 'link-1', avatarOverrides: [] }],
    })
    mockDeleteFile.mockImplementationOnce(async () => {
      state.links.set('link-1', link('link-1', 'portraits/renamed.webp'))
      return { deleted: false, mountPointId: 'mp-uploads', path: 'portraits/elspeth.webp' }
    })

    expect(await deleteStoredFile('link-1', { dissociate: true }, mockRepos))
      .toMatchObject({ status: 'deleted', relativePath: 'portraits/renamed.webp' })
    expect(state.links.size).toBe(0)
    expect(state.characters[0].defaultImageId).toBeNull()
  })

  it('keeps the uses, and says so, when the file is still there or its link cannot be read', async () => {
    const inUse = () => setup({
      links: [link('link-1', 'portraits/elspeth.webp')],
      characters: [{ id: 'char-1', name: 'Elspeth Varrow', defaultImageId: 'link-1', avatarOverrides: [] }],
    })
    const kept = inUse()
    mockDeleteFile.mockResolvedValue({ deleted: false, mountPointId: 'mp-uploads', path: 'portraits/elspeth.webp' })
    await expect(deleteStoredFile('link-1', { dissociate: true }, mockRepos)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(kept.characters[0].defaultImageId).toBe('link-1')

    const unread = inUse()
    mockRepos.docMountFileLinks.findByIdsWithContentOrThrow.mockRejectedValue(new Error('disk I/O error'))
    await expect(deleteStoredFile('link-1', { dissociate: true }, mockRepos)).rejects.toThrow('disk I/O error')
    expect(unread.characters[0].defaultImageId).toBe('link-1')
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it('deletes an unused link and clears its thumbnails by the link id', async () => {
    const state = setup({ links: [link('link-1', 'photos/kept.webp')] })

    const result = await deleteStoredFile('link-1', {}, mockRepos)

    expect(result).toEqual({
      status: 'deleted', linkId: 'link-1', mountPointId: 'mp-uploads', relativePath: 'photos/kept.webp', dissociated: false,
    })
    expect(state.links.has('link-1')).toBe(false)
    expect(cleanupThumbnails).toHaveBeenCalledWith('link-1', 'a'.repeat(64))
  })

  it('deletes only the link it is named; a second link to the same bytes stays', async () => {
    const state = setup({
      links: [
        link('link-roll', 'images/history/roll.webp', 'content-shared', 'mp-vault'),
        link('link-album', 'photos/roll.webp', 'content-shared', 'mp-vault'),
      ],
    })

    const result = await deleteStoredFile('link-roll', {}, mockRepos)

    expect(result).toMatchObject({ status: 'deleted', linkId: 'link-roll' })
    expect(state.links.has('link-roll')).toBe(false)
    expect(state.links.has('link-album')).toBe(true)
    // The bytes stay while the other link holds them.
    expect(state.contents.has('content-shared')).toBe(true)
    expect(mockDeleteFile).toHaveBeenCalledTimes(1)
  })

  it('deletes a link moved to another store where it now is', async () => {
    const state = setup({
      links: [link('link-moved', 'notes/plan.webp', 'content-1', 'mp-project')],
    })

    const result = await deleteStoredFile('link-moved', {}, mockRepos)

    expect(result).toMatchObject({ status: 'deleted', mountPointId: 'mp-project' })
    expect(mockDeleteFile).toHaveBeenCalledWith({ mountPointId: 'mp-project', relativePath: 'notes/plan.webp' })
    expect(state.links.size).toBe(0)
  })

  it('asks for associations by the link id alone', async () => {
    setup({
      links: [link('link-1', 'chat/a.webp')],
      // A use under some other id (a retired row id) is not this link's.
      characters: [{ id: 'char-1', name: 'Ottoline', defaultImageId: 'row-old', avatarOverrides: [] }],
    })

    const result = await deleteStoredFile('link-1', {}, mockRepos)

    expect(result).toMatchObject({ status: 'deleted', linkId: 'link-1' })
    expect(mockRepos.characters.findPictureUsers).toHaveBeenCalledWith(['link-1'])
  })

  it('answers not-found when the link was gone before the store delete reached it', async () => {
    const state = setup({ links: [link('link-1', 'chat/a.webp')] })
    mockDeleteFile.mockImplementation(async () => {
      state.links.delete('link-1')
      return { deleted: false, mountPointId: 'mp-uploads', path: 'chat/a.webp' }
    })

    expect(await deleteStoredFile('link-1', {}, mockRepos)).toEqual({ status: 'not-found' })
    expect(cleanupThumbnails).not.toHaveBeenCalled()
  })
})

describe('deleteStoredFiles', () => {
  const inUse = () =>
    setup({
      links: [
        link('link-1', 'Trip/portrait.webp', 'content-1'),
        link('link-2', 'Trip/map.webp', 'content-2'),
        link('link-3', 'Trip/spare.webp', 'content-3'),
      ],
      subjects: { 'link-2': ['chat-1'], 'link-3': ['chat-1'] },
      characters: [{ id: 'char-1', name: 'Ottoline', defaultImageId: 'link-1', avatarOverrides: [] }],
      messages: [{ id: 'msg-1', type: 'message', content: 'Here is the map.', attachments: ['link-2', 'link-keep'] }],
    })
  const IDS = ['link-1', 'link-2', 'link-3']

  it('refuses them all when one is in use, naming every use, and deletes nothing', async () => {
    const state = inUse()

    expect(await deleteStoredFiles(IDS, {}, mockRepos)).toEqual({
      status: 'in-use',
      associations: {
        characters: [{ id: 'char-1', name: 'Ottoline', usage: 'default' }],
        messages: [{ chatId: 'chat-1', chatName: 'Tea at the Orangery', messageId: 'msg-1' }],
      },
    })
    expect(mockDeleteFile).not.toHaveBeenCalled()
    expect(state.links.size).toBe(3)
    expect(state.characters[0].defaultImageId).toBe('link-1')
  })

  it('with dissociate, takes each out of its uses and deletes it, reading every chat only once', async () => {
    const state = inUse()

    expect(await deleteStoredFiles(IDS, { dissociate: true }, mockRepos)).toEqual({ status: 'deleted', deleted: 3, dissociated: true })

    expect(state.links.size).toBe(0)
    expect(state.characters[0].defaultImageId).toBeNull()
    expect(state.messages[0].attachments).toEqual(['link-keep'])
    expect(state.messages[0].content).toContain('[Attachment "map.webp" deleted')
    expect(state.messages[0].content).not.toContain('spare.webp')
    expect(mockRepos.chats.findAll).toHaveBeenCalledTimes(1)
    expect(jest.mocked(cleanupThumbnails).mock.calls.map(([id]) => id)).toEqual(IDS)
  })

  it.each([[false], [true]])('looks characters up as often for 50 files as for 2 (dissociate: %s) (#1031)', async (dissociate) => {
    const lookups = async (count: number) => {
      const ids = Array.from({ length: count }, (_, i) => `link-${i}`)
      setup({
        links: ids.map((id) => link(id, `Avatars/${id}.webp`, `content-${id}`)),
        // In use only when the uses may be cleared, so both runs delete every file.
        characters: dissociate
          ? [{ id: 'char-1', name: 'Ottoline', defaultImageId: null, avatarOverrides: ids.map((id) => ({ chatId: `chat-${id}`, imageId: id })) }]
          : [],
      })
      expect(await deleteStoredFiles(ids, { dissociate }, mockRepos)).toMatchObject({ status: 'deleted', deleted: count })
      return mockRepos.characters.findPictureUsers.mock.calls.length
    }
    expect(await lookups(50)).toBe(await lookups(2))
  })

  it('clears a portrait and many overrides together, in one update for each field, and keeps the rest', async () => {
    const state = setup({
      links: [link('link-1', 'Trip/a.webp'), link('link-2', 'Trip/b.webp', 'content-2'), link('link-3', 'Trip/c.webp', 'content-3')],
      characters: [{
        id: 'char-1',
        name: 'Ottoline',
        defaultImageId: 'link-1',
        avatarOverrides: [
          { chatId: 'chat-1', imageId: 'link-2' },
          { chatId: 'chat-2', imageId: 'link-keep' },
          { chatId: 'chat-3', imageId: 'link-3' },
        ],
      }],
    })

    await deleteStoredFiles(IDS, { dissociate: true }, mockRepos)

    expect(state.characters[0]).toMatchObject({ defaultImageId: null, avatarOverrides: [{ chatId: 'chat-2', imageId: 'link-keep' }] })
    expect(mockRepos.characters.update).toHaveBeenCalledTimes(2)
    expect(state.links.size).toBe(0)
  })

  it('stopped part-way, clears the uses of the files that went and keeps those of the rest (#1139)', async () => {
    const state = setup({
      links: [link('link-1', 'Trip/a.webp'), link('link-2', 'Trip/b.webp', 'content-2'), link('link-3', 'Trip/c.webp', 'content-3')],
      subjects: { 'link-1': ['chat-1'], 'link-2': ['chat-1'] },
      characters: [
        { id: 'char-1', name: 'Ottoline', defaultImageId: 'link-1', avatarOverrides: [{ chatId: 'chat-3', imageId: 'link-3' }] },
        { id: 'char-2', name: 'Elspeth Varrow', defaultImageId: 'link-2', avatarOverrides: [] },
      ],
      messages: [{ id: 'msg-1', type: 'message', content: 'Two views.', attachments: ['link-1', 'link-2'] }],
    })
    const realDeleteFile = mockDeleteFile.getMockImplementation()!
    mockDeleteFile.mockImplementation(async (input: { relativePath: string }) => {
      if (input.relativePath === 'Trip/b.webp') throw new Error('EACCES: permission denied')
      return realDeleteFile(input)
    })

    await expect(deleteStoredFiles(IDS, { dissociate: true }, mockRepos)).rejects.toThrow('EACCES')

    expect(Array.from(state.links.keys())).toEqual(['link-2', 'link-3'])
    expect(state.characters[0]).toMatchObject({ defaultImageId: null, avatarOverrides: [{ chatId: 'chat-3', imageId: 'link-3' }] })
    expect(state.characters[1].defaultImageId).toBe('link-2')
    expect(state.messages[0].attachments).toEqual(['link-2'])
    expect(state.messages[0].content).not.toContain('b.webp')
    expect(state.subjects.get('link-2')).toEqual(['chat-1'])
  })

  it('keeps a file moved elsewhere while the uses were read, and its uses', async () => {
    const state = setup({
      links: [link('link-1', 'Trip/a.webp'), link('link-2', 'Trip/b.webp', 'content-2')],
      characters: [
        { id: 'char-1', name: 'Ottoline', defaultImageId: 'link-1', avatarOverrides: [] },
        { id: 'char-2', name: 'Elspeth Varrow', defaultImageId: 'link-2', avatarOverrides: [] },
      ],
    })
    mockRepos.docMountLinkMeta.findSubjectsByLinkIds.mockImplementationOnce(async () => {
      state.links.set('link-1', link('link-1', 'Kept/a.webp'))
      return new Map()
    })

    expect(await deleteStoredFiles(['link-1', 'link-2'], { dissociate: true }, mockRepos)).toMatchObject({ deleted: 1 })
    expect(Array.from(state.links.values())).toEqual([expect.objectContaining({ id: 'link-1', relativePath: 'Kept/a.webp' })])
    expect(state.characters.map((c) => c.defaultImageId)).toEqual(['link-1', null])
  })

  it('deletes files nothing uses without dissociating, and counts only what went', async () => {
    const state = setup({ links: [link('link-1', 'Trip/a.webp'), link('link-2', 'Trip/b.webp', 'content-2')] })

    expect(await deleteStoredFiles(['link-1', 'link-2', 'link-gone'], {}, mockRepos)).toEqual({
      status: 'deleted', deleted: 2, dissociated: false,
    })
    expect(state.links.size).toBe(0)
    expect(mockRepos.docMountFileLinks.removeSubjects).not.toHaveBeenCalled()
  })

  it('fails when the files cannot be read, instead of finding none and going on', async () => {
    setup({ links: [link('link-1', 'Trip/a.webp')] })
    mockRepos.docMountFileLinks.findByIdsWithContentOrThrow.mockRejectedValue(new Error('disk I/O error'))
    await expect(deleteStoredFiles(['link-1'], {}, mockRepos)).rejects.toThrow('disk I/O error')
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it('has nothing to do for no files', async () => {
    setup({ links: [] })
    expect(await deleteStoredFiles([], {}, mockRepos)).toEqual({ status: 'deleted', deleted: 0, dissociated: false })
    expect(mockRepos.docMountFileLinks.findByIdsWithContentOrThrow).not.toHaveBeenCalled()
  })
})

describe('deleteStoreFileAtPath', () => {
  it('sends an indexed file through the door, association check included', async () => {
    setup({
      links: [link('link-1', 'photos/portrait.webp', 'content-1', 'mp-vault')],
      characters: [{ id: 'char-1', name: 'Ottoline', defaultImageId: 'link-1', avatarOverrides: [] }],
    })

    const refused = await deleteStoreFileAtPath('mp-vault', 'photos/portrait.webp', {}, mockRepos)
    expect(refused).toMatchObject({ status: 'in-use', linkId: 'link-1' })
    expect(mockDeleteFile).not.toHaveBeenCalled()

    const done = await deleteStoreFileAtPath('mp-vault', 'photos/portrait.webp', { dissociate: true }, mockRepos)
    expect(done).toMatchObject({ status: 'deleted', linkId: 'link-1', dissociated: true })
  })

  it.each(['./photos/portrait.webp', '/photos//portrait.webp', 'photos\\portrait.webp'])('finds the link however the path is spelt: %s', async (typed) => {
    setup({
      links: [link('link-1', 'photos/portrait.webp', 'content-1', 'mp-vault')],
      characters: [{ id: 'char-1', name: 'Ottoline', defaultImageId: 'link-1', avatarOverrides: [] }],
    })
    expect(await deleteStoreFileAtPath('mp-vault', typed, {}, mockRepos)).toMatchObject({ status: 'in-use', linkId: 'link-1' })
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it('refuses a path that leaves the store', async () => {
    setup({ links: [] })
    await expect(deleteStoreFileAtPath('mp-vault', '../elsewhere.webp', {}, mockRepos)).rejects.toMatchObject({ code: 'INVALID_PATH' })
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it('sends a file the index does not hold to the store\'s own delete', async () => {
    setup({ links: [] })
    mockDeleteFile.mockResolvedValue({ deleted: true, mountPointId: 'mp-disk', path: 'loose.txt' })

    const result = await deleteStoreFileAtPath('mp-disk', 'loose.txt', {}, mockRepos)

    expect(result).toEqual({ status: 'deleted-unindexed', mountPointId: 'mp-disk', relativePath: 'loose.txt' })
    expect(mockDeleteFile).toHaveBeenCalledWith({ mountPointId: 'mp-disk', relativePath: 'loose.txt' })
  })
})

/**
 * What uses a file is asked before it is deleted, so an answer no read gave
 * must not let it go (refactor 5.1, S1.P2).
 */
describe('a file whose uses cannot be read', () => {
  const PORTRAIT = randomUUID()
  let rows: ReturnType<typeof characterRows>

  /** A stored portrait, with the characters' own table under it. */
  function inUse() {
    const state = setup({
      links: [link(PORTRAIT, 'portraits/ottoline.webp')],
      subjects: { [PORTRAIT]: ['chat-1'] },
      messages: [{ id: 'msg-1', type: 'message', content: 'My likeness.', attachments: [PORTRAIT] }],
    })
    mockRepos.characters = rows.stubs
    mockRepos.docMountDocuments = { findManyByMountPointsAndPath: async () => [], findManyByMountPointsInFolder: async () => [] }
    return state
  }

  /** The real read, over a database that does not answer. */
  function failing(repo: 'chats' | 'docMountLinkMeta' | 'docMountFileLinks', method: string) {
    const fake = fakeRepositories()
    fake.failReads(repo, method as never)
    mockRepos[repo][method] = (...args: unknown[]) => (fake.container[repo] as any)[method](...args)
  }

  beforeEach(() => { rows = characterRows() })
  afterEach(() => rows.close())

  const doors = {
    one: (dissociate: boolean) => deleteStoredFile(PORTRAIT, { dissociate }, mockRepos),
    several: (dissociate: boolean) => deleteStoredFiles([PORTRAIT], { dissociate }, mockRepos),
    'by path': (dissociate: boolean) => deleteStoreFileAtPath('mp-uploads', 'portraits/ottoline.webp', { dissociate }, mockRepos),
  }
  const DOORS = Object.keys(doors) as Array<keyof typeof doors>

  it.each(DOORS)('L011: the portrait of a character whose vault cannot be read is in use (%s)', async (door) => {
    const state = inUse()
    state.subjects.clear()
    const id = rows.add({ name: 'Ottoline', defaultImageId: PORTRAIT, vaultId: randomUUID() })

    expect(await doors[door](false)).toMatchObject({
      status: 'in-use', associations: { characters: [{ id, name: 'Ottoline', usage: 'default' }], messages: [] },
    })
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it.each(DOORS)('L014: nothing is deleted when the characters cannot be read (%s)', async (door) => {
    inUse().subjects.clear()
    rows.add({ name: 'Ottoline', defaultImageId: PORTRAIT })
    rows.breakReads()
    await expect(doors[door](false)).rejects.toThrow('no such table')
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it.each(DOORS.flatMap((door) => [
    [door, 'docMountLinkMeta', 'findSubjectsByLinkIds'],
    [door, 'chats', 'findAll'],
    [door, 'chats', 'getMessages'],
  ] as const))('L014: nothing is deleted when what it is filed for cannot be read (%s, %s.%s)', async (door, repo, method) => {
    const state = inUse()
    failing(repo, method)
    for (const dissociate of [false, true]) {
      await expect(doors[door](dissociate)).rejects.toThrow('disk I/O error')
    }
    expect(mockDeleteFile).not.toHaveBeenCalled()
    expect(state.messages[0].attachments).toEqual([PORTRAIT])
  })

  it('L014: the subjects a forced delete takes with it are read strictly, after the uses were', async () => {
    const state = inUse()
    // The first read answers; the second one, for the dissociation, fails.
    const answers = mockRepos.docMountLinkMeta.findSubjectsByLinkIds
    const fake = fakeRepositories()
    fake.failReads('docMountLinkMeta', 'findSubjectsByLinkIds', 'findSubjectsByLinkIdsOrThrow')
    let asked = 0
    const once = (method: 'findSubjectsByLinkIds' | 'findSubjectsByLinkIdsOrThrow') => async (ids: string[]) =>
      (asked++ === 0 ? answers(ids) : fake.container.docMountLinkMeta[method](ids))
    mockRepos.docMountLinkMeta = {
      findSubjectsByLinkIds: once('findSubjectsByLinkIds'), findSubjectsByLinkIdsOrThrow: once('findSubjectsByLinkIdsOrThrow'),
    }

    await expect(deleteStoredFile(PORTRAIT, { dissociate: true }, mockRepos)).rejects.toThrow('disk I/O error')
    expect(state.links.has(PORTRAIT)).toBe(true)
    expect(state.messages[0].attachments).toEqual([PORTRAIT])
  })

  it('L014: a file whose index entry cannot be read is not deleted as one the index does not hold', async () => {
    inUse()
    failing('docMountFileLinks', 'findByMountPointAndPath')
    await expect(deleteStoreFileAtPath('mp-uploads', 'portraits/ottoline.webp', {}, mockRepos)).rejects.toThrow('disk I/O error')
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it('L014: a list of avatars that does not parse stops the delete and names the character', async () => {
    inUse()
    rows.add({ name: 'Barnaby', overrides: '[{"chatId":' })
    await expect(deleteStoredFile(PORTRAIT, { dissociate: true }, mockRepos)).rejects.toThrow('Barnaby')
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })
})
