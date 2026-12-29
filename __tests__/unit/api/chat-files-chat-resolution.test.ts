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
 * `files.linkedTo`). From Phase 9 the delete itself is `deleteStoredFile`'s,
 * by the link. From Phase 8 part 2 the tag action tags the link's meta only.
 * From Phase 11 the id is a link id: a retired `files.id` names nothing here.
 *
 * Refactor 5.1 S6.P26 (L357): a file attached from a store is filed for no
 * chat. The message that carries it ties it to its chat as well.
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

const mockDeleteStoredFile = jest.fn(async (..._args: unknown[]) => ({
  status: 'deleted' as const, linkId: 'x', mountPointId: 'mp-1', relativePath: 'a.png', dissociated: false,
}) as unknown)
jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: (...args: unknown[]) => mockDeleteStoredFile(...args),
}))

import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures'
import { DELETE, POST } from '@/server/routes/v1/chat-files/[id]/route'

const LINK_ID = '11111111-1111-4111-8111-111111111111'
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222'
const CHAT_ID = '33333333-3333-4333-8333-333333333333'
const GONE_CHAT_ID = '44444444-4444-4444-8444-444444444444'
const CHARACTER_ID = '55555555-5555-4555-8555-555555555555'
const RETIRED_ROW_ID = '66666666-6666-4666-8666-666666666666'

function request(method: 'DELETE' | 'POST', id = LINK_ID, action?: string, body?: unknown): any {
  const url = `http://localhost/api/v1/chat-files/${id}${action ? `?action=${action}` : ''}`
  return { url, method, json: async () => body }
}

const routeCtx = (id = LINK_ID) => ({ params: Promise.resolve({ id }) }) as any

/** A link filed for `subjects`, with meta carrying `tags`, attached to a message of each chat in `carriedIn`. */
function setup(subjects: string[], tags: string[] = [], carriedIn: string[] = []) {
  mockCtx = {
    user: { id: 'user-1' },
    repos: {
      docMountLinkAliases: {
        // A retired row id has an alias, but these doors never read it.
        findLinkIdByLegacyFileId: jest.fn(async (id: string) => (id === RETIRED_ROW_ID ? LINK_ID : null)),
      },
      docMountFileLinks: {
        findByIdWithContent: jest.fn(async (id: string) =>
          (id === LINK_ID ? { id: LINK_ID, mountPointId: 'mp-1', relativePath: 'chat/a.png' } : null)),
      },
      docMountLinkMeta: {
        findSubjectsByLinkIds: jest.fn(async (ids: readonly string[]) =>
          new Map(ids.includes(LINK_ID) ? [[LINK_ID, subjects]] : [])),
        findSubjectsByLinkIdsOrThrow: jest.fn(async (ids: readonly string[]) =>
          new Map(ids.includes(LINK_ID) ? [[LINK_ID, subjects]] : [])),
        findByLinkIds: jest.fn(async (ids: readonly string[]) =>
          new Map(ids.includes(LINK_ID) ? [[LINK_ID, { linkId: LINK_ID, category: 'IMAGE', source: 'UPLOADED', tags }]] : [])),
        findByLinkIdsOrThrow: jest.fn(async (ids: readonly string[]) =>
          new Map(ids.includes(LINK_ID) ? [[LINK_ID, { linkId: LINK_ID, category: 'IMAGE', source: 'UPLOADED', tags }]] : [])),
        addTag: jest.fn(async () => true),
        removeTag: jest.fn(async () => true),
      },
      chats: {
        findById: jest.fn(async (id: string) => (id === CHAT_ID ? { id: CHAT_ID } : null)),
        findByIds: jest.fn(async (ids: string[]) => ids.filter((id) => id === CHAT_ID).map((id) => ({ id }))),
        findAttachmentUses: jest.fn(async () => carriedIn.map((chatId) => ({ fileId: LINK_ID, chatId, messageId: MESSAGE_ID }))),
      },
      characters: {
        findById: jest.fn(async (id: string) => (id === CHARACTER_ID ? { id: CHARACTER_ID } : null)),
      },
    },
  }
}

