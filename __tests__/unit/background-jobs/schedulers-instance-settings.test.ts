/**
 * @jest-environment node
 *
 * The schedulers act for the instance, not for every `chat_settings` row.
 *
 * Quilltap has one user per instance, but `chat_settings` can keep rows for
 * retired user ids (`UNIQUE(userId)` allows them). Four readers used to call
 * `chatSettings.findAll()` and treat each row as a user:
 *
 *   - the LLM-log cleanup scheduler enqueued one job per row with that row's
 *     `retentionDays`, and the job deletes by age with no user filter, so a
 *     stale row at the default 30 days deleted the logs of an operator who had
 *     chosen "forever" or 90 days, at every boot and every 24 hours;
 *   - the autonomous-room scheduler ticked once per row;
 *   - the danger scan swept per row;
 *   - the memory calendar took the first row with a valid timezone.
 *
 * And because `findAll()` validates strictly, a live row with one field the
 * schema refuses was dropped, and the schedulers saw no user at all.
 *
 * All four then read `chatSettings.findForInstance()`: the single user's row,
 * through the lenient read. Since the 4.17 fold they read
 * `getInstanceSettings()`, over the keys that row folded into
 * (`fold-chat-settings-into-instance-settings-v1`: the single user's row,
 * newest valid, else repaired). These tests fold the rows that way and run the
 * schedulers over the keys; the frozen repository's own read is still checked
 * at the end.
 */

import { readSourceFiles } from '../../helpers/source-tree';
import { runScheduledCleanup } from '@/lib/background-jobs/scheduled-cleanup';
import {
  scheduleAutonomousRooms,
  stopAutonomousRoomsScheduler,
} from '@/lib/background-jobs/scheduled-autonomous-rooms';
import {
  isDangerScanSchedulerRunning,
  runScheduledDangerScan,
  scheduleDangerScan,
  stopDangerScanScheduler,
} from '@/lib/background-jobs/scheduled-danger-scan';
import { refreshMemoryTimeZone } from '@/lib/memory/time/calendar-refresh';
import { resetMemoryTimeZoneCacheForTests } from '@/lib/memory/time/calendar';
import {
  ChatSettingsRepository,
  defaultChatSettings,
} from '@/lib/database/repositories/chat-settings.repository';
import { getRepositories } from '@/lib/repositories/factory';
import { rawQuery } from '@/lib/database/manager';
import { legacyRowToKeys, pickInstanceRow } from '@/lib/instance-settings/legacy-row';
import { encodePreferenceValue } from '@/lib/instance-settings/preference-rows';
import {
  enqueueAutonomousRoomScheduleTick,
  enqueueChatDangerClassification,
  enqueueContextSummary,
  enqueueLLMLogCleanup,
} from '@/lib/background-jobs/queue-service';
import { SINGLE_USER_ID } from '@/lib/auth/single-user';

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueAutonomousRoomScheduleTick: jest.fn(),
  enqueueChatDangerClassification: jest.fn(),
  enqueueContextSummary: jest.fn(),
  enqueueLLMLogCleanup: jest.fn(),
}));

const LEGACY_USER_ID = '11111111-1111-4111-8111-111111111111';

type Row = Record<string, unknown>;

/** An in-memory `chat_settings` table that keeps rows exactly as stored. */
function fakeCollection(rows: Row[]) {
  const matches = (row: Row, filter: Row) => Object.entries(filter).every(([k, v]) => row[k] === v);
  return {
    async find(filter: Row, options?: { sort?: Record<string, number> }) {
      const found = rows.filter((row) => matches(row, filter)).map((row) => ({ ...row }));
      if (options?.sort?.updatedAt === -1) {
        found.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      }
      return found;
    },
    async findOne(filter: Row) {
      const row = rows.find((r) => matches(r, filter));
      return row ? { ...row } : null;
    },
  };
}

