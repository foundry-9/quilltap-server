/**
 * Tests for the image prompt expansion utilities that drive the new image tooling.
 * Validates placeholder parsing, repository lookups, context sizing, and final payload shaping.
 */

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

import {
  parsePlaceholders,
  resolvePlaceholders,
  getAllDescriptionTiers,
  buildExpansionContext,
  preparePromptExpansion,
} from '@/lib/image-gen/prompt-expansion'
import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>

const now = new Date().toISOString()
const userId = '11111111-1111-1111-1111-111111111111'

const mockDescription = {
  id: 'desc-1',
  shortPrompt: 'short desc',
  mediumPrompt: 'medium desc',
  longPrompt: 'long desc',
  completePrompt: 'complete desc',
  fullDescription: null,
  createdAt: now,
  updatedAt: now,
}

const mockCharacter = {
  id: 'char-1',
  userId,
  name: 'Mirel',
  title: 'Mage',
  description: 'A mage',
  personality: 'Curious',
  scenario: 'Adventure',
  firstMessage: '',
  exampleDialogues: null,
  systemPrompts: [],
  defaultImageId: null,
  partnerLinks: [],
  tags: [],
  isFavorite: false,
  createdAt: now,
  updatedAt: now,
  physicalDescription: mockDescription,
}

// User-controlled character (formerly persona) - after migration, personas become characters with controlledBy: 'user'
const mockUserCharacter = {
  id: 'user-char-1',
  userId,
  name: 'Aurora',
  description: 'User character description',
  controlledBy: 'user',
  tags: [],
  createdAt: now,
  updatedAt: now,
  physicalDescription: mockDescription,
}

