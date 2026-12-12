/**
 * POST /api/v1/plugins?action=reload (refactor-4-17-plugin-contract.md §5.10):
 * `quilltap plugins link` and `unlink` ask a running server to reload so a
 * development plugin loads without a restart. The action runs the one reload
 * (`reloadPlugins()`, which also tells the job child) and answers the reload's
 * stats and errors with every registered plugin's name, source and switch.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

// The real wrapper refuses an undeclared `?action=` before the handler; the
// stand-in keeps that check.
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
}));

jest.mock('@/lib/plugins/registry', () => ({
  pluginRegistry: { exportState: jest.fn(), isInitialized: jest.fn(() => true) },
}));

jest.mock('@/lib/startup/plugin-initialization', () => ({ initializePlugins: jest.fn() }));
jest.mock('@/lib/plugins/installer', () => ({ installPlugin: jest.fn(), uninstallPlugin: jest.fn() }));
jest.mock('@/lib/plugins/version-checker', () => ({ checkForUpdatesWithMetadata: jest.fn() }));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/v1/plugins/route';
import { getPluginCapabilityErrors, reloadPlugins } from '@/lib/plugins/loader';
import { pluginRegistry } from '@/lib/plugins/registry';

const reload = reloadPlugins as jest.MockedFunction<typeof reloadPlugins>;
const capabilityErrors = getPluginCapabilityErrors as jest.MockedFunction<typeof getPluginCapabilityErrors>;
const exportState = pluginRegistry.exportState as jest.MockedFunction<typeof pluginRegistry.exportState>;

function post(action: string) {
  return new NextRequest(`http://localhost/api/v1/plugins?action=${action}`, { method: 'POST', body: '{}' });
}

beforeEach(() => {
  jest.clearAllMocks();
  reload.mockResolvedValue({
    success: false,
    stats: { total: 2, enabled: 2, disabled: 0, errors: 1 },
    warnings: [],
    errors: [{ plugin: 'qtap-plugin-brass-tally', error: 'Module failed to load' }],
  } as never);
  capabilityErrors.mockReturnValue(new Map([['qtap-plugin-word-count', ["Tool 'ask_carina' was refused"]]]));
  exportState.mockReturnValue({
    initialized: true,
    lastScanTime: null,
    plugins: [
      { name: 'qtap-plugin-word-count', title: 'Word Count', version: '0.1.0', enabled: true, capabilities: ['TOOL_PROVIDER'], path: '/x', source: 'linked', packageName: null, hasConfigSchema: false },
      { name: 'qtap-plugin-curl', title: 'curl', version: '1.0.0', enabled: false, capabilities: ['TOOL_PROVIDER'], path: '/y', source: 'included', packageName: null, hasConfigSchema: false },
    ],
    errors: [],
    capabilities: [],
    stats: { total: 2, enabled: 1, disabled: 1, errors: 0 },
  } as never);
});

describe('POST /api/v1/plugins?action=reload', () => {
  it('reloads the plugins once and answers what loaded', async () => {
    const res = await POST(post('reload'));

    expect(res.status).toBe(200);
    expect(reload).toHaveBeenCalledTimes(1);
    await expect(res.json()).resolves.toEqual({
      success: false,
      stats: { total: 2, enabled: 2, disabled: 0, errors: 1 },
      errors: [{ plugin: 'qtap-plugin-brass-tally', error: 'Module failed to load' }],
      plugins: [
        { name: 'qtap-plugin-word-count', version: '0.1.0', source: 'linked', enabled: true, registryErrors: ["Tool 'ask_carina' was refused"] },
        { name: 'qtap-plugin-curl', version: '1.0.0', source: 'included', enabled: false, registryErrors: [] },
      ],
    });
  });

  it('is declared in the API contract as a write', async () => {
    const { API } = await import('@/lib/api/contract');
    expect(API['/api/v1/plugins'].POST.actions.reload.effect).toBe('write');
  });
});
