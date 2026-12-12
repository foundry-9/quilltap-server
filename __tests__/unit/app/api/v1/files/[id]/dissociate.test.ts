/**
 * `dissociateFileFromAll` (refactor 4.17 §5.8 step 2): the messages it clears
 * are found through the link's subjects, not the row's `linkedTo`, and the
 * link's subjects are removed through the links repository beside the row's
 * `linkedTo: []`. A row no link holds walks its own `linkedTo`.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

import { dissociateFileFromAll } from '@/app/api/v1/files/[id]/shared'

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
    files: { update: jest.fn(async () => undefined) },
    docMountLinkMeta: { findSubjectsByLinkIds: jest.fn(async () => subjects) },
    docMountFileLinks: { removeSubjects: jest.fn(async () => 1) },
  }
}

const ROW = { id: 'row-1', mountLinkId: 'link-1', originalFilename: 'map.webp', linkedTo: ['msg-2'] }

it("clears the messages the link's subjects name, the avatars, and then the subjects", async () => {
  const repos = makeRepos(new Map([['link-1', ['msg-1']]]))

  await dissociateFileFromAll('row-1', ROW, repos, 'link-1')

  expect(repos.docMountLinkMeta.findSubjectsByLinkIds).toHaveBeenCalledWith(['link-1'])
  // msg-1 is a subject; msg-2 is only in the row's linkedTo and is left alone.
  expect(repos.chats.updateMessage).toHaveBeenCalledTimes(1)
  expect(repos.chats.updateMessage).toHaveBeenCalledWith('chat-1', 'msg-1', expect.objectContaining({
    attachments: ['link-other'],
    content: expect.stringContaining('[Attachment "map.webp" deleted'),
  }))
  expect(repos.characters.update).toHaveBeenCalledWith('char-1', { defaultImageId: null })
  expect(repos.characters.update).toHaveBeenCalledWith('char-2', { avatarOverrides: [{ chatId: 'chat-2', imageId: 'link-keep' }] })
  expect(repos.docMountFileLinks.removeSubjects).toHaveBeenCalledWith('link-1')
  expect(repos.files.update).toHaveBeenCalledWith('row-1', { linkedTo: [] })
})

it("walks the row's own linkedTo when no link holds the row", async () => {
  const repos = makeRepos(new Map())

  await dissociateFileFromAll('row-1', { ...ROW, mountLinkId: null }, repos, null)

  expect(repos.docMountLinkMeta.findSubjectsByLinkIds).not.toHaveBeenCalled()
  expect(repos.chats.updateMessage).toHaveBeenCalledTimes(0)
  expect(repos.docMountFileLinks.removeSubjects).not.toHaveBeenCalled()
  expect(repos.files.update).toHaveBeenCalledWith('row-1', { linkedTo: [] })
})

it('clears an attachment held under the row id through the row linkedTo', async () => {
  const repos = makeRepos(new Map())
  repos.chats.getMessages.mockResolvedValue([
    { id: 'msg-2', type: 'message', content: 'Old.', attachments: ['row-1'] },
  ] as never)

  await dissociateFileFromAll('row-1', { ...ROW, mountLinkId: null }, repos, null)

  expect(repos.chats.updateMessage).toHaveBeenCalledWith('chat-1', 'msg-2', expect.objectContaining({ attachments: [] }))
})
