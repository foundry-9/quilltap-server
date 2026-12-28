/**
 * `getFileAssociations` (refactor 4.17 §5.8 step 1): the characters using a
 * file (default image, avatar override) by any id it may be held under, and
 * the messages whose attachments name it, matched when the message or its
 * chat is one of the link's subjects (`doc_mount_link_subjects`, what
 * `files.linkedTo` held). A caller with a row no link holds passes the row's
 * `linkedTo` as the subjects.
 *
 * Its answer decides a delete, so "nothing uses it" is only ever said by reads
 * that succeeded (refactor 5.1, S1.P2). The characters are the real repository
 * over a real database; a failed read elsewhere is `failReads`.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

import { randomUUID } from 'crypto'
import { getFileAssociations } from '@/lib/files/get-file-associations'
import { characterRows } from '../../../helpers/character-rows'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const LINK = randomUUID()
const CHATS = [
  { id: 'chat-1', title: 'Tea at Blandings' },
  { id: 'chat-2', title: 'The Drones Club' },
]
const MESSAGES: Record<string, unknown[]> = {
  'chat-1': [
    { id: 'msg-1', type: 'message', attachments: [LINK] },
    { id: 'msg-2', type: 'message', attachments: ['link-other'] },
    { id: 'evt-1', type: 'system', attachments: [LINK] },
  ],
  'chat-2': [
    { id: 'msg-3', type: 'message', attachments: [LINK] },
    { id: 'msg-4', type: 'message', attachments: [LINK] },
  ],
}

let rows: ReturnType<typeof characterRows>
let repos: FakeRepositories
/** What the link is filed for. */
let subjects: string[]

beforeEach(() => {
  rows = characterRows()
  subjects = []
  repos = useFakeRepositories({
    characters: rows.stubs,
    chats: {
      findAll: async () => CHATS as never,
      getMessages: async (chatId) => (MESSAGES[chatId] ?? []) as never,
    },
    docMountLinkMeta: { findSubjectsByLinkIds: async () => new Map(subjects.length > 0 ? [[LINK, subjects]] : []) },
    // Every vault is empty: a character with one cannot be hydrated.
    docMountDocuments: { findManyByMountPointsAndPath: async () => [], findManyByMountPointsInFolder: async () => [] },
  })
})

afterEach(() => rows.close())

describe('what uses a file', () => {
  it("matches messages by the link's subjects: a message itself, or every message of a chat", async () => {
    const wilhelmina = rows.add({ name: 'Wilhelmina', defaultImageId: LINK, overrides: [LINK] })
    const bartholomew = rows.add({ name: 'Bartholomew', overrides: [LINK, LINK, randomUUID()] })
    rows.add({ name: 'Cordelia', defaultImageId: randomUUID() })
    subjects = ['msg-1', 'chat-2']

    const result = await getFileAssociations(LINK, repos.container)

    expect(repos.mocks.docMountLinkMeta.findSubjectsByLinkIds).toHaveBeenCalledWith([LINK])
    expect(result.messages).toEqual([
      { chatId: 'chat-1', chatName: 'Tea at Blandings', messageId: 'msg-1' },
      { chatId: 'chat-2', chatName: 'The Drones Club', messageId: 'msg-3' },
      { chatId: 'chat-2', chatName: 'The Drones Club', messageId: 'msg-4' },
    ])
    expect(result.characters).toEqual([
      { id: wilhelmina, name: 'Wilhelmina', usage: 'default' },
      { id: bartholomew, name: 'Bartholomew', usage: 'override' },
    ])
  })

  it('finds no messages when the link has no subjects, and reads no chats', async () => {
    rows.add({ name: 'Wilhelmina', defaultImageId: LINK })

    const result = await getFileAssociations(['row-1', LINK], repos.container)

    expect(result.messages).toEqual([])
    expect(repos.mocks.chats.findAll).not.toHaveBeenCalled()
    expect(result.characters).toHaveLength(1)
  })

  it("takes the caller's subjects for a row no link holds", async () => {
    subjects = ['chat-2']

    const result = await getFileAssociations(LINK, repos.container, { subjects: ['msg-1'] })

    expect(repos.mocks.docMountLinkMeta.findSubjectsByLinkIds).not.toHaveBeenCalled()
    expect(result.messages).toEqual([{ chatId: 'chat-1', chatName: 'Tea at Blandings', messageId: 'msg-1' }])
  })
})

describe('L011: a character whose vault cannot be read', () => {
  it.each([
    ['portrait', { defaultImageId: LINK }, 'default'],
    ['per-chat avatar', { overrides: [LINK] }, 'override'],
  ])('still uses the picture as a %s', async (_what, uses, usage) => {
    const id = rows.add({ name: 'Ottoline', vaultId: randomUUID(), ...uses })
    expect((await getFileAssociations(LINK, repos.container)).characters).toEqual([{ id, name: 'Ottoline', usage }])
  })
})

describe('L014: a read that fails is not "nothing uses it"', () => {
  it('rejects when the characters cannot be read', async () => {
    rows.add({ name: 'Ottoline', defaultImageId: LINK })
    rows.breakReads()
    await expect(getFileAssociations(LINK, repos.container)).rejects.toThrow('no such table')
  })

  it("rejects when the link's subjects cannot be read", async () => {
    repos.failReads('docMountLinkMeta', 'findSubjectsByLinkIds')
    await expect(getFileAssociations(LINK, repos.container)).rejects.toThrow('disk I/O error')
  })

  it.each(['findAll', 'getMessages'] as const)('rejects when the transcripts cannot be read (%s)', async (method) => {
    subjects = ['msg-1']
    repos.failReads('chats', method)
    await expect(getFileAssociations(LINK, repos.container)).rejects.toThrow('disk I/O error')
  })

  it.each(['{"chatId": "x", "imag', '{"imageId": "x"}'])('rejects, naming the character, when a list of avatars does not parse: %s', async (overrides) => {
    rows.add({ name: 'Barnaby', overrides })
    await expect(getFileAssociations(LINK, repos.container)).rejects.toThrow('Barnaby')
  })
})
