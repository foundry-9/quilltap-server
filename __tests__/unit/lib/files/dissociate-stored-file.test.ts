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

import { randomUUID } from 'crypto'
import { dissociateCharacters, dissociateStoredFile } from '@/lib/files/dissociate-stored-file'
import { characterRows } from '../../../helpers/character-rows'
import { useFakeRepositories } from '../../../helpers/fake-repositories'

function makeRepos(subjects: Map<string, string[]>) {
  const messages = [
    { id: 'msg-1', type: 'message', content: 'Here is the map.', attachments: ['link-1', 'link-other'] },
    { id: 'msg-2', type: 'message', content: 'And again.', attachments: ['link-1'] },
  ]
  return {
    chats: {
      findAll: jest.fn(async () => [{ id: 'chat-1', title: 'Tea at Blandings' }]),
      getMessages: jest.fn(async () => messages),
      updateMessage: jest.fn(async () => ({ id: 'the row it wrote' })),
    },
    characters: {
      findPictureUsers: jest.fn(async (ids: readonly string[]) => (ids.includes('link-1')
        ? [
            { linkId: 'link-1', characterId: 'char-1', name: 'Ottoline', usage: 'default' },
            { linkId: 'link-1', characterId: 'char-2', name: 'Barnaby', usage: 'override' },
          ]
        : [])),
      findByIdRaw: jest.fn(async (id: string) => (id === 'char-1'
        ? { id, defaultImageId: 'link-1', avatarOverrides: [] }
        : { id, defaultImageId: null, avatarOverrides: [{ chatId: 'chat-1', imageId: 'link-1' }, { chatId: 'chat-2', imageId: 'link-keep' }] })),
      update: jest.fn(async (id: string) => ({ id })),
    },
    docMountLinkMeta: { findSubjectsByLinkIdsOrThrow: jest.fn(async () => subjects) },
    docMountFileLinks: { removeSubjects: jest.fn(async () => 1) },
  }
}

const asRepos = (r: ReturnType<typeof makeRepos>) => r as unknown as Parameters<typeof dissociateStoredFile>[1]

it("clears the messages the link's subjects name, the avatars, and then the subjects", async () => {
  const repos = makeRepos(new Map([['link-1', ['msg-1']]]))

  const result = await dissociateStoredFile({ linkId: 'link-1', refIds: ['link-1', 'row-1'], fileName: 'map.webp' }, asRepos(repos))

  expect(repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow).toHaveBeenCalledWith(['link-1'])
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

  expect(repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow).not.toHaveBeenCalled()
  expect(repos.chats.updateMessage).toHaveBeenCalledWith('chat-1', 'msg-2', expect.objectContaining({ attachments: [] }))
  expect(repos.docMountFileLinks.removeSubjects).not.toHaveBeenCalled()
})

it('goes on to the next character when one cannot be updated', async () => {
  const repos = makeRepos(new Map())
  repos.characters.update.mockRejectedValueOnce(new Error('the vault is not readable'))

  const result = await dissociateCharacters(['link-1'], asRepos(repos))

  expect(repos.characters.update).toHaveBeenCalledWith('char-2', { avatarOverrides: [{ chatId: 'chat-2', imageId: 'link-keep' }] })
  expect(result).toEqual({ portraitsCleared: 0, overridesCleared: 1 })
})

it('leaves the characters alone when the caller has already seen to them', async () => {
  const repos = makeRepos(new Map())

  await dissociateStoredFile({ linkId: 'link-1', refIds: ['link-1'], fileName: 'map.webp', charactersDone: true }, asRepos(repos))

  expect(repos.characters.findPictureUsers).not.toHaveBeenCalled()
  expect(repos.characters.update).not.toHaveBeenCalled()
  expect(repos.docMountFileLinks.removeSubjects).toHaveBeenCalledWith('link-1')
})

describe('what is counted is what was changed (refactor 5.1, S1.P2)', () => {
  it('L023: a message whose update failed is not counted, and the next one is still cleaned', async () => {
    const repos = makeRepos(new Map([['link-1', ['chat-1']]]))
    // What `updateMessage` answers when its write failed, or the message has gone.
    repos.chats.updateMessage.mockResolvedValueOnce(null as never)

    const result = await dissociateStoredFile({ linkId: 'link-1', refIds: ['link-1'], fileName: 'map.webp' }, asRepos(repos))

    expect(repos.chats.updateMessage).toHaveBeenCalledTimes(2)
    expect(result.messagesUpdated).toBe(1)
  })

  describe('over the characters themselves', () => {
    const LINK = randomUUID()
    const KEEP = randomUUID()
    let rows: ReturnType<typeof characterRows>
    const container = () => useFakeRepositories({
      characters: rows.stubs,
      // Every vault is empty: a character with one cannot be hydrated.
      docMountDocuments: { findManyByMountPointsAndPath: async () => [], findManyByMountPointsInFolder: async () => [] },
    }).container
    beforeEach(() => { rows = characterRows() })
    afterEach(() => rows.close())

    it('L011: takes the file off a character whose vault cannot be read, and counts it', async () => {
      const id = rows.add({ name: 'Ottoline', defaultImageId: LINK, overrides: [LINK, KEEP], vaultId: randomUUID() })

      expect(await dissociateCharacters([LINK], container())).toEqual({ portraitsCleared: 1, overridesCleared: 1 })

      const left = rows.picturesOf(id)
      expect(left.defaultImageId).toBeNull()
      expect(JSON.parse(left.avatarOverrides)).toEqual([expect.objectContaining({ imageId: KEEP })])
    })

    it('answers nothing cleared, and does not fail, when the characters cannot be read: the file has gone', async () => {
      rows.breakReads()
      expect(await dissociateCharacters([LINK], container())).toEqual({ portraitsCleared: 0, overridesCleared: 0 })
    })
  })
})