describe('chat-files: which subject is the chat (#524)', () => {
  beforeEach(() => {
    mockDeleteStoredFile.mockClear()
  })

  it('DELETE removes the file, by its link, when a message id comes before the chat id', async () => {
    setup([MESSAGE_ID, CHAT_ID])

    const res: any = await DELETE(request('DELETE'), routeCtx())

    expect(res.status).toBe(200)
    expect(mockDeleteStoredFile).toHaveBeenCalledWith(LINK_ID, { dissociate: false, watchRemoval: expect.any(Function) }, mockCtx.repos)
  })

  it('DELETE answers 404 when no subject is a chat, and deletes nothing', async () => {
    setup([MESSAGE_ID, GONE_CHAT_ID])

    const res: any = await DELETE(request('DELETE'), routeCtx())

    expect(res.status).toBe(404)
    expect(mockDeleteStoredFile).not.toHaveBeenCalled()
  })

  it('DELETE answers FILE_HAS_ASSOCIATIONS while the file is attached, and passes dissociate=true on', async () => {
    setup([MESSAGE_ID, CHAT_ID])
    const associations = { characters: [], messages: [{ chatId: CHAT_ID, chatName: 'Tea', messageId: MESSAGE_ID }] }
    mockDeleteStoredFile.mockResolvedValueOnce({ status: 'in-use', linkId: LINK_ID, associations })

    const refused: any = await DELETE(request('DELETE'), routeCtx())
    expect(refused.status).toBe(400)
    expect((await refused.json()).details).toEqual({ code: 'FILE_HAS_ASSOCIATIONS', associations, filedForChats: [CHAT_ID] })

    const url = `http://localhost/api/v1/chat-files/${LINK_ID}?dissociate=true`
    const res: any = await DELETE({ url, method: 'DELETE' } as any, routeCtx())
    expect(res.status).toBe(200)
    expect(mockDeleteStoredFile).toHaveBeenLastCalledWith(LINK_ID, { dissociate: true, watchRemoval: expect.any(Function) }, mockCtx.repos)
  })

  it('the tag action finds the chat behind a message id and tags the link\'s meta', async () => {
    setup([MESSAGE_ID, CHAT_ID])

    const res: any = await POST(request('POST', LINK_ID, 'tag', { tagType: 'CHARACTER', tagId: CHARACTER_ID }), routeCtx())

    expect(res.status).toBe(200)
    expect(mockCtx.repos.docMountLinkMeta.addTag).toHaveBeenCalledTimes(1)
    expect(mockCtx.repos.docMountLinkMeta.addTag).toHaveBeenCalledWith(LINK_ID, CHARACTER_ID)
    expect(mockCtx.repos.docMountLinkMeta.removeTag).not.toHaveBeenCalled()
  })

  it('the tag action answers 404 when no subject is a chat', async () => {
    setup([MESSAGE_ID])

    const res: any = await POST(request('POST', LINK_ID, 'tag', { tagType: 'CHARACTER', tagId: CHARACTER_ID }), routeCtx())

    expect(res.status).toBe(404)
    expect(mockCtx.repos.docMountLinkMeta.addTag).not.toHaveBeenCalled()
  })

  it('the tag action leaves a tag the file already has alone', async () => {
    setup([CHAT_ID], [CHARACTER_ID])

    const res: any = await POST(request('POST', LINK_ID, 'tag', { tagType: 'CHARACTER', tagId: CHARACTER_ID }), routeCtx())

    expect(res.status).toBe(200)
    expect((await res.json()).data.alreadyTagged).toBe(true)
    expect(mockCtx.repos.docMountLinkMeta.addTag).not.toHaveBeenCalled()
  })
})

