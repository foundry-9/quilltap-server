/**
 * Tests for LLM Log Cleanup Job Handler
 */

import { handleLLMLogCleanup } from '@/lib/background-jobs/handlers/llm-log-cleanup';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { BackgroundJob } from '@/lib/schemas/types';

// Mock dependencies
jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/logger');

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;
const mockLogger = logger as jest.Mocked<typeof logger>;

describe('LLM Log Cleanup Job Handler', () => {
  const mockLogEntriesRepo = {
    cleanupOldEntries: jest.fn().mockResolvedValue(0),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockLogger.child.mockReturnValue(logger);
  });

  describe('handleLLMLogCleanup', () => {
    it('should skip cleanup if retention is 0 (keep forever)', async () => {
      const mockChatSettingsRepo = {
        findForInstance: jest.fn().mockResolvedValue({
          userId: 'user-123',
          llmLoggingSettings: {
            enabled: true,
            retentionDays: 0,
          },
        }),
      };

      const mockLLMLogsRepo = {
        cleanupOldLogs: jest.fn(),
      };

      mockGetRepositories.mockReturnValue({
        chatSettings: mockChatSettingsRepo as any,
        llmLogs: mockLLMLogsRepo as any,
        logEntries: mockLogEntriesRepo as any,
      } as any);

      const job: BackgroundJob = {
        id: 'job-123',
        userId: 'user-123',
        type: 'LLM_LOG_CLEANUP',
        status: 'PROCESSING',
        payload: {
          userId: 'user-123',
        },
        priority: 0,
        attempts: 0,
        maxAttempts: 3,
        lastError: null,
        scheduledAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        completedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await handleLLMLogCleanup(job);

      expect(mockLLMLogsRepo.cleanupOldLogs).not.toHaveBeenCalled();
      expect(mockLogEntriesRepo.cleanupOldEntries).not.toHaveBeenCalled();
    });

    it('should skip LLM log cleanup if logging is disabled, and keep Log lines by default', async () => {
      const mockChatSettingsRepo = {
        findForInstance: jest.fn().mockResolvedValue({
          userId: 'user-123',
          llmLoggingSettings: {
            enabled: false,
            retentionDays: 30,
          },
        }),
      };

      const mockLLMLogsRepo = {
        cleanupOldLogs: jest.fn(),
      };

      mockGetRepositories.mockReturnValue({
        chatSettings: mockChatSettingsRepo as any,
        llmLogs: mockLLMLogsRepo as any,
        logEntries: mockLogEntriesRepo as any,
      } as any);

      const job: BackgroundJob = {
        id: 'job-123',
        userId: 'user-123',
        type: 'LLM_LOG_CLEANUP',
        status: 'PROCESSING',
        payload: {
          userId: 'user-123',
        },
        priority: 0,
        attempts: 0,
        maxAttempts: 3,
        lastError: null,
        scheduledAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        completedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await handleLLMLogCleanup(job);

      expect(mockLLMLogsRepo.cleanupOldLogs).not.toHaveBeenCalled();
      // The Log has its own retention (default: keep every line), not the LLM logs'.
      expect(mockLogEntriesRepo.cleanupOldEntries).not.toHaveBeenCalled();
    });

    it('should cleanup old logs with specified retention days', async () => {
      const mockChatSettingsRepo = {
        findForInstance: jest.fn().mockResolvedValue({
          userId: 'user-123',
          llmLoggingSettings: {
            enabled: true,
            retentionDays: 30,
          },
        }),
      };

      const mockLLMLogsRepo = {
        cleanupOldLogs: jest.fn().mockResolvedValue(42),
      };

      mockGetRepositories.mockReturnValue({
        chatSettings: mockChatSettingsRepo as any,
        llmLogs: mockLLMLogsRepo as any,
        logEntries: mockLogEntriesRepo as any,
      } as any);

      const job: BackgroundJob = {
        id: 'job-123',
        userId: 'user-123',
        type: 'LLM_LOG_CLEANUP',
        status: 'PROCESSING',
        payload: {
          userId: 'user-123',
        },
        priority: 0,
        attempts: 0,
        maxAttempts: 3,
        lastError: null,
        scheduledAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        completedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await handleLLMLogCleanup(job);

      expect(mockLLMLogsRepo.cleanupOldLogs).toHaveBeenCalledWith('user-123', 30);
      expect(mockLogEntriesRepo.cleanupOldEntries).not.toHaveBeenCalled();
    });

    it('reads a pre-4.17 payload retentionDays as the LLM logs\' retention only', async () => {
      const mockChatSettingsRepo = {
        findForInstance: jest.fn().mockResolvedValue({
          userId: 'user-123',
          llmLoggingSettings: {
            enabled: true,
            retentionDays: 30,
          },
        }),
      };

      const mockLLMLogsRepo = {
        cleanupOldLogs: jest.fn().mockResolvedValue(10),
      };

      mockGetRepositories.mockReturnValue({
        chatSettings: mockChatSettingsRepo as any,
        llmLogs: mockLLMLogsRepo as any,
        logEntries: mockLogEntriesRepo as any,
      } as any);

      const job: BackgroundJob = {
        id: 'job-123',
        userId: 'user-123',
        type: 'LLM_LOG_CLEANUP',
        status: 'PROCESSING',
        payload: {
          userId: 'user-123',
          retentionDays: 7, // Override to 7 days
        },
        priority: 0,
        attempts: 0,
        maxAttempts: 3,
        lastError: null,
        scheduledAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        completedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await handleLLMLogCleanup(job);

      expect(mockLLMLogsRepo.cleanupOldLogs).toHaveBeenCalledWith('user-123', 7);
      expect(mockLogEntriesRepo.cleanupOldEntries).not.toHaveBeenCalled();
    });

    it('uses the default retentions when no settings have been saved', async () => {
      const mockChatSettingsRepo = {
        findForInstance: jest.fn().mockResolvedValue(null),
      };

      const mockLLMLogsRepo = {
        cleanupOldLogs: jest.fn().mockResolvedValue(0),
      };

      mockGetRepositories.mockReturnValue({
        chatSettings: mockChatSettingsRepo as any,
        llmLogs: mockLLMLogsRepo as any,
        logEntries: mockLogEntriesRepo as any,
      } as any);

      const job: BackgroundJob = {
        id: 'job-123',
        userId: 'user-123',
        type: 'LLM_LOG_CLEANUP',
        status: 'PROCESSING',
        payload: {
          userId: 'user-123',
        },
        priority: 0,
        attempts: 0,
        maxAttempts: 3,
        lastError: null,
        scheduledAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        completedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // No row reads as the defaults, as a freshly created row does: LLM
      // logging on with 30 days, and the Log kept whole.
      await handleLLMLogCleanup(job);
      expect(mockChatSettingsRepo.findForInstance).toHaveBeenCalled();
      expect(mockLLMLogsRepo.cleanupOldLogs).toHaveBeenCalledWith('user-123', 30);
      expect(mockLogEntriesRepo.cleanupOldEntries).not.toHaveBeenCalled();
    });
  });
});