const mockChat = {
  id: 'chat-1',
  userId,
  participants: [
    {
      id: 'participant-1',
      type: 'CHARACTER',
      characterId: mockUserCharacter.id,
      controlledBy: 'user',
      connectionProfileId: null,
      imageProfileId: null,

      displayOrder: 0,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'participant-2',
      type: 'CHARACTER',
      characterId: mockCharacter.id,
      controlledBy: 'llm',
      connectionProfileId: 'profile-1',
      imageProfileId: null,

      displayOrder: 1,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
  ],
  title: 'Test Chat',
  contextSummary: null,
  sillyTavernMetadata: null,
  tags: [],
  messageCount: 0,
  lastMessageAt: null,
  lastRenameCheckInterchange: 0,
  createdAt: now,
  updatedAt: now,
}

const mockRepos = {
  disguiseTimeline: { findByChatId: async () => [] },
  chats: {
    findById: jest.fn(),
  },
  characters: {
    findAll: jest.fn(),
    findById: jest.fn(),
    findByIds: jest.fn(),
  },
}

describe('image prompt expansion utilities', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.restoreAllMocks()
    mockGetRepositories.mockReturnValue(mockRepos as any)
    mockRepos.chats.findById.mockResolvedValue(mockChat)
    // All characters including user-controlled ones (formerly personas)
    mockRepos.characters.findAll.mockResolvedValue([mockCharacter, mockUserCharacter])
    // findById returns the appropriate character based on ID
    mockRepos.characters.findById.mockImplementation((id: string) => {
      if (id === mockCharacter.id) return Promise.resolve(mockCharacter)
      if (id === mockUserCharacter.id) return Promise.resolve(mockUserCharacter)
      return Promise.resolve(null)
    })
    // The room cast reads the seats' characters in one batch
    mockRepos.characters.findByIds.mockImplementation((ids: string[]) =>
      Promise.resolve([mockCharacter, mockUserCharacter].filter(c => ids.includes(c.id))),
    )
  })

  it('parses placeholder tokens from prompts', () => {
    const placeholders = parsePlaceholders('Draw {{Mirel}} and {{me}} under the {{Moon}}.')
    expect(placeholders).toEqual([
      { placeholder: '{{Mirel}}', name: 'Mirel' },
      { placeholder: '{{me}}', name: 'me' },
      { placeholder: '{{Moon}}', name: 'Moon' },
    ])
  })

  it('resolves "{{me}}" to the calling participant', async () => {
    const resolved = await resolvePlaceholders(
      [{ placeholder: '{{me}}', name: 'me' }],
      mockChat.id,
      'participant-1'
    )

    // All participants are now CHARACTER type (personas migrated to characters with controlledBy: 'user')
    expect(resolved[0].type).toBe('character')
    expect(resolved[0].entityId).toBe(mockUserCharacter.id)
    expect(resolved[0].descriptions?.[0].shortPrompt).toBe('short desc')
  })

  describe('{{user}} for an impersonated caller (#633)', () => {
    // Both seats belong to the model by the column; the human is speaking as
    // participant-1 through the impersonation overlay.
    const allLlmChat = {
      ...mockChat,
      participants: mockChat.participants.map(p => ({ ...p, controlledBy: 'llm' })),
      impersonatingParticipantIds: ['participant-1'],
    }

    it('resolves to a seat the model is still playing', async () => {
      mockRepos.chats.findById.mockResolvedValue(allLlmChat)

      const resolved = await resolvePlaceholders([{ placeholder: '{{user}}', name: 'user' }], mockChat.id, 'participant-1')

      expect(resolved[0].entityId).toBe(mockCharacter.id)
    })

    it('resolves to the impersonated seat when the model-played seat asks', async () => {
      mockRepos.chats.findById.mockResolvedValue(allLlmChat)

      const resolved = await resolvePlaceholders([{ placeholder: '{{user}}', name: 'user' }], mockChat.id, 'participant-2')

      expect(resolved[0].entityId).toBe(mockUserCharacter.id)
    })

    it('still resolves to the model seat for a caller who owns their seat', async () => {
      const resolved = await resolvePlaceholders([{ placeholder: '{{user}}', name: 'user' }], mockChat.id, 'participant-1')

      expect(resolved[0].entityId).toBe(mockCharacter.id)
    })
  })

  describe('{{me}} with no caller (#591)', () => {
    // An LLM seat first and the user's seat second, so the fallback and the
    // user's own character are different people.
    const llmFirstChat = {
      ...mockChat,
      participants: [mockChat.participants[1], mockChat.participants[0]],
    }
    /** The expansion's own fallback warnings (the cast may warn of other things). */
    const fallbackWarnings = (warn: jest.SpyInstance) =>
      warn.mock.calls.filter(([message]) => String(message).includes('no caller'))

    it('falls back to the first character and says so at warn', async () => {
      mockRepos.chats.findById.mockResolvedValue(llmFirstChat)
      const warn = jest.spyOn(logger, 'warn')

      const resolved = await resolvePlaceholders([{ placeholder: '{{me}}', name: 'me' }], mockChat.id)

      expect(resolved[0].entityId).toBe(mockCharacter.id)
      expect(fallbackWarnings(warn)).toEqual([[
        expect.stringContaining('no caller'),
        expect.objectContaining({ chatId: mockChat.id, placeholder: '{{me}}', participantId: 'participant-2' }),
      ]])
    })

    it('does not warn when a caller is named', async () => {
      mockRepos.chats.findById.mockResolvedValue(llmFirstChat)
      const warn = jest.spyOn(logger, 'warn')

      const resolved = await resolvePlaceholders([{ placeholder: '{{me}}', name: 'me' }], mockChat.id, 'participant-1')

      expect(resolved[0].entityId).toBe(mockUserCharacter.id)
      expect(fallbackWarnings(warn)).toEqual([])
    })

    it('does not warn for a prompt with no {{me}}, {{I}} or {{char}}', async () => {
      mockRepos.chats.findById.mockResolvedValue(llmFirstChat)
      const warn = jest.spyOn(logger, 'warn')

      await resolvePlaceholders(
        [{ placeholder: '{{Mirel}}', name: 'Mirel' }, { placeholder: '{{user}}', name: 'user' }],
        mockChat.id,
      )

      expect(fallbackWarnings(warn)).toEqual([])
    })
  })

  it('matches characters by name (including user-controlled characters)', async () => {
    const resolved = await resolvePlaceholders(
      [
        { placeholder: '{{mirel}}', name: 'mirel' },
        { placeholder: '{{Aurora}}', name: 'Aurora' },
        { placeholder: '{{Unknown}}', name: 'Unknown' },
      ],
      userId,
      mockChat.id
    )

    // LLM-controlled character
    expect(resolved[0].type).toBe('character')
    expect(resolved[0].descriptions?.length).toBeGreaterThan(0)
    // User-controlled character (formerly persona)
    expect(resolved[1].type).toBe('character')
    expect(resolved[1].descriptions?.length).toBeGreaterThan(0)
    // Unknown placeholder
    expect(resolved[2].descriptions).toEqual([])
  })

  it('resolves a {{Name}} against the room cast before the workspace', async () => {
    // A workspace namesake listed first must not take the seat's place.
    const namesake = { ...mockCharacter, id: 'char-namesake', physicalDescription: { ...mockDescription, shortPrompt: 'namesake' } }
    mockRepos.characters.findAll.mockResolvedValue([namesake, mockCharacter, mockUserCharacter])

    const resolved = await resolvePlaceholders(
      [{ placeholder: '{{Mirel}}', name: 'Mirel' }],
      userId,
      mockChat.id,
    )

    expect(resolved[0].entityId).toBe(mockCharacter.id)
    expect(resolved[0].name).toBe('Mirel')
    expect(resolved[0].descriptions?.[0].shortPrompt).toBe('short desc')
    expect(resolved[0].outward?.knownCharacterId).toBe(mockCharacter.id)
    expect(mockRepos.characters.findAll).not.toHaveBeenCalled()
  })

  it('resolves a seat by its alias, as the room knows it', async () => {
    mockRepos.characters.findByIds.mockResolvedValue([
      { ...mockCharacter, aliases: ['The Mage'] },
      mockUserCharacter,
    ])

    const resolved = await resolvePlaceholders(
      [{ placeholder: '{{the mage}}', name: 'the mage' }],
      userId,
      mockChat.id,
    )

    expect(resolved[0].entityId).toBe(mockCharacter.id)
    expect(resolved[0].name).toBe('Mirel')
  })

  it('falls back to the workspace for a name no seat answers to', async () => {
    const stranger = { ...mockCharacter, id: 'char-stranger', name: 'Odile' }
    mockRepos.characters.findAll.mockResolvedValue([mockCharacter, mockUserCharacter, stranger])

    const resolved = await resolvePlaceholders(
      [{ placeholder: '{{Odile}}', name: 'Odile' }],
      userId,
      mockChat.id,
    )

    expect(resolved[0].entityId).toBe('char-stranger')
    expect(resolved[0].outward?.knownCharacterId).toBe('char-stranger')
  })

  it('returns aggregated description tiers from the primary description', () => {
    const tiers = getAllDescriptionTiers([mockDescription])
    expect(tiers).toEqual({
      short: 'short desc',
      medium: 'medium desc',
      long: 'long desc',
      complete: 'complete desc',
    })
  })

  it('builds expansion context payloads for the cheap LLM worker', () => {
    const context = buildExpansionContext(
      'Paint {{Mirel}}',
      [
        {
          placeholder: '{{Mirel}}',
          name: 'Mirel',
          type: 'character' as const,
          descriptions: [mockDescription],
        },
      ],
      'OPENAI'
    )

    expect(context.originalPrompt).toBe('Paint {{Mirel}}')
    expect(context.placeholders[0].tiers.short).toBe('short desc')
    expect(context.targetLength).toBeGreaterThan(0)
  })

  it('returns passthrough context when no placeholders exist', async () => {
    const context = await preparePromptExpansion('Describe the sky', 'OPENAI')
    expect(context.hasPlaceholders).toBe(false)
    expect(context.originalPrompt).toBe('Describe the sky')
    expect(context.targetLength).toBeGreaterThan(0)
  })

  it('prepares expansion data when placeholders are detected', async () => {
    const context = await preparePromptExpansion('Draw {{Mirel}} beside {{me}}', 'OPENAI', mockChat.id, 'participant-1')
    expect(context.hasPlaceholders).toBe(true)
    expect(context.placeholders?.length).toBe(2)
    expect(context.placeholders?.[0].tiers.short).toBe('short desc')
  })
})
