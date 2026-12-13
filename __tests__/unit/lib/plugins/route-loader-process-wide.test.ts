/**
 * @jest-environment node
 *
 * The plugin API route table is process-wide
 * (docs/developer/features/complete/refactor-4-17-layering.md §5.4).
 *
 * Next evaluates `route-loader.ts` once per bundle. The loader registers the
 * routes in the copy that runs a plugin load (start-up's, or the reload
 * route's), and `/api/plugin-routes/[...path]` looks a route up through its
 * own bundle's copy. With a plain module-level table, that copy found no
 * route. These tests load the module twice, as two bundles would.
 */

jest.mock('@/lib/logger', () => {
  const quiet = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...quiet, child: () => quiet } };
});

const mockEnabledPlugins = jest.fn();
jest.mock('@/lib/plugins/registry', () => ({
  getEnabledPluginsByCapability: (capability: string) => mockEnabledPlugins(capability),
}));

type RouteLoaderModule = typeof import('@/lib/plugins/route-loader');

/** A fresh copy of the module, as a second bundle would evaluate it. */
function freshCopy(): RouteLoaderModule {
  let loaded: RouteLoaderModule | undefined;
  jest.isolateModules(() => {
    loaded = require('@/lib/plugins/route-loader') as RouteLoaderModule;
  });
  return loaded as RouteLoaderModule;
}

const plugin = {
  manifest: {
    name: 'qtap-plugin-route-copies',
    apiRoutes: [{ path: '/api/route-copies/status', methods: ['GET'], handler: 'routes/status.js', requiresAuth: false }],
  },
  pluginPath: '/nonexistent/qtap-plugin-route-copies',
  enabled: true,
  capabilities: ['API_ROUTES'],
};

describe('plugin API routes across bundle copies', () => {
  beforeEach(() => {
    mockEnabledPlugins.mockReset();
    mockEnabledPlugins.mockReturnValue([plugin]);
  });

  it('finds through the route copy a route the loader copy registered, and forgets it when the loader copy clears it', () => {
    const loaderCopy = freshCopy();
    const routeCopy = freshCopy();

    loaderCopy.pluginRouteRegistry.skipValidation = true;
    loaderCopy.registerPluginRoutes();

    expect(routeCopy.findPluginRoute('/api/route-copies/status', 'GET')?.plugin.manifest.name).toBe(
      'qtap-plugin-route-copies',
    );
    expect(routeCopy.getPluginRouteRegistry().initialized).toBe(true);

    loaderCopy.unregisterPluginRoutes('qtap-plugin-route-copies');
    expect(routeCopy.findPluginRoute('/api/route-copies/status', 'GET')).toBeNull();

    loaderCopy.pluginRouteRegistry.routes.clear();
    loaderCopy.pluginRouteRegistry.initialized = false;
    loaderCopy.pluginRouteRegistry.skipValidation = false;
  });
});