function settingsRow(userId: string, id: string, overrides: Row = {}): Row {
  return {
    ...defaultChatSettings(userId),
    id,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/** A row for a retired user id, as old instances carry: every setting at its default. */
function legacyRow(overrides: Row = {}): Row {
  return settingsRow(LEGACY_USER_ID, '22222222-2222-4222-8222-222222222222', overrides);
}

function liveRow(overrides: Row = {}): Row {
  return settingsRow(SINGLE_USER_ID, '33333333-3333-4333-8333-333333333333', {
    updatedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  });
}

const summaryClassifierOn = {
  conciergeSettings: {
    ...(defaultChatSettings(SINGLE_USER_ID).conciergeSettings as Row),
    enabled: true,
    preScreen: {
      ...((defaultChatSettings(SINGLE_USER_ID).conciergeSettings as { preScreen: Row }).preScreen),
      summaryClassification: true,
    },
  },
};

let chats: { findByUserId: jest.Mock };
let connections: { findByUserId: jest.Mock };

/**
 * Fold these rows into preference keys as the migration does, and answer the
 * reader's statement with them; point `getRepositories()` at the frozen
 * repository over the same rows.
 */
function useRows(rows: Row[]): void {
  const picked = pickInstanceRow(rows.filter((row) => row.userId === SINGLE_USER_ID));
  const stored = picked
    ? Object.entries(legacyRowToKeys(picked)).map(([key, value]) => ({ key, value: encodePreferenceValue(value) }))
    : [];
  jest.mocked(rawQuery).mockImplementation((async (sql: string) =>
    /"instance_settings" WHERE "key" IN/.test(sql) ? stored : []) as never);
  const repo = new ChatSettingsRepository();
  const collection = fakeCollection(rows);
  (repo as unknown as { getCollection: () => Promise<unknown> }).getCollection = async () => collection;
  jest.mocked(getRepositories).mockReturnValue({ chatSettings: repo, chats, connections } as never);
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  jest.clearAllMocks();
  chats = { findByUserId: jest.fn().mockResolvedValue([]) };
  connections = { findByUserId: jest.fn().mockResolvedValue([{ id: 'profile-1' }]) };
  jest.mocked(enqueueLLMLogCleanup).mockResolvedValue('job-cleanup');
  jest.mocked(enqueueAutonomousRoomScheduleTick).mockResolvedValue('job-tick' as never);
  jest.mocked(enqueueChatDangerClassification).mockResolvedValue({ jobId: 'job-danger', isNew: true } as never);
  jest.mocked(enqueueContextSummary).mockResolvedValue('job-summary' as never);
});

describe('LLM log cleanup scheduler', () => {
  it('enqueues nothing when the instance keeps logs forever, whatever a legacy row says', async () => {
    useRows([
      legacyRow({ llmLoggingSettings: { enabled: true, retentionDays: 30 } }),
      liveRow({ llmLoggingSettings: { enabled: true, retentionDays: 0 } }),
    ]);

    const result = await runScheduledCleanup();

    expect(enqueueLLMLogCleanup).not.toHaveBeenCalled();
    expect(result).toEqual({ usersProcessed: 0, jobsEnqueued: 0 });
  });

  it("enqueues one job with the instance's own retention, not the legacy row's", async () => {
    useRows([
      legacyRow({ llmLoggingSettings: { enabled: true, retentionDays: 30 } }),
      liveRow({ llmLoggingSettings: { enabled: true, retentionDays: 90 } }),
    ]);

    const result = await runScheduledCleanup();

    expect(enqueueLLMLogCleanup).toHaveBeenCalledTimes(1);
    expect(enqueueLLMLogCleanup).toHaveBeenCalledWith(SINGLE_USER_ID, {
      userId: SINGLE_USER_ID,
      llmRetentionDays: 90,
    });
    expect(result).toEqual({ usersProcessed: 1, jobsEnqueued: 1 });
  });

  it('still schedules when the live row holds one field the schema refuses', async () => {
    useRows([
      liveRow({
        llmLoggingSettings: { enabled: true, retentionDays: 90 },
        // A legacy value the strict schema refuses; the lenient read repairs it.
        cheapLLMSettings: { strategy: 'USER_DEFINED', userDefinedProfileId: 'not-a-uuid' },
      }),
    ]);

    await runScheduledCleanup();

    expect(enqueueLLMLogCleanup).toHaveBeenCalledTimes(1);
    expect(enqueueLLMLogCleanup).toHaveBeenCalledWith(SINGLE_USER_ID, {
      userId: SINGLE_USER_ID,
      llmRetentionDays: 90,
    });
  });

  it('enqueues nothing when logging is switched off', async () => {
    useRows([liveRow({ llmLoggingSettings: { enabled: false, retentionDays: 90 } })]);

    await runScheduledCleanup();

    expect(enqueueLLMLogCleanup).not.toHaveBeenCalled();
  });

  it("ignores a legacy row's retention: with no instance row the defaults apply", async () => {
    useRows([legacyRow({ llmLoggingSettings: { enabled: true, retentionDays: 5 } })]);

    const result = await runScheduledCleanup();

    // The default retention (30 days), not the legacy row's 5, for the instance user.
    expect(enqueueLLMLogCleanup).toHaveBeenCalledTimes(1);
    expect(enqueueLLMLogCleanup).toHaveBeenCalledWith(SINGLE_USER_ID, {
      userId: SINGLE_USER_ID,
      llmRetentionDays: 30,
    });
    expect(result).toEqual({ usersProcessed: 1, jobsEnqueued: 1 });
  });
});

describe('autonomous-room scheduler', () => {
  afterEach(() => {
    stopAutonomousRoomsScheduler();
  });

  it('ticks once, for the instance user, with a legacy row beside the live one', async () => {
    useRows([legacyRow(), liveRow()]);

    scheduleAutonomousRooms(60 * 60 * 1000);
    await flush();

    expect(enqueueAutonomousRoomScheduleTick).toHaveBeenCalledTimes(1);
    expect(enqueueAutonomousRoomScheduleTick).toHaveBeenCalledWith(SINGLE_USER_ID);
  });

  it('still ticks when the live row holds one field the schema refuses', async () => {
    useRows([liveRow({ cheapLLMSettings: { strategy: 'USER_DEFINED', userDefinedProfileId: 'not-a-uuid' } })]);

    scheduleAutonomousRooms(60 * 60 * 1000);
    await flush();

    expect(enqueueAutonomousRoomScheduleTick).toHaveBeenCalledTimes(1);
    expect(enqueueAutonomousRoomScheduleTick).toHaveBeenCalledWith(SINGLE_USER_ID);
  });

  it('ticks for the instance user, never a legacy row\'s user, when only a legacy row exists', async () => {
    useRows([legacyRow()]);

    scheduleAutonomousRooms(60 * 60 * 1000);
    await flush();

    expect(enqueueAutonomousRoomScheduleTick).toHaveBeenCalledTimes(1);
    expect(enqueueAutonomousRoomScheduleTick).toHaveBeenCalledWith(SINGLE_USER_ID);
  });
});

describe('danger scan scheduler', () => {
  afterEach(() => {
    stopDangerScanScheduler();
  });

  it('does not sweep on the word of a legacy row', async () => {
    useRows([legacyRow(summaryClassifierOn), liveRow()]);

    // The scheduler always starts; each run reads the instance's own row.
    await scheduleDangerScan(60 * 60 * 1000);
    await flush();
    expect(isDangerScanSchedulerRunning()).toBe(true);
    expect(chats.findByUserId).not.toHaveBeenCalled();

    const result = await runScheduledDangerScan();
    expect(chats.findByUserId).not.toHaveBeenCalled();
    expect(result).toEqual({ usersProcessed: 0, chatsEnqueued: 0 });
  });

  it("sweeps the instance user's chats when the live row opted in", async () => {
    useRows([legacyRow(), liveRow(summaryClassifierOn)]);
    chats.findByUserId.mockResolvedValue([
      { id: 'chat-1', chatType: 'salon', participants: [], messageCount: 3, isDangerousChat: null, contextSummary: 'So far' },
    ]);

    const result = await runScheduledDangerScan();

    expect(chats.findByUserId).toHaveBeenCalledTimes(1);
    expect(chats.findByUserId).toHaveBeenCalledWith(SINGLE_USER_ID);
    expect(enqueueChatDangerClassification).toHaveBeenCalledWith(
      SINGLE_USER_ID,
      { chatId: 'chat-1', connectionProfileId: 'profile-1' },
      { lane: 'backfill' },
    );
    expect(result).toEqual({ usersProcessed: 1, chatsEnqueued: 1 });
  });
});

describe('memory calendar timezone', () => {
  const savedEnv = process.env.QUILLTAP_TIMEZONE;

  beforeEach(() => {
    resetMemoryTimeZoneCacheForTests();
    process.env.QUILLTAP_TIMEZONE = 'Europe/London';
  });

  afterEach(() => {
    resetMemoryTimeZoneCacheForTests();
    if (savedEnv === undefined) delete process.env.QUILLTAP_TIMEZONE;
    else process.env.QUILLTAP_TIMEZONE = savedEnv;
  });

  it("takes the instance row's zone, not a legacy row's", async () => {
    useRows([legacyRow({ timezone: 'Asia/Tokyo' }), liveRow({ timezone: 'America/Chicago' })]);

    expect(await refreshMemoryTimeZone(1_000)).toBe('America/Chicago');
  });

  it('falls back when only a legacy row names a zone', async () => {
    useRows([legacyRow({ timezone: 'Asia/Tokyo' }), liveRow()]);

    expect(await refreshMemoryTimeZone(1_000)).toBe('Europe/London');
  });
});

describe('ChatSettingsRepository.findForInstance', () => {
  it("answers the single user's row and never another user's", async () => {
    useRows([legacyRow(), liveRow()]);
    const settings = await getRepositories().chatSettings.findForInstance();
    expect(settings?.userId).toBe(SINGLE_USER_ID);

    useRows([legacyRow()]);
    expect(await getRepositories().chatSettings.findForInstance()).toBeNull();
  });
});

describe('one door for the instance settings', () => {
  it('nothing under lib/ or app/ enumerates the chat_settings table', () => {
    const files = readSourceFiles({ roots: ['lib', 'app'] });
    expect(files.length).toBeGreaterThan(500);
    // A row is not a user, and the table is frozen: read getInstanceSettings().
    const offending = files
      .filter(({ text }) => /chatSettings\s*\.\s*findAll\s*\(/.test(text))
      .map(({ rel }) => rel);
    expect(offending).toEqual([]);
  });
});
