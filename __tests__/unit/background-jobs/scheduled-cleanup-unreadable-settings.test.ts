/**
 * The daily log cleanup deletes nothing on a window it could not read
 * (refactor 5.1, S1.P5). The lenient settings reader answers its defaults for
 * a failed read and for a damaged value: logging on, 30 days. The scheduler
 * put that 30 into the job, and the job trusted it over the setting it read.
 *
 * The settings module is real; only its query is replaced.
 */

import { runScheduledCleanup } from '@/lib/background-jobs/scheduled-cleanup';
import { handleLLMLogCleanup } from '@/lib/background-jobs/handlers/llm-log-cleanup';
import { enqueueLLMLogCleanup } from '@/lib/background-jobs/queue-service';
import { getRepositories } from '@/lib/repositories/factory';
import { rawQuery } from '@/lib/database/manager';
import type { BackgroundJob } from '@/lib/schemas/types';
import { sqliteError } from '../../helpers/sqlite-fault';

jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueLLMLogCleanup: jest.fn() }));

const SETTING = 'llmLoggingSettings';
const YEAR = JSON.stringify({ enabled: true, retentionDays: 365 });
const DAMAGED = [
  ['not JSON', '{"enabled":true,"retentionDays":3'],
  ['refused by its schema', JSON.stringify({ enabled: true, retentionDays: 'a year' })],
] as const;

/** The stored rows of `instance_settings`. */
let stored: Map<string, string>;
/** How many of the next reads of the preferences fail. */
let failures: number;
/** A key whose own read fails. */
let unreadableKey: string | null;
const llmLogs = { cleanupOldLogs: jest.fn() };
const logEntries = { cleanupOldEntries: jest.fn() };

const job = (payload: Record<string, unknown>) =>
  ({ id: 'job-cleanup', type: 'LLM_LOG_CLEANUP', payload }) as unknown as BackgroundJob;

/** Run the job that the scheduler queued, as the queue would. */
async function runQueued(): Promise<void> {
  for (const [payload] of jest.mocked(enqueueLLMLogCleanup).mock.calls) {
    await handleLLMLogCleanup(job({ ...payload }));
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  stored = new Map([[SETTING, YEAR]]);
  failures = 0;
  unreadableKey = null;
  jest.mocked(enqueueLLMLogCleanup).mockResolvedValue('job-cleanup');
  jest.mocked(getRepositories).mockReturnValue({ llmLogs, logEntries } as never);
  jest.mocked(rawQuery).mockImplementation((async (sql: string, params: string[] = []) => {
    if (/WHERE "key" IN/.test(sql)) {
      if (failures > 0) {
        failures -= 1;
        throw sqliteError('SQLITE_BUSY');
      }
      return [...stored].map(([key, value]) => ({ key, value }));
    }
    if (params[0] === unreadableKey) throw sqliteError('SQLITE_BUSY');
    const value = stored.get(params[0]);
    return value === undefined ? [] : [{ value }];
  }) as never);
});

describe('the scheduler', () => {
  it('queues nothing when the settings cannot be read, though the next read is good', async () => {
    failures = 1;
    const run = await runScheduledCleanup().then(() => 'finished', () => 'failed');
    await runQueued();
    expect(llmLogs.cleanupOldLogs).not.toHaveBeenCalled();
    expect(enqueueLLMLogCleanup).not.toHaveBeenCalled();
    expect(run).toBe('failed');
  });

  it.each(DAMAGED)('queues nothing when the logging settings are %s', async (_what, value) => {
    stored.set(SETTING, value);
    await expect(runScheduledCleanup()).rejects.toThrow(SETTING);
    expect(enqueueLLMLogCleanup).not.toHaveBeenCalled();
  });

  it('still runs when another preference is damaged', async () => {
    stored.set('timezone', '{');
    await runScheduledCleanup();
    await runQueued();
    expect(llmLogs.cleanupOldLogs).toHaveBeenCalledWith(365);
  });

  it('uses the default window when nothing was ever saved', async () => {
    stored.clear();
    await runScheduledCleanup();
    await runQueued();
    expect(llmLogs.cleanupOldLogs).toHaveBeenCalledWith(30);
  });
});

// The Log's own window: its default deletes nothing, but the LLM logs must not
// go on alone while the clean-up reports success (S1.P14).
describe.each([
  ['cannot be read', null],
  ['is damaged', '{"retentionDays":"a while"}'],
])('the characters\' Log window %s', (_what, value) => {
  beforeEach(() => {
    if (value === null) unreadableKey = 'characterLog';
    else stored.set('characterLog', value);
  });

  it('queues nothing', async () => {
    await expect(runScheduledCleanup()).rejects.toMatchObject({ unreadable: true });
    expect(enqueueLLMLogCleanup).not.toHaveBeenCalled();
  });

  it('fails the job, which deletes nothing', async () => {
    await expect(handleLLMLogCleanup(job({}))).rejects.toMatchObject({ unreadable: true });
    expect(llmLogs.cleanupOldLogs).not.toHaveBeenCalled();
    expect(logEntries.cleanupOldEntries).not.toHaveBeenCalled();
  });
});

describe('the job', () => {
  it.each([{ llmRetentionDays: 30 }, { retentionDays: 30 }, {}])(
    'deletes by the setting as it is now, whatever the payload %j says',
    async (payload) => {
      await handleLLMLogCleanup(job(payload));
      expect(llmLogs.cleanupOldLogs.mock.calls).toEqual([[365]]);
    },
  );

  it('keeps the Log by its own setting, whatever the payload says', async () => {
    await handleLLMLogCleanup(job({ logRetentionDays: 7 }));
    expect(logEntries.cleanupOldEntries).not.toHaveBeenCalled();
    stored.set('characterLog', JSON.stringify({ retentionDays: 90 }));
    await handleLLMLogCleanup(job({ logRetentionDays: 7 }));
    expect(logEntries.cleanupOldEntries.mock.calls).toEqual([[90]]);
  });

  it.each([{}, { llmRetentionDays: 30 }])('fails and deletes nothing when the settings cannot be read (payload %j)', async (payload) => {
    failures = 1;
    const run = await handleLLMLogCleanup(job(payload)).then(() => 'finished', () => 'failed');
    expect(llmLogs.cleanupOldLogs).not.toHaveBeenCalled();
    expect(run).toBe('failed');
  });

  it.each(DAMAGED)('fails and deletes nothing when the logging settings are %s', async (_what, value) => {
    stored.set(SETTING, value);
    stored.set('characterLog', JSON.stringify({ retentionDays: 90 }));
    await expect(handleLLMLogCleanup(job({}))).rejects.toThrow(SETTING);
    expect(llmLogs.cleanupOldLogs).not.toHaveBeenCalled();
    expect(logEntries.cleanupOldEntries).not.toHaveBeenCalled();
  });
});
