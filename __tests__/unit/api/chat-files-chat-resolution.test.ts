/**
 * #524: DELETE /api/v1/chat-files/[id] and its `?action=tag` took the first
 * `linkedTo` entry that was 36 characters long (every UUID is) as the chat id.
 * `linkedTo` can hold message ids as well, so an attachment whose first link
 * was a message, or a chat since deleted, answered 401 — the wrong status in an
 * app with no login — and the file could not be removed.
 *
 * The route now tries each entry as a chat and uses the first that resolves;
 * when none does, it answers 404 for the chat. From refactor 4.17 Phase 8 the
 * entries are the subjects of the file's link (`doc_mount_link_subjects`, was
 * `files.linkedTo`); a row no link holds falls back to its own `linkedTo`.
 * From Phase 9 the delete itself is `deleteStoredFile`'s, by the link (a link
 * with no `files` row included); a row no link holds is deleted on its own.
 * From Phase 8 part 2 the tag action tags the link's meta only.
 */

import { describe, it, expect, beforeEach } from '@jest/globals'

let mockCtx: any

jest.mock('@/lib/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    child: jest.fn(() => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() })),
  },
}))

jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler: (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
    async (req: any, routeCtx: any) => handler(req, mockCtx, await routeCtx.params),
}))

const mockDeleteFile = jest.fn(async () => undefined)
jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { deleteFile: (...args: unknown[]) => mockDeleteFile(...(args as [])) },
}))

const actualStoredFileRef = jest.requireActual('@/lib/files/stored-file-ref')
const mockLinkIdForFileRow = jest.fn((...args: unknown[]) => actualStoredFileRef.linkIdForFileRow(...args))
jest.mock('@/lib/files/stored-file-ref', () => ({
  ...jest.requireActual('@/lib/files/stored-file-ref'),
  linkIdForFileRow: (...args: unknown[]) => mockLinkIdForFileRow(...args),
}))

const mockDeleteStoredFile = jest.fn(async (..._args: unknown[]) => ({
  status: 'deleted' as const, linkId: 'x', mountPointId: 'mp-1', relativePath: 'a.png', rowsDeleted: 1, dissociated: false,
}) as unknown)
jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: (...args: unknown[]) => mockDeleteStoredFile(...args),
}))

import { DELETE, POST } from '@/app/api/v1/chat-files/[id]/route'

const FILE_ID = '11111111-1111-4111-8111-111111111111'
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222'
const CHAT_ID = '33333333-3333-4333-8333-333333333333'
const GONE_CHAT_ID = '44444444-4444-4444-8444-444444444444'
const CHARACTER_ID = '55555555-5555-4555-8555-555555555555'

function request(method: 'DELETE' | 'POST', action?: string, body?: unknown): any {
  const url = `http://localhost/api/v1/chat-files/${FILE_ID}${action ? `?action=${action}` : ''}`
  return { url, nextUrl: new URL(url), method, json: async () => body }
}

const routeCtx = { params: Promise.resolve({ id: FILE_ID }) }

const SUBJECT_LINK_ID = '99999999-9999-4999-8999-999999999999'

