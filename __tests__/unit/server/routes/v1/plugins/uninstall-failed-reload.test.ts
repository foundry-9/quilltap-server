/**
 * The plugin uninstall route (`POST /api/v1/plugins?action=uninstall`) must not
 * tell the caller the plugin was uninstalled "successfully" when the reload
 * after removing its files did not end as `'loaded'` (#1459).
 */

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...log, child: jest.fn(() => log) } };
});

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: Request, ctx: unknown) => Promise<Response>) =>
    (req: Request) =>
      handler(req, { user: { id: 'user-1' } }),
}));

jest.mock('@/lib/plugins/installer', () => ({
  installPlugin: jest.fn(),
  uninstallPlugin: jest.fn(async () => ({ success: true })),
}));

jest.mock('@/lib/plugins/loader', () => ({
  reloadPlugins: jest.fn(),
  setPluginReloadListener: jest.fn(),
  getPluginCapabilityErrors: jest.fn(() => new Map()),
  getPluginLoadFailures: jest.fn(() => new Map()),
}));

jest.mock('@/lib/plugins/registry', () => ({
  pluginRegistry: {
    exportState: jest.fn(() => ({ plugins: [], stats: { total: 0, enabled: 0, disabled: 0, errors: 0 }, errors: [] })),
    getAll: jest.fn(() => []),
  },
}));

import { POST } from '@/server/routes/v1/plugins/route';
import { reloadPlugins } from '@/lib/plugins/loader';
import { logger } from '@/lib/logger';

const PENDING_MESSAGE =
  "The plugin's files are removed, but the plugins could not be reloaded just now. It stops running at the next load.";

function makeUninstallRequest(packageName = 'qtap-plugin-moss'): Request {
  return new Request('http://localhost/api/v1/plugins?action=uninstall', {
    method: 'POST',
    body: JSON.stringify({ packageName }),
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('POST /api/v1/plugins?action=uninstall reload outcomes (#1459)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('answers 202 pending with the message and logs at warn when reloadPlugins returns kind: failed', async () => {
    jest.mocked(reloadPlugins).mockResolvedValueOnce({
      kind: 'failed',
      stats: { total: 1, enabled: 1, disabled: 0, errors: 1 },
      warnings: [],
      errors: [{ plugin: 'system', error: 'registry exploded' }],
    });

    const res = await POST(makeUninstallRequest());
    const body = await res.json();

    expect(res.status).toBe(202);
    expect(body).toEqual({
      success: true,
      pending: true,
      message: PENDING_MESSAGE,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        packageName: 'qtap-plugin-moss',
        kind: 'failed',
        reloadErrors: ['registry exploded'],
      }),
    );
  });

  it('answers 202 pending with the message and logs at warn when reloadPlugins returns kind: themesOnly', async () => {
    jest.mocked(reloadPlugins).mockResolvedValueOnce({
      kind: 'themesOnly',
      stats: { total: 0, enabled: 0, disabled: 0, errors: 1 },
      warnings: [],
      errors: [{ plugin: 'system', error: 'choices unreadable' }],
    });

    const res = await POST(makeUninstallRequest());
    const body = await res.json();

    expect(res.status).toBe(202);
    expect(body).toEqual({
      success: true,
      pending: true,
      message: PENDING_MESSAGE,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        packageName: 'qtap-plugin-moss',
        kind: 'themesOnly',
        reloadErrors: ['choices unreadable'],
      }),
    );
  });

  it('answers 200 with the ordinary body when reloadPlugins returns kind: loaded', async () => {
    jest.mocked(reloadPlugins).mockResolvedValueOnce({
      kind: 'loaded',
      stats: { total: 0, enabled: 0, disabled: 0, errors: 0 },
      warnings: [],
      errors: [],
      unreadFolders: [],
    });

    const res = await POST(makeUninstallRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({
      success: true,
      message: 'Plugin uninstalled successfully',
    });
  });
});
