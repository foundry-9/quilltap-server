/**
 * GET /api/v1/plugins?action=check-upgrades (#587): the Upgrades view and
 * `quilltap plugins check` read the update check here. A plugin npm could not
 * be asked about is answered in `failed`, with the reason, so neither caller
 * can mistake it for one with nothing newer; a check that could not run at
 * all is a 500, never an empty list.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any) =>
      (req.url && jest.requireActual('@/lib/api/middleware/actions').refuseUndeclaredAction(req)) ||
      handler(req, { user: { id: 'user-1' }, repos: {} }),
}));

jest.mock('@/lib/plugins/loader', () => ({
  reloadPlugins: jest.fn(),
  getPluginCapabilityErrors: jest.fn(),
  getPluginLoadFailures: jest.fn(),
}));
jest.mock('@/lib/plugins/registry', () => ({
  pluginRegistry: { exportState: jest.fn(), isInitialized: jest.fn(() => true) },
}));
jest.mock('@/lib/startup/plugin-initialization', () => ({ initializePlugins: jest.fn() }));
jest.mock('@/lib/plugins/installer', () => ({ installPlugin: jest.fn(), uninstallPlugin: jest.fn() }));
jest.mock('@/lib/plugins/version-checker', () => ({ checkForUpdatesWithMetadata: jest.fn() }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/v1/plugins/route';
import { checkForUpdatesWithMetadata } from '@/lib/plugins/version-checker';

const check = checkForUpdatesWithMetadata as jest.MockedFunction<typeof checkForUpdatesWithMetadata>;

const UPDATE = {
  packageName: 'qtap-plugin-brass-tally',
  currentVersion: '1.0.0',
  latestVersion: '1.1.0',
  isNonBreaking: true,
  pluginTitle: 'Brass Tally',
  npmUrl: 'https://www.npmjs.com/package/qtap-plugin-brass-tally',
};
const FAILED = {
  packageName: 'qtap-plugin-lamplighter',
  pluginTitle: 'Lamplighter',
  currentVersion: '2.0.0',
  error: 'Could not read qtap-plugin-lamplighter from the npm registry',
};

const request = () => new NextRequest('http://localhost/api/v1/plugins?action=check-upgrades');

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /api/v1/plugins?action=check-upgrades', () => {
  it('answers the plugins npm could not be asked about in failed, apart from the upgrades', async () => {
    check.mockResolvedValue({ upgrades: [UPDATE], failed: [FAILED] } as never);

    const res = await GET(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.upgrades).toEqual([UPDATE]);
    expect(body.failed).toEqual([FAILED]);
    expect(body.count).toBe(1);
    expect(typeof body.lastChecked).toBe('string');
  });

  it('answers an empty failed list when every plugin was checked', async () => {
    check.mockResolvedValue({ upgrades: [], failed: [] } as never);

    const body = await (await GET(request())).json();
    expect(body.upgrades).toEqual([]);
    expect(body.failed).toEqual([]);
  });

  it('is a 500, not an empty list, when the check could not run', async () => {
    check.mockRejectedValue(new Error('the npm folder is unreadable'));

    const res = await GET(request());
    expect(res.status).toBe(500);
  });
});
