/**
 * `updateMessage` when the merged message does not fit its schema (refactor
 * 5.1, S1.P9 and S1.P12), on a real SQLite table: an error that names the
 * message, inside the strict scope and outside it. Null is only ever said of a
 * message that is not there. Nothing is written.
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { chatRows } from '../../../../helpers/chat-rows'

let chats: ReturnType<typeof chatRows>
let chat: string
let message: string

beforeEach(() => {
  chats = chatRows()
  chat = chats.addChat('The Orangery')
  message = chats.addMessage(chat, { content: 'The figs are in.' })
})

afterEach(() => chats.close())

describe.each<[string, () => void, Record<string, unknown>]>([
  ['the patch does not fit', () => undefined, { attachments: 'link-figs' }],
  ['the stored row does not fit', () => { chats.db.prepare('UPDATE chat_messages SET role = ? WHERE id = ?').run('GARDENER', message) }, { content: 'The figs are out.' }],
])('updateMessage: %s', (_case, damage, patch) => {
  beforeEach(damage)
  const update = () => chats.repository.updateMessage(chat, message, patch as never)

  it.each<[string, (work: typeof update) => ReturnType<typeof update>]>([
    ['as every caller does', (work) => work()],
    ['inside the strict scope', withStrictRepositoryFailures],
  ])('throws, and writes nothing, %s', async (_how, scope) => {
    await expect(scope(update)).rejects.toMatchObject({
      code: 'INVALID_ROW', collection: 'chat_messages', id: message,
    })
    expect(chats.message(message)).toEqual({ content: 'The figs are in.', attachments: '[]' })
  })
})

it('updateMessage still writes a message that fits, inside the strict scope too', async () => {
  await withStrictRepositoryFailures(() => chats.repository.updateMessage(chat, message, { content: 'The figs are out.' }))
  expect(chats.message(message).content).toBe('The figs are out.')
})
