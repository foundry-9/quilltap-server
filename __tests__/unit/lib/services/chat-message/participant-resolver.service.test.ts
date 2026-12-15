jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))

jest.mock('@/lib/chat/connection-resolver', () => ({
  resolveConnectionProfile: jest.fn(() => 'conn-1'),
}))

import {
  resolveRespondingParticipant,
  resolveOperatorFloor,
  getRoleplayTemplate,
  loadAllParticipantData,
} from '@/lib/services/chat-message/participant-resolver.service'
import { CharacterArchivedError } from '@/lib/database/repositories/characters.repository'
import type { ChatMetadataBase, ChatParticipantBase, Character } from '@/lib/schemas/types'

const now = new Date().toISOString()

const makeCharParticipant = (id: string, characterId: string, overrides: Partial<ChatParticipantBase> = {}): ChatParticipantBase => ({
  id,
  type: 'CHARACTER',
  characterId,
  controlledBy: 'llm',
  connectionProfileId: null,
  imageProfileId: null,
  displayOrder: 0,
  isActive: true,
  status: 'active',
  hasHistoryAccess: true,
  joinScenario: null,
  createdAt: now,
  updatedAt: now,
  ...overrides,
})

const makeChar = (id: string, talkativeness = 0.5, archivedAt: string | null = null): Character => ({
  id,
  userId: 'user-1',
  name: `Character ${id}`,
  title: null,
  description: null,
  personality: null,
  scenario: null,
  firstMessage: null,
  exampleDialogues: null,
  systemPrompts: [],
  avatarUrl: null,
  defaultImageId: null,
  defaultConnectionProfileId: null,
  sillyTavernData: null,
  isFavorite: false,
  talkativeness,
  partnerLinks: [],
  tags: [],
  avatarOverrides: [],
  physicalDescriptions: [],
  createdAt: now,
  updatedAt: now,
  archivedAt,
} as unknown as Character)

const buildChat = (participants: ChatParticipantBase[], spokenJson: string | null = null): ChatMetadataBase => ({
  id: 'chat-1',
  userId: 'user-1',
  participants,
  spokenThisCycleParticipantIds: spokenJson,
  imageProfileId: null,
} as unknown as ChatMetadataBase)

const buildRepos = (characters: Map<string, Character>, messages: unknown[] = []) => ({
  chats: {
    getMessages: jest.fn().mockResolvedValue(messages),
    // The resolver draws and stores the cycle's rotation before picking.
    update: jest.fn().mockResolvedValue(undefined),
  },
  characters: {
    findById: jest.fn((id: string) => Promise.resolve(characters.get(id) ?? null)),
    // The room's character map is one batched read. Like the real `findByIds`,
    // this returns only the rows it could resolve.
    findByIds: jest.fn((ids: string[]) =>
      Promise.resolve(ids.map(id => characters.get(id)).filter((c): c is Character => !!c)),
    ),
  },
  connections: {
    findById: jest.fn().mockResolvedValue({ id: 'conn-1', apiKeyId: null }),
    findApiKeyById: jest.fn().mockResolvedValue(null),
  },
}) as never

