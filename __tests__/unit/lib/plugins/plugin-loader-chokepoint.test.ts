/**
 * One plugin loader (refactor-4-17-plugin-contract.md §5.5, §7 Phase 4).
 *
 * - Only `lib/cli-core/plugins/load-module.ts` touches
 *   `Module._resolveFilename`: the one lending resolver.
 * - Only `lib/plugins/loader.ts` fills a capability registry: it is the one
 *   caller of `getEnabledByCapability` and of each registry's initializer.
 *   The plugin registry defines the method (and the wrapper
 *   `getEnabledPluginsByCapability`); the registries define their
 *   initializers. The wrapper's one reader is named below with the reason.
 *
 * A second loader copy beside these would bring back the drift Phase 4
 * removed: two "external" rules, two lent-module lists, a hot-load that keeps
 * the old module.
 */

import { defineFence } from '../../../helpers/fence';

const TREE = {
  roots: ['lib', 'server', 'web/src'],
  sees: ['lib/cli-core/plugins/load-module.ts', 'lib/plugins/loader.ts', 'server/main.ts', 'web/src/main.ts'],
} as const;

const PLUGIN_ROUTE = 'server/routes/plugin-routes/[...path]/route.ts';

defineFence({
  ...TREE,
  name: 'only load-module.ts patches Module._resolveFilename',
  door: 'the lending resolver of lib/cli-core/plugins/load-module.ts',
  find: /_resolveFilename/,
  allowed: { 'lib/cli-core/plugins/load-module.ts': 'the one lending resolver' },
  catches: ['Module._resolveFilename = lend'],
  passes: ['const load = Module.createRequire(file)'],
});

defineFence({
  ...TREE,
  name: 'only the loader and the CLI check require a plugin file',
  door: 'lib/plugins/loader.ts',
  find: /\bloadPluginModuleFile\s*\(/,
  allowed: {
    'lib/cli-core/plugins/load-module.ts': 'the definition of the function',
    'lib/plugins/loader.ts': 'the one loader of the server',
    'lib/cli-core/plugins/check.ts': 'quilltap plugins validate, outside any server',
  },
  catches: ['const loaded = loadPluginModuleFile(file)'],
  passes: ['const handler = await loadPluginRouteHandler(file)', "import { loadPluginModuleFile } from './load-module'"],
});

// A plugin's API route handler files included (#581).
defineFence({
  ...TREE,
  name: 'only the plugin-routes route asks for a plugin route handler',
  door: 'the plugin-routes route, which asks loadPluginRouteHandler of lib/plugins/loader.ts',
  find: /\bloadPluginRouteHandler\s*\(/,
  allowed: {
    'lib/plugins/loader.ts': 'the definition of the function',
    [PLUGIN_ROUTE]: 'the one route that serves plugin handlers',
  },
  catches: ['const handler = await loadPluginRouteHandler(file)'],
  passes: ["import { loadPluginRouteHandler } from '@/lib/plugins/loader'"],
});

defineFence({
  name: 'the plugin-routes route never imports a handler file itself',
  door: 'loadPluginRouteHandler (lib/plugins/loader.ts)',
  roots: [PLUGIN_ROUTE],
  sees: [PLUGIN_ROUTE],
  find: /\bimport\s*\(/,
  catches: ['const handler = await import(file)'],
  passes: ['const handler = await loadPluginRouteHandler(file)', "import { NextStep } from './next-step'"],
});

defineFence({
  ...TREE,
  name: 'only the loader calls getEnabledByCapability',
  door: 'lib/plugins/loader.ts',
  find: /\.getEnabledByCapability\s*\(/,
  allowed: {
    'lib/plugins/loader.ts': 'the one loader of the server',
    'lib/plugins/registry.ts': 'the exported wrapper calls the method',
  },
  catches: ["const plugins = pluginRegistry.getEnabledByCapability('THEME')"],
  passes: ["const plugins = getEnabledPluginsByCapability('THEME')"],
});

defineFence({
  ...TREE,
  name: 'the wrapper getEnabledPluginsByCapability has one named reader',
  door: 'lib/plugins/loader.ts',
  find: /\bgetEnabledPluginsByCapability\s*\(/,
  allowed: {
    'lib/plugins/registry.ts': 'the definition of the wrapper',
    'lib/plugins/route-loader.ts': 'API_ROUTES: registerPluginRoutes, which the loader calls',
  },
  catches: ["const plugins = getEnabledPluginsByCapability('THEME')"],
  passes: ["const plugins = pluginRegistry.getEnabledByCapability('THEME')"],
});

defineFence({
  ...TREE,
  name: 'only the loader initialises a capability registry',
  door: 'lib/plugins/loader.ts',
  find: /\binitialize(?:Provider|Tool|SearchProvider|ModerationProvider|SystemPrompt)Registry\s*\(|\b(?:providerRegistry|toolRegistry|searchProviderRegistry|moderationProviderRegistry|systemPromptRegistry)\.initialize\s*\(/,
  allowed: {
    'lib/plugins/loader.ts': 'the one loader of the server',
    'lib/plugins/provider-registry.ts': 'defines its own initializer',
    'lib/plugins/tool-registry.ts': 'defines its own initializer',
    'lib/plugins/search-provider-registry.ts': 'defines its own initializer',
    'lib/plugins/moderation-provider-registry.ts': 'defines its own initializer',
    'lib/plugins/system-prompt-registry.ts': 'defines its own initializer',
  },
  catches: ['await initializeToolRegistry(plugins)', 'await providerRegistry.initialize(plugins)'],
  passes: ['toolRegistry.reset()'],
});
