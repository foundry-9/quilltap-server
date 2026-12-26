/**
 * Unit Tests for Memory Recap Service
 * Tests lib/memory/memory-recap.ts
 * Covers memory recap generation including tiered fetching, formatting,
 * LLM summarization, and error handling.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import type { Memory } from '@/lib/schemas/types'

// Mock dependencies before imports
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  summarizeMemoryRecap: jest.fn(),
}))

jest.mock('@/lib/memory/time', () => ({
  formatMemoryAge: jest.fn(),
  memoryEventStamp: jest.fn(),
}))

jest.mock('@/lib/memory/recall/conversations', () => ({
  searchVaultConversationSummaries: jest.fn(),
  RELEVANT_CONVERSATIONS_MIN: 3,
  RELEVANT_CONVERSATIONS_MAX: 10,
  RELEVANT_CONVERSATIONS_RAMP_MIN_TOKENS: 4000,
  RELEVANT_CONVERSATIONS_RAMP_MAX_TOKENS: 32000,
  // Mirror the real renderer/note so the recap block assembles in tests.
  renderRelevantConversationsBlock: (matches: Array<{ conversationId: string; conversationTitle: string }>) =>
    matches.length === 0
      ? ''
      : `### Relevant Past Conversations\n\n${matches
          .map(m => `#### ${m.conversationTitle} (\`${m.conversationId}\`)`)
          .join('\n')}`,
  READ_CONVERSATION_CALL_NOTE:
    '_Pass any of the conversation IDs above (in backticks) to the `read_conversation` tool to revisit the full transcript._',
}))

jest.mock('@/lib/logger', () => ({
  logger: {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn().mockReturnValue({
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  },
}))

// Get mocked modules via requireMock
const repositoriesMock = jest.requireMock('@/lib/repositories/factory') as {
  getRepositories: jest.Mock
}
const cheapLlmMock = jest.requireMock('@/lib/memory/cheap-llm-tasks') as {
  summarizeMemoryRecap: jest.Mock
}
const weightingMock = jest.requireMock('@/lib/memory/time') as {
  formatMemoryAge: jest.Mock
  memoryEventStamp: jest.Mock
}
const conversationSearchMock = jest.requireMock('@/lib/memory/recall/conversations') as {
  searchVaultConversationSummaries: jest.Mock
}

const mockGetRepositories = repositoriesMock.getRepositories
const mockSummarizeMemoryRecap = cheapLlmMock.summarizeMemoryRecap
const mockFormatRelativeAge = weightingMock.formatMemoryAge
const mockMemoryEventStamp = weightingMock.memoryEventStamp
const mockSearchVaultConversationSummaries = conversationSearchMock.searchVaultConversationSummaries

// Mock repository
const mockFindRecentByImportanceTier = jest.fn()
const mockFindRecentSummarizedByCharacter = jest.fn()
const mockRepos = {
  memories: {
    findRecentByImportanceTier: mockFindRecentByImportanceTier,
  },
  chats: {
    findRecentSummarizedByCharacter: mockFindRecentSummarizedByCharacter,
  },
}

// Test fixtures
const testSelection: CheapLLMSelection = {
  provider: 'OPENAI',
  modelName: 'gpt-4o-mini',
  connectionProfileId: 'test-profile-id',
  isLocal: false,
}

const testUserId = 'test-user-id'
const testCharacterId = 'char-123'
const testCharacterName = 'Luna'
const testChatId = 'chat-456'

function makeMemory(overrides: Partial<Memory> = {}): Memory {
  return {
    id: 'mem-1',
    characterId: testCharacterId,
    content: 'Test memory content',
    summary: 'Test memory summary',
    importance: 0.8,
    keywords: ['test'],
    sourceMessageId: 'msg-1',
    sourceChatId: 'chat-1',
    createdAt: new Date('2026-03-01T00:00:00Z'),
    updatedAt: new Date('2026-03-01T00:00:00Z'),
    accessCount: 1,
    lastAccessedAt: new Date('2026-03-15T00:00:00Z'),
    ...overrides,
  } as Memory
}

describe('Memory Recap Service', () => {
  // Fresh import for each test to ensure mocks are picked up
  let generateMemoryRecap: typeof import('@/lib/memory/recall/recap').generateMemoryRecap

  beforeEach(() => {
    jest.clearAllMocks()
    mockGetRepositories.mockReturnValue(mockRepos)
    mockFormatRelativeAge.mockReturnValue('2 days ago')
    mockMemoryEventStamp.mockReturnValue('2026-03-01 09:00')
    // Default: no recent summarized chats. Tests that exercise the Recent Conversations
    // block override this.
    mockFindRecentSummarizedByCharacter.mockResolvedValue([])
    // Default: no relevant conversations. Tests that exercise the Relevant
    // Conversations list (which requires a relevanceQuery argument) override this.
    mockSearchVaultConversationSummaries.mockResolvedValue([])

    // Re-import the module under test so it picks up mocked dependencies
    jest.isolateModules(() => {
      const mod = require('@/lib/memory/recall/recap')
      generateMemoryRecap = mod.generateMemoryRecap
    })
  })

  describe('generateMemoryRecap', () => {
    it('puts consolidated digests ahead of loose shards in the high bucket', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [
          makeMemory({ id: 'a', summary: 'shard A' }),
          makeMemory({ id: 'd', summary: 'digest D', source: 'CONSOLIDATED' } as Partial<Memory>),
          makeMemory({ id: 'b', summary: 'shard B' }),
        ],
        medium: [],
        low: [],
      })
      mockSummarizeMemoryRecap.mockResolvedValue({ success: true, result: 'Narrative.' })

      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })

      const tiers = mockSummarizeMemoryRecap.mock.calls[0][1] as { high: { summary: string }[] }
      expect(tiers.high.map(m => m.summary)).toEqual(['digest D', 'shard A', 'shard B'])
    })

    it('should return empty result when no memories exist', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [],
        medium: [],
        low: [],
      })

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })

      expect(result).toEqual({ content: '', memoriesUsed: 0, memoryIds: [] })
      expect(mockSummarizeMemoryRecap).not.toHaveBeenCalled()
    })

    it('should fetch memories by importance tier', async () => {
      const highMemory = makeMemory({ id: 'high-1', summary: 'Important event', importance: 0.9 })
      const medMemory = makeMemory({ id: 'med-1', summary: 'Medium event', importance: 0.5 })
      const lowMemory = makeMemory({ id: 'low-1', summary: 'Minor event', importance: 0.2 })

      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [highMemory],
        medium: [medMemory],
        low: [lowMemory],
      })

      mockSummarizeMemoryRecap.mockResolvedValue({
        success: true,
        result: 'Luna recalls important and minor events.',
        usage: { promptTokens: 100, completionTokens: 30, totalTokens: 130 },
      })

      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })

      expect(mockFindRecentByImportanceTier).toHaveBeenCalledWith(testCharacterId, { high: 20, medium: 10, low: 5 })
    })

    it('should format memories with relative age', async () => {
      const mem1 = makeMemory({ id: 'mem-1', summary: 'First memory' })
      const mem2 = makeMemory({ id: 'mem-2', summary: 'Second memory' })

      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [mem1],
        medium: [mem2],
        low: [],
      })

      mockFormatRelativeAge.mockReturnValueOnce('5 minutes ago').mockReturnValueOnce('1 week ago')

      mockSummarizeMemoryRecap.mockResolvedValue({
        success: true,
        result: 'Summary text.',
        usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 },
      })

      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId })

      // Verify formatRelativeAge was called for each memory
      expect(mockFormatRelativeAge).toHaveBeenCalledTimes(2)
      expect(mockFormatRelativeAge).toHaveBeenCalledWith(mem1, expect.any(Date))
      expect(mockFormatRelativeAge).toHaveBeenCalledWith(mem2, expect.any(Date))

      // Verify summarizeMemoryRecap received formatted memories with age labels
      expect(mockSummarizeMemoryRecap).toHaveBeenCalledWith(
        testCharacterName,
        {
          high: [{ summary: 'First memory', age: '5 minutes ago', when: '2026-03-01 09:00' }],
          medium: [{ summary: 'Second memory', age: '1 week ago', when: '2026-03-01 09:00' }],
          low: [],
          settled: [],
        },
        testSelection,
        testUserId,
        undefined, // no chatId passed
        undefined, // no uncensored fallback
        testCharacterId
      )
    })

    it('should call LLM summarization with formatted memories', async () => {
      const highMem = makeMemory({ id: 'h1', summary: 'User loves cats', importance: 0.9 })
      const medMem = makeMemory({ id: 'm1', summary: 'User visited Paris', importance: 0.5 })

      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [highMem],
        medium: [medMem],
        low: [],
      })

      mockFormatRelativeAge.mockReturnValue('recently')

      mockSummarizeMemoryRecap.mockResolvedValue({
        success: true,
        result: 'Luna remembers that the user loves cats and visited Paris.',
        usage: { promptTokens: 120, completionTokens: 40, totalTokens: 160 },
      })

      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })

      expect(mockSummarizeMemoryRecap).toHaveBeenCalledWith(
        testCharacterName,
        {
          high: [{ summary: 'User loves cats', age: 'recently', when: '2026-03-01 09:00' }],
          medium: [{ summary: 'User visited Paris', age: 'recently', when: '2026-03-01 09:00' }],
          low: [],
          settled: [],
        },
        testSelection,
        testUserId,
        testChatId,
        undefined,
        testCharacterId
      )
    })

    it('should return formatted content and memoriesUsed count', async () => {
      const memories = [
        makeMemory({ id: 'h1', importance: 0.9 }),
        makeMemory({ id: 'h2', importance: 0.8 }),
      ]

      mockFindRecentByImportanceTier.mockResolvedValue({
        high: memories,
        medium: [makeMemory({ id: 'm1', importance: 0.5 })],
        low: [],
      })

      mockFormatRelativeAge.mockReturnValue('just now')

      const recapText = 'Luna vividly remembers several important events.'
      mockSummarizeMemoryRecap.mockResolvedValue({
        success: true,
        result: recapText,
        usage: { promptTokens: 200, completionTokens: 50, totalTokens: 250 },
      })

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })

      expect(result.memoriesUsed).toBe(3) // 2 high + 1 medium + 0 low
      expect(result.content).toContain('## What You Remember')
      expect(result.content).toContain(`As ${testCharacterName}`)
      expect(result.content).toContain(recapText)
    })

    it('should include usage stats from LLM response', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [makeMemory()],
        medium: [],
        low: [],
      })

      mockFormatRelativeAge.mockReturnValue('1 day ago')

      const expectedUsage = { promptTokens: 300, completionTokens: 80, totalTokens: 380 }
      mockSummarizeMemoryRecap.mockResolvedValue({
        success: true,
        result: 'A recap of memories.',
        usage: expectedUsage,
      })

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId })

      expect(result.usage).toEqual(expectedUsage)
    })

    it('should handle LLM failure gracefully and return empty result', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [makeMemory()],
        medium: [],
        low: [],
      })

      mockFormatRelativeAge.mockReturnValue('1 day ago')

      mockSummarizeMemoryRecap.mockResolvedValue({
        success: false,
        error: 'API rate limit exceeded',
      })

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })

      expect(result).toEqual({ content: '', memoriesUsed: 0, memoryIds: [] })
    })

    it('should return empty result when LLM returns empty string', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [makeMemory()],
        medium: [],
        low: [],
      })

      mockFormatRelativeAge.mockReturnValue('1 day ago')

      mockSummarizeMemoryRecap.mockResolvedValue({
        success: true,
        result: '',
      })

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId })

      expect(result).toEqual({ content: '', memoriesUsed: 0, memoryIds: [] })
    })

    it('should return empty result when LLM returns null result', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [makeMemory()],
        medium: [],
        low: [],
      })

      mockFormatRelativeAge.mockReturnValue('1 day ago')

      mockSummarizeMemoryRecap.mockResolvedValue({
        success: true,
        result: undefined,
      })

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId })

      expect(result).toEqual({ content: '', memoriesUsed: 0, memoryIds: [] })
    })

    it('should pass uncensored fallback options when provided', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [makeMemory()],
        medium: [],
        low: [],
      })

      mockFormatRelativeAge.mockReturnValue('1 day ago')

      mockSummarizeMemoryRecap.mockResolvedValue({
        success: true,
        result: 'Recap with uncensored fallback.',
        usage: { promptTokens: 100, completionTokens: 30, totalTokens: 130 },
      })

      const uncensoredFallback = {
        conciergePolicy: {
          failoverAllowed: true,
          desk: { textProfileId: 'uncensored-profile-id' },
        },
        availableProfiles: [
          { id: 'uncensored-profile-id', name: 'Uncensored Provider' },
        ],
        isDangerousChat: true,
      }

      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId, uncensoredFallback: uncensoredFallback as any })

      expect(mockSummarizeMemoryRecap).toHaveBeenCalledWith(
        testCharacterName,
        expect.any(Object),
        testSelection,
        testUserId,
        testChatId,
        uncensoredFallback,
        testCharacterId
      )
    })

    it('should handle repository errors gracefully', async () => {
      mockFindRecentByImportanceTier.mockRejectedValue(
        new Error('Database connection failed')
      )

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })

      expect(result).toEqual({ content: '', memoriesUsed: 0, memoryIds: [] })
    })

    it('should handle summarization throwing an exception', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [makeMemory()],
        medium: [],
        low: [],
      })

      mockFormatRelativeAge.mockReturnValue('1 day ago')

      mockSummarizeMemoryRecap.mockRejectedValue(
        new Error('Network timeout')
      )

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId })

      expect(result).toEqual({ content: '', memoriesUsed: 0, memoryIds: [] })
    })

    it('should append a Recent Conversations block listing summarized prior chats', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [makeMemory()],
        medium: [],
        low: [],
      })
      mockFormatRelativeAge.mockReturnValue('1 day ago')
      mockSummarizeMemoryRecap.mockResolvedValue({
        success: true,
        result: 'Narrative recap.',
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      })
      mockFindRecentSummarizedByCharacter.mockResolvedValue([
        { id: 'chat-A', title: 'Tea on the Verandah', contextSummary: 'They spoke of orchids.' },
        { id: 'chat-B', title: 'A Fateful Carriage Ride', contextSummary: 'A near miss with a horse.' },
      ])

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })

      expect(result.content).toContain('### Recent Conversations')
      expect(result.content).toContain('#### Tea on the Verandah (`chat-A`)')
      expect(result.content).toContain('They spoke of orchids.')
      expect(result.content).toContain('#### A Fateful Carriage Ride (`chat-B`)')
      expect(result.content).toContain('A near miss with a horse.')
      // Narrative still rendered above
      expect(result.content).toContain('Narrative recap.')
    })

    it('should render Recent Conversations even when there are no narrative memories', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [], medium: [], low: [] })
      mockFindRecentSummarizedByCharacter.mockResolvedValue([
        { id: 'chat-X', title: 'Old Friends', contextSummary: 'Reunion at the club.' },
      ])

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })

      expect(mockSummarizeMemoryRecap).not.toHaveBeenCalled()
      expect(result.content).toContain('## What You Remember')
      expect(result.content).toContain('### Recent Conversations')
      expect(result.content).toContain('#### Old Friends (`chat-X`)')
    })

    it('should pass the current chatId as excludeChatId when looking up recent conversations', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [], medium: [], low: [] })
      mockFindRecentSummarizedByCharacter.mockResolvedValue([])

      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })

      expect(mockFindRecentSummarizedByCharacter).toHaveBeenCalledWith(
        testCharacterId,
        expect.objectContaining({ excludeChatId: testChatId })
      )
    })

    it('should scale the recap conversation-list limit with maxContext (3→10 over 4K→32K)', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [], medium: [], low: [] })
      mockFindRecentSummarizedByCharacter.mockResolvedValue([])

      // 4K → 3
      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, maxContext: 4000 })
      expect(mockFindRecentSummarizedByCharacter).toHaveBeenLastCalledWith(
        testCharacterId,
        expect.objectContaining({ limit: 3 })
      )

      // 32K → 10
      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, maxContext: 32000 })
      expect(mockFindRecentSummarizedByCharacter).toHaveBeenLastCalledWith(
        testCharacterId,
        expect.objectContaining({ limit: 10 })
      )

      // Midpoint 18K → 3 + 0.5*7 = 6.5 → rounds to 7
      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, maxContext: 18000 })
      expect(mockFindRecentSummarizedByCharacter).toHaveBeenLastCalledWith(
        testCharacterId,
        expect.objectContaining({ limit: 7 })
      )

      // Below 4K clamps to MIN
      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, maxContext: 2000 })
      expect(mockFindRecentSummarizedByCharacter).toHaveBeenLastCalledWith(
        testCharacterId,
        expect.objectContaining({ limit: 3 })
      )

      // Above 32K clamps to MAX
      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, maxContext: 200000 })
      expect(mockFindRecentSummarizedByCharacter).toHaveBeenLastCalledWith(
        testCharacterId,
        expect.objectContaining({ limit: 10 })
      )

      // null/undefined defaults to MAX
      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, maxContext: null })
      expect(mockFindRecentSummarizedByCharacter).toHaveBeenLastCalledWith(
        testCharacterId,
        expect.objectContaining({ limit: 10 })
      )
    })

    it('should render a Relevant Past Conversations list from vault semantic search', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [], medium: [], low: [] })
      mockFindRecentSummarizedByCharacter.mockResolvedValue([])
      mockSearchVaultConversationSummaries.mockResolvedValue([
        { conversationId: 'rel-A', conversationTitle: 'The Orchid Wager', relativePath: 'Conversation Summaries/orchid.md', score: 0.9 },
      ])

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId, maxContext: 32000, relevanceQuery: 'orchids and wagers', embeddingProfileId: 'embed-profile-1' })

      expect(mockSearchVaultConversationSummaries).toHaveBeenCalledWith(
        expect.objectContaining({
          characterId: testCharacterId,
          query: 'orchids and wagers',
          embeddingProfileId: 'embed-profile-1',
          excludeConversationId: testChatId,
        })
      )
      expect(result.content).toContain('### Relevant Past Conversations')
      expect(result.content).toContain('#### The Orchid Wager (`rel-A`)')
      expect(result.content).toContain('read_conversation')
    })

    it('should not call vault search when no relevance query is supplied', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [], medium: [], low: [] })
      mockFindRecentSummarizedByCharacter.mockResolvedValue([])

      await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })

      expect(mockSearchVaultConversationSummaries).not.toHaveBeenCalled()
    })

    it('should dedup a conversation present in both lists, keeping it in relevant', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [], medium: [], low: [] })
      mockFindRecentSummarizedByCharacter.mockResolvedValue([
        { id: 'dup', title: 'Shared Memory', contextSummary: 'It was a fine afternoon.' },
        { id: 'recent-only', title: 'Recent Only', contextSummary: 'A quiet evening.' },
      ])
      mockSearchVaultConversationSummaries.mockResolvedValue([
        { conversationId: 'dup', conversationTitle: 'Shared Memory', relativePath: 'x.md', score: 0.95 },
      ])

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId, maxContext: 32000, relevanceQuery: 'a fine afternoon' })

      // 'dup' appears once, under Relevant; the Recent list keeps only 'recent-only'.
      expect(result.content).toContain('### Relevant Past Conversations')
      expect(result.content).toContain('#### Shared Memory (`dup`)')
      expect(result.content).toContain('#### Recent Only (`recent-only`)')
      const dupOccurrences = (result.content.match(/`dup`/g) || []).length
      expect(dupOccurrences).toBe(1)
    })

    it('should count memories across all tiers correctly', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({
        high: [makeMemory({ id: 'h1' }), makeMemory({ id: 'h2' }), makeMemory({ id: 'h3' })],
        medium: [makeMemory({ id: 'm1' }), makeMemory({ id: 'm2' })],
        low: [makeMemory({ id: 'l1' })],
      })

      mockFormatRelativeAge.mockReturnValue('recently')

      mockSummarizeMemoryRecap.mockResolvedValue({
        success: true,
        result: 'A rich recap of many memories.',
        usage: { promptTokens: 400, completionTokens: 100, totalTokens: 500 },
      })

      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId })

      expect(result.memoriesUsed).toBe(6) // 3 + 2 + 1
      expect(mockFormatRelativeAge).toHaveBeenCalledTimes(6)
    })
  })
  /**
   * Bug 158 — the recap's "Recent Conversations" list.
   *
   * The block used to inline `contextSummary` whole, with no cap and no closing
   * note. A chat created before the seed was fixed carries its own scenario in
   * that column, so an unsummarized prior chat put 9 KB of stage direction into
   * the prompt and the character acted from it. These pin the two guards.
   */
  describe('Recent Conversations guards (bug 158)', () => {
    const scenario =
      '# Scenario: Amy\'s Pool\n\n' +
      'Follow the stream north from the Troll Bridge — not across it, not under it, ' +
      'but along the east bank, on the same side as the mansion and the Cottage, where ' +
      'the grass is soft and the path is more suggestion than fact. A hundred yards, then ' +
      'two hundred, and the Cottage is somewhere behind your right shoulder, screened by ' +
      'its privacy hedge. Amy is in her pool, and Charlie walks up the path and sits down ' +
      'on the flat rocks next to it.'

    const recap = async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [], medium: [], low: [] })
      const result = await generateMemoryRecap({ characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId })
      return result.content
    }

    it('caps each entry so one oversized summary cannot dominate the prompt', async () => {
      mockFindRecentSummarizedByCharacter.mockResolvedValue([
        { id: 'chat-pool', title: 'Damp Curtains and Cold Water', contextSummary: scenario },
      ])

      const block = await recap()

      expect(block).toContain('#### Damp Curtains and Cold Water (`chat-pool`)')

      // The entry's body, between its heading and the closing note, is capped.
      const body = block
        .split('#### Damp Curtains and Cold Water (`chat-pool`)\n')[1]
        .split('\n\n_Pass any')[0]
      expect(body.length).toBeLessThanOrEqual(280)
      expect(body.length).toBeLessThan(scenario.length)

      // The trailing stage direction is the part that captured the greeting.
      expect(block).not.toContain('Amy is in her pool')
      expect(body.endsWith('…')).toBe(true)
    })

    it('closes with the read_conversation note, framing entries as past transcripts', async () => {
      mockFindRecentSummarizedByCharacter.mockResolvedValue([
        { id: 'chat-1', title: 'The Wrong Wall', contextSummary: 'They argued about a wall.' },
      ])

      const block = await recap()

      expect(block).toContain('`read_conversation`')
    })

    it('leaves a short summary intact', async () => {
      mockFindRecentSummarizedByCharacter.mockResolvedValue([
        { id: 'chat-1', title: 'The Wrong Wall', contextSummary: 'They argued about a wall.' },
      ])

      const block = await recap()

      expect(block).toContain('They argued about a wall.')
      expect(block).not.toContain('…')
    })

    it('lists a chat by title and ID alone when its summary is withheld (#1024)', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [], medium: [], low: [] })
      mockFindRecentSummarizedByCharacter.mockResolvedValue([
        { id: 'chat-late', title: 'The Silver', contextSummary: 'They planned a theft.' },
        { id: 'chat-own', title: 'The Wrong Wall', contextSummary: 'They argued about a wall.' },
      ])
      const { content } = await generateMemoryRecap({
        characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId,
        summaryWithheld: async chat => chat.id === 'chat-late',
      })
      expect(content).toContain('#### The Silver (`chat-late`)')
      expect(content).not.toContain('theft')
      expect(content).toContain('They argued about a wall.')
    })

    it('lists a withheld chat found by an old vault copy by title and ID alone too (#1024)', async () => {
      mockSearchVaultConversationSummaries.mockResolvedValueOnce([
        { conversationId: 'chat-late', conversationTitle: 'The Silver', relativePath: 'Conversation Summaries/The Silver.md', score: 0.9, firstMessageAt: null, lastMessageAt: null },
      ])
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [], medium: [], low: [] })
      mockFindRecentSummarizedByCharacter.mockResolvedValue([
        { id: 'chat-late', title: 'The Silver', contextSummary: 'They planned a theft.' },
      ])
      const { content } = await generateMemoryRecap({
        characterId: testCharacterId, characterName: testCharacterName, selection: testSelection, userId: testUserId, chatId: testChatId,
        relevanceQuery: 'the silver', summaryWithheld: async () => true,
      })
      expect(content).toContain('### Relevant Past Conversations\n\n#### The Silver (`chat-late`)\n\n_Pass any')
      expect(content).not.toContain('theft')
    })

    it('renders a heading alone when a summary is empty, rather than a blank line', async () => {
      mockFindRecentSummarizedByCharacter.mockResolvedValue([
        { id: 'chat-1', title: 'Untold', contextSummary: '   ' },
      ])

      const block = await recap()

      expect(block).toContain('#### Untold (`chat-1`)')
      expect(block).not.toContain('(`chat-1`)\n ')
    })
  })
  describe('generateMemoryRecap as a recall pool (Phase E)', () => {
    it('leaves out the rows another pool delivers, reading that many more per tier', async () => {
      const archived = makeMemory({ id: 'archived', summary: 'already in the archive', importance: 0.9 })
      const fresh = makeMemory({ id: 'fresh', summary: 'only the recap says this', importance: 0.9 })
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [archived, fresh], medium: [], low: [] })
      mockSummarizeMemoryRecap.mockResolvedValue({ success: true, result: 'A narrative.' })

      const result = await generateMemoryRecap({
        characterId: testCharacterId,
        characterName: testCharacterName,
        selection: testSelection,
        userId: testUserId,
        excludeIds: new Set(['archived']),
      })

      expect(mockFindRecentByImportanceTier).toHaveBeenCalledWith(testCharacterId, { high: 21, medium: 11, low: 6 })
      const tiers = mockSummarizeMemoryRecap.mock.calls[0][1] as { high: Array<{ summary: string }> }
      expect(tiers.high.map(m => m.summary)).toEqual(['only the recap says this'])
      expect(result.memoryIds).toEqual(['fresh'])
    })

    it('sends the archive rows as settled facts, dated to the minute, without building the narrative from them', async () => {
      const told = makeMemory({ id: 'told', summary: 'told tobias about the job offer at dinner', importance: 0.95 })
      const stale = makeMemory({ id: 'stale', summary: 'tobias does not know about the job offer', importance: 0.85 })
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [told, stale], medium: [], low: [] })
      mockSummarizeMemoryRecap.mockResolvedValue({ success: true, result: 'A narrative.' })
      mockMemoryEventStamp.mockImplementation((m: unknown) =>
        (m as Memory).id === 'told' ? '2026-12-03 11:43' : '2026-12-04 22:48',
      )

      const result = await generateMemoryRecap({
        characterId: testCharacterId,
        characterName: testCharacterName,
        selection: testSelection,
        userId: testUserId,
        excludeIds: new Set(['told']),
        settled: [told],
      })

      const tiers = mockSummarizeMemoryRecap.mock.calls[0][1] as {
        high: Array<{ summary: string; when: string }>
        settled: Array<{ summary: string; when: string }>
      }
      expect(tiers.high).toEqual([expect.objectContaining({ summary: 'tobias does not know about the job offer', when: '2026-12-04 22:48' })])
      expect(tiers.settled).toEqual([expect.objectContaining({ summary: 'told tobias about the job offer at dinner', when: '2026-12-03 11:43' })])
      expect(mockMemoryEventStamp).toHaveBeenCalledWith(stale, { withTime: true })
      // The settled rows are not the narrative's rows.
      expect(result.memoryIds).toEqual(['stale'])
    })

    it('reports no rows when no narrative came back', async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [makeMemory({ id: 'm1' })], medium: [], low: [] })
      mockSummarizeMemoryRecap.mockResolvedValue({ success: true, result: '' })
      mockSearchVaultConversationSummaries.mockResolvedValue([
        { conversationId: 'c1', conversationTitle: 'Old', relativePath: 'x.md', score: 0.9, firstMessageAt: null, lastMessageAt: null },
      ])

      const result = await generateMemoryRecap({
        characterId: testCharacterId,
        characterName: testCharacterName,
        selection: testSelection,
        userId: testUserId,
        relevanceQuery: 'the moment',
      })

      expect(result.content).not.toBe('')
      expect(result.memoryIds).toEqual([])
    })

    it("searches the relevant list on the turn's own vector", async () => {
      mockFindRecentByImportanceTier.mockResolvedValue({ high: [], medium: [], low: [] })
      const vector = new Float32Array([0.1, 0.2])

      await generateMemoryRecap({
        characterId: testCharacterId,
        characterName: testCharacterName,
        selection: testSelection,
        userId: testUserId,
        relevanceQuery: 'the turn query',
        relevanceEmbedding: vector,
      })

      expect(mockSearchVaultConversationSummaries).toHaveBeenCalledWith(
        expect.objectContaining({ query: 'the turn query', precomputedEmbedding: vector }),
      )
    })
  })
})