describe('resolveRespondingParticipant — first-responder selection', () => {
  it('picks the only LLM character when there is only one (and skips user-controlled chars)', async () => {
    const p1 = makeCharParticipant('p1', 'char-1', { controlledBy: 'user' })
    const p2 = makeCharParticipant('p2', 'char-2')
    const chat = buildChat([p1, p2])
    const repos = buildRepos(new Map([['char-1', makeChar('char-1')], ['char-2', makeChar('char-2')]]))

    const result = await resolveRespondingParticipant(repos, chat)
    expect(result.characterParticipant.id).toBe('p2')
  })

  it('honours an explicit requestedRespondingParticipantId', async () => {
    const p1 = makeCharParticipant('p1', 'char-1')
    const p2 = makeCharParticipant('p2', 'char-2')
    const chat = buildChat([p1, p2])
    const repos = buildRepos(new Map([['char-1', makeChar('char-1')], ['char-2', makeChar('char-2')]]))

    const result = await resolveRespondingParticipant(repos, chat, 'p2')
    expect(result.characterParticipant.id).toBe('p2')
  })

  it('refuses to resolve an archived character as a responder', async () => {
    const participant = makeCharParticipant('p1', 'char-1')
    const chat = buildChat([participant])
    const repos = buildRepos(new Map([['char-1', makeChar('char-1', 0.5, '2026-08-10T00:00:00.000Z')]]))

    await expect(resolveRespondingParticipant(repos, chat)).rejects.toThrow(CharacterArchivedError)
  })

  it('uses weighted selection for multiple LLM candidates and respects spokenThisCycle', async () => {
    const p1 = makeCharParticipant('p1', 'char-1')
    const p2 = makeCharParticipant('p2', 'char-2')
    const p3 = makeCharParticipant('p3', 'char-3')
    const chat = buildChat([p1, p2, p3], JSON.stringify(['p1']))
    const characters = new Map([
      ['char-1', makeChar('char-1', 0.5)],
      ['char-2', makeChar('char-2', 0.5)],
      ['char-3', makeChar('char-3', 0.5)],
    ])
    const repos = buildRepos(characters)

    // With p1 already in spoken-this-cycle, selection should land on p2 or p3
    // (never p1) across many trials.
    const picks = new Set<string>()
    for (let i = 0; i < 20; i++) {
      const result = await resolveRespondingParticipant(repos, chat)
      picks.add(result.characterParticipant.id)
    }
    expect(picks.has('p1')).toBe(false)
    expect(picks.size).toBeGreaterThan(0)
  })

  it('excludes user-controlled candidates from the first-responder pool', async () => {
    const userChar = makeCharParticipant('u1', 'char-user', { controlledBy: 'user' })
    const p2 = makeCharParticipant('p2', 'char-2')
    const p3 = makeCharParticipant('p3', 'char-3')
    const chat = buildChat([userChar, p2, p3])
    const repos = buildRepos(new Map([
      ['char-user', makeChar('char-user')],
      ['char-2', makeChar('char-2')],
      ['char-3', makeChar('char-3')],
    ]))

    for (let i = 0; i < 20; i++) {
      const result = await resolveRespondingParticipant(repos, chat)
      expect(result.characterParticipant.controlledBy).not.toBe('user')
    }
  })

  it('attributes userParticipantId to the active speaker, not the first user-controlled participant', async () => {
    // Two user-controlled characters (Jackie first, Revenant later) + one LLM.
    const jackie = makeCharParticipant('u-jackie', 'char-jackie', { controlledBy: 'user', displayOrder: 0 })
    const abigail = makeCharParticipant('p-abigail', 'char-abigail', { displayOrder: 1 })
    const revenant = makeCharParticipant('u-revenant', 'char-revenant', { controlledBy: 'user', displayOrder: 2 })
    const chat = buildChat([jackie, abigail, revenant])
    const repos = buildRepos(new Map([
      ['char-jackie', makeChar('char-jackie')],
      ['char-abigail', makeChar('char-abigail')],
      ['char-revenant', makeChar('char-revenant')],
    ]))

    // Speaking As Revenant → the saved user message is attributed to Revenant.
    const speakingAsRevenant = await resolveRespondingParticipant(repos, chat, undefined, false, 'u-revenant')
    expect(speakingAsRevenant.userParticipantId).toBe('u-revenant')
    // Abigail still responds (the LLM character).
    expect(speakingAsRevenant.characterParticipant.id).toBe('p-abigail')

    // No selection → falls back to the first user-controlled participant (Jackie).
    const noSelection = await resolveRespondingParticipant(repos, chat)
    expect(noSelection.userParticipantId).toBe('u-jackie')
  })
})

describe('resolveOperatorFloor — the model answers only as a seat it voices (#672)', () => {
  const floorChat = (participants: ChatParticipantBase[], impersonatingParticipantIds: string[] = []) =>
    ({ participants, impersonatingParticipantIds })

  it('is the operator\'s floor when the only character is one they have taken over', () => {
    const only = makeCharParticipant('p1', 'c1')
    expect(resolveOperatorFloor(floorChat([only], ['p1']))).toEqual({ reason: 'no-model-seat', seatId: null })
  })

  it('is the operator\'s floor when they play every character present', () => {
    const own = makeCharParticipant('u1', 'c1', { controlledBy: 'user' })
    const taken = makeCharParticipant('p2', 'c2')
    expect(resolveOperatorFloor(floorChat([own, taken], ['p2']))).toEqual({ reason: 'no-model-seat', seatId: null })
  })

  it('leaves the turn to the model while one character is still its to voice', () => {
    const taken = makeCharParticipant('p1', 'c1')
    const ai = makeCharParticipant('p2', 'c2')
    expect(resolveOperatorFloor(floorChat([taken, ai], ['p1']))).toBeNull()
  })

  it('does not count an absent AI character as somebody to answer', () => {
    const taken = makeCharParticipant('p1', 'c1')
    const away = makeCharParticipant('p2', 'c2', { status: 'absent', isActive: false })
    expect(resolveOperatorFloor(floorChat([taken, away], ['p1']))).toEqual({ reason: 'no-model-seat', seatId: null })
  })

  it('refuses a named seat the operator plays, and allows a named AI seat', () => {
    const taken = makeCharParticipant('p1', 'c1')
    const ai = makeCharParticipant('p2', 'c2')
    const chat = floorChat([taken, ai], ['p1'])
    expect(resolveOperatorFloor(chat, 'p1')).toEqual({ reason: 'operator-seat', seatId: 'p1' })
    expect(resolveOperatorFloor(chat, 'p2')).toBeNull()
  })

  it('leaves a room with no present character to the resolver\'s own error', () => {
    expect(resolveOperatorFloor(floorChat([]))).toBeNull()
  })
})

