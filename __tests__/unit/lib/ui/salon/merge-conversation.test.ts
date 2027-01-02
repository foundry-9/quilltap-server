/** Which conversations may be merged into a chat, and who would come with one. */

import type { ChatListRow } from '@/lib/api/contract/responses/chats'
import { mergeCandidates, presentCharacters } from '@/lib/ui/salon/merge-conversation'

const seat = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  type: 'CHARACTER',
  status: 'active',
  character: { id, name },
  ...over,
})
const row = (id: string, title: string, participants: unknown[] = [], chatType = 'salon') =>
  ({ id, title, participants, chatType }) as unknown as ChatListRow

describe('presentCharacters', () => {
  it('lists each character now in the chat once', () => {
    const chat = row('a', 'A', [
      seat('1', 'Ida'),
      seat('1', 'Ida'),
      seat('2', 'Bram', { status: 'removed' }),
      seat('3', 'Cleo', { status: 'silent' }),
      seat('4', 'Nobody', { type: 'PERSONA' }),
      { type: 'CHARACTER', status: 'active', character: null },
    ])
    expect(presentCharacters(chat)).toEqual([
      { id: '1', name: 'Ida' },
      { id: '3', name: 'Cleo' },
    ])
  })
})

describe('mergeCandidates', () => {
  const rows = [
    row('here', 'This one'),
    row('auto', 'Harbour room', [seat('3', 'Nora Crane')], 'autonomous'),
    row('a', 'Harbour talk'),
    row('b', 'Tea', [seat('1', 'Ida Marsh')]),
    row('c', 'Gone', [seat('2', 'Ida Vane', { status: 'removed' })]),
  ]
  const ids = (search: string) => mergeCandidates(rows, 'here', search).map((c) => c.id)

  it('includes autonomous rooms and leaves out only this chat', () => {
    expect(ids('')).toEqual(['auto', 'a', 'b', 'c'])
    expect(ids('   ')).toEqual(['auto', 'a', 'b', 'c'])
  })

  it('searches titles and the names of those present, including autonomous rooms, in any capitals', () => {
    expect(ids(' HARBOUR ')).toEqual(['auto', 'a'])
    expect(ids('nora')).toEqual(['auto'])
    expect(ids('ida')).toEqual(['b'])
    expect(ids('nothing')).toEqual([])
  })
})
