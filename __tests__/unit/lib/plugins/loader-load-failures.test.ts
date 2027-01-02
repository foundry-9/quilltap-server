/**
 * What the plugin list knows about a plugin that did not load
 * (refactor-4-17-plugin-contract.md §5.10, Phase 10: `quilltap plugins ls`):
 *
 * - `getPluginLoadFailures()` holds, by plugin name, why the last registry
 *   fill could not take a switched-on plugin (its module failed to load, or
 *   lacked the export a capability needs). Before, only the load's own result
 *   carried it, so the plugin list showed such a plugin as registered and on.
 * - The next load replaces it, so a fixed plugin's failure goes.
 * - The registry's exported state names each plugin's contract stamp.
 *
 * The scan is stubbed with fixture plugins written to a temp folder; the rest
 * of the load is the real code, as in loader.test.ts.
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

jest.mock('@/lib/plugins/manifest-loader', () => ({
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

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    pluginConfigs: { findEnablementChoicesOrThrow: async () => [] },
    promptTemplates: { seedSamplePrompts: jest.fn(async () => undefined) },
  }),
}));

import { getPluginCapabilityErrors, getPluginLoadFailures, initializePlugins, reloadPlugins, resetPluginSystem } from '@/lib/plugins/loader';
import { scanPlugins, type LoadedPlugin } from '@/lib/plugins/manifest-loader';
import { pluginRegistry } from '@/lib/plugins/registry';
import { PLUGIN_LISTING_TIMEOUT_MS, toolRegistry } from '@/lib/plugins/tool-registry';

let root: string;
let bodies: Record<string, string>;

const TOOL = (toolName: string) => `module.exports = { plugin: {
  metadata: { toolName: '${toolName}', displayName: '${toolName}', description: 'fixture tool' },
  getToolDefinitions: () => [{ type: 'function', function: { name: '${toolName}', description: 'x', parameters: { type: 'object', properties: {} } } }],
  executeByName: async () => ({ success: true }),
  validateInput: () => true,
  formatResults: () => '',
} };`;

/** Write each fixture's module (a fresh folder per load, so no module is cached) and scan them. */
function stubScan(): void {
  jest.mocked(scanPlugins).mockImplementation(async () => {
    const generation = fs.mkdtempSync(path.join(root, 'gen-'));
    const plugins = Object.entries(bodies).map(([name, body]) => {
      const pluginPath = path.join(generation, name);
      fs.mkdirSync(pluginPath, { recursive: true });
      fs.writeFileSync(path.join(pluginPath, 'index.js'), body);
      return {
        manifest: {
          name,
          title: name,
          version: '1.0.0',
          description: 'fixture',
          author: 'Test',
          license: 'MIT',
          main: 'index.js',
          contract: 1,
          sdkVersion: '1.0.0',
          capabilities: ['TOOL_PROVIDER'],
          enabledByDefault: true,
        },
        pluginPath,
        manifestPath: path.join(pluginPath, 'manifest.json'),
        enabled: true,
        capabilities: ['TOOL_PROVIDER'],
        source: 'npm',
        packageVersion: '1.0.0',
      } as unknown as LoadedPlugin;
    });
    return {
      plugins,
      errors: [],
      folders: [
        { source: 'included', status: 'read' },
        { source: 'npm', status: 'read' },
        { source: 'linked', status: 'read' },
      ],
    } as never;
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-plugin-load-failures-')));
  bodies = {};
  stubScan();
  resetPluginSystem();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('getPluginLoadFailures', () => {
  it('is empty before any load and after a clean one', async () => {
    expect(getPluginLoadFailures().size).toBe(0);
    bodies['qtap-plugin-sound'] = TOOL('sound_tool');
    await initializePlugins();
    expect(getPluginLoadFailures().size).toBe(0);
  });

  it('names a plugin whose module failed to load, and why; the sound one is not named', async () => {
    bodies['qtap-plugin-jammed'] = `throw new Error('the cogs are jammed');`;
    bodies['qtap-plugin-sound'] = TOOL('sound_tool');

    await initializePlugins();

    expect([...getPluginLoadFailures()]).toEqual([
      ['qtap-plugin-jammed', ['Failed to load plugin module: the cogs are jammed']],
    ]);
    // It stays registered and switched on: the failure is the only sign.
    expect(pluginRegistry.get('qtap-plugin-jammed')?.enabled).toBe(true);
  });

  it('names a plugin whose module lacks the export its capability needs', async () => {
    bodies['qtap-plugin-hollow'] = 'module.exports = {};';
    await initializePlugins();
    const failures = getPluginLoadFailures().get('qtap-plugin-hollow');
    expect(failures).toHaveLength(1);
    expect(failures![0]).toBe('TOOL_PROVIDER needs an exported `plugin` object; the module has none.');
  });

  it('a reload replaces it: a fixed plugin is no longer named', async () => {
    bodies['qtap-plugin-jammed'] = `throw new Error('the cogs are jammed');`;
    await initializePlugins();
    expect(getPluginLoadFailures().has('qtap-plugin-jammed')).toBe(true);

    bodies['qtap-plugin-jammed'] = TOOL('jammed_tool');
    await reloadPlugins();
    expect(getPluginLoadFailures().size).toBe(0);
  });

  it('hands out a copy', async () => {
    bodies['qtap-plugin-jammed'] = `throw new Error('the cogs are jammed');`;
    await initializePlugins();
    getPluginLoadFailures().clear();
    expect(getPluginLoadFailures().size).toBe(1);
  });
});

describe('getPluginCapabilityErrors', () => {
  it('names a plugin that did not list its tools in time, for its card; a reload clears it', async () => {
    bodies['qtap-plugin-mute'] = TOOL('mute_tool').replace(/getToolDefinitions: .*/, 'getToolDefinitions: () => new Promise(() => {}),');
    bodies['qtap-plugin-sound'] = TOOL('sound_tool');
    await initializePlugins();
    jest.useFakeTimers();
    try {
      const listed = toolRegistry.listPluginTools(new Map());
      await jest.advanceTimersByTimeAsync(PLUGIN_LISTING_TIMEOUT_MS);
      await listed;
    } finally {
      jest.useRealTimers();
    }

    expect([...getPluginCapabilityErrors()]).toEqual([
      ['qtap-plugin-mute', [expect.stringContaining('did not present the list within 30 seconds')]],
    ]);

    await reloadPlugins();
    expect(getPluginCapabilityErrors().size).toBe(0);
  });
});

describe('the registry state names the contract stamp', () => {
  it('gives each plugin its contract and SDK version', async () => {
    bodies['qtap-plugin-sound'] = TOOL('sound_tool');
    await initializePlugins();
    const state = pluginRegistry.exportState();
    expect(state.plugins).toEqual([
      expect.objectContaining({ name: 'qtap-plugin-sound', contract: 1, sdkVersion: '1.0.0' }),
    ]);
  });
});
