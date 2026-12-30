/**
 * The plugin on/off switch route (`PUT /api/v1/plugins/[name]`) must not tell
 * the caller the plugin was switched "successfully" when the reload failed
 * (S15.P7).
 */

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...log, child: jest.fn(() => log) } };
});

jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler:
    (handler: (req: Request, ctx: unknown, params: { name: string }) => Promise<Response>) =>
    (req: Request, routeCtx: { params: Promise<{ name: string }> }) =>
      routeCtx.params.then((params) => handler(req, { user: { id: 'user-1' } }, params)),
}));

jest.mock('@/lib/plugins/enablement', () => ({
  persistPluginEnablement: jest.fn(async () => undefined),
}));

jest.mock('@/lib/plugins/loader', () => ({
  reloadPlugins: jest.fn(),
}));

jest.mock('@/lib/plugins/registry', () => ({
  pluginRegistry: {
    has: jest.fn(() => true),
    get: jest.fn(() => ({ enabled: true })),
    getAll: jest.fn(() => []),
  },
}));

import { PUT } from '@/server/routes/v1/plugins/[name]/route';
import { reloadPlugins } from '@/lib/plugins/loader';

describe('PUT /api/v1/plugins/[name] when reloadPlugins fails (S15.P7)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('answers 202 pending instead of claiming the plugin was switched successfully', async () => {
    jest.mocked(reloadPlugins).mockResolvedValueOnce({
      kind: 'failed',
      stats: { total: 1, enabled: 1, disabled: 0, errors: 1 },
      warnings: [],
      errors: [{ plugin: 'system', error: 'registry exploded' }],
    });

    const req = new Request('http://localhost/api/v1/plugins/qtap-plugin-moss', {
      method: 'PUT',
      body: JSON.stringify({ enabled: false }),
      headers: { 'Content-Type': 'application/json' },
    });

    const res = await PUT(req, { params: Promise.resolve({ name: 'qtap-plugin-moss' }) });
    const body = await res.json();

    expect(res.status).toBe(202);
    expect(body.pending).toBe(true);
    expect(body.message).not.toMatch(/successfully/i);
  });
});
