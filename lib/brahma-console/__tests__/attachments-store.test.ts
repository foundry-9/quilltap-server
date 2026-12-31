/**
 * Brahma Console attachments — storing under Brahma/ in Quilltap General
 * (free names, the store-file chokepoint), and deleting only what still sits
 * directly under Brahma/ (a moved file is the operator's and is kept).
 */

jest.mock('@/lib/mount-index/reach', () => ({ resolveOwnerStore: jest.fn() }))
jest.mock('@/lib/mount-index/store-file', () => ({ storeMountFile: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({ getGeneralMountPointId: jest.fn(), recordConsoleUpload: jest.fn() }))
jest.mock('@/lib/documents/core', () => ({ deleteDocument: jest.fn() }))
jest.mock('@/lib/documents/operator-doc-actions', () => ({
  STANDALONE_ACCESS_CONTEXT: { characterIds: [] },
  resolveOperatorDocPath: jest.fn(async (_c: unknown, p: { scope: string; mountPoint?: string; filePath: string }) => ({ scope: p.scope, mountPointName: p.mountPoint, relativePath: p.filePath })),
}))
jest.mock('@/lib/doc-edit/uri-producers', () => ({ docStoreUriFor: jest.fn() }))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

import { storeConsoleAttachment, discardConsoleAttachment, deleteConsoleAttachments, readConsoleAttachmentIds } from '../attachments'
import { resolveOwnerStore } from '@/lib/mount-index/reach'
import { storeMountFile } from '@/lib/mount-index/store-file'
import { getGeneralMountPointId, recordConsoleUpload } from '@/lib/instance-settings'
import { deleteDocument } from '@/lib/documents/core'
import { resolveOperatorDocPath } from '@/lib/documents/operator-doc-actions'
import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { chatRows } from '@/__tests__/helpers/chat-rows'
import { fakeRepositories } from '@/__tests__/helpers/fake-repositories'

const GENERAL = 'general-mp'

const links: Record<string, { id: string; mountPointId: string; relativePath: string; fileName: string }> = {
  inBrahma: { id: 'inBrahma', mountPointId: GENERAL, relativePath: 'Brahma/a.webp', fileName: 'a.webp' },
  moved: { id: 'moved', mountPointId: GENERAL, relativePath: 'Keepers/b.pdf', fileName: 'b.pdf' },
  otherStore: { id: 'otherStore', mountPointId: 'elsewhere', relativePath: 'Brahma/c.md', fileName: 'c.md' },
}

function makeRepos() {
  return {
    docMountPoints: {
      findById: jest.fn(async (id: string) => (id === GENERAL ? { id: GENERAL, name: 'Quilltap General' } : null)),
    },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => links[id] ?? null),
      listForBrowser: jest.fn(async () => [
        { relativePath: 'Brahma/notes.md' },
        { relativePath: 'Brahma/photo.webp' },
        { relativePath: 'Brahma/deeper/notes-2.md' },
      ]),
    },
    chats: {
      findAttachmentIdsInChats: jest.fn(async () => ({ ids: ['inBrahma', 'moved', 'otherStore', 'gone'], unreadable: [] as string[] })),
    },
  }
}

let repos: ReturnType<typeof makeRepos>

beforeEach(() => {
  jest.clearAllMocks()
  repos = makeRepos()
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  jest.mocked(getGeneralMountPointId).mockResolvedValue(GENERAL)
  jest.mocked(resolveOwnerStore).mockResolvedValue({ scope: 'general', mountPointId: GENERAL, owner: { id: null, name: 'Quilltap General' } })
  jest.mocked(deleteDocument).mockResolvedValue('deleted')
  jest.mocked(storeMountFile).mockImplementation(async (input) => ({
    mountPointId: input.mountPointId,
    relativePath: input.relativePath.replace(/\.png$/, '.webp'),
    kind: 'blob',
    fileType: 'image',
    sha256: 'x',
    sizeBytes: input.data.length,
    storedMimeType: input.relativePath.endsWith('.png') ? 'image/webp' : (input.originalMimeType ?? 'application/octet-stream'),
    mtime: 1,
    linkId: 'new-link',
    fileId: 'f',
  }) as never)
})

