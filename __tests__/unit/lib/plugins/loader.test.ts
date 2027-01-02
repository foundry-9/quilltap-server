/**
 * The one plugin loader (`lib/plugins/loader.ts`, refactor-4-17-plugin-contract
 * §5.5): the three plugin sources, the capability table, the module cache by
 * plugin path and version, `reloadPlugins()`, `dispose()`, and a plugin whose
 * module fails to load leaving the others loaded.
 *
 * The scan is stubbed to return fixture plugins written to a temp folder; the
 * rest of the load — saved choices, the plugin registry, every capability
 * registry, the real `require` — is the real code. A fixture module records
 * each time it is evaluated, and each `dispose()`, in a file beside it,
 * because a plugin module runs outside Jest's sandbox.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

// The real require, watched: Jest's own module system ignores a cleared
// require cache, so whether a load was asked to read the file afresh is
// checked on the call (load-module.test.ts checks the re-read in plain Node).
jest.mock('@/lib/cli-core/plugins/load-module', () => {
  const actual = jest.requireActual('@/lib/cli-core/plugins/load-module');
  return { ...actual, loadPluginModuleFile: jest.fn(actual.loadPluginModuleFile) };
});

jest.mock('@/lib/plugins/manifest-loader', () => ({
  ...jest.requireActual('@/lib/plugins/manifest-loader'),
  scanPlugins: jest.fn(),
}));

jest.mock('@/lib/plugins/installer', () => ({
  recoverInterruptedPluginInstalls: jest.fn(async () => undefined),
}));

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { initialize: jest.fn(async () => undefined) },
}));

jest.mock('@/lib/themes/theme-registry', () => ({
  initializeThemeRegistry: jest.fn(async () => undefined),
  themeRegistry: { reset: jest.fn() },
}));

const seedSamplePrompts = jest.fn(async () => undefined);

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    pluginConfigs: { findEnablementChoicesOrThrow: async () => [] },
    promptTemplates: { seedSamplePrompts },
  }),
}));

import {
  getPluginCapabilityErrors,
  initializePlugins,
  loadPluginRouteHandler,
  PLUGIN_RESTART_NOTICE,
  reloadPlugins,
  resetPluginSystem,
  setPluginReloadListener,
} from '@/lib/plugins/loader';
import { scanPlugins, type LoadedPlugin, type PluginSource } from '@/lib/plugins/manifest-loader';
import { loadPluginModuleFile } from '@/lib/cli-core/plugins/load-module';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { searchProviderRegistry } from '@/lib/plugins/search-provider-registry';
import { moderationProviderRegistry } from '@/lib/plugins/moderation-provider-registry';
import { getAllPluginSystemPrompts } from '@/lib/plugins/system-prompt-registry';
import type { PluginCapability } from '@/lib/schemas/plugin-manifest';

interface Fixture {
  name: string;
  source: PluginSource;
  capabilities: PluginCapability[];
  version: string;
  /** The manifest's declared permissions, if any. */
  permissions?: Record<string, unknown>;
  /** The module body; `record(event)` appends to the plugin's event log. */
  body: string;
}

let root: string;
let fixtures: Fixture[];

function pluginDir(name: string): string {
  return path.join(root, name);
}

/** The module's evaluations ("load") and disposals ("dispose:<name>"), in order. */
function events(name: string): string[] {
  const log = path.join(pluginDir(name), 'events.log');
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean) : [];
}

function writeModule(fixture: Fixture): void {
  const dir = pluginDir(fixture.name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'index.js'),
    `const fs = require('fs');
const record = (event) => fs.appendFileSync(${JSON.stringify(path.join(dir, 'events.log'))}, event + '\\n');
record('load');
${fixture.body}
`,
  );
}

function toolBody(toolName: string): string {
  return `module.exports = { plugin: {
  metadata: { toolName: '${toolName}', displayName: '${toolName}', description: 'fixture tool' },
  getToolDefinitions: () => [{ type: 'function', function: { name: '${toolName}', description: 'x', parameters: { type: 'object', properties: {} } } }],
  executeByName: async () => ({ success: true }),
  validateInput: () => true,
  formatResults: () => '',
  dispose: async () => record('dispose:${toolName}'),
} };`;
}