/** A row whose link is filed for `subjects`; the row's own `linkedTo` is empty, so only the subjects count. */
function setup(subjects: string[]) {
  const fileEntry = { id: FILE_ID, linkedTo: [] as string[], tags: [], storageKey: 'files/a.png' }
  mockLinkIdForFileRow.mockReset()
  mockLinkIdForFileRow.mockImplementation(async () => SUBJECT_LINK_ID)
  mockCtx = {
    user: { id: 'user-1' },
    repos: {
      files: {
        findById: jest.fn(async (id: string) => (id === FILE_ID ? fileEntry : null)),
        // The route finds the row by its id or by the link id an attachment holds.
        findByIdOrMountLinkId: jest.fn(async (id: string) => (id === FILE_ID ? fileEntry : null)),
        delete: jest.fn(async () => true),
        addTag: jest.fn(async () => fileEntry),
      },
      docMountLinkAliases: {
        findLegacyFileIdsByLinkId: jest.fn(async () => [] as string[]),
        findLinkIdByLegacyFileId: jest.fn(async () => null),
      },
      // No link has the file's own id: the route reaches the link through the row.
      docMountFileLinks: {
        findByIdWithContent: jest.fn(async () => null),
      },
      docMountLinkMeta: {
        findSubjectsByLinkIds: jest.fn(async (ids: readonly string[]) =>
          new Map(ids.includes(SUBJECT_LINK_ID) ? [[SUBJECT_LINK_ID, subjects]] : [])),
        findByLinkIds: jest.fn(async (ids: readonly string[]) =>
          new Map(ids.includes(SUBJECT_LINK_ID) ? [[SUBJECT_LINK_ID, { linkId: SUBJECT_LINK_ID, category: 'IMAGE', source: 'UPLOADED', tags: [] }]] : [])),
        addTag: jest.fn(async () => true),
        removeTag: jest.fn(async () => true),
      },
      chats: {
        findById: jest.fn(async (id: string) => (id === CHAT_ID ? { id: CHAT_ID } : null)),
      },
      characters: {
        findById: jest.fn(async (id: string) => (id === CHARACTER_ID ? { id: CHARACTER_ID } : null)),
      },
    },
  }
}