describe('storeConsoleAttachment', () => {
  it('provisions Brahma/ in General and picks a free flat name', async () => {
    const out = await storeConsoleAttachment({ bytes: Buffer.from('hi'), filename: 'notes.md', mimeType: 'text/markdown', userId: 'u1', repos: repos as never })
    expect(jest.mocked(resolveOwnerStore).mock.calls[0][3]).toMatchObject({ ensure: { folder: 'Brahma' } })
    expect(jest.mocked(storeMountFile).mock.calls[0][0]).toMatchObject({ mountPointId: GENERAL, relativePath: 'Brahma/notes-2.md' })
    expect(out).toMatchObject({ id: 'new-link', path: 'Brahma/notes-2.md', filename: 'notes-2.md', isImage: false })
  })

  it('counts the transcoded name as taken, and the stored name follows the stored bytes', async () => {
    const out = await storeConsoleAttachment({ bytes: Buffer.from('png'), filename: 'photo.png', mimeType: 'image/png', userId: 'u1', repos: repos as never })
    expect(jest.mocked(storeMountFile).mock.calls[0][0].relativePath).toBe('Brahma/photo-2.png')
    expect(out).toMatchObject({ path: 'Brahma/photo-2.webp', mimeType: 'image/webp', isImage: true })
    expect(jest.mocked(storeMountFile).mock.calls[0][0].originalFileName).toBe('photo.png')
  })

  it('names a nameless paste on the instance calendar', async () => {
    await storeConsoleAttachment({ bytes: Buffer.from('png'), filename: 'image.png', mimeType: 'image/png', userId: 'u1', repos: repos as never })
    expect(jest.mocked(storeMountFile).mock.calls[0][0].relativePath).toMatch(/^Brahma\/pasted-\d{8}-\d{6}\.png$/)
  })

  it('marks the upload in the ledger as it was stored (#1055)', async () => {
    await storeConsoleAttachment({ bytes: Buffer.from('png'), filename: 'photo.png', mimeType: 'image/png', userId: 'u1', repos: repos as never })
    expect(recordConsoleUpload).toHaveBeenCalledWith('new-link', {
      folder: 'Brahma',
      path: 'Brahma/photo-2.webp',
      sha256: 'x',
      uploadedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    })
  })

  it('stores the file even when the mark cannot be written', async () => {
    jest.mocked(recordConsoleUpload).mockRejectedValueOnce(new Error('settings table locked'))
    await expect(storeConsoleAttachment({ bytes: Buffer.from('x'), filename: 'plan.txt', mimeType: 'text/plain', userId: 'u1', repos: repos as never }))
      .resolves.toMatchObject({ id: 'new-link' })
  })

  it('keeps a hostile filename inside Brahma/', async () => {
    await storeConsoleAttachment({ bytes: Buffer.from('x'), filename: '../../secrets/../x.txt', mimeType: 'text/plain', userId: 'u1', repos: repos as never })
    expect(jest.mocked(storeMountFile).mock.calls[0][0].relativePath).toBe('Brahma/x.txt')
  })
})

