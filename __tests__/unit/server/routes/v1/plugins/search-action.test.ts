/**
 * POST /api/v1/plugins?action=search (refactor-5-1-reads-at-scale.md §5.8, S13.P10):
 * Searching npm goes through safeFetch with a 15-second timeout and 5 MiB cap.
 * Failures are never hidden as empty results: when every search fails, the route
 * answers 502 with a clear message; when one fails and another succeeds, the
 * failure is logged and the surviving results are returned.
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
    (handler: (req: Request, ctx: { user: { id: string }; repos: Record<string, never> }) => Promise<Response>) =>
    async (req: Request) =>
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

jest.mock('@/lib/net/safe-fetch', () => ({
  ...jest.requireActual('@/lib/net/safe-fetch'),
  safeFetch: jest.fn(),
}));

import { POST } from '@/server/routes/v1/plugins/route';
import { logger } from '@/lib/logger';
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch';

const mockSafeFetch = safeFetch as jest.MockedFunction<typeof safeFetch>;

function postSearch(query = 'gears') {
  return new Request('http://localhost/api/v1/plugins?action=search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSafeFetch.mockReset();
});

describe('POST /api/v1/plugins?action=search', () => {
  it('answers 502 with the timeout sentence when npm never answers', async () => {
    mockSafeFetch.mockRejectedValue(new SafeFetchError('TIMEOUT', 'Request timed out'));

    const res = await POST(postSearch('gears'));
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.error).toContain('15 seconds');
    expect(mockSafeFetch).toHaveBeenCalledTimes(2);
    for (const call of mockSafeFetch.mock.calls) {
      expect(call[1]).toEqual(
        expect.objectContaining({
          timeoutMs: 15_000,
          maxBytes: 5 * 1024 * 1024,
        }),
      );
    }
  });

  it('answers 502 when both npm requests are refused', async () => {
    mockSafeFetch.mockResolvedValue({ ok: false, status: 503 } as never);

    const res = await POST(postSearch('gears'));
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.error).toBe('The npm registry could not be searched. Try again later.');
  });

  it('answers 502 when npm returns a misshapen answer without an objects list', async () => {
    mockSafeFetch.mockResolvedValue({ ok: true, status: 200, json: () => ({}) } as never);

    const res = await POST(postSearch('gears'));

    expect(res.status).toBe(502);
  });

  it('returns the surviving results and logs a warning when one search fails alone', async () => {
    mockSafeFetch.mockImplementation(async (url) => {
      const text = new URL(url).searchParams.get('text');
      if (text === 'qtap-plugin-gears') {
        throw new SafeFetchError('TIMEOUT', 'Request timed out');
      }
      if (text === '@quilltap/ gears') {
        return {
          ok: true,
          status: 200,
          json: () => ({
            objects: [
              {
                package: {
                  name: '@quilltap/qtap-plugin-gearbox',
                  version: '1.2.0',
                },
              },
            ],
          }),
        } as never;
      }
      throw new Error(`Unexpected search text: ${text}`);
    });

    const res = await POST(postSearch('gears'));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.count).toBe(1);
    expect(body.results.map((r: { name: string }) => r.name)).toContain('@quilltap/qtap-plugin-gearbox');
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      '[Plugins v1] npm search request failed',
      expect.any(Object),
    );
  });

  it('answers 200 with an empty list when both searches succeed with no matches', async () => {
    mockSafeFetch.mockResolvedValue({ ok: true, status: 200, json: () => ({ objects: [] }) } as never);

    const res = await POST(postSearch('gears'));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ results: [], count: 0 });
  });
});
