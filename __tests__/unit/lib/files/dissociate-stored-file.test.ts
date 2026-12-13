/**
 * `dissociateStoredFile` (refactor 4.17 §5.8 step 2; moved from the Files
 * delete route's `dissociateFileFromAll` in Phase 9): the messages it clears
 * are the ones the link's subjects name (the message itself, or its chat),
 * the portraits and per-chat overrides naming any of the file's ids are
 * cleared, and the link's subjects are removed through the links repository.
 * A row no link holds walks the subjects it is given (its own `linkedTo`).
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

import { dissociateStoredFile } from '@/lib/files/dissociate-stored-file'

function makeRepos(subjects: Map<string, string[]>) {
  const messages = [
    { id: 'msg-1', type: 'message', content: 'Here is the map.', attachments: ['link-1', 'link-other'] },
    { id: 'msg-2', type: 'message', content: 'And again.', attachments: ['link-1'] },
  ]
  return {
    chats: {
      findAll: jest.fn(async () => [{ id: 'chat-1', title: 'Tea at Blandings' }]),
      getMessages: jest.fn(async () => messages),
      updateMessage: jest.fn(async () => undefined),
    },
    characters: {
      findByDefaultImageId: jest.fn(async (id: string) => (id === 'link-1' ? [{ id: 'char-1', avatarOverrides: [] }] : [])),
      findByAvatarOverrideImageId: jest.fn(async (id: string) =>
        (id === 'link-1' ? [{ id: 'char-2', avatarOverrides: [{ chatId: 'chat-1', imageId: 'link-1' }, { chatId: 'chat-2', imageId: 'link-keep' }] }] : [])),
      update: jest.fn(async () => undefined),
    },
    docMountLinkMeta: { findSubjectsByLinkIds: jest.fn(async () => subjects) },
    docMountFileLinks: { removeSubjects: jest.fn(async () => 1) },
  }
}

const asRepos = (r: ReturnType<typeof makeRepos>) => r as unknown as Parameters<typeof dissociateStoredFile>[1]

it("clears the messages the link's subjects name, the avatars, and then the subjects", async () => {
  const repos = makeRepos(new Map([['link-1', ['msg-1']]]))

  const result = await dissociateStoredFile({ linkId: 'link-1', refIds: ['link-1', 'row-1'], fileName: 'map.webp' }, asRepos(repos))

  expect(repos.docMountLinkMeta.findSubjectsByLinkIds).toHaveBeenCalledWith(['link-1'])
  // msg-1 is a subject; msg-2 is not, and is left alone.
  expect(repos.chats.updateMessage).toHaveBeenCalledTimes(1)
  expect(repos.chats.updateMessage).toHaveBeenCalledWith('chat-1', 'msg-1', expect.objectContaining({
    attachments: ['link-other'],
    content: expect.stringContaining('[Attachment "map.webp" deleted'),
  }))
  expect(repos.characters.update).toHaveBeenCalledWith('char-1', { defaultImageId: null })
  expect(repos.characters.update).toHaveBeenCalledWith('char-2', { avatarOverrides: [{ chatId: 'chat-2', imageId: 'link-keep' }] })
  expect(repos.docMountFileLinks.removeSubjects).toHaveBeenCalledWith('link-1')
  expect(result).toEqual({ messagesUpdated: 1, portraitsCleared: 1, overridesCleared: 1, subjectsRemoved: 1 })
})

it('clears every message of a chat that is a subject', async () => {
  const repos = makeRepos(new Map([['link-1', ['chat-1']]]))

  await dissociateStoredFile({ linkId: 'link-1', refIds: ['link-1'], fileName: 'map.webp' }, asRepos(repos))

  expect(repos.chats.updateMessage).toHaveBeenCalledTimes(2)
  expect(repos.chats.updateMessage).toHaveBeenCalledWith('chat-1', 'msg-2', expect.objectContaining({ attachments: [] }))
})

it('walks the subjects it is given when no link holds the file', async () => {
  const repos = makeRepos(new Map())
  repos.chats.getMessages.mockResolvedValue([
    { id: 'msg-2', type: 'message', content: 'Old.', attachments: ['row-1'] },
  ] as never)

  await dissociateStoredFile({ linkId: null, refIds: ['row-1'], fileName: 'map.webp', subjects: ['msg-2'] }, asRepos(repos))

  expect(repos.docMountLinkMeta.findSubjectsByLinkIds).not.toHaveBeenCalled()
  expect(repos.chats.updateMessage).toHaveBeenCalledWith('chat-1', 'msg-2', expect.objectContaining({ attachments: [] }))
  expect(repos.docMountFileLinks.removeSubjects).not.toHaveBeenCalled()
})
