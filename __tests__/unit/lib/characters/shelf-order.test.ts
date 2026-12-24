/** The Characters shelf's order: archived last, then NPCs, then favorites first, the most chats, the name. */

import { compareForShelf, type ShelfCharacter } from '@/lib/characters/shelf-order'

const one = (name: string, over: Partial<ShelfCharacter> = {}): ShelfCharacter =>
  ({ name, npc: false, isFavorite: false, _count: { chats: 0 }, archivedAt: null, ...over }) as ShelfCharacter
const order = (...shelf: ShelfCharacter[]) => [...shelf].sort(compareForShelf).map((c) => c.name)

it('puts each rule before the next', () => {
  const archived = one('Aldous', { archivedAt: '2026-01-01T00:00:00.000Z', isFavorite: true, _count: { chats: 99 } } as Partial<ShelfCharacter>)
  const npc = one('Beryl', { npc: true, isFavorite: true, _count: { chats: 50 } } as Partial<ShelfCharacter>)
  const busy = one('Zelda', { _count: { chats: 9 } } as Partial<ShelfCharacter>)
  const favorite = one('Yorick', { isFavorite: true })
  const quiet = one('Cosmo')
  expect(order(archived, npc, quiet, busy, favorite)).toEqual(['Yorick', 'Zelda', 'Cosmo', 'Beryl', 'Aldous'])
  expect(order(favorite, busy, quiet, npc, archived)).toEqual(['Yorick', 'Zelda', 'Cosmo', 'Beryl', 'Aldous'])
})

it('orders equals by name, whatever the case', () => {
  expect(order(one('cosmo'), one('Beryl'), one('Dora'))).toEqual(['Beryl', 'cosmo', 'Dora'])
})
