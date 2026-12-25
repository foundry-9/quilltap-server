/**
 * `getFileAssociations` (refactor 4.17 §5.8 step 1): the characters using a
 * file (default image, avatar override) by any id it may be held under, and
 * the messages whose attachments name it, matched when the message or its
 * chat is one of the link's subjects (`doc_mount_link_subjects`, what
 * `files.linkedTo` held). A caller with a row no link holds passes the row's
 * `linkedTo` as the subjects.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

import { getFileAssociations } from '@/lib/files/get-file-associations'
import { getRepositories } from '@/lib/repositories/factory'

const CHATS = [
  { id: 'chat-1', title: 'Tea at Blandings' },
  { id: 'chat-2', title: 'The Drones Club' },
]
const MESSAGES: Record<string, unknown[]> = {
  'chat-1': [
    { id: 'msg-1', type: 'message', attachments: ['link-1'] },
    { id: 'msg-2', type: 'message', attachments: ['link-other'] },
    { id: 'evt-1', type: 'system', attachments: ['link-1'] },
  ],
  'chat-2': [
    { id: 'msg-3', type: 'message', attachments: ['link-1'] },
    { id: 'msg-4', type: 'message', attachments: ['link-1'] },
  ],
}

function makeRepos(subjects: Map<string, string[]>) {
  return {
    chats: {
      findAll: jest.fn(async () => CHATS),
      getMessages: jest.fn(async (chatId: string) => MESSAGES[chatId] ?? []),
    },
    docMountLinkMeta: { findSubjectsByLinkIds: jest.fn(async () => subjects) },
  }
}

beforeEach(() => {
  jest.mocked(getRepositories).mockReturnValue({
    characters: {
      findByDefaultImageIds: jest.fn(async (ids: readonly string[]) => (ids.includes('link-1') ? [{ id: 'char-1', name: 'Wilhelmina' }] : [])),
      findByAvatarOverrideImageIds: jest.fn(async (ids: readonly string[]) =>
        (ids.includes('link-1') ? [{ id: 'char-1', name: 'Wilhelmina' }, { id: 'char-2', name: 'Bartholomew' }] : [])),
    },
  } as never)
})

it("matches messages by the link's subjects: a message itself, or every message of a chat", async () => {
  const repos = makeRepos(new Map([['link-1', ['msg-1', 'chat-2']]]))

  const result = await getFileAssociations('link-1', repos as never)

  expect(repos.docMountLinkMeta.findSubjectsByLinkIds).toHaveBeenCalledWith(['link-1'])
  expect(result.messages).toEqual([
    { chatId: 'chat-1', chatName: 'Tea at Blandings', messageId: 'msg-1' },
    { chatId: 'chat-2', chatName: 'The Drones Club', messageId: 'msg-3' },
    { chatId: 'chat-2', chatName: 'The Drones Club', messageId: 'msg-4' },
  ])
  expect(result.characters).toEqual([
    { id: 'char-1', name: 'Wilhelmina', usage: 'default' },
    { id: 'char-2', name: 'Bartholomew', usage: 'override' },
  ])
})

it('finds no messages when the link has no subjects, and reads no chats', async () => {
  const repos = makeRepos(new Map())

  const result = await getFileAssociations(['row-1', 'link-1'], repos as never)

  expect(result.messages).toEqual([])
  expect(repos.chats.findAll).not.toHaveBeenCalled()
  expect(result.characters).toHaveLength(2)
})

it("takes the caller's subjects for a row no link holds", async () => {
  const repos = makeRepos(new Map([['link-1', ['chat-2']]]))

  const result = await getFileAssociations('link-1', repos as never, { subjects: ['msg-1'] })

  expect(repos.docMountLinkMeta.findSubjectsByLinkIds).not.toHaveBeenCalled()
  expect(result.messages).toEqual([{ chatId: 'chat-1', chatName: 'Tea at Blandings', messageId: 'msg-1' }])
})