describe('discardConsoleAttachment', () => {
  it('deletes a file still directly under Brahma/, resolved by the General store\'s id', async () => {
    await expect(discardConsoleAttachment('inBrahma', repos as never)).resolves.toBe('deleted')
    // Never the doc resolver's `general` scope: that is the legacy on-disk
    // `_general` folder, where the attachment is not. And by the store's id,
    // not its name, which the operator may change.
    expect(jest.mocked(resolveOperatorDocPath).mock.calls[0][1]).toEqual({
      scope: 'document_store',
      mountPoint: 'general-mp',
      filePath: 'Brahma/a.webp',
    })
    expect(deleteDocument).toHaveBeenCalledWith(expect.objectContaining({ relativePath: 'Brahma/a.webp' }), { linkId: 'inBrahma' })
  })

  it('keeps a file the operator moved', async () => {
    await expect(discardConsoleAttachment('moved', repos as never)).resolves.toBe('kept-moved')
    await expect(discardConsoleAttachment('otherStore', repos as never)).resolves.toBe('kept-moved')
    expect(deleteDocument).not.toHaveBeenCalled()
  })

  it('answers missing for a link that is gone', async () => {
    await expect(discardConsoleAttachment('gone', repos as never)).resolves.toBe('missing')
  })
})

describe('deleteConsoleAttachments', () => {
  it('deletes what is still under Brahma/ and spares the rest', async () => {
    const out = await deleteConsoleAttachments(repos as never, 'chat-1', (await readConsoleAttachmentIds(repos as never, 'chat-1')).ids)
    expect(out).toEqual({ deleted: 1, kept: 2 })
    expect(deleteDocument).toHaveBeenCalledTimes(1)
  })

  it('never throws when a delete fails', async () => {
    jest.mocked(deleteDocument).mockRejectedValue(new Error('disk on fire'))
    await expect(deleteConsoleAttachments(repos as never, 'chat-1', (await readConsoleAttachmentIds(repos as never, 'chat-1')).ids)).resolves.toEqual({ deleted: 0, kept: 3 })
  })
})

/** Refactor 5.1, S13.P4: the ids are asked of the messages' `attachments` alone, on a real database. */
describe('readConsoleAttachmentIds', () => {
  let chats: ReturnType<typeof chatRows>
  beforeEach(() => { chats = chatRows() })
  afterEach(() => chats.close())

  const readIds = async (chatId: string) => {
    const container = fakeRepositories({ chats: chats.stubs })
    const ids = await readConsoleAttachmentIds(container.container, chatId)
    expect(container.mocks.chats.getMessages).not.toHaveBeenCalled()
    return ids
  }

  const warnings = () => jest.mocked(logger.warn).mock.calls.filter(([message]) => message.startsWith('readConsoleAttachmentIds'))

  it('names each file once, in transcript order, and reads no transcript', async () => {
    const chatId = chats.addChat('The Console')
    chats.addMessage(chatId, { attachments: ['zinnia', 'aster'] })
    chats.addMessage(chatId, { attachments: ['fern', 'zinnia'] })
    chats.addMessage(chats.addChat('Another'), { attachments: ['elsewhere'] })
    expect(await readIds(chatId)).toEqual({ ids: ['zinnia', 'aster', 'fern'], unreadableLists: 0 })
    expect(warnings()).toEqual([])
  })

  it('a damaged list does not hold back the files of the other messages, and is counted', async () => {
    const chatId = chats.addChat('The Console')
    chats.addMessage(chatId, { attachments: ['inBrahma'] })
    chats.addMessage(chatId, { attachments: '["other", "' })
    const read = await readIds(chatId)
    expect(read).toEqual({ ids: ['inBrahma'], unreadableLists: 1 })
    expect(await deleteConsoleAttachments(repos as never, chatId, read.ids)).toEqual({ deleted: 1, kept: 0 })
    expect(deleteDocument).toHaveBeenCalledWith(expect.objectContaining({ relativePath: 'Brahma/a.webp' }), { linkId: 'inBrahma' })
    expect(warnings()).toEqual([[expect.any(String), { chatId, unreadableLists: 1 }]])
  })

  it('names none, and says that it cannot tell how many, when the messages cannot be read', async () => {
    const chatId = chats.addChat('The Console')
    chats.breakReads()
    expect(await readIds(chatId)).toEqual({ ids: [], unreadableLists: null })
    expect(warnings()).toEqual([[expect.any(String), { chatId, error: expect.stringContaining('chat_messages') }]])
  })
})
