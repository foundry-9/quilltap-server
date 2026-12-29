/**
 * `updateMessage` when the merged message does not fit its schema (refactor
 * 5.1, S1.P9), on a real SQLite table. The caller without the strict scope
 * still gets null; inside it, where an import runs, the failure is thrown, so
 * that the import can put it in its warnings. Nothing is written either way.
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

  it('answers null and writes nothing', async () => {
    await expect(update()).resolves.toBeNull()
    expect(chats.message(message)).toEqual({ content: 'The figs are in.', attachments: '[]' })
  })

  it('throws inside the strict scope, and writes nothing', async () => {
    await expect(withStrictRepositoryFailures(update)).rejects.toMatchObject({
      code: 'INVALID_ROW', collection: 'chat_messages', id: message,
    })
    expect(chats.message(message)).toEqual({ content: 'The figs are in.', attachments: '[]' })
  })
})

it('updateMessage still writes a message that fits, inside the strict scope too', async () => {
  await withStrictRepositoryFailures(() => chats.repository.updateMessage(chat, message, { content: 'The figs are out.' }))
  expect(chats.message(message).content).toBe('The figs are out.')
})
