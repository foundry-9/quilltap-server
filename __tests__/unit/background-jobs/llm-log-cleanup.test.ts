/**
 * Tests for LLM Log Cleanup Job Handler
 */

import { handleLLMLogCleanup } from '@/lib/background-jobs/handlers/llm-log-cleanup';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { getInstanceSettingsOrThrow, defaultInstanceSettings } from '@/lib/instance-settings';
import { BackgroundJob } from '@/lib/schemas/types';

// Mock dependencies
jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/logger');
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettingsOrThrow: jest.fn(),
}));

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;
const mockGetSettings = jest.mocked(getInstanceSettingsOrThrow);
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
      mockGetSettings.mockResolvedValue({
          llmLoggingSettings: {
            enabled: true,
            retentionDays: 0,
          },
        } as never);

      const mockLLMLogsRepo = {
        cleanupOldLogs: jest.fn(),
      };

      mockGetRepositories.mockReturnValue({
        llmLogs: mockLLMLogsRepo as any,
        logEntries: mockLogEntriesRepo as any,
      } as any);

      const job: BackgroundJob = {
        id: 'job-123',
        type: 'LLM_LOG_CLEANUP',
        status: 'PROCESSING',
        payload: {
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
      mockGetSettings.mockResolvedValue({
          llmLoggingSettings: {
            enabled: false,
            retentionDays: 30,
          },
        } as never);

      const mockLLMLogsRepo = {
        cleanupOldLogs: jest.fn(),
      };

      mockGetRepositories.mockReturnValue({
        llmLogs: mockLLMLogsRepo as any,
        logEntries: mockLogEntriesRepo as any,
      } as any);

      const job: BackgroundJob = {
        id: 'job-123',
        type: 'LLM_LOG_CLEANUP',
        status: 'PROCESSING',
        payload: {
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
      mockGetSettings.mockResolvedValue({
          llmLoggingSettings: {
            enabled: true,
            retentionDays: 30,
          },
        } as never);

      const mockLLMLogsRepo = {
        cleanupOldLogs: jest.fn().mockResolvedValue(42),
      };

      mockGetRepositories.mockReturnValue({
        llmLogs: mockLLMLogsRepo as any,
        logEntries: mockLogEntriesRepo as any,
      } as any);

      const job: BackgroundJob = {
        id: 'job-123',
        type: 'LLM_LOG_CLEANUP',
        status: 'PROCESSING',
        payload: {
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

      expect(mockLLMLogsRepo.cleanupOldLogs).toHaveBeenCalledWith(30);
      expect(mockLogEntriesRepo.cleanupOldEntries).not.toHaveBeenCalled();
    });

    it('ignores the number a job queued by an older build carries', async () => {
      mockGetSettings.mockResolvedValue({
          llmLoggingSettings: {
            enabled: true,
            retentionDays: 30,
          },
        } as never);

      const mockLLMLogsRepo = {
        cleanupOldLogs: jest.fn().mockResolvedValue(10),
      };

      mockGetRepositories.mockReturnValue({
        llmLogs: mockLLMLogsRepo as any,
        logEntries: mockLogEntriesRepo as any,
      } as any);

      const job: BackgroundJob = {
        id: 'job-123',
        type: 'LLM_LOG_CLEANUP',
        status: 'PROCESSING',
        payload: {
          retentionDays: 7,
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

      expect(mockLLMLogsRepo.cleanupOldLogs).toHaveBeenCalledWith(30);
      expect(mockLogEntriesRepo.cleanupOldEntries).not.toHaveBeenCalled();
    });

    it('uses the default retentions when no settings have been saved', async () => {
      mockGetSettings.mockResolvedValue(defaultInstanceSettings());

      const mockLLMLogsRepo = {
        cleanupOldLogs: jest.fn().mockResolvedValue(0),
      };

      mockGetRepositories.mockReturnValue({
        llmLogs: mockLLMLogsRepo as any,
        logEntries: mockLogEntriesRepo as any,
      } as any);

      const job: BackgroundJob = {
        id: 'job-123',
        type: 'LLM_LOG_CLEANUP',
        status: 'PROCESSING',
        payload: {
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
      expect(mockGetSettings).toHaveBeenCalled();
      expect(mockLLMLogsRepo.cleanupOldLogs).toHaveBeenCalledWith(30);
      expect(mockLogEntriesRepo.cleanupOldEntries).not.toHaveBeenCalled();
    });
  });
});