function providerFields(providerName: string): string {
  return `metadata: { providerName: '${providerName}', displayName: '${providerName}', description: 'fixture' },
  config: { requiresApiKey: false, requiresBaseUrl: false },`;
}

function scanResult(): { plugins: LoadedPlugin[]; errors: []; folders: Array<{ source: PluginSource; status: 'read' }> } {
  return {
    plugins: fixtures.map((f) => {
      const pluginPath = pluginDir(f.name);
      return {
        manifest: {
          name: f.name,
          title: f.name,
          version: f.version,
          description: 'fixture',
          author: 'Test',
          license: 'MIT',
          main: 'index.js',
          contract: 1,
          sdkVersion: '1.0.0',
          capabilities: f.capabilities,
          enabledByDefault: true,
          ...(f.permissions ? { permissions: f.permissions } : {}),
        },
        pluginPath,
        manifestPath: path.join(pluginPath, 'manifest.json'),
        enabled: true,
        capabilities: f.capabilities,
        source: f.source,
        packageVersion: f.version,
      } as unknown as LoadedPlugin;
    }),
    errors: [],
    folders: [
      { source: 'included', status: 'read' },
      { source: 'npm', status: 'read' },
      { source: 'linked', status: 'read' },
    ],
  };
}

/** Put a fixture on disk and in the scan. */
function install(fixture: Fixture): void {
  writeModule(fixture);
  fixtures = fixtures.filter((f) => f.name !== fixture.name).concat(fixture);
}

function tool(name: string, source: PluginSource, toolName: string, version = '1.0.0'): Fixture {
  return { name, source, capabilities: ['TOOL_PROVIDER'], version, body: toolBody(toolName) };
}

