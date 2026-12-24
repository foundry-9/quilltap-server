/**
 * The New Chat cast picker's list: what a search keeps, the order (starred,
 * played, most chatted, name, title) and how tall the list stands.
 */

import { pickerCharacters, pickerListHeightPx } from '@/lib/ui/new-chat/character-picker'
import type { Character } from '@/lib/ui/new-chat/types'

const who = (id: string, extra: Partial<Character> = {}) => ({ id, name: id, ...extra }) as Character
const ids = (list: Character[]) => list.map((c) => c.id)

describe('pickerListHeightPx', () => {
  const starred = (n: number) => Array.from({ length: n }, (_, i) => who(`s${i}`, { isFavorite: true }))

  it('stands at least three rows, and grows with the starred and the chosen', () => {
    expect(pickerListHeightPx([], 0)).toBe(240)
    expect(pickerListHeightPx([who('a'), who('b'), who('c'), who('d'), who('e')], 0)).toBe(240)
    expect(pickerListHeightPx(starred(5), 0)).toBe(400)
    expect(pickerListHeightPx(starred(5), 7)).toBe(560)
  })
})

describe('pickerCharacters', () => {
  it('puts starred first, then played, then most chatted, then name, then title', () => {
    const list = [
      who('t2', { name: 'Zed', title: 'Weaver' }),
      who('quiet', { name: 'Brin' }),
      who('busy', { name: 'Yara', _count: { chats: 9 } }),
      who('t1', { name: 'Zed', title: 'archer' }),
      who('played', { name: 'Vim', controlledBy: 'user' }),
      who('star', { name: 'Xan', isFavorite: true }),
      who('some', { name: 'Ada', _count: { chats: 2 } }),
    ]
    expect(ids(pickerCharacters(list, ''))).toEqual(['star', 'played', 'busy', 'some', 'quiet', 't1', 't2'])
    expect(list[0].id).toBe('t2')
  })

  it('searches name and title, whatever the case', () => {
    const list = [who('a', { name: 'Ada', title: 'The Lamplighter' }), who('b', { name: 'Brin', title: null })]
    expect(ids(pickerCharacters(list, 'LAMP'))).toEqual(['a'])
    expect(ids(pickerCharacters(list, 'bri'))).toEqual(['b'])
    expect(ids(pickerCharacters(list, ' bri '))).toEqual(['b'])
    expect(ids(pickerCharacters(list, 'zzz'))).toEqual([])
    expect(ids(pickerCharacters(list, '   '))).toEqual(['a', 'b'])
  })
})
