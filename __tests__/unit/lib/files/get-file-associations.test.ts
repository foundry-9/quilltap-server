/**
 * `getFileAssociations`: the characters using a file (default image, avatar
 * override) and the messages whose attachments name it, by any id it may be
 * held under. Which messages those are has its own suite,
 * `file-uses-from-messages.test.ts`.
 *
 * Its answer decides a delete, so "nothing uses it" is only ever said by reads
 * that succeeded (refactor 5.1, S1.P2). The characters and the chats are the
 * real repositories over a real database; a failed read elsewhere is `failReads`.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

import { randomUUID } from 'crypto'
import { getFileAssociations } from '@/lib/files/get-file-associations'
import { characterRows } from '../../../helpers/character-rows'
import { chatRows } from '../../../helpers/chat-rows'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const LINK = randomUUID()

let rows: ReturnType<typeof characterRows>
let chats: ReturnType<typeof chatRows>
let repos: FakeRepositories

beforeEach(() => {
  rows = characterRows()
  chats = chatRows(rows.db)
  repos = useFakeRepositories({
    users: { findImages: async () => [] },
    characters: rows.stubs,
    chats: chats.stubs,
    // Every vault is empty: a character with one cannot be hydrated.
    docMountDocuments: { findManyByMountPointsAndPath: async () => [], findManyByMountPointsInFolder: async () => [] },
  })
})

afterEach(() => rows.close())

describe('what uses a file', () => {
  it('names the characters and the messages, by any id a reference may hold', async () => {
    const OLD_ID = randomUUID()
    const wilhelmina = rows.add({ name: 'Wilhelmina', defaultImageId: LINK, overrides: [LINK] })
    const bartholomew = rows.add({ name: 'Bartholomew', overrides: [LINK, LINK, randomUUID()] })
    rows.add({ name: 'Cordelia', defaultImageId: randomUUID() })
    const tea = chats.addChat('Tea at the Orangery')
    const club = chats.addChat('The Rowing Club')
    const posted = chats.addMessage(tea, { attachments: [LINK, OLD_ID] })
    chats.addMessage(tea, { attachments: [randomUUID()] })
    const earlier = chats.addMessage(club, { attachments: [OLD_ID] })

    expect(await getFileAssociations([OLD_ID, LINK], repos.container)).toEqual({
      characters: [
        { id: wilhelmina, name: 'Wilhelmina', usage: 'default' },
        { id: bartholomew, name: 'Bartholomew', usage: 'override' },
      ],
      messages: [
        { chatId: tea, chatName: 'Tea at the Orangery', messageId: posted },
        { chatId: club, chatName: 'The Rowing Club', messageId: earlier },
      ],
    })
  })

  it('reads no chats when no message names it', async () => {
    rows.add({ name: 'Wilhelmina', defaultImageId: LINK })
    const result = await getFileAssociations(LINK, repos.container)
    expect(result).toMatchObject({ messages: [], characters: [{ name: 'Wilhelmina' }] })
    expect(repos.mocks.chats.findByIds).not.toHaveBeenCalled()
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

  it('rejects when the messages cannot be read', async () => {
    chats.breakReads()
    await expect(getFileAssociations(LINK, repos.container)).rejects.toThrow('no such table')
  })

  it('rejects when the chats of its messages cannot be read', async () => {
    chats.addMessage(chats.addChat('Tea at the Orangery'), { attachments: [LINK] })
    repos.failReads('chats', 'findByIds')
    await expect(getFileAssociations(LINK, repos.container)).rejects.toThrow('disk I/O error')
  })

  it.each(['{"chatId": "x", "imag', '{"imageId": "x"}'])('rejects, naming the character, when a list of avatars does not parse: %s', async (overrides) => {
    const id = rows.add({ name: 'Barnaby', overrides })
    await expect(getFileAssociations(LINK, repos.container)).rejects.toMatchObject({ code: 'INVALID_ROW', id })
  })
})