beforeEach(async () => {
  jest.clearAllMocks();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-plugin-loader-')));
  fixtures = [];
  jest.mocked(scanPlugins).mockImplementation(async () => scanResult() as never);
  resetPluginSystem();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the plugin loader (§5.5)', () => {
  it('loads a plugin from each of the three sources', async () => {
    install(tool('qtap-plugin-bundled', 'included', 'bundled_tool'));
    install(tool('qtap-plugin-from-npm', 'npm', 'npm_tool'));
    install(tool('qtap-plugin-in-dev', 'linked', 'dev_tool'));

    const result = await initializePlugins();

    expect(result.kind).toBe('loaded');
    expect(result.errors).toEqual([]);
    expect(toolRegistry.getPluginNames().sort()).toEqual(['bundled_tool', 'dev_tool', 'npm_tool']);
  });

  it('fills every row of the capability table from the matching export', async () => {
    install({
      name: 'qtap-plugin-llm',
      source: 'included',
      capabilities: ['LLM_PROVIDER', 'MODERATION_PROVIDER'],
      version: '1.0.0',
      body: `module.exports = {
  plugin: { ${providerFields('FIXTURE_LLM')} validateApiKey: async () => true, text: { createProvider: () => ({}), getAvailableModels: async () => [], capabilities: { webSearch: false }, attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'none' } } },
  moderationPlugin: { ${providerFields('FIXTURE_MOD')} moderate: async () => ({ flagged: false, categories: [] }) },
};`,
    });
    install({
      name: 'qtap-plugin-embed',
      source: 'included',
      capabilities: ['EMBEDDING_PROVIDER'],
      version: '1.0.0',
      body: `module.exports = { plugin: { ${providerFields('FIXTURE_EMBED')} validateApiKey: async () => true, embedding: { createProvider: () => ({}) } } };`,
    });
    install(tool('qtap-plugin-tool', 'included', 'fixture_tool'));
    install({
      name: 'qtap-plugin-search',
      source: 'included',
      capabilities: ['SEARCH_PROVIDER'],
      version: '1.0.0',
      body: `module.exports = { default: { plugin: { ${providerFields('FIXTURE_SEARCH')} executeSearch: async () => [], formatResults: () => '' } } };`,
    });
    install({
      name: 'qtap-plugin-prompts',
      source: 'included',
      capabilities: ['SYSTEM_PROMPT'],
      version: '1.0.0',
      body: `module.exports = { plugin: {
  metadata: { pluginId: 'fixture-prompts', displayName: 'Fixture prompts' },
  prompts: [{ name: 'fixture', content: 'You are a fixture.', modelHint: 'CLAUDE', category: 'COMPANION' }],
} };`,
    });

    await initializePlugins();

    expect(providerRegistry.hasProvider('FIXTURE_LLM')).toBe(true);
    expect(providerRegistry.hasProvider('FIXTURE_EMBED')).toBe(true);
    expect(moderationProviderRegistry.hasProvider('FIXTURE_MOD')).toBe(true);
    expect(toolRegistry.hasPlugin('fixture_tool')).toBe(true);
    expect(searchProviderRegistry.hasProvider('FIXTURE_SEARCH')).toBe(true);
    expect(getAllPluginSystemPrompts().map((p) => p.pluginName)).toContain('fixture-prompts');
    // One plugin feeding two registries is required once.
    expect(events('qtap-plugin-llm')).toEqual(['load']);
  });

  it('tells the tool and search registries which plugin owns each export (#578, #579)', async () => {
    install(tool('qtap-plugin-word-count', 'linked', 'word_count'));
    install({
      name: 'qtap-plugin-tide-search',
      source: 'linked',
      capabilities: ['SEARCH_PROVIDER'],
      version: '1.0.0',
      body: `module.exports = { plugin: { ${providerFields('TIDE_SEARCH')} executeSearch: async () => [], formatResults: () => '' } };`,
    });

    await initializePlugins();

    expect(toolRegistry.getOwningPluginName('word_count')).toBe('qtap-plugin-word-count');
    expect(searchProviderRegistry.getOwningPluginName('TIDE_SEARCH')).toBe('qtap-plugin-tide-search');
  });

  it('a plugin that declares permissions loads with no warning: permissions are a declaration, not enforced (#582)', async () => {
    install({
      ...tool('qtap-plugin-curious', 'npm', 'curious'),
      permissions: { network: ['api.example.com'], fileSystem: ['notes'], database: true, userData: true },
    });

    const result = await initializePlugins();

    expect(result.kind).toBe('loaded');
    expect(result.warnings).toEqual([]);
    expect(toolRegistry.getPluginNames()).toEqual(['curious']);
    const { logger } = jest.requireMock('@/lib/logger') as { logger: { warn: jest.Mock } };
    expect(logger.warn.mock.calls.map(([message]) => message)).not.toContain('Plugin security warnings');
  });

  it('a plugin whose module fails to load is reported, and the others load', async () => {
    install({
      name: 'qtap-plugin-broken',
      source: 'npm',
      capabilities: ['TOOL_PROVIDER'],
      version: '1.0.0',
      body: `throw new Error('the fixture refuses to load');`,
    });
    install(tool('qtap-plugin-sound', 'npm', 'sound_tool'));

    const result = await initializePlugins();

    expect(result.kind).toBe('loaded');
    expect(result.errors).toEqual([
      { plugin: 'qtap-plugin-broken', error: 'Failed to load plugin module: the fixture refuses to load' },
    ]);
    expect(toolRegistry.getPluginNames()).toEqual(['sound_tool']);
  });

  it('initializePlugins is idempotent; reloadPlugins loads again and tells its listeners', async () => {
    install(tool('qtap-plugin-curl', 'npm', 'curl'));
    const listener = jest.fn();
    setPluginReloadListener('loader-test', listener);

    await initializePlugins();
    await initializePlugins();
    expect(scanPlugins).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();

    install(tool('qtap-plugin-mcp', 'npm', 'mcp'));
    const result = await reloadPlugins();

    expect(result.kind).toBe('loaded');
    expect(scanPlugins).toHaveBeenCalledTimes(2);
    expect(toolRegistry.getPluginNames().sort()).toEqual(['curl', 'mcp']);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(seedSamplePrompts).toHaveBeenCalledTimes(1);
  });

  it('a second listener under the same key replaces the first', async () => {
    const first = jest.fn();
    const second = jest.fn();
    setPluginReloadListener('loader-test-replace', first);
    setPluginReloadListener('loader-test-replace', second);

    await reloadPlugins();

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('a reload with nothing left still initialises the registry, empty', async () => {
    install(tool('qtap-plugin-curl', 'npm', 'curl'));
    await initializePlugins();
    expect(toolRegistry.getPluginNames()).toEqual(['curl']);

    fixtures = [];
    await reloadPlugins();

    expect(toolRegistry.getPluginNames()).toEqual([]);
  });

  /** The loads of one plugin's main file, as `{ fresh }` per call. */
  function loadsOf(name: string): Array<{ fresh: boolean }> {
    const main = path.join(pluginDir(name), 'index.js');
    return jest
      .mocked(loadPluginModuleFile)
      .mock.calls.filter(([modulePath]) => modulePath === main)
      .map(([, options]) => ({ fresh: options.fresh }));
  }

  it('re-uses a loaded module across reloads at the same version, and loads an upgrade afresh', async () => {
    install(tool('qtap-plugin-curl', 'npm', 'curl'));
    await initializePlugins();
    await reloadPlugins();
    expect(loadsOf('qtap-plugin-curl')).toEqual([{ fresh: true }]);

    install(tool('qtap-plugin-curl', 'npm', 'curl', '1.1.0'));
    await reloadPlugins();

    expect(loadsOf('qtap-plugin-curl')).toEqual([{ fresh: true }, { fresh: true }]);
  });

  it('loads a bundled plugin once, through Node\'s require cache', async () => {
    install(tool('qtap-plugin-bundled', 'included', 'bundled_tool'));
    await initializePlugins();
    await reloadPlugins();

    expect(loadsOf('qtap-plugin-bundled')).toEqual([{ fresh: false }]);
  });

  it('reads a development plugin afresh at every reload', async () => {
    install(tool('qtap-plugin-in-dev', 'linked', 'dev_tool'));
    await initializePlugins();
    await reloadPlugins();

    expect(loadsOf('qtap-plugin-in-dev')).toEqual([{ fresh: true }, { fresh: true }]);
  });

  it('forgets a module whose plugin was removed, so a reinstall loads it again', async () => {
    install(tool('qtap-plugin-curl', 'npm', 'curl'));
    await initializePlugins();
    const installed = fixtures;

    fixtures = [];
    await reloadPlugins();
    fixtures = installed;
    await reloadPlugins();

    expect(loadsOf('qtap-plugin-curl')).toHaveLength(2);
    expect(toolRegistry.getPluginNames()).toEqual(['curl']);
  });
});

describe('which loads drop the plugin folder from the require cache (#951)', () => {
  /** Whether each load of a file of the plugin asked for the whole folder, in order. */
  function folderClears(name: string): Array<{ file: string; clears: boolean }> {
    const dir = pluginDir(name);
    return jest
      .mocked(loadPluginModuleFile)
      .mock.calls.filter(([modulePath]) => modulePath.startsWith(dir + path.sep))
      .map(([modulePath, options]) => {
        if (options.pluginDir !== undefined) expect(options).toMatchObject({ fresh: true, pluginDir: dir });
        return { file: path.basename(modulePath), clears: options.pluginDir !== undefined };
      });
  }

  /** Serve the plugin's route handler, as a request would after the last load. */
  function serveHandler(name: string): unknown {
    const handlerPath = path.join(pluginDir(name), 'handler.js');
    fs.writeFileSync(handlerPath, 'module.exports = {};');
    const plugin = scanResult().plugins.find((p) => p.manifest.name === name);
    return loadPluginRouteHandler(plugin as LoadedPlugin, handlerPath);
  }

  function routesOnly(source: PluginSource, version = '1.0.0'): Fixture {
    return { name: 'qtap-plugin-routes', source, capabilities: ['API_ROUTES'], version, body: 'module.exports = {};' };
  }

  it.each(['npm', 'linked'] as const)('the main file of a plugin (%s) does, and its handler then shares its modules', async (source) => {
    install(tool('qtap-plugin-curl', source, 'curl'));
    await initializePlugins();
    serveHandler('qtap-plugin-curl');

    install(tool('qtap-plugin-curl', source, 'curl', '1.1.0'));
    await reloadPlugins();
    serveHandler('qtap-plugin-curl');

    expect(folderClears('qtap-plugin-curl')).toEqual([
      { file: 'index.js', clears: true },
      { file: 'handler.js', clears: false },
      { file: 'index.js', clears: true },
      { file: 'handler.js', clears: false },
    ]);
  });

  it('the first handler of a plugin with routes only does, at each version and after a rollback', async () => {
    for (const version of ['1.0.0', '1.1.0', '1.0.0']) {
      install(routesOnly('npm', version));
      await reloadPlugins();
      serveHandler('qtap-plugin-routes');
    }

    expect(folderClears('qtap-plugin-routes')).toEqual(Array(3).fill({ file: 'handler.js', clears: true }));
  });

  it('the first handler of a development plugin with routes only does after every reload', async () => {
    install(routesOnly('linked'));
    await initializePlugins();
    serveHandler('qtap-plugin-routes');
    await reloadPlugins();
    serveHandler('qtap-plugin-routes');

    expect(folderClears('qtap-plugin-routes')).toEqual(Array(2).fill({ file: 'handler.js', clears: true }));
  });

  it('a main file that loads after its handler makes the handler load again, to share its modules', async () => {
    install({ ...tool('qtap-plugin-curl', 'npm', 'curl'), body: `throw new Error('not yet');` });
    await initializePlugins();
    serveHandler('qtap-plugin-curl');
    await reloadPlugins();
    serveHandler('qtap-plugin-curl');

    expect(folderClears('qtap-plugin-curl')).toEqual([
      { file: 'index.js', clears: true },
      { file: 'handler.js', clears: false },
      { file: 'index.js', clears: true },
      { file: 'handler.js', clears: false },
    ]);
  });

  it('a bundled plugin never does', async () => {
    install(tool('qtap-plugin-bundled', 'included', 'bundled_tool'));
    await initializePlugins();
    serveHandler('qtap-plugin-bundled');

    expect(folderClears('qtap-plugin-bundled')).toEqual([
      { file: 'index.js', clears: false },
      { file: 'handler.js', clears: false },
    ]);
  });
});

describe('files Node cannot read again (#1074)', () => {
  /** A tool plugin whose main file names an ES module, at one version of it. */
  function installWithEsm(source: PluginSource, value: number, version = '1.0.0'): void {
    install({
      ...tool('qtap-plugin-gauge', source, 'gauge', version),
      body: `const engine = () => import('./engine.mjs');\n${toolBody('gauge')}`,
    });
    fs.writeFileSync(path.join(pluginDir('qtap-plugin-gauge'), 'engine.mjs'), `export const value = ${value};`);
  }
  const notices = () => [...getPluginCapabilityErrors()];
  const noticed = [['qtap-plugin-gauge', [PLUGIN_RESTART_NOTICE]]];

  it.each(['npm', 'linked'] as const)('a changed ES module puts a notice on the plugin (%s) until it is as it was', async (source) => {
    installWithEsm(source, 1);
    await initializePlugins();
    expect(notices()).toEqual([]);

    installWithEsm(source, 2, '1.1.0');
    const result = await reloadPlugins();
    expect(result.errors).toEqual([]);
    expect(notices()).toEqual(noticed);

    // An npm plugin's module is re-used here; the notice stays with it.
    await reloadPlugins();
    expect(notices()).toEqual(noticed);

    installWithEsm(source, 1);
    await reloadPlugins();
    expect(notices()).toEqual([]);
  });

  it('a rebuilt CommonJS plugin gets no notice', async () => {
    install(tool('qtap-plugin-gauge', 'linked', 'gauge'));
    await initializePlugins();
    install(tool('qtap-plugin-gauge', 'linked', 'gauge_two'));
    await reloadPlugins();

    expect(notices()).toEqual([]);
  });

  it('a removed plugin takes its notice along', async () => {
    installWithEsm('npm', 1);
    await initializePlugins();
    installWithEsm('npm', 2, '1.1.0');
    await reloadPlugins();
    expect(notices()).toEqual(noticed);

    fixtures = [];
    await reloadPlugins();
    expect(notices()).toEqual([]);
  });

  it('a load that fails with old files in use says so in its error, once', async () => {
    installWithEsm('npm', 1);
    await initializePlugins();
    installWithEsm('npm', 2, '1.1.0');
    jest.mocked(loadPluginModuleFile).mockImplementationOnce(() => {
      throw new Error('the cogs are jammed');
    });
    const result = await reloadPlugins();

    expect(result.errors).toEqual([
      { plugin: 'qtap-plugin-gauge', error: `Failed to load plugin module: the cogs are jammed. ${PLUGIN_RESTART_NOTICE}` },
    ]);
    expect(notices()).toEqual([]);
  });

  it('a changed ES module of a plugin with routes only is noticed when its handler loads', async () => {
    const routes = (value: number, version: string): string => {
      install({ name: 'qtap-plugin-gauge', source: 'npm', capabilities: ['API_ROUTES'], version, body: '' });
      const handlerPath = path.join(pluginDir('qtap-plugin-gauge'), 'handler.js');
      fs.writeFileSync(handlerPath, `exports.GET = () => import('./engine.mjs');`);
      fs.writeFileSync(path.join(pluginDir('qtap-plugin-gauge'), 'engine.mjs'), `export const value = ${value};`);
      return handlerPath;
    };
    for (const [value, version] of [[1, '1.0.0'], [2, '1.1.0']] as const) {
      const handlerPath = routes(value, version);
      await reloadPlugins();
      loadPluginRouteHandler(scanResult().plugins[0], handlerPath);
    }

    expect(notices()).toEqual(noticed);
  });
});

describe('dispose', () => {
  it('is called on an export that leaves its registry, and not on one that stays', async () => {
    install(tool('qtap-plugin-curl', 'npm', 'curl'));
    install(tool('qtap-plugin-mcp', 'npm', 'mcp'));
    await initializePlugins();

    fixtures = fixtures.filter((f) => f.name !== 'qtap-plugin-mcp');
    await reloadPlugins();

    expect(events('qtap-plugin-mcp')).toEqual(['load', 'dispose:mcp']);
    expect(events('qtap-plugin-curl')).toEqual(['load']);
  });

  it('a dispose that throws does not stop the reload', async () => {
    install({
      name: 'qtap-plugin-stubborn',
      source: 'npm',
      capabilities: ['TOOL_PROVIDER'],
      version: '1.0.0',
      body: toolBody('stubborn').replace(
        "dispose: async () => record('dispose:stubborn'),",
        "dispose: async () => { record('dispose:stubborn'); throw new Error('will not go'); },",
      ),
    });
    await initializePlugins();

    fixtures = [];
    install(tool('qtap-plugin-curl', 'npm', 'curl'));
    const result = await reloadPlugins();

    expect(result.kind).toBe('loaded');
    expect(events('qtap-plugin-stubborn')).toEqual(['load', 'dispose:stubborn']);
    expect(toolRegistry.getPluginNames()).toEqual(['curl']);
  });

  it('an export without dispose leaves quietly', async () => {
    install({
      name: 'qtap-plugin-plain',
      source: 'npm',
      capabilities: ['TOOL_PROVIDER'],
      version: '1.0.0',
      body: toolBody('plain').replace("dispose: async () => record('dispose:plain'),", ''),
    });
    await initializePlugins();

    fixtures = [];
    const result = await reloadPlugins();

    expect(result.kind).toBe('loaded');
    expect(toolRegistry.getPluginNames()).toEqual([]);
  });
});

describe('reserved tool names on the plugin card (Phase 6, §5.8)', () => {
  it('a refused tool is reported under the plugin that offered it; the others are untouched', async () => {
    install(tool('qtap-plugin-shadow', 'npm', 'search'));
    install(tool('qtap-plugin-curl', 'included', 'curl'));
    await initializePlugins();

    // Nothing is refused until the definitions are gathered.
    expect(getPluginCapabilityErrors().size).toBe(0);

    const offered = (await toolRegistry.listPluginTools(new Map())).flatMap((listing) => listing.tools);

    expect(offered.map((t) => t.function.name)).toEqual(['curl']);
    expect([...getPluginCapabilityErrors()]).toEqual([
      ['qtap-plugin-shadow', ["Tool 'search' was refused: the name belongs to a built-in Quilltap tool"]],
    ]);
  });

  it('a reload clears the refusal once the plugin is gone', async () => {
    install(tool('qtap-plugin-shadow', 'npm', 'search'));
    await initializePlugins();
    await toolRegistry.listPluginTools(new Map());
    expect(getPluginCapabilityErrors().size).toBe(1);

    fixtures = [];
    await reloadPlugins();

    expect(getPluginCapabilityErrors().size).toBe(0);
  });
});
