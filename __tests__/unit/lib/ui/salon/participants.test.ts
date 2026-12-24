/**
 * The Salon's readings of a chat's participants: the turn manager's rows, the
 * header's characters, the sidebar's rows, whom the operator speaks as, whom a
 * model plays, and whether a room is all models.
 */

import {
  isAllLLMRoom,
  toCharactersMap,
  toControlledCharacters,
  toLlmCharacters,
  toLlmParticipants,
  toParticipantData,
  toParticipantsAsBase,
} from '@/lib/ui/salon/participants'

const image = { id: 'f-1', filepath: '/f-1' }

const seat = (id: string, over: Record<string, unknown> = {}): any => ({
  id,
  type: 'CHARACTER',
  displayOrder: 1,
  isActive: true,
  character: { id: `char-${id}`, name: `Name ${id}` },
  ...over,
})

describe('toParticipantsAsBase', () => {
  it('fills the gaps of a bare seat', () => {
    const [row] = toParticipantsAsBase([seat('a')])
    expect(row).toMatchObject({
      id: 'a',
      type: 'CHARACTER',
      characterId: 'char-a',
      controlledBy: 'llm',
      connectionProfileId: null,
      imageProfileId: null,
      displayOrder: 1,
      isActive: true,
      status: 'active',
      hasHistoryAccess: false,
      joinScenario: null,
      talkativeness: null,
    })
    expect(Date.parse(row.createdAt)).not.toBeNaN()
    expect(Date.parse(row.updatedAt)).not.toBeNaN()
  })

  it('carries what the seat holds', () => {
    const held = {
      characterId: 'other',
      controlledBy: 'user',
      connectionProfile: { id: 'cp' },
      imageProfile: { id: 'ip' },
      status: 'silent',
      hasHistoryAccess: true,
      joinScenario: 'arrives by boat',
      talkativeness: 0,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
    }
    expect(toParticipantsAsBase([seat('a', held)])[0]).toMatchObject({
      characterId: 'other',
      controlledBy: 'user',
      connectionProfileId: 'cp',
      imageProfileId: 'ip',
      status: 'silent',
      hasHistoryAccess: true,
      joinScenario: 'arrives by boat',
      talkativeness: 0,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
    })
  })

  it('tells removed from absent for an inactive seat with no status', () => {
    const rows = toParticipantsAsBase([
      seat('a', { isActive: false, removedAt: '2026-01-01' }),
      seat('b', { isActive: false }),
    ])
    expect(rows.map((r) => r.status)).toEqual(['removed', 'absent'])
  })

  it('leaves out what is not a character or names none', () => {
    const rows = toParticipantsAsBase([
      seat('a', { type: 'PERSONA' }),
      seat('b', { character: null }),
      seat('c', { character: null, characterId: 'x' }),
    ])
    expect(rows.map((r) => r.id)).toEqual(['c'])
    expect(toParticipantsAsBase(null)).toEqual([])
  })
})

describe('toLlmCharacters and toCharactersMap', () => {
  const room = [
    seat('a', { controlledBy: 'llm', character: { id: '1', name: 'The Anvil', talkativeness: 0 } }),
    seat('b', { controlledBy: 'llm', character: { id: '2', name: 'Brannoch' } }),
    seat('c', { controlledBy: 'user', character: { id: '3', name: 'Aveline' } }),
    seat('d', { controlledBy: 'llm', character: null }),
    seat('e', { controlledBy: 'llm', type: 'PERSONA', character: { id: '5', name: 'Aa' } }),
  ]

  it('lists the model-played characters by title order', () => {
    expect(toLlmCharacters(room).map((c) => c.name)).toEqual(['The Anvil', 'Brannoch'])
    expect(toLlmCharacters(null)).toEqual([])
  })

  it('maps every character by id with its talkativeness, a half by default', () => {
    const map = toCharactersMap(room)
    expect([...map.keys()]).toEqual(['1', '2', '3'])
    expect(map.get('1')).toMatchObject({ id: '1', name: 'The Anvil', talkativeness: 0 })
    expect(map.get('2')!.talkativeness).toBe(0.5)
    expect(toCharactersMap(null).size).toBe(0)
  })
})