describe('chat-files: a file attached from a store, filed for no chat (L357)', () => {
  const associations = { characters: [], messages: [{ chatId: CHAT_ID, chatName: 'Tea', messageId: MESSAGE_ID }] }

  beforeEach(() => {
    mockDeleteStoredFile.mockClear()
    setup([], [], [CHAT_ID])
  })

  it('DELETE refuses it as in use, and says that it is no chat\'s own', async () => {
    mockDeleteStoredFile.mockResolvedValueOnce({ status: 'in-use', linkId: LINK_ID, associations })

    const res: any = await DELETE(request('DELETE'), routeCtx())

    expect(res.status).toBe(400)
    expect((await res.json()).details).toEqual({ code: 'FILE_HAS_ASSOCIATIONS', associations, filedForChats: [] })
  })

  it('DELETE removes it with dissociate=true', async () => {
    const url = `http://localhost/api/v1/chat-files/${LINK_ID}?dissociate=true`
    const res: any = await DELETE({ url, method: 'DELETE' } as any, routeCtx())

    expect(res.status).toBe(200)
    expect(mockCtx.repos.chats.findAttachmentUses).toHaveBeenCalledWith([LINK_ID])
    expect(mockDeleteStoredFile).toHaveBeenCalledWith(LINK_ID, { dissociate: true, watchRemoval: expect.any(Function) }, mockCtx.repos)
  })

  it('DELETE still answers 404 when the only message that carries it is of a chat that is gone', async () => {
    setup([GONE_CHAT_ID], [], [GONE_CHAT_ID])

    const res: any = await DELETE(request('DELETE'), routeCtx())

    expect(res.status).toBe(404)
    expect(mockDeleteStoredFile).not.toHaveBeenCalled()
  })

  // The repositories answer a failed read with a default unless strict failures are on.
  it.each<[string, (repos: any, fail: any) => void]>([
    ['its messages', (repos) => repos.chats.findAttachmentUses.mockImplementation(async () => { throw new Error('disk I/O error') })],
    ['its chats', (repos, fail) => repos.chats.findByIds.mockImplementation(fail([]))],
    ['the file itself', (repos, fail) => repos.docMountFileLinks.findByIdWithContent.mockImplementation(fail(null))],
  ])('DELETE answers a 500 and deletes nothing when %s cannot be read', async (_what, breakRead) => {
    breakRead(mockCtx.repos, (fallback: unknown) => async () => {
      if (strictRepositoryFailuresActive()) throw new Error('disk I/O error')
      return fallback
    })

    const res: any = await DELETE(request('DELETE'), routeCtx())

    expect(res.status).toBe(500)
    expect(mockDeleteStoredFile).not.toHaveBeenCalled()
  })

  it('the tag action follows the same rule', async () => {
    const res: any = await POST(request('POST', LINK_ID, 'tag', { tagType: 'CHARACTER', tagId: CHARACTER_ID }), routeCtx())

    expect(res.status).toBe(200)
    expect(mockCtx.repos.docMountLinkMeta.addTag).toHaveBeenCalledWith(LINK_ID, CHARACTER_ID)
  })

  it('the tag action fails, and does not say there is no such file, when the meta cannot be read', async () => {
    // As the repository fails: the ordinary read answers empty, the strict one throws.
    mockCtx.repos.docMountLinkMeta.findByLinkIds.mockImplementation(async () => new Map())
    mockCtx.repos.docMountLinkMeta.findByLinkIdsOrThrow.mockImplementation(async () => { throw new Error('disk I/O error') })

    // The middleware, mocked here, turns the throw into a 500.
    await expect(POST(request('POST', LINK_ID, 'tag', { tagType: 'CHARACTER', tagId: CHARACTER_ID }), routeCtx())).rejects.toThrow('disk I/O error')
    expect(mockCtx.repos.docMountLinkMeta.addTag).not.toHaveBeenCalled()
  })
})

describe('chat-files: a retired files.id names nothing (refactor 4.17 Phase 11)', () => {
  beforeEach(() => {
    mockDeleteStoredFile.mockClear()
    setup([CHAT_ID])
  })

  it('DELETE answers 404 and deletes nothing, reading no alias', async () => {
    const res: any = await DELETE(request('DELETE', RETIRED_ROW_ID), routeCtx(RETIRED_ROW_ID))

    expect(res.status).toBe(404)
    expect(mockDeleteStoredFile).not.toHaveBeenCalled()
    expect(mockCtx.repos.docMountLinkAliases.findLinkIdByLegacyFileId).not.toHaveBeenCalled()
  })

  it('the tag action answers 404 and tags nothing', async () => {
    const res: any = await POST(
      request('POST', RETIRED_ROW_ID, 'tag', { tagType: 'CHARACTER', tagId: CHARACTER_ID }),
      routeCtx(RETIRED_ROW_ID),
    )

    expect(res.status).toBe(404)
    expect(mockCtx.repos.docMountLinkMeta.addTag).not.toHaveBeenCalled()
  })
})
