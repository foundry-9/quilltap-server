/**
 * POST /api/v1/chats/[id]/messages/[messageId]?action=save-image
 *
 * The message toolbar's save takes the id the transcript lists beneath the
 * message. From refactor 4.17 Phase 8 the transcript lists the stored files
 * filed for the message (subjects of their links) by link id, so the guard
 * takes an id named by the message's `attachments` or a link filed for the
 * message, and refuses anything else.
 */


jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

const mockCtx: { user: { id: string }; repos: any } = { user: { id: 'user-1' }, repos: null }
jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler: (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
    async (req: any, routeCtx: any) => handler(req, mockCtx, await routeCtx.params),
}))
jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn(),
  triggerChatDangerClassification: jest.fn(),
  triggerContextSummaryCheck: jest.fn(),
}))
jest.mock('@/lib/photos/save-image-to-album', () => {
  const actual = jest.requireActual('@/lib/photos/save-image-to-album')
  return { ...actual, saveImageToAlbum: jest.fn() }
})
jest.mock('@/lib/photos/save-attribution', () => ({ resolveSaveAttribution: jest.fn() }))
jest.mock('@/lib/services/chat-message', () => ({
  regenerateMessageAsSwipe: jest.fn(),
  streamSwipeRegeneration: jest.fn(),
}))

import { POST } from '@/server/routes/v1/chats/[id]/messages/[messageId]/route'
import { saveImageToAlbum } from '@/lib/photos/save-image-to-album'
import { resolveSaveAttribution } from '@/lib/photos/save-attribution'
import { FileOpError } from '@/lib/mount-index/file-op-error'

const mockSave = jest.mocked(saveImageToAlbum)
const mockAttribution = jest.mocked(resolveSaveAttribution)

const CHAT = { id: 'chat-1', participants: [] }
const MESSAGE = {
  type: 'message', id: 'msg-1', role: 'USER', content: 'The lighthouse, at dusk.',
  attachments: ['link-named'], createdAt: '2026-09-25T00:00:00.000Z',
}

function request(fileId: string): Request {
  return new Request('http://localhost/api/v1/chats/chat-1/messages/msg-1?action=save-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileId, mountPointId: 'mount-album' }),
  })
}

async function call(fileId: string) {
  return POST(request(fileId), { params: Promise.resolve({ id: 'chat-1', messageId: 'msg-1' }) } as never)
}

beforeEach(() => {
  jest.clearAllMocks()
  mockAttribution.mockResolvedValue({ name: 'Charlie', id: 'user-1', role: 'user' } as never)
  mockSave.mockResolvedValue({
    mountPointName: 'Album', relativePath: 'photos/lighthouse.webp', linkId: 'link-kept',
    keptAt: '2026-09-25T00:00:00.000Z', fileId: 'x', sha256: 'sha-x',
  })
  mockCtx.repos = {
    chats: {
      findById: jest.fn().mockResolvedValue(CHAT),
      getMessages: jest.fn().mockResolvedValue([MESSAGE]),
    },
    docMountLinkMeta: {
      findLinksBySubject: jest.fn(async (subjectId: string) => (subjectId === 'msg-1' ? ['link-filed'] : [])),
    },
  }
})

it('saves an id the message\'s attachments name', async () => {
  const res = await call('link-named')
  expect(res.status).toBe(200)
  expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ fileId: 'link-named', chatId: 'chat-1' }))
})

it('saves a stored file filed for the message, by its link id', async () => {
  const res = await call('link-filed')
  expect(res.status).toBe(200)
  expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ fileId: 'link-filed', mountPointId: 'mount-album' }))
  expect(mockCtx.repos.docMountLinkMeta.findLinksBySubject).toHaveBeenCalledWith('msg-1')
})

it('refuses an id neither named nor filed for the message', async () => {
  const res = await call('link-elsewhere')
  expect(res.status).toBe(400)
  expect(mockSave).not.toHaveBeenCalled()
})

it('says that the store refused, and not that the album has the picture (L171)', async () => {
  mockSave.mockRejectedValueOnce(new FileOpError('The store is disabled.', 'CONFLICT'))
  const res = await call('link-named')
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ code: 'CONFLICT', error: 'The store is disabled.' })
})