describe('chat-files: which subject is the chat (#524)', () => {
  beforeEach(() => {
    mockDeleteFile.mockClear()
    mockDeleteStoredFile.mockClear()
  })

  it('DELETE removes the file, by its link, when a message id comes before the chat id', async () => {
    setup([MESSAGE_ID, CHAT_ID])

    const res: any = await DELETE(request('DELETE'), routeCtx as any)

    expect(res.status).toBe(200)
    expect(mockDeleteStoredFile).toHaveBeenCalledWith(SUBJECT_LINK_ID, { dissociate: false }, mockCtx.repos)
    // Nothing is deleted by its row: the door deletes the link and its rows.
    expect(mockCtx.repos.files.delete).not.toHaveBeenCalled()
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it('DELETE answers 404 when no subject is a chat, and deletes nothing', async () => {
    setup([MESSAGE_ID, GONE_CHAT_ID])

    const res: any = await DELETE(request('DELETE'), routeCtx as any)

    expect(res.status).toBe(404)
    expect(mockDeleteStoredFile).not.toHaveBeenCalled()
    expect(mockCtx.repos.files.delete).not.toHaveBeenCalled()
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it('DELETE answers FILE_HAS_ASSOCIATIONS while the file is attached, and passes dissociate=true on', async () => {
    setup([MESSAGE_ID, CHAT_ID])
    const associations = { characters: [], messages: [{ chatId: CHAT_ID, chatName: 'Tea', messageId: MESSAGE_ID }] }
    mockDeleteStoredFile.mockResolvedValueOnce({ status: 'in-use', linkId: SUBJECT_LINK_ID, associations })

    const refused: any = await DELETE(request('DELETE'), routeCtx as any)
    expect(refused.status).toBe(400)
    expect((await refused.json()).details).toEqual({ code: 'FILE_HAS_ASSOCIATIONS', associations })

    const url = `http://localhost/api/v1/chat-files/${FILE_ID}?dissociate=true`
    const res: any = await DELETE({ url, nextUrl: new URL(url), method: 'DELETE' } as any, routeCtx as any)
    expect(res.status).toBe(200)
    expect(mockDeleteStoredFile).toHaveBeenLastCalledWith(SUBJECT_LINK_ID, { dissociate: true }, mockCtx.repos)
  })

  it('DELETE works for a link no files row describes', async () => {
    setup([CHAT_ID])
    mockCtx.repos.docMountFileLinks.findByIdWithContent = jest.fn(async (id: string) =>
      (id === FILE_ID ? { id: FILE_ID, mountPointId: 'mp-1', relativePath: 'chat/a.png' } : null))
    mockCtx.repos.files.findByIdOrMountLinkId = jest.fn(async () => null)
    mockCtx.repos.docMountLinkMeta.findSubjectsByLinkIds = jest.fn(async () => new Map([[FILE_ID, [CHAT_ID]]]))

    const res: any = await DELETE(request('DELETE'), routeCtx as any)

    expect(res.status).toBe(200)
    expect(mockDeleteStoredFile).toHaveBeenCalledWith(FILE_ID, { dissociate: false }, mockCtx.repos)
    expect(mockCtx.repos.files.findByIdOrMountLinkId).not.toHaveBeenCalled()
  })

  it('the tag action finds the chat behind a message id', async () => {
    setup([MESSAGE_ID, CHAT_ID])

    const res: any = await POST(
      request('POST', 'tag', { tagType: 'CHARACTER', tagId: CHARACTER_ID }),
      routeCtx as any,
    )

    expect(res.status).toBe(200)
    expect(mockCtx.repos.docMountLinkMeta.addTag).toHaveBeenCalledWith(SUBJECT_LINK_ID, CHARACTER_ID)
    expect(mockCtx.repos.files.addTag).not.toHaveBeenCalled()
  })

  it('the tag action answers 404 when no subject is a chat', async () => {
    setup([MESSAGE_ID])

    const res: any = await POST(
      request('POST', 'tag', { tagType: 'CHARACTER', tagId: CHARACTER_ID }),
      routeCtx as any,
    )

    expect(res.status).toBe(404)
    expect(mockCtx.repos.docMountLinkMeta.addTag).not.toHaveBeenCalled()
    expect(mockCtx.repos.files.addTag).not.toHaveBeenCalled()
  })

  it('the tag action leaves a tag the file already has alone', async () => {
    setup([CHAT_ID])
    mockCtx.repos.docMountLinkMeta.findByLinkIds = jest.fn(async () =>
      new Map([[SUBJECT_LINK_ID, { linkId: SUBJECT_LINK_ID, category: 'IMAGE', source: 'UPLOADED', tags: [CHARACTER_ID] }]]))

    const res: any = await POST(request('POST', 'tag', { tagType: 'CHARACTER', tagId: CHARACTER_ID }), routeCtx as any)

    expect(res.status).toBe(200)
    expect((await res.json()).data.alreadyTagged).toBe(true)
    expect(mockCtx.repos.docMountLinkMeta.addTag).not.toHaveBeenCalled()
  })
})

describe('chat-files: a row no link holds keeps its own linkedTo', () => {
  beforeEach(() => {
    mockDeleteFile.mockClear()
    setup([])
    mockLinkIdForFileRow.mockImplementation(async () => null)
  })

  it('DELETE finds the chat in the row\'s linkedTo, reads no subjects, and deletes the row on its own', async () => {
    const row = await mockCtx.repos.files.findById(FILE_ID)
    row.linkedTo = [MESSAGE_ID, CHAT_ID]
    const res: any = await DELETE(request('DELETE'), routeCtx as any)
    expect(res.status).toBe(200)
    expect(mockCtx.repos.docMountLinkMeta.findSubjectsByLinkIds).not.toHaveBeenCalled()
    expect(mockDeleteStoredFile).not.toHaveBeenCalled()
    expect(mockCtx.repos.files.delete).toHaveBeenCalledWith(FILE_ID)
    expect(mockDeleteFile).toHaveBeenCalledTimes(1)
  })
})

describe('chat-files: a row written before 4.17, named by its alias link (#599)', () => {
  const LINK_ID = '66666666-6666-4666-8666-666666666666'
  const linkCtx = { params: Promise.resolve({ id: LINK_ID }) }

  beforeEach(() => {
    mockDeleteFile.mockClear()
    setup([CHAT_ID])
    // The row records no link and is not found by the link id; only its alias names it.
    mockCtx.repos.files.findByIdOrMountLinkId = jest.fn(async (id: string) =>
      id === FILE_ID ? mockCtx.repos.files.findById(id) : null)
    mockCtx.repos.docMountLinkAliases.findLegacyFileIdsByLinkId = jest.fn(async (id: string) =>
      id === LINK_ID ? [FILE_ID] : [])
  })

  it('DELETE finds the row through the alias and deletes its link through the door', async () => {
    mockDeleteStoredFile.mockClear()
    const res: any = await DELETE(request('DELETE'), linkCtx as any)

    expect(res.status).toBe(200)
    expect(mockDeleteStoredFile).toHaveBeenCalledTimes(1)
    expect(mockDeleteStoredFile).toHaveBeenCalledWith(SUBJECT_LINK_ID, { dissociate: false }, mockCtx.repos)
    expect(mockDeleteFile).not.toHaveBeenCalled()
  })

  it('the tag action tags the link of the row behind the alias, and not the row', async () => {
    const res: any = await POST(
      request('POST', 'tag', { tagType: 'CHARACTER', tagId: CHARACTER_ID }),
      linkCtx as any,
    )

    expect(res.status).toBe(200)
    expect(mockCtx.repos.docMountLinkMeta.addTag).toHaveBeenCalledWith(SUBJECT_LINK_ID, CHARACTER_ID)
    expect(mockCtx.repos.files.addTag).not.toHaveBeenCalled()
  })
})

describe('chat-files: the tag action tags the file\'s link meta (refactor 4.17 Phase 8 part 2)', () => {
  const LINK_ID = '77777777-7777-4777-8777-777777777777'
  const BLOB_ID = '88888888-8888-4888-8888-888888888888'

  beforeEach(() => {
    mockDeleteFile.mockClear()
    setup([CHAT_ID])
    // A row in a store, recording the link that holds its bytes.
    const storeRow = { id: FILE_ID, linkedTo: [CHAT_ID], tags: [], storageKey: `mount-blob:uploads:${BLOB_ID}`, mountLinkId: LINK_ID }
    mockCtx.repos.files.findByIdOrMountLinkId = jest.fn(async (id: string) => (id === FILE_ID || id === LINK_ID ? storeRow : null))
    mockCtx.repos.docMountBlobs = { findById: jest.fn(async (id: string) => (id === BLOB_ID ? { id, fileId: 'content-1' } : null)) }
    mockCtx.repos.docMountFileLinks = { findByFileId: jest.fn(async () => [{ id: LINK_ID }]), findByIdWithContent: jest.fn(async () => null) }
    mockCtx.repos.docMountLinkAliases.findLinkIdByLegacyFileId = jest.fn(async () => null)
    mockCtx.repos.docMountLinkMeta = {
      addTag: jest.fn(async () => true),
      removeTag: jest.fn(async () => true),
      findSubjectsByLinkIds: jest.fn(async (ids: readonly string[]) => new Map(ids.includes(LINK_ID) ? [[LINK_ID, [CHAT_ID]]] : [])),
      findByLinkIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.includes(LINK_ID) ? [[LINK_ID, { linkId: LINK_ID, category: 'IMAGE', source: 'UPLOADED', tags: [] }]] : [])),
    }
    // The real row-to-link answer: the recorded link, found through the blob.
    mockLinkIdForFileRow.mockImplementation((...args: unknown[]) => actualStoredFileRef.linkIdForFileRow(...args))
  })

  it('adds the character tag to the meta of the link that holds the file', async () => {
    const res: any = await POST(
      request('POST', 'tag', { tagType: 'CHARACTER', tagId: CHARACTER_ID }),
      routeCtx as any,
    )

    expect(res.status).toBe(200)
    expect(mockCtx.repos.files.addTag).not.toHaveBeenCalled()
    expect(mockCtx.repos.docMountLinkMeta.addTag).toHaveBeenCalledTimes(1)
    expect(mockCtx.repos.docMountLinkMeta.addTag).toHaveBeenCalledWith(LINK_ID, CHARACTER_ID)
    expect(mockCtx.repos.docMountLinkMeta.removeTag).not.toHaveBeenCalled()
  })
})
