/**
 * Tests for the instance-wide data-retention settings route
 * (GET / PUT /api/v1/settings/data-retention).
 *
 * The accessors run for real over an in-memory `instance_settings` table: PUT's
 * contract is what the row holds afterwards.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  logger.child = jest.fn(() => logger);
  return { logger };
});

// The real wrapper refuses an undeclared `?action=` before the handler; the
// stand-in keeps that check (a request without one passes it untouched).
jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any) =>
      (req.url && jest.requireActual('@/lib/api/middleware/actions').refuseUndeclaredAction(req)) ||
      handler(req, { user: { id: 'user-1' }, repos: {} }),
}));

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}));

// The real reader and patch door over a real table, watched, so a test can
// also make one of them throw.
jest.mock('@/lib/instance-settings', () => {
  const actual = jest.requireActual('@/lib/instance-settings');
  return {
    ...actual,
    readSettingForEdit: jest.fn(actual.readSettingForEdit),
    setDataRetentionSettings: jest.fn(actual.setDataRetentionSettings),
  };
});

import { GET, PUT } from '@/server/routes/v1/settings/data-retention/route';
import { readSettingForEdit, setDataRetentionSettings } from '@/lib/instance-settings';
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../../../../helpers/instance-settings-table';

const readSetting = readSettingForEdit as jest.MockedFunction<typeof readSettingForEdit>;
const setSettings = setDataRetentionSettings as jest.MockedFunction<typeof setDataRetentionSettings>;

function req(body?: unknown) {
  return { url: 'http://localhost/api/v1/settings/x', json: async () => body } as never;
}

const actual = jest.requireActual('@/lib/instance-settings');
const STORED = { staleChatDays: 30 };
let table: InstanceSettingsTable;
const stored = () => table.stored('dataRetention');

beforeEach(() => {
  jest.clearAllMocks();
  readSetting.mockImplementation(actual.readSettingForEdit);
  setSettings.mockImplementation(actual.setDataRetentionSettings);
  table = openInstanceSettingsTable();
  table.store('dataRetention', STORED);
});

afterEach(() => table.close());

describe('GET', () => {
  it('returns the current retention window', async () => {
    const res = await GET({} as never);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ staleChatDays: 30 });
  });

  it('500s when the accessor throws', async () => {
    readSetting.mockRejectedValue(new Error('settings db unreadable'));

    const res = await GET({} as never);

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({
      error: 'Failed to fetch data-retention settings',
    });
  });

  it('500s when the accessor rejects with a non-Error', async () => {
    readSetting.mockRejectedValue('unreadable');

    const res = await GET({} as never);

    expect(res.status).toBe(500);
  });
});

describe('GET, over a damaged row (L348)', () => {
  const get = async () => (await GET({} as never)).json();

  it.each([
    ['a value out of range', '{"staleChatDays":0}'],
    ['text that is not JSON', '{"staleChatDays":'],
  ])('L348: says that %s was damaged, and shows what a save would keep', async (_what, text) => {
    table.storeText('dataRetention', text);
    expect(await get()).toEqual({ staleChatDays: 30, damaged: true });
    expect(table.text('dataRetention')).toBe(text);
  });

  it('carries no sign for a healthy row, or one that was never written', async () => {
    table.store('dataRetention', { staleChatDays: 45 });
    expect(await get()).toEqual({ staleChatDays: 45 });
    table.db.exec('DELETE FROM "instance_settings"');
    expect(await get()).toEqual({ staleChatDays: 30 });
  });

  it('is an error, and not the default, when the row cannot be read', async () => {
    table.failNextReads(1);
    expect((await GET({} as never)).status).toBe(500);
  });

  it('is mended by a save of the value shown, whose answer has no sign, and which never stores one', async () => {
    table.storeText('dataRetention', '{"staleChatDays":0}');
    const res = await PUT(req(await get()));
    expect(await res.json()).toEqual({ staleChatDays: 30 });
    expect(stored()).toEqual({ staleChatDays: 30 });
  });
});

describe('PUT', () => {
  it('persists a valid window and echoes it back', async () => {
    const res = await PUT(req({ staleChatDays: 90 }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ staleChatDays: 90 });
    expect(stored()).toEqual({ staleChatDays: 90 });
  });

  it('merges the body over the current settings rather than replacing them', async () => {
    // An empty body must not wipe the stored value back to the schema default.
    table.store('dataRetention', { staleChatDays: 120 });

    const res = await PUT(req({}));

    await expect(res.json()).resolves.toEqual({ staleChatDays: 120 });
    expect(stored()).toEqual({ staleChatDays: 120 });
  });

  it.each([
    ['below the minimum', 0],
    ['above the maximum', 3651],
    ['not an integer', 12.5],
    ['not a number', 'thirty'],
  ])('rejects a window %s without writing', async (_label, staleChatDays) => {
    const res = await PUT(req({ staleChatDays }));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Validation error');
    expect(stored()).toEqual(STORED);
  });

  it('accepts the boundary values', async () => {
    await PUT(req({ staleChatDays: 1 }));
    expect(stored()).toEqual({ staleChatDays: 1 });
    await PUT(req({ staleChatDays: 3650 }));
    expect(stored()).toEqual({ staleChatDays: 3650 });
  });

  it('500s when the write throws', async () => {
    setSettings.mockRejectedValue(new Error('locked'));

    const res = await PUT(req({ staleChatDays: 45 }));

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({
      error: 'Failed to update data-retention settings',
    });
  });

  it('500s when the write rejects with a non-Error', async () => {
    setSettings.mockRejectedValue('locked');

    const res = await PUT(req({ staleChatDays: 45 }));

    expect(res.status).toBe(500);
  });

  it('leaves a malformed request body to the middleware, which answers 400', async () => {
    // The body is read outside the handler's own catch, so the parse error is
    // not turned into a 500 here.
    const bad = { url: 'http://localhost/api/v1/settings/x', json: async () => { throw new SyntaxError('bad json'); } };
    await expect(PUT(bad as never)).rejects.toThrow('bad json');
    expect(stored()).toEqual(STORED);
  });

  it('refuses an unknown ?action= without writing', async () => {
    const url = 'http://localhost/api/v1/settings/data-retention?action=typo';
    const res = await PUT({ url, method: 'PUT', json: async () => ({}) } as never);
    expect(res.status).toBe(400);
    expect(stored()).toEqual(STORED);
  });
});
