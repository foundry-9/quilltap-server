/**
 * GET /api/v1/plugins (refactor-4-17-plugin-contract.md §5.10, Phase 10):
 * `quilltap plugins ls` reads the plugin list, so each plugin carries what the
 * CLI reports beside its source and switch: its contract stamp (from the
 * registry's state), the capability registries' errors, and why the last load
 * could not take it (`loadErrors`, from `getPluginLoadFailures()`). The
 * plugins the scan refused stay in `errors`.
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
import { getPluginCapabilityErrors, getPluginLoadFailures } from '@/lib/plugins/loader';
import { pluginRegistry } from '@/lib/plugins/registry';

const capabilityErrors = getPluginCapabilityErrors as jest.MockedFunction<typeof getPluginCapabilityErrors>;
const loadFailures = getPluginLoadFailures as jest.MockedFunction<typeof getPluginLoadFailures>;
const exportState = pluginRegistry.exportState as jest.MockedFunction<typeof pluginRegistry.exportState>;

const base = { capabilities: ['TOOL_PROVIDER'], path: '/x', packageName: null, hasConfigSchema: false, contract: 1, sdkVersion: '1.0.0' };

beforeEach(() => {
  jest.clearAllMocks();
  capabilityErrors.mockReturnValue(new Map([['qtap-plugin-word-count', ["Tool 'ask_carina' was refused"]]]));
  loadFailures.mockReturnValue(new Map([['qtap-plugin-brass-tally', ['Failed to load plugin module: the cogs are jammed']]]));
  exportState.mockReturnValue({
    initialized: true,
    lastScanTime: null,
    plugins: [
      { ...base, name: 'qtap-plugin-word-count', title: 'Word Count', version: '1.0.0', enabled: true, source: 'npm' },
      { ...base, name: 'qtap-plugin-brass-tally', title: 'Brass Tally', version: '2.0.0', enabled: true, source: 'npm' },
    ],
    errors: [{ name: 'qtap-plugin-old-lamp', error: 'built for an older contract', source: 'npm', packageName: 'qtap-plugin-old-lamp' }],
    capabilities: [],
    stats: { total: 2, enabled: 2, disabled: 0, errors: 1 },
  } as never);
});

describe('GET /api/v1/plugins', () => {
  it('gives each plugin its contract stamp, registry errors and load errors', async () => {
    const res = await GET(new NextRequest('http://localhost/api/v1/plugins'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.plugins).toEqual([
      expect.objectContaining({
        name: 'qtap-plugin-word-count', contract: 1, sdkVersion: '1.0.0',
        registryErrors: ["Tool 'ask_carina' was refused"], loadErrors: [],
      }),
      expect.objectContaining({
        name: 'qtap-plugin-brass-tally', contract: 1,
        registryErrors: [], loadErrors: ['Failed to load plugin module: the cogs are jammed'],
      }),
    ]);
    expect(body.errors).toEqual([expect.objectContaining({ name: 'qtap-plugin-old-lamp', source: 'npm' })]);
    expect(loadFailures).toHaveBeenCalledTimes(1);
  });

  it('is declared in the API contract as a read, and check-upgrades too', async () => {
    const { API } = await import('@/lib/api/contract');
    expect(API['/api/v1/plugins'].GET.default!.effect).toBe('read');
    expect(API['/api/v1/plugins'].GET.actions['check-upgrades'].effect).toBe('read');
    expect(API['/api/v1/plugins'].POST.actions.install.effect).toBe('write');
  });
});