describe('toParticipantData', () => {
  const character = {
    id: 'c',
    name: 'Brannoch',
    title: 'Keeper',
    avatarUrl: '/a.png',
    talkativeness: 0.8,
    defaultImage: image,
    systemPrompts: [{ id: 's' }],
    archivedAt: '2026-02-02',
    diagramStyle: 'blueprint',
  }

  it('carries the character, the archive mark and diagram hand included', () => {
    const [row] = toParticipantData([
      seat('a', { character, connectionProfile: { id: 'cp' }, selectedSystemPromptId: 's', selectedSubpromptIds: ['u'] }),
    ])
    expect(row.character).toEqual(character)
    expect(row).toMatchObject({
      controlledBy: 'llm',
      status: 'active',
      connectionProfile: { id: 'cp' },
      selectedSystemPromptId: 's',
      selectedSubpromptIds: ['u'],
    })
  })

  it("lets the chat's talkativeness win over the character's, then a half", () => {
    const rows = toParticipantData([
      seat('a', { character, talkativeness: 0 }),
      seat('b'),
      seat('c', { character: null, isActive: false }),
      seat('d', { status: 'silent', controlledBy: 'user' }),
    ])
    expect(rows[0].character!.talkativeness).toBe(0)
    expect(rows[1].character).toMatchObject({ talkativeness: 0.5, archivedAt: null })
    expect(rows[1]).toMatchObject({ selectedSystemPromptId: null, selectedSubpromptIds: [] })
    expect(rows[2]).toMatchObject({ character: null, status: 'absent' })
    expect(rows[3]).toMatchObject({ status: 'silent', controlledBy: 'user' })
    expect(toParticipantData(null)).toEqual([])
  })
})

describe('who speaks', () => {
  const data = toParticipantData([
    seat('mine', { controlledBy: 'user', character: { id: 'c1', name: 'Aveline', avatarUrl: '/a.png', defaultImage: image } }),
    seat('taken', { controlledBy: 'llm' }),
    seat('model', { controlledBy: 'llm', character: { id: 'c3', name: 'Corwin', avatarUrl: '/c.png' } }),
    seat('gone', { controlledBy: 'user', isActive: false }),
    seat('empty', { controlledBy: 'user', character: null }),
    seat('blank', { controlledBy: 'llm', character: null }),
    seat('persona', { controlledBy: 'llm', type: 'PERSONA' }),
    seat('dozing', { controlledBy: 'llm', isActive: false }),
  ])

  it('offers the operator their active seats and those they have taken over', () => {
    const controlled = toControlledCharacters(data, ['taken'])
    expect(controlled.map((c) => c.participantId)).toEqual(['mine', 'taken'])
    expect(controlled[0]).toEqual({
      participantId: 'mine',
      characterId: 'c1',
      name: 'Aveline',
      character: { defaultImage: image, avatarUrl: '/a.png' },
    })
  })

  it('gives a model every other active character seat', () => {
    const played = toLlmParticipants(data, ['taken'])
    expect(played.map((p) => p.id)).toEqual(['model', 'blank'])
    expect(played[0]).toEqual({
      id: 'model',
      characterId: 'c3',
      characterName: 'Corwin',
      character: { defaultImage: undefined, avatarUrl: '/c.png' },
    })
    expect(played[1]).toEqual({ id: 'blank', characterId: '', characterName: 'Unknown', character: null })
  })
})

describe('isAllLLMRoom', () => {
  const models = toParticipantsAsBase([seat('a'), seat('b')])
  const withUser = toParticipantsAsBase([seat('a'), seat('b', { controlledBy: 'user' })])

  it('is true only when models hold every seat and no person has spoken', () => {
    expect(isAllLLMRoom(models, [{ role: 'ASSISTANT' }] as any)).toBe(true)
    expect(isAllLLMRoom(models, [{ role: 'ASSISTANT' }, { role: 'USER' }] as any)).toBe(false)
    expect(isAllLLMRoom(withUser, [])).toBe(false)
  })
})
