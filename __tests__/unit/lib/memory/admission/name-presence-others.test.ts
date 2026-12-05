/**
 * The name-presence check reads the source chat's other characters, so a name
 * that is theirs is not taken for the proposed subject's.
 */

import { applyNamePresenceCheck } from '@/lib/memory/admission/prepare'
import type { AdmissionRow } from '@/lib/memory/admission/types'
import { getRepositories } from '@/lib/repositories/factory'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))

const characters: Record<string, { id: string; name: string; aliases: string[]; controlledBy: string }> = {
  friday: { id: 'friday', name: 'Friday', aliases: [], controlledBy: 'llm' },
  marie: { id: 'marie', name: 'Marie', aliases: [], controlledBy: 'llm' },
  'red-cloud': { id: 'red-cloud', name: 'Marie Red Cloud', aliases: ['Unci', 'Grandma Marie'], controlledBy: 'llm' },
}

const findCharacter = jest.fn(async (id: string) => characters[id] ?? null)
const findChat = jest.fn()

const row = (overrides: Partial<AdmissionRow> = {}): AdmissionRow => ({
  characterId: 'friday',
  aboutCharacterId: 'marie',
  chatId: 'chat-1',
  source: 'AUTO',
  summary: 'A Lakota word',
  content: 'Marie Red Cloud taught Friday a Lakota word.',
  ...overrides,
})

describe('applyNamePresenceCheck and the source chat’s other characters', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    findChat.mockResolvedValue({
      id: 'chat-1',
      participants: [{ characterId: 'friday' }, { characterId: 'marie' }, { characterId: 'red-cloud' }, { characterId: null }],
    })
    ;(getRepositories as jest.Mock).mockReturnValue({
      characters: { findById: findCharacter },
      chats: { findById: findChat },
    })
  })

  it('collapses a subject named only inside another participant’s longer name', async () => {
    const notes: string[] = []
    const prepared = await applyNamePresenceCheck(row(), notes)
    expect(prepared.aboutCharacterId).toBe('friday')
    expect(notes).toHaveLength(1)
    // The holder and the proposed subject are not read again as "others".
    expect(findCharacter.mock.calls.map(c => c[0]).sort()).toEqual(['friday', 'marie', 'red-cloud'])
  })

  it('keeps a subject who is named on her own', async () => {
    const prepared = await applyNamePresenceCheck(row({ content: 'Marie taught Friday to bake, as Marie Red Cloud watched.' }))
    expect(prepared.aboutCharacterId).toBe('marie')
  })

  it('falls back to the two-sided check when the chat cannot be read', async () => {
    findChat.mockRejectedValue(new Error('gone'))
    const prepared = await applyNamePresenceCheck(row())
    expect(prepared.aboutCharacterId).toBe('marie')
  })

  it('leaves out a participant whose character cannot be read', async () => {
    findCharacter.mockImplementation(async (id: string) => {
      if (id === 'red-cloud') throw new Error('broken vault')
      return characters[id] ?? null
    })
    const prepared = await applyNamePresenceCheck(row())
    expect(prepared.aboutCharacterId).toBe('marie')
  })

  it('reads no chat for a row without one', async () => {
    await applyNamePresenceCheck(row({ chatId: null }))
    expect(findChat).not.toHaveBeenCalled()
  })
})
