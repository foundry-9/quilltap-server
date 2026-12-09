/**
 * Unit tests for LLM logging service
 */

// llm-logging.service is mocked globally in jest.setup.ts; this suite tests the real implementation.
jest.unmock('@/lib/services/llm-logging.service')

import {
  isLoggingEnabled,
  logLLMCall,
  getTotalTokenUsage,
  cleanupOldLogs,
} from '../../../../lib/services/llm-logging.service'
import { getRepositories } from '../../../../lib/repositories/factory'
import { accountLLMCall } from '@/lib/services/usage-accounting.service'
import { getInstanceSettings, defaultInstanceSettings } from '@/lib/instance-settings'

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}))

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))

jest.mock('@/lib/services/usage-accounting.service', () => ({
  accountLLMCall: jest.fn().mockResolvedValue(undefined),
}))

const mockGetRepositories = jest.mocked(getRepositories)
const mockGetInstanceSettings = jest.mocked(getInstanceSettings)

function createMockRepos() {
  return {
    llmLogs: {
      create: jest.fn(),
      findByUserId: jest.fn(),
      getTotalTokenUsage: jest.fn(),
      cleanupOldLogs: jest.fn(),
      deleteByUserId: jest.fn(),
    },
  } as any
}

describe('llm-logging.service', () => {
  let mockRepos: ReturnType<typeof createMockRepos>

  beforeEach(() => {
    jest.clearAllMocks()
    mockRepos = createMockRepos()
    mockGetRepositories.mockReturnValue(mockRepos)
  })

  describe('isLoggingEnabled', () => {
    it('returns settings when logging is enabled', async () => {
      mockGetInstanceSettings.mockResolvedValue({
        llmLoggingSettings: {
          enabled: true,
          retentionDays: 14,
        },
      } as never)

      const result = await isLoggingEnabled('user-1')

      expect(result).toEqual({
        enabled: true,
        retentionDays: 14,
      })
    })

    it('returns null when logging is disabled', async () => {
      mockGetInstanceSettings.mockResolvedValue({
        llmLoggingSettings: {
          enabled: false,
          retentionDays: 7,
        },
      } as never)

      const result = await isLoggingEnabled('user-1')

      expect(result).toBeNull()
    })

    it('defaults to enabled when settings missing', async () => {
      mockGetInstanceSettings.mockResolvedValue(defaultInstanceSettings())

      const result = await isLoggingEnabled('user-1')

      expect(result).toEqual({
        enabled: true,
        retentionDays: 30,
      })
    })
  })

  describe('logLLMCall', () => {
    const call = {
      userId: 'user-1',
      type: 'MEMORY_EXTRACTION' as const,
      chatId: 'chat-1',
      provider: 'openai',
      modelName: 'gpt-4o',
      connectionProfileId: 'profile-1',
      request: { messages: [{ role: 'user', content: 'Hi' }] },
      response: { content: 'Hello' },
      usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
    }

    it('accounts the call even when logging is off', async () => {
      mockGetInstanceSettings.mockResolvedValue({
        llmLoggingSettings: { enabled: false, retentionDays: 30 },
      } as never)
      const result = await logLLMCall(call)
      expect(result).toBeNull()
      expect(mockRepos.llmLogs.create).not.toHaveBeenCalled()
      expect(jest.mocked(accountLLMCall)).toHaveBeenCalledWith(call)
    })

    it('accounts the call once when logging is on', async () => {
      mockGetInstanceSettings.mockResolvedValue(defaultInstanceSettings())
      mockRepos.llmLogs.create.mockResolvedValue({ id: 'log-1' })
      await logLLMCall(call)
      expect(mockRepos.llmLogs.create).toHaveBeenCalledTimes(1)
      expect(jest.mocked(accountLLMCall)).toHaveBeenCalledTimes(1)
    })

    it('creates log entry when logging enabled', async () => {
      mockGetInstanceSettings.mockResolvedValue({
        llmLoggingSettings: {
          enabled: true,
          retentionDays: 30,
        },
      } as never)

      mockRepos.llmLogs.create.mockResolvedValue({ id: 'log-1' })

      const result = await logLLMCall({
        userId: 'user-1',
        type: 'chat',
        messageId: 'msg-1',
        chatId: 'chat-1',
        characterId: 'char-1',
        provider: 'openai',
        modelName: 'gpt-4o',
        request: {
          messages: [
            { role: 'system', content: 'System prompt' },
            { role: 'user', content: 'Hello world' },
          ],
          temperature: 0.7,
          maxTokens: 200,
          tools: [{ name: 'search_web' }],
        },
        response: {
          content: 'Hi there!',
        },
        usage: {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
        },
        cacheUsage: {
          cacheCreationInputTokens: 3,
          cacheReadInputTokens: 2,
        },
        durationMs: 1234,
      })

      expect(result).toEqual({ id: 'log-1' })
      expect(mockRepos.llmLogs.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          type: 'chat',
          messageId: 'msg-1',
          chatId: 'chat-1',
          characterId: 'char-1',
          provider: 'openai',
          modelName: 'gpt-4o',
          durationMs: 1234,
          request: expect.objectContaining({
            messageCount: 2,
            messages: [
              { role: 'system', content: 'System prompt', contentLength: 13, hasAttachments: false },
              { role: 'user', content: 'Hello world', contentLength: 11, hasAttachments: false },
            ],
            temperature: 0.7,
            maxTokens: 200,
            toolCount: 1,
          }),
          response: expect.objectContaining({
            content: 'Hi there!',
            contentLength: 9,
            error: null,
          }),
          usage: {
            promptTokens: 10,
            completionTokens: 5,
            totalTokens: 15,
          },
          cacheUsage: {
            cacheCreationInputTokens: 3,
            cacheReadInputTokens: 2,
          },
        })
      )
    })

    it('returns null when logging disabled', async () => {
      mockGetInstanceSettings.mockResolvedValue({
        llmLoggingSettings: {
          enabled: false,
          retentionDays: 30,
        },
      } as never)

      const result = await logLLMCall({
        userId: 'user-1',
        type: 'chat',
        provider: 'openai',
        modelName: 'gpt-4o',
        request: { messages: [{ role: 'user', content: 'Hello' }] },
        response: { content: 'Hi' },
      })

      expect(result).toBeNull()
      expect(mockRepos.llmLogs.create).not.toHaveBeenCalled()
    })
  })

  describe('getTotalTokenUsage', () => {
    it('returns usage summary from repository', async () => {
      mockRepos.llmLogs.getTotalTokenUsage.mockResolvedValue({
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
      })

      const result = await getTotalTokenUsage('user-1')

      expect(result).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 })
    })
  })

  describe('cleanupOldLogs', () => {
    it('returns the count when successful', async () => {
      mockRepos.llmLogs.cleanupOldLogs.mockResolvedValue(4)

      const cleanupResult = await cleanupOldLogs('user-1', 30)

      expect(cleanupResult).toBe(4)
    })

    it('returns 0 on cleanup error', async () => {
      mockRepos.llmLogs.cleanupOldLogs.mockRejectedValue(new Error('boom'))

      const result = await cleanupOldLogs('user-1', 30)

      expect(result).toBe(0)
    })
  })
})
