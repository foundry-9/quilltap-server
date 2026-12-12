/**
 * One plugin loader (refactor-4-17-plugin-contract.md §5.5, §7 Phase 4).
 *
 * - Only `lib/cli-core/plugins/load-module.ts` touches
 *   `Module._resolveFilename`: the one lending resolver.
 * - Only `lib/plugins/loader.ts` fills a capability registry: it is the one
 *   caller of `getEnabledByCapability` and of each registry's initializer.
 *   The plugin registry defines the method (and the wrapper
 *   `getEnabledPluginsByCapability`); the registries define their
 *   initializers. The wrapper's two readers are named below with the reason.
 *
 * A second loader copy beside these would bring back the drift Phase 4
 * removed: two "external" rules, two lent-module lists, a hot-load that keeps
 * the old module.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree';

const SCAN = { roots: ['lib', 'app', 'components', 'hooks', 'instrumentation.ts', 'server.ts', 'proxy.ts'] };

const LOAD_MODULE = 'lib/cli-core/plugins/load-module.ts';
const LOADER = 'lib/plugins/loader.ts';

/** Lines matching `pattern` in files other than `allowed`, as `file:line`. */
function offenders(pattern: RegExp, allowed: readonly string[]): string[] {
  const found: string[] = [];
  for (const { rel, text } of readSourceFiles(SCAN)) {
    if (allowed.includes(rel)) continue;
    stripComments(text).split('\n').forEach((line, i) => {
      if (pattern.test(line)) found.push(`${rel}:${i + 1}`);
    });
  }
  return found;
}

describe('plugin loader chokepoint', () => {
  it('only load-module.ts patches Module._resolveFilename', () => {
    expect(offenders(/_resolveFilename/, [LOAD_MODULE])).toEqual([]);
  });

  it('only the loader (and the CLI kit\'s check) requires a plugin file', () => {
    // A plugin's API route handler files included (#581): the plugin-routes
    // route asks the loader's loadPluginRouteHandler, never import().
    expect(
      offenders(/\bloadPluginModuleFile\s*\(/, [
        LOAD_MODULE, // its definition
        LOADER,
        'lib/cli-core/plugins/check.ts', // `quilltap plugins validate`, outside any server
      ]),
    ).toEqual([]);
    const [route] = readSourceFiles({ roots: ['app/api/plugin-routes/[...path]/route.ts'] });
    expect(stripComments(route.text)).not.toMatch(/\bimport\s*\(/);
    expect(stripComments(route.text)).toMatch(/\bloadPluginRouteHandler\s*\(/);
  });

  it('only the loader calls getEnabledByCapability', () => {
    // registry.ts defines the method and its exported wrapper.
    expect(offenders(/\.getEnabledByCapability\s*\(/, [LOADER, 'lib/plugins/registry.ts'])).toEqual([]);
  });

  it('the wrapper getEnabledPluginsByCapability has only its two named readers', () => {
    expect(
      offenders(/\bgetEnabledPluginsByCapability\s*\(/, [
        'lib/plugins/registry.ts', // its definition
        'lib/plugins/route-loader.ts', // API_ROUTES: registerPluginRoutes, which the loader calls
        'lib/themes/theme-registry.ts', // THEME: recorded as refused, never loaded
      ]),
    ).toEqual([]);
  });

  it('only the loader initialises a capability registry', () => {
    const initializers =
      /\binitialize(Provider|Tool|SearchProvider|ModerationProvider|SystemPrompt)Registry\s*\(|\b(providerRegistry|toolRegistry|searchProviderRegistry|moderationProviderRegistry|systemPromptRegistry)\.initialize\s*\(/;
    expect(
      offenders(initializers, [
        LOADER,
        // Each registry module defines its own initializer.
        'lib/plugins/provider-registry.ts',
        'lib/plugins/tool-registry.ts',
        'lib/plugins/search-provider-registry.ts',
        'lib/plugins/moderation-provider-registry.ts',
        'lib/plugins/system-prompt-registry.ts',
      ]),
    ).toEqual([]);
  });

  it('the doors still hold what they guard', () => {
    const [loadModule] = readSourceFiles({ roots: [LOAD_MODULE] });
    const [loader] = readSourceFiles({ roots: [LOADER] });
    expect(loadModule.text).toMatch(/_resolveFilename\s*=/);
    expect(loader.text).toMatch(/\.getEnabledByCapability\(/);
    expect(loader.text).toMatch(/initializeToolRegistry\(/);
  });
});
