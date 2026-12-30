/**
 * Which providers run locally (profile-kernel spec Phase 13): the plugin
 * manifest's `providerConfig.runsLocally`, read from every manifest the plugin
 * scan read, whatever became of the plugin afterwards. The host keeps no list
 * of its own.
 *
 * - The plugin registry hands the names to `lib/plugins/provider-locality.ts`
 *   at each scan and clears them when it is reset.
 * - A provider the host never knew is local when its manifest says so; one
 *   whose manifest says nothing is not.
 * - A plugin switched off, or whose module failed to load, still answers
 *   local (its manifest was read); an uninstalled one does not.
 *
 * The load cases stub the scan with fixture plugins written to a temp folder;
 * the rest of the load is the real code, as in loader-load-failures.test.ts.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { getPluginLoadFailures, initializePlugins, reloadPlugins, resetPluginSystem } from '@/lib/plugins/loader';
import { scanPlugins, type LoadedPlugin } from '@/lib/plugins/manifest-loader';
import { pluginRegistry } from '@/lib/plugins/registry';
import { listLocalProviders, providerRunsLocally } from '@/lib/plugins/provider-locality';
import { isLocalProvider } from '@/lib/llm/local-providers';
import { getRepositories } from '@/lib/repositories/factory';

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
  getRepositories: jest.fn(),
}));


interface Fixture {
  /** The module's source. */
  body: string;
  /** `providerConfig.providerName`; absent for a plugin with no provider. */
  providerName?: string;
  /** `providerConfig.runsLocally`, when declared. */
  runsLocally?: boolean;
}

let root: string;
let fixtures: Record<string, Fixture>;
let savedChoices: Array<{ pluginName: string; enabled: boolean }>;

/** A provider module whose code loads, under this provider name. */
const PROVIDER = (providerName: string) => `module.exports = { plugin: {
  metadata: { providerName: '${providerName}', displayName: '${providerName}', description: 'fixture', abbreviation: 'FIX' },
  config: { requiresApiKey: false, requiresBaseUrl: true },
  text: { createProvider: () => ({}) },
} };`;

const JAMMED = `throw new Error('the cogs are jammed');`;

function manifestFor(name: string, fixture: Fixture): Record<string, unknown> {
  return {
    name,
    title: name,
    version: '1.0.0',
    description: 'fixture',
    author: 'Test',
    license: 'MIT',
    main: 'index.js',
    contract: 1,
    sdkVersion: '1.0.0',
    capabilities: ['LLM_PROVIDER'],
    enabledByDefault: true,
    ...(fixture.providerName
      ? {
          providerConfig: {
            providerName: fixture.providerName,
            ...(fixture.runsLocally === undefined ? {} : { runsLocally: fixture.runsLocally }),
          },
        }
      : {}),
  };
}

/** Write each fixture's module (a fresh folder per load, so no module is cached) and scan them. */
function stubScan(): void {
  jest.mocked(scanPlugins).mockImplementation(async () => {
    const generation = fs.mkdtempSync(path.join(root, 'gen-'));
    const plugins = Object.entries(fixtures).map(([name, fixture]) => {
      const pluginPath = path.join(generation, name);
      fs.mkdirSync(pluginPath, { recursive: true });
      fs.writeFileSync(path.join(pluginPath, 'index.js'), fixture.body);
      return {
        manifest: manifestFor(name, fixture),
        pluginPath,
        manifestPath: path.join(pluginPath, 'manifest.json'),
        enabled: true,
        capabilities: ['LLM_PROVIDER'],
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
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-provider-locality-')));
  fixtures = {};
  savedChoices = [];
  jest.mocked(getRepositories).mockReturnValue({
    pluginConfigs: { findEnablementChoicesOrThrow: async () => savedChoices },
    promptTemplates: { seedSamplePrompts: jest.fn(async () => undefined) },
  } as never);
  stubScan();
  resetPluginSystem();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('before any scan', () => {
  it('knows no local provider, not even the bundled ones', () => {
    expect(listLocalProviders()).toEqual([]);
    expect(providerRunsLocally('OLLAMA')).toBe(false);
    expect(isLocalProvider('LLAMA_CPP')).toBe(false);
  });
});

describe('the plugin registry tells the locality module', () => {
  it('counts a provider the host never knew as local when its manifest declares it, ignoring case', async () => {
    fixtures['qtap-plugin-hearth'] = { body: PROVIDER('HEARTH'), providerName: 'HEARTH', runsLocally: true };
    await initializePlugins();
    expect(isLocalProvider('HEARTH')).toBe(true);
    expect(isLocalProvider('hearth')).toBe(true);
    expect(providerRunsLocally('HEARTH')).toBe(true);
  });

  it('does not count one whose manifest declares nothing, or false', async () => {
    fixtures['qtap-plugin-quiet'] = { body: PROVIDER('QUIET'), providerName: 'QUIET' };
    fixtures['qtap-plugin-hosted'] = { body: PROVIDER('HOSTED'), providerName: 'HOSTED', runsLocally: false };
    await initializePlugins();
    expect(isLocalProvider('QUIET')).toBe(false);
    expect(isLocalProvider('HOSTED')).toBe(false);
    expect(listLocalProviders()).toEqual([]);
  });

  it('still counts one switched off: the switch does not change where its models run', async () => {
    fixtures['qtap-plugin-hearth'] = { body: PROVIDER('HEARTH'), providerName: 'HEARTH', runsLocally: true };
    savedChoices = [{ pluginName: 'qtap-plugin-hearth', enabled: false }];
    await initializePlugins();
    expect(pluginRegistry.get('qtap-plugin-hearth')?.enabled).toBe(false);
    expect(isLocalProvider('HEARTH')).toBe(true);

    // Switched back on and reloaded: the same answer.
    savedChoices = [];
    await reloadPlugins();
    expect(pluginRegistry.get('qtap-plugin-hearth')?.enabled).toBe(true);
    expect(isLocalProvider('HEARTH')).toBe(true);
  });

  it('still counts one whose module failed to load', async () => {
    fixtures['qtap-plugin-jammed'] = { body: JAMMED, providerName: 'JAMMED', runsLocally: true };
    await initializePlugins();
    expect(getPluginLoadFailures().has('qtap-plugin-jammed')).toBe(true);
    expect(isLocalProvider('JAMMED')).toBe(true);
  });

  it('stops counting one once it is uninstalled (the next scan does not find it)', async () => {
    fixtures['qtap-plugin-hearth'] = { body: PROVIDER('HEARTH'), providerName: 'HEARTH', runsLocally: true };
    await initializePlugins();
    expect(isLocalProvider('HEARTH')).toBe(true);

    delete fixtures['qtap-plugin-hearth'];
    await reloadPlugins();
    expect(isLocalProvider('HEARTH')).toBe(false);
  });

  it('forgets every local provider when the plugin system is reset', async () => {
    fixtures['qtap-plugin-hearth'] = { body: PROVIDER('HEARTH'), providerName: 'HEARTH', runsLocally: true };
    await initializePlugins();
    resetPluginSystem();
    expect(isLocalProvider('HEARTH')).toBe(false);
  });

  it("takes the scan's own list when it carries one (plugins the scan read but did not list)", async () => {
    await pluginRegistry.initialize({ plugins: [], errors: [], localProviderNames: ['HEARTH'] });
    expect(isLocalProvider('HEARTH')).toBe(true);
    await pluginRegistry.initialize({ plugins: [], errors: [] });
    expect(isLocalProvider('HEARTH')).toBe(false);
  });
});