describe('getRoleplayTemplate — the chat\'s own template only', () => {
  const TEMPLATES: Record<string, { systemPrompt: string }> = {
    'tpl-chat': { systemPrompt: 'chat-own template' },
    'tpl-project': { systemPrompt: 'project default template' },
    'tpl-user': { systemPrompt: 'user default template' },
  }

  const buildTemplateRepos = (project: { defaultRoleplayTemplateId?: string | null } | null) => {
    const update = jest.fn().mockResolvedValue(undefined)
    const projectsFindById = jest.fn((_id: string) => Promise.resolve(project))
    const repos = {
      chats: { update },
      projects: { findById: projectsFindById },
      roleplayTemplates: {
        findById: jest.fn((id: string) => Promise.resolve(TEMPLATES[id] ?? null)),
      },
    } as never
    return { repos, update, projectsFindById }
  }

  const chatWith = (overrides: Partial<ChatMetadataBase>): ChatMetadataBase => ({
    id: 'chat-1',
    roleplayTemplateId: null,
    projectId: null,
    ...overrides,
  } as unknown as ChatMetadataBase)

  it("uses the chat's own template", async () => {
    const { repos, update, projectsFindById } = buildTemplateRepos({ defaultRoleplayTemplateId: 'tpl-project' })
    const chat = chatWith({ roleplayTemplateId: 'tpl-chat', projectId: 'proj-1' })

    const result = await getRoleplayTemplate(repos, chat)

    expect(result).toEqual({ systemPrompt: 'chat-own template' })
    expect(projectsFindById).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('treats a null template as "No Template": no project or global default is inherited or saved (#368)', async () => {
    const { repos, update, projectsFindById } = buildTemplateRepos({ defaultRoleplayTemplateId: 'tpl-project' })
    const chat = chatWith({ roleplayTemplateId: null, projectId: 'proj-1' })

    const result = await getRoleplayTemplate(repos, chat)

    expect(result).toBeNull()
    expect(projectsFindById).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('returns null when the chat points at a template that no longer exists', async () => {
    const { repos, update } = buildTemplateRepos(null)
    const chat = chatWith({ roleplayTemplateId: 'tpl-gone' })

    const result = await getRoleplayTemplate(repos, chat)

    expect(result).toBeNull()
    expect(update).not.toHaveBeenCalled()
  })
})

describe('loadAllParticipantData', () => {
  it('loads the whole present cast in one batched read', async () => {
    const participants = [
      makeCharParticipant('p1', 'char-1'),
      makeCharParticipant('p2', 'char-2'),
      makeCharParticipant('p3', 'char-3', { controlledBy: 'user' }),
    ]
    const characters = new Map([
      ['char-1', makeChar('char-1')],
      ['char-2', makeChar('char-2')],
      ['char-3', makeChar('char-3')],
    ])
    const repos = buildRepos(characters) as unknown as {
      characters: { findById: jest.Mock; findByIds: jest.Mock }
    }

    const { participantCharacters } = await loadAllParticipantData(
      repos as never,
      buildChat(participants),
      characters.get('char-1')!,
    )

    expect(participantCharacters.size).toBe(3)
    expect(repos.characters.findByIds).toHaveBeenCalledTimes(1)
    // The per-seat read is what this replaced.
    expect(repos.characters.findById).not.toHaveBeenCalled()
  })

  it('reuses the responding character instead of re-reading it', async () => {
    const participants = [makeCharParticipant('p1', 'char-1')]
    // Deliberately absent from the repo: only the preloaded copy can satisfy it.
    const repos = buildRepos(new Map())

    const primary = makeChar('char-1')
    const { participantCharacters } = await loadAllParticipantData(
      repos as never,
      buildChat(participants),
      primary,
    )

    expect(participantCharacters.get('char-1')).toBe(primary)
  })

  it('skips seats that are not present', async () => {
    const participants = [
      makeCharParticipant('p1', 'char-1'),
      makeCharParticipant('p-left', 'char-2', { status: 'absent' }),
    ]
    const characters = new Map([
      ['char-1', makeChar('char-1')],
      ['char-2', makeChar('char-2')],
    ])
    const repos = buildRepos(characters)

    const { participantCharacters } = await loadAllParticipantData(
      repos as never,
      buildChat(participants),
      characters.get('char-1')!,
    )

    expect([...participantCharacters.keys()]).toEqual(['char-1'])
  })

  it('omits a character whose vault is unreadable rather than failing the turn', async () => {
    const participants = [
      makeCharParticipant('p1', 'char-1'),
      makeCharParticipant('p2', 'char-shelved'),
    ]
    // The batched list overlay drops a character whose vault is unavailable,
    // where the old per-seat `findById` threw and took the whole reply with it.
    const characters = new Map([['char-1', makeChar('char-1')]])
    const repos = buildRepos(characters)

    const { participantCharacters } = await loadAllParticipantData(
      repos as never,
      buildChat(participants),
      characters.get('char-1')!,
    )

    expect(participantCharacters.has('char-1')).toBe(true)
    expect(participantCharacters.has('char-shelved')).toBe(false)
  })
})
