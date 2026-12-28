/**
 * Tests for the instance-wide Calliope settings route
 * (GET / PUT /api/v1/settings/calliope).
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

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any) =>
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
    getCalliopeSettings: jest.fn(actual.getCalliopeSettings),
    setCalliopeSettings: jest.fn(actual.setCalliopeSettings),
  };
});

import { GET, PUT } from '@/server/routes/v1/settings/calliope/route';
import { getCalliopeSettings, setCalliopeSettings } from '@/lib/instance-settings';
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../../../../helpers/instance-settings-table';

const getSettings = getCalliopeSettings as jest.MockedFunction<typeof getCalliopeSettings>;
const setSettings = setCalliopeSettings as jest.MockedFunction<typeof setCalliopeSettings>;

const PROFILE = '66666666-6666-4666-8666-666666666666';

function req(body?: unknown) {
  return { url: 'http://localhost/api/v1/settings/x', json: async () => body } as never;
}

const actual = jest.requireActual('@/lib/instance-settings');
const STORED = { maxAgentTurns: 8 };
let table: InstanceSettingsTable;
const stored = () => table.stored('calliope');

beforeEach(() => {
  jest.clearAllMocks();
  getSettings.mockImplementation(actual.getCalliopeSettings);
  setSettings.mockImplementation(actual.setCalliopeSettings);
  table = openInstanceSettingsTable();
  table.store('calliope', STORED);
});

afterEach(() => table.close());

describe('GET /api/v1/settings/calliope', () => {
  it('returns the stored settings', async () => {
    getSettings.mockResolvedValue({ maxAgentTurns: 5, connectionProfileId: PROFILE });
    const res = await GET({} as never);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ maxAgentTurns: 5, connectionProfileId: PROFILE });
  });

  it('500s when the accessor throws', async () => {
    getSettings.mockRejectedValue(new Error('boom'));
    const res = await GET({} as never);
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'Failed to fetch calliope settings' });
  });
});

describe('PUT /api/v1/settings/calliope', () => {
  it('merges a partial body over the stored value and persists it', async () => {
    table.store('calliope', { maxAgentTurns: 5 });
    const res = await PUT(req({ connectionProfileId: PROFILE }));
    expect(res.status).toBe(200);
    expect(stored()).toEqual({ maxAgentTurns: 5, connectionProfileId: PROFILE });
    await expect(res.json()).resolves.toEqual({ maxAgentTurns: 5, connectionProfileId: PROFILE });
  });

  it('an empty body leaves stored values intact', async () => {
    table.store('calliope', { maxAgentTurns: 3 });
    const res = await PUT(req({}));
    expect(res.status).toBe(200);
    expect(stored()).toEqual({ maxAgentTurns: 3 });
  });

  it('accepts a null profile id (the default profile)', async () => {
    const res = await PUT(req({ connectionProfileId: null }));
    expect(res.status).toBe(200);
    expect(stored()).toEqual({ maxAgentTurns: 8, connectionProfileId: null });
  });

  it('400s on a non-UUID profile id without writing', async () => {
    const res = await PUT(req({ connectionProfileId: 'nope' }));
    expect(res.status).toBe(400);
    expect(stored()).toEqual(STORED);
  });

  it('400s on a non-positive turn budget', async () => {
    const res = await PUT(req({ maxAgentTurns: 0 }));
    expect(res.status).toBe(400);
    expect(stored()).toEqual(STORED);
  });

  it('500s when the setter throws', async () => {
    setSettings.mockRejectedValue(new Error('disk'));
    const res = await PUT(req({ maxAgentTurns: 2 }));
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: 'Failed to update calliope settings' });
  });
});
