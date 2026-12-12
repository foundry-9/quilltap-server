/**
 * POST /api/v1/plugins?action=install (#576): an install with no version that
 * would downgrade the plugin is refused with its own code (409,
 * `WOULD_DOWNGRADE`), and one that finds the installed version already the
 * newest says so and changes nothing (200, `unchanged`). Any other refusal is
 * a 400 as before; success a 201.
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
import { POST } from '@/app/api/v1/plugins/route';
import { installPlugin } from '@/lib/plugins/installer';

const install = installPlugin as jest.MockedFunction<typeof installPlugin>;
const PKG = 'qtap-plugin-gearbox';

const request = (body: Record<string, unknown>) =>
  new NextRequest('http://localhost/api/v1/plugins?action=install', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  jest.clearAllMocks();
});

describe('POST /api/v1/plugins?action=install', () => {
  it('refuses a would-be downgrade with 409 and the WOULD_DOWNGRADE code', async () => {
    const error = `${PKG} 1.3.0 is installed, which is newer than 1.2.0, the newest version this Quilltap can install. Nothing was changed. To install 1.2.0 anyway, ask for that version by number.`;
    install.mockResolvedValue({ success: false, code: 'WOULD_DOWNGRADE', installedVersion: '1.3.0', version: '1.2.0', error });

    const res = await POST(request({ packageName: PKG }));

    expect(install).toHaveBeenCalledWith(PKG, { version: undefined });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error,
      details: { code: 'WOULD_DOWNGRADE', installedVersion: '1.3.0', newestVersion: '1.2.0' },
    });
  });

  it('answers 200 unchanged, with the message, when the installed version already is the newest', async () => {
    const message = `${PKG} 1.1.0 is already installed, and it is the newest version this Quilltap can install. Nothing was changed.`;
    install.mockResolvedValue({ success: true, unchanged: true, version: '1.1.0', installedVersion: '1.1.0', message });

    const res = await POST(request({ packageName: PKG }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, unchanged: true, message, plugin: { name: PKG, version: '1.1.0' } });
  });

  it('passes an explicit version through and answers 201 when it installs', async () => {
    install.mockResolvedValue({ success: true, version: '1.2.0', manifest: { name: PKG } as never });

    const res = await POST(request({ packageName: PKG, version: '1.2.0' }));

    expect(install).toHaveBeenCalledWith(PKG, { version: '1.2.0' });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ success: true, plugin: { name: PKG, version: '1.2.0' } });
  });

  it('keeps any other refusal a 400', async () => {
    install.mockResolvedValue({ success: false, error: 'Kept version 1.0.0: boom' });

    const res = await POST(request({ packageName: PKG }));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Kept version 1.0.0: boom' });
  });
});
