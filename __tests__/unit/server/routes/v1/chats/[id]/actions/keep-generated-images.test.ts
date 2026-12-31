/**
 * `POST /api/v1/chats/[id]?action=keep-generated-images` (#593): the pictures
 * the user ticked in the Generate Image dialog are filed for the chat (the
 * chat as a subject, its tags, the Lantern's notice) and entered in the
 * transcript as the user's generate_image result. An id that names no stored
 * picture refuses the whole request, before anything is filed.
 *
 * Every name and id here is invented.
 */

jest.mock('@/lib/files/link-store-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').linkStoresSwitchedOn())
jest.mock('@/lib/logger', () => ({ logger: { debug: jest.fn(), warn: jest.fn(), info: jest.fn(), error: jest.fn() } }))
jest.mock('@/lib/files/stored-file-ref', () => ({ resolveStoredFile: jest.fn() }))
jest.mock('@/lib/files/stored-file-records', () => ({ findStoredFilesByLinkIds: jest.fn() }))
jest.mock('@/lib/files/tag-inheritance', () => ({ getInheritedTags: jest.fn() }))
jest.mock('@/lib/services/lantern-notifications/writer', () => ({
  postLanternImageNotification: jest.fn(),
  readLanternImageAlert: jest.fn(async () => true),
}))

import { handleKeepGeneratedImages } from '@/server/routes/v1/chats/[id]/actions/tools'
import { resolveStoredFile } from '@/lib/files/stored-file-ref'
import { findStoredFilesByLinkIds } from '@/lib/files/stored-file-records'
import { getInheritedTags } from '@/lib/files/tag-inheritance'
import { postLanternImageNotification, readLanternImageAlert } from '@/lib/services/lantern-notifications/writer'

const CHAT_ID = 'chat-glasshouse'

function request(body: unknown) {
  return { json: async () => body } as never
}

function context() {
  return {
    user: { id: 'user-1', name: 'Wren', username: 'wren' },
    repos: {
      chats: {
        findById: jest.fn(async (id: string) => ({ id, projectId: null, alertCharactersOfLanternImages: true })),
        addMessage: jest.fn(async (_chatId: string, message: Record<string, unknown>) => message),
      },
      docMountLinkMeta: { addSubjects: jest.fn(async () => 1), addTag: jest.fn(async () => true) },
    },
  } as never as { user: unknown; repos: { chats: { findById: jest.Mock; addMessage: jest.Mock }; docMountLinkMeta: { addSubjects: jest.Mock; addTag: jest.Mock } } }
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(resolveStoredFile).mockImplementation((async (id: string) => (id.startsWith('link-') ? { linkId: id } : null)) as never)
  jest.mocked(findStoredFilesByLinkIds).mockImplementation((async (ids: string[]) =>
    ids.map((linkId) => ({ linkId, meta: { category: linkId === 'link-doc' ? 'DOCUMENT' : 'IMAGE' } }))) as never)
  jest.mocked(getInheritedTags).mockResolvedValue(['tag-gothic'])
  jest.mocked(postLanternImageNotification).mockResolvedValue(undefined)
})

describe('keep-generated-images', () => {
  it('files each kept picture for the chat and enters them in the transcript', async () => {
    const ctx = context()
    const res: any = await handleKeepGeneratedImages(request({
      prompt: 'Two figures at a lit window, seen from the garden at dusk',
      images: [{ id: 'link-a', filename: 'a.webp' }, { id: 'link-b', filename: 'b.webp' }],
    }), CHAT_ID, ctx as never)

    expect(res.status).toBe(200)
    expect(ctx.repos.docMountLinkMeta.addSubjects.mock.calls).toEqual([['link-a', [CHAT_ID]], ['link-b', [CHAT_ID]]])
    expect(ctx.repos.docMountLinkMeta.addTag.mock.calls).toEqual([['link-a', 'tag-gothic'], ['link-b', 'tag-gothic']])
    expect(jest.mocked(postLanternImageNotification).mock.calls.map((c) => c[0].linkId)).toEqual(['link-a', 'link-b'])
    // The alert is read once, before any notice, and handed to every notice (#697).
    expect(jest.mocked(readLanternImageAlert)).toHaveBeenCalledTimes(1)
    expect(jest.mocked(postLanternImageNotification).mock.calls.map((c) => c[0].alertEnabled)).toEqual([true, true])

    const [chatId, message] = ctx.repos.chats.addMessage.mock.calls[0]
    expect(chatId).toBe(CHAT_ID)
    expect(message).toMatchObject({ role: 'TOOL', systemSender: 'prospero', systemKind: 'tool-run' })
    expect(JSON.parse(message.content)).toMatchObject({
      tool: 'generate_image',
      initiatedBy: 'user',
      operatorName: 'Wren',
      prompt: 'Two figures at a lit window, seen from the garden at dusk',
      images: [{ id: 'link-a', filename: 'a.webp' }, { id: 'link-b', filename: 'b.webp' }],
      success: true,
    })
  })

  it('an id that names no stored picture refuses the request before anything is filed', async () => {
    const ctx = context()
    const res: any = await handleKeepGeneratedImages(request({
      images: [{ id: 'link-a', filename: 'a.webp' }, { id: 'nowhere', filename: 'x.webp' }],
    }), CHAT_ID, ctx as never)

    expect(res.status).toBe(400)
    expect(ctx.repos.docMountLinkMeta.addSubjects).not.toHaveBeenCalled()
    expect(ctx.repos.chats.addMessage).not.toHaveBeenCalled()
  })

  it('a stored file that is not a picture is refused', async () => {
    const ctx = context()
    const res: any = await handleKeepGeneratedImages(request({
      images: [{ id: 'link-doc', filename: 'notes.md' }],
    }), CHAT_ID, ctx as never)

    expect(res.status).toBe(400)
    expect(ctx.repos.docMountLinkMeta.addSubjects).not.toHaveBeenCalled()
  })
})
