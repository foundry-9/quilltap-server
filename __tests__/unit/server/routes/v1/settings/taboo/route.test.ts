/**
 * Tests for the instance-wide Taboo settings route
 * (GET / PUT /api/v1/settings/taboo).
 *
 * The accessors run for real over an in-memory `instance_settings` table: PUT's
 * contract is what the row holds afterwards. The normalization rules themselves
 * are covered in the accessor suite.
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
    setTabooSettings: jest.fn(actual.setTabooSettings),
  };
});

import { GET, PUT } from '@/server/routes/v1/settings/taboo/route';
import { readSettingForEdit, setTabooSettings } from '@/lib/instance-settings';
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../../../../helpers/instance-settings-table';

const readSetting = readSettingForEdit as jest.MockedFunction<typeof readSettingForEdit>;
const setSettings = setTabooSettings as jest.MockedFunction<typeof setTabooSettings>;

function req(body?: unknown) {
  return { url: 'http://localhost/api/v1/settings/x', json: async () => body } as never;
}

const actual = jest.requireActual('@/lib/instance-settings');
const STORED = { phrases: ['tapestry'] };
let table: InstanceSettingsTable;
const stored = () => table.stored('taboo');

beforeEach(() => {
  jest.clearAllMocks();
  readSetting.mockImplementation(actual.readSettingForEdit);
  setSettings.mockImplementation(actual.setTabooSettings);
  table = openInstanceSettingsTable();
  table.store('taboo', STORED);
});

afterEach(() => table.close());

describe('GET', () => {
  it('returns an empty list when nothing is forbidden', async () => {
    table.store('taboo', { phrases: [] });
    const res = await GET({} as never);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ phrases: [] });
  });

  it('returns the stored list', async () => {
    table.store('taboo', { phrases: ["that's not nothing"] });

    const res = await GET({} as never);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ phrases: ["that's not nothing"] });
  });

  it('500s when the accessor throws', async () => {
    readSetting.mockRejectedValue(new Error('settings db unreadable'));

    const res = await GET({} as never);

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'Failed to fetch taboo settings' });
  });

  it('500s when the accessor rejects with a non-Error', async () => {
    readSetting.mockRejectedValue('unreadable');

    const res = await GET({} as never);

    expect(res.status).toBe(500);
  });
});

describe('PUT', () => {
  it('persists a valid list and echoes back what was stored', async () => {
    const phrases = ["that's not nothing", 'weight-bearing'];

    const res = await PUT(req({ phrases }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ phrases });
    expect(stored()).toEqual({ phrases });
  });

  it('echoes the NORMALIZED list the setter stored, not the submitted one', async () => {
    const res = await PUT(req({ phrases: ['weight-bearing', 'WEIGHT-BEARING'] }));

    await expect(res.json()).resolves.toEqual({ phrases: ['weight-bearing'] });
  });

  it('merges the body over the current settings rather than replacing them', async () => {
    // An empty body must not wipe the stored list.
    table.store('taboo', { phrases: ['weight-bearing'] });

    const res = await PUT(req({}));

    await expect(res.json()).resolves.toEqual({ phrases: ['weight-bearing'] });
    expect(stored()).toEqual({ phrases: ['weight-bearing'] });
  });

  it('clears the list when handed an explicit empty array', async () => {
    table.store('taboo', { phrases: ['weight-bearing'] });

    const res = await PUT(req({ phrases: [] }));

    await expect(res.json()).resolves.toEqual({ phrases: [] });
    expect(stored()).toEqual({ phrases: [] });
  });

  it('trims phrases through the schema before they reach the setter', async () => {
    await PUT(req({ phrases: ['  weight-bearing  '] }));

    expect(stored()).toEqual({ phrases: ['weight-bearing'] });
  });

  it.each([
    ['not an array', 'weight-bearing'],
    ['a non-string entry', [42]],
    ['a whitespace-only entry', ['   ']],
    ['an over-long entry', ['x'.repeat(201)]],
    ['more than 500 entries', Array.from({ length: 501 }, (_, i) => `phrase ${i}`)],
  ])('rejects %s without writing', async (_label, phrases) => {
    const res = await PUT(req({ phrases }));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Validation error');
    expect(stored()).toEqual(STORED);
  });

  it('accepts the boundary sizes', async () => {
    await PUT(req({ phrases: ['x'.repeat(200)] }));
    expect(stored()).toEqual({ phrases: ['x'.repeat(200)] });
    await PUT(req({ phrases: Array.from({ length: 500 }, (_, i) => `phrase ${i}`) }));
    expect(stored().phrases).toHaveLength(500);
  });

  it('500s when the write throws', async () => {
    setSettings.mockRejectedValue(new Error('locked'));

    const res = await PUT(req({ phrases: ['weight-bearing'] }));

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'Failed to update taboo settings' });
  });

  it('500s when the write rejects with a non-Error', async () => {
    setSettings.mockRejectedValue('locked');

    const res = await PUT(req({ phrases: ['weight-bearing'] }));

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
    const url = 'http://localhost/api/v1/settings/taboo?action=typo';
    const res = await PUT({ url, method: 'PUT', json: async () => ({}) } as never);
    expect(res.status).toBe(400);
    expect(stored()).toEqual(STORED);
  });
});
