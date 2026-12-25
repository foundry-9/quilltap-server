/**
 * Spin the bottle is public: it names a disguised character by the disguise,
 * and one character that cannot be read does not cost the spin.
 */

import { getRepositories } from '@/lib/repositories/factory'
import { executeRngTool } from '@/lib/tools/handlers/rng-handler'

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(), getRepositoriesSafe: jest.fn() }))

const seat = (id: string, characterId: string, over: Record<string, unknown> = {}) => ({
  id, characterId, type: 'CHARACTER', status: 'active', isActive: true, controlledBy: 'llm', displayOrder: 0, ...over,
})

const DISGUISE_ROW = {
  id: 'row-1', chatId: 'chat-1', participantId: 'seat-w', characterId: 'char-w', kind: 'on', entryIndex: 0,
  effectiveAt: '2026-12-02T10:00:00.000Z', createdAt: '2026-12-02T10:00:00.000Z',
  disguiseId: 'disguise-1', disguiseName: 'Count Orlov', announcement: 'swap', knownTo: [], outfitEntryBefore: null,
  snapshot: { disguiseId: 'disguise-1', name: 'Count Orlov', aliases: [], physicalPrompts: {}, takenAt: '2026-12-02T10:00:00.000Z' },
}

function prime(participants: unknown[], readable: Record<string, string>, rows: unknown[] = []) {
  jest.mocked(getRepositories).mockReturnValue({
    chats: { findById: async () => ({ id: 'chat-1', participants }) },
    characters: {
      // As the repository behaves: one unreadable vault throws here and is dropped from a batch.
      findById: async (id: string) => {
        if (!readable[id]) throw new Error('vault unavailable')
        return { id, name: readable[id] }
      },
      findByIds: async (ids: string[]) => ids.filter(id => readable[id]).map(id => ({ id, name: readable[id] })),
    },
    disguiseTimeline: { findByChatId: async () => rows },
  } as never)
}

const spin = (rolls: number) =>
  executeRngTool({ type: 'spin_the_bottle', rolls }, { userId: 'u', chatId: 'chat-1' })

it('names a disguised character by the disguise, never by the real name', async () => {
  prime([seat('seat-w', 'char-w'), seat('seat-b', 'char-b')], { 'char-w': 'Wilhelmina', 'char-b': 'Barnaby' }, [DISGUISE_ROW])
  const out = await spin(100)
  expect(out.success).toBe(true)
  expect(new Set(out.results)).toEqual(new Set(['Count Orlov', 'Barnaby']))
})

it('leaves out a character that cannot be read, and still spins', async () => {
  prime([seat('seat-w', 'char-w'), seat('seat-b', 'char-b')], { 'char-b': 'Barnaby' })
  expect(await spin(3)).toMatchObject({ success: true, results: ['Barnaby', 'Barnaby', 'Barnaby'] })
})

it('leaves out a seat that is not active', async () => {
  prime(
    [seat('seat-w', 'char-w', { status: 'absent', isActive: false }), seat('seat-b', 'char-b')],
    { 'char-w': 'Wilhelmina', 'char-b': 'Barnaby' },
  )
  expect(await spin(2)).toMatchObject({ success: true, results: ['Barnaby', 'Barnaby'] })
})

it('reports no participants when nobody can be read', async () => {
  prime([seat('seat-w', 'char-w')], {})
  expect(await spin(1)).toMatchObject({ success: false, error: 'No active participants found in chat' })
})
