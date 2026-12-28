/**
 * Tests for the instance-wide Brahma Console settings route
 * (GET / PUT /api/v1/settings/brahma-console).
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
    getBrahmaConsoleSettings: jest.fn(actual.getBrahmaConsoleSettings),
    setBrahmaConsoleSettings: jest.fn(actual.setBrahmaConsoleSettings),
  };
});

import { GET, PUT } from '@/server/routes/v1/settings/brahma-console/route';
import { getBrahmaConsoleSettings, setBrahmaConsoleSettings } from '@/lib/instance-settings';
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../../../../helpers/instance-settings-table';

const getSettings = getBrahmaConsoleSettings as jest.MockedFunction<typeof getBrahmaConsoleSettings>;
const setSettings = setBrahmaConsoleSettings as jest.MockedFunction<typeof setBrahmaConsoleSettings>;

function req(body?: unknown) {
  return { url: 'http://localhost/api/v1/settings/x', json: async () => body } as never;
}

const actual = jest.requireActual('@/lib/instance-settings');
const STORED = { maxAgentTurns: 50 };
let table: InstanceSettingsTable;
const stored = () => table.stored('brahmaConsole');

beforeEach(() => {
  jest.clearAllMocks();
  getSettings.mockImplementation(actual.getBrahmaConsoleSettings);
  setSettings.mockImplementation(actual.setBrahmaConsoleSettings);
  table = openInstanceSettingsTable();
  table.store('brahmaConsole', STORED);
});

afterEach(() => table.close());

describe('GET', () => {
  it('returns the current turn budget', async () => {
    const res = await GET({} as never);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ maxAgentTurns: 50 });
  });

  it('500s when the accessor throws', async () => {
    getSettings.mockRejectedValue(new Error('settings db unreadable'));

    const res = await GET({} as never);

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({
      error: 'Failed to fetch brahma-console settings',
    });
  });
});

describe('PUT', () => {
  it('persists a valid budget and echoes it back', async () => {
    const res = await PUT(req({ maxAgentTurns: 80 }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ maxAgentTurns: 80 });
    expect(stored()).toEqual({ maxAgentTurns: 80 });
  });

  it('merges the body over the current settings rather than replacing them', async () => {
    // An empty body must not wipe the stored value back to the schema default.
    table.store('brahmaConsole', { maxAgentTurns: 120 });

    const res = await PUT(req({}));

    await expect(res.json()).resolves.toEqual({ maxAgentTurns: 120 });
    expect(stored()).toEqual({ maxAgentTurns: 120 });
  });

  it('saving the inline profile keeps the turn budget, and vice versa', async () => {
    const PROFILE = '11111111-1111-4111-8111-111111111111';
    table.store('brahmaConsole', { maxAgentTurns: 120 });
    await PUT(req({ inlineConnectionProfileId: PROFILE }));
    expect(stored()).toEqual({ maxAgentTurns: 120, inlineConnectionProfileId: PROFILE });

    table.store('brahmaConsole', { maxAgentTurns: 120, inlineConnectionProfileId: PROFILE });
    await PUT(req({ maxAgentTurns: 90 }));
    expect(stored()).toEqual({ maxAgentTurns: 90, inlineConnectionProfileId: PROFILE });

    await PUT(req({ inlineConnectionProfileId: null }));
    expect(stored()).toEqual({ maxAgentTurns: 90, inlineConnectionProfileId: null });
  });

  it('rejects an inline profile id that is not a UUID', async () => {
    const res = await PUT(req({ inlineConnectionProfileId: 'not-a-uuid' }));

    expect(res.status).toBe(400);
    expect(stored()).toEqual(STORED);
  });

  it.each([
    ['below the minimum', 0],
    ['not an integer', 12.5],
    ['not a number', 'fifty'],
  ])('rejects a budget %s without writing', async (_label, maxAgentTurns) => {
    const res = await PUT(req({ maxAgentTurns }));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Validation error');
    expect(stored()).toEqual(STORED);
  });

  it('accepts the minimum and has no upper bound', async () => {
    await PUT(req({ maxAgentTurns: 1 }));
    expect(stored()).toEqual({ maxAgentTurns: 1 });
    await PUT(req({ maxAgentTurns: 5000 }));
    expect(stored()).toEqual({ maxAgentTurns: 5000 });
  });

  it('500s when the write throws', async () => {
    setSettings.mockRejectedValue(new Error('locked'));

    const res = await PUT(req({ maxAgentTurns: 60 }));

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({
      error: 'Failed to update brahma-console settings',
    });
  });

  it('leaves a malformed request body to the middleware, which answers 400', async () => {
    // The body is read outside the handler's own catch, so the parse error is
    // not turned into a 500 here.
    const bad = { url: 'http://localhost/api/v1/settings/x', json: async () => { throw new SyntaxError('bad json'); } };
    await expect(PUT(bad as never)).rejects.toThrow('bad json');
    expect(stored()).toEqual(STORED);
  });

  it('refuses an unknown ?action= without writing', async () => {
    const url = 'http://localhost/api/v1/settings/brahma-console?action=typo';
    const res = await PUT({ url, method: 'PUT', json: async () => ({}) } as never);
    expect(res.status).toBe(400);
    expect(stored()).toEqual(STORED);
  });
});
