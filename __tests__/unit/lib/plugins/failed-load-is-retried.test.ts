/**
 * Failed plugin loads are retried after PLUGIN_CHOICES_RETRY_MS, and one
 * plugin whose export cannot be read does not stop the other plugins from
 * loading (S15.P7).
 */

import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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

jest.mock('@/lib/paths', () => ({
  ...jest.requireActual('@/lib/paths'),
  getNpmPluginsDir: jest.fn(),
  getDevPluginsDir: jest.fn(),
}));

jest.mock('@/lib/cli-core/plugins/load-module', () => {
  const actual = jest.requireActual('@/lib/cli-core/plugins/load-module');
  const nodeOs = require('node:os') as typeof import('node:os');
  const nodePath = require('node:path') as typeof import('node:path');
  return {
    ...actual,
    bundledPluginsDir: () => nodePath.join(nodeOs.tmpdir(), 'qt-failed-load-no-bundled-plugins'),
  };
});

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { initialize: jest.fn(async () => undefined) },
}));

jest.mock('@/lib/themes/theme-registry', () => ({
  initializeThemeRegistry: jest.fn(async () => undefined),
  themeRegistry: { reset: jest.fn() },
}));

jest.mock('@/lib/plugins/manifest-loader', () => {
  const actual = jest.requireActual('@/lib/plugins/manifest-loader');
  return {
    ...actual,
    scanPlugins: jest.fn((...args: unknown[]) => actual.scanPlugins(...args)),
  };
});

import { stampManifest } from '@quilltap/plugin-sdk';
import * as paths from '@/lib/paths';
import {
  initializePlugins,
  PLUGIN_CHOICES_RETRY_MS,
  reloadPlugins,
  resetPluginSystem,
} from '@/lib/plugins/loader';
import { scanPlugins } from '@/lib/plugins/manifest-loader';
import { listLocalProviders } from '@/lib/plugins/provider-locality';
import { isLocalProvider } from '@/lib/llm/local-providers';
import { pluginRegistry } from '@/lib/plugins/registry';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { initializeThemeRegistry } from '@/lib/themes/theme-registry';
import { startupState } from '@/lib/startup/startup-state';
import { useFakeRepositories } from '../../../helpers/fake-repositories';

function writeToolPlugin(pluginDir: string, name: string, toolName: string, body?: string): void {
  fs.mkdirSync(pluginDir, { recursive: true });
  const manifest = stampManifest({
    name,
    title: name,
    description: 'Fixture tool plugin',
    version: '1.0.0',
    author: { name: 'Test Author' },
    license: 'MIT',
    capabilities: ['TOOL_PROVIDER'],
    category: 'TOOLS',
    main: 'index.js',
    enabledByDefault: true,
  });
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(
    path.join(pluginDir, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', main: 'index.js' }),
  );
  fs.writeFileSync(
    path.join(pluginDir, 'index.js'),
    body ??
      `module.exports = {
  plugin: {
    metadata: { toolName: '${toolName}', displayName: '${toolName}', description: 'fixture tool' },
    getToolDefinitions: () => [{ type: 'function', function: { name: '${toolName}', description: 'x', parameters: { type: 'object', properties: {} } } }],
    executeByName: async () => ({ success: true }),
    validateInput: () => true,
    formatResults: () => '',
  },
};
`,
  );
}

let root: string;
let npmDir: string;
let devDir: string;
let now = 2_000_000;

function advanceClock(ms: number): void {
  now += ms;
}

beforeEach(() => {
  jest.clearAllMocks();
  now = 2_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);

  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-failed-load-')));
  npmDir = path.join(root, 'plugins', 'npm');
  devDir = path.join(root, 'plugins', 'dev');
  fs.mkdirSync(npmDir, { recursive: true });
  fs.mkdirSync(devDir, { recursive: true });

  jest.mocked(paths.getNpmPluginsDir).mockReturnValue(npmDir);
  jest.mocked(paths.getDevPluginsDir).mockReturnValue(devDir);
  jest.mocked(initializeThemeRegistry).mockResolvedValue(undefined);
  jest.mocked(startupState.isLockedMode).mockReturnValue(false);
  jest.mocked(startupState.areStartupMigrationsPending).mockReturnValue(false);

  useFakeRepositories({
    pluginConfigs: {
      findEnablementChoicesOrThrow: async () => [],
    },
    promptTemplates: {
      seedSamplePrompts: async () => undefined,
    },
  });

  resetPluginSystem();
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('failed plugin load retry (S15.P7)', () => {
  beforeEach(() => {
    writeToolPlugin(path.join(npmDir, 'qtap-plugin-moss'), 'qtap-plugin-moss', 'moss_tool');
  });

  it('answers kind: failed when pluginRegistry.initialize rejects', async () => {
    jest.spyOn(pluginRegistry, 'initialize').mockRejectedValueOnce(new Error('registry failure'));

    const result = await initializePlugins();

    expect(result.kind).toBe('failed');
  });

  it('returns the same failed result inside the retry wait without scanning again', async () => {
    jest.spyOn(pluginRegistry, 'initialize').mockRejectedValueOnce(new Error('registry failure'));

    const first = await initializePlugins();
    advanceClock(PLUGIN_CHOICES_RETRY_MS - 1);
    const second = await initializePlugins();

    expect(second).toBe(first);
    expect(scanPlugins).toHaveBeenCalledTimes(1);
  });

  it('retries after PLUGIN_CHOICES_RETRY_MS and loads the plugin', async () => {
    jest.spyOn(pluginRegistry, 'initialize').mockRejectedValueOnce(new Error('registry failure'));

    await initializePlugins();
    advanceClock(PLUGIN_CHOICES_RETRY_MS);
    const retried = await initializePlugins();

    expect(retried.kind).toBe('loaded');
    expect(pluginRegistry.get('qtap-plugin-moss')?.enabled).toBe(true);
    expect(toolRegistry.hasPlugin('moss_tool')).toBe(true);
  });

  it('shares one new load when three callers arrive together after the wait', async () => {
    jest.spyOn(pluginRegistry, 'initialize').mockRejectedValueOnce(new Error('registry failure'));

    await initializePlugins();
    expect(scanPlugins).toHaveBeenCalledTimes(1);

    advanceClock(PLUGIN_CHOICES_RETRY_MS);
    const [r1, r2, r3] = await Promise.all([
      initializePlugins(),
      initializePlugins(),
      initializePlugins(),
    ]);

    expect(r1.kind).toBe('loaded');
    expect(r2.kind).toBe('loaded');
    expect(r3.kind).toBe('loaded');
    expect(scanPlugins).toHaveBeenCalledTimes(2);
  });

  it('answers kind: failed when a theme-only load throws in initializeThemeRegistry', async () => {
    jest.mocked(startupState.isLockedMode).mockReturnValue(true);
    jest.mocked(initializeThemeRegistry).mockRejectedValueOnce(new Error('themes disk error'));

    const result = await initializePlugins();

    expect(result.kind).toBe('failed');
  });

  it('does not wait to load the plugins after a theme-only load failed, once the choices can be read', async () => {
    jest.mocked(startupState.isLockedMode).mockReturnValue(true);
    jest.mocked(initializeThemeRegistry).mockRejectedValueOnce(new Error('themes disk error'));
    expect((await initializePlugins()).kind).toBe('failed');

    jest.mocked(startupState.isLockedMode).mockReturnValue(false);
    advanceClock(1);
    const afterUnlock = await initializePlugins();

    expect(afterUnlock.kind).toBe('loaded');
    expect(toolRegistry.hasPlugin('moss_tool')).toBe(true);
  });

  it('retries a reload that failed behind one that loaded, and does not answer from the earlier load', async () => {
    await initializePlugins();
    const realInitialize = pluginRegistry.initialize.bind(pluginRegistry);
    let calls = 0;
    jest.spyOn(pluginRegistry, 'initialize').mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 2) throw new Error('registry failure');
      return realInitialize(...args);
    });

    // Two reloads overlap: the first loads, the second fails.
    const first = reloadPlugins();
    const second = reloadPlugins();

    expect((await first).kind).toBe('loaded');
    expect((await second).kind).toBe('failed');

    advanceClock(PLUGIN_CHOICES_RETRY_MS - 1);
    expect((await initializePlugins()).kind).toBe('failed');

    advanceClock(1);
    const retried = await initializePlugins();
    expect(retried.kind).toBe('loaded');
    expect(calls).toBe(3);
  });
});

describe('one bad plugin does not stop the others (S15.P7)', () => {
  it('records a throwing metadata getter as that plugin error while loading the good plugin, and recovers when fixed', async () => {
    const markerFile = path.join(root, 'allow-metadata');
    writeToolPlugin(path.join(npmDir, 'qtap-plugin-good'), 'qtap-plugin-good', 'good_tool');
    writeToolPlugin(
      path.join(npmDir, 'qtap-plugin-throwing'),
      'qtap-plugin-throwing',
      'throwing_tool',
      `const fs = require('node:fs');
module.exports = {
  plugin: {
    get metadata() {
      if (!fs.existsSync(${JSON.stringify(markerFile)})) {
        throw new Error('getter boom');
      }
      return { toolName: 'throwing_tool', displayName: 'throwing_tool', description: 'fixture tool' };
    },
    getToolDefinitions: () => [{ type: 'function', function: { name: 'throwing_tool', description: 'x', parameters: { type: 'object', properties: {} } } }],
    executeByName: async () => ({ success: true }),
    validateInput: () => true,
    formatResults: () => '',
  },
};
`,
    );

    const first = await initializePlugins();

    expect(first.kind).toBe('loaded');
    expect(first.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          plugin: 'qtap-plugin-throwing',
          error: expect.stringMatching(/getter boom/),
        }),
      ]),
    );
    expect(toolRegistry.hasPlugin('good_tool')).toBe(true);
    expect(toolRegistry.hasPlugin('throwing_tool')).toBe(false);

    fs.writeFileSync(markerFile, 'ok');
    const second = await reloadPlugins();

    expect(second.kind).toBe('loaded');
    expect(second.errors).toEqual([]);
    expect(toolRegistry.hasPlugin('good_tool')).toBe(true);
    expect(toolRegistry.hasPlugin('throwing_tool')).toBe(true);
  });
});

function writeLocalProviderPlugin(pluginDir: string, name: string, providerName: string): void {
  fs.mkdirSync(pluginDir, { recursive: true });
  const manifest = stampManifest({
    name,
    title: `${providerName} Local Provider`,
    description: 'Fixture local provider plugin',
    version: '1.0.0',
    author: { name: 'Test Author' },
    license: 'MIT',
    capabilities: ['LLM_PROVIDER'],
    category: 'PROVIDER',
    main: 'index.js',
    enabledByDefault: true,
    providerConfig: {
      providerName,
      displayName: providerName,
      description: 'Fixture local model server',
      abbreviation: providerName.slice(0, 3),
      requiresApiKey: false,
      requiresBaseUrl: true,
      runsLocally: true,
    },
  });
  fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(
    path.join(pluginDir, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', main: 'index.js' }),
  );
  fs.writeFileSync(
    path.join(pluginDir, 'index.js'),
    `module.exports = {
  plugin: {
    metadata: {
      providerName: '${providerName}',
      displayName: '${providerName}',
      description: 'Fixture local model server',
      abbreviation: '${providerName.slice(0, 3)}',
    },
    config: { requiresApiKey: false, requiresBaseUrl: true },
    validateApiKey: async () => true,
    text: {
      capabilities: { chat: true, streaming: false, tools: false, vision: false },
      createProvider: () => ({ sendMessage: async () => ({ content: '' }) }),
      getAvailableModels: async () => ['${providerName.toLowerCase()}-1'],
    },
  },
};
`,
  );
}

describe('local providers after a failed plugin load (#1471)', () => {
  it('knows a runsLocally provider after a first load whose choices failed to read', async () => {
    writeLocalProviderPlugin(path.join(npmDir, 'qtap-plugin-reed'), 'qtap-plugin-reed', 'REED');
    const fake = useFakeRepositories({
      promptTemplates: { seedSamplePrompts: async () => undefined },
    });
    fake.failReads('pluginConfigs', 'findEnablementChoicesOrThrow');

    const result = await initializePlugins();

    expect(result.kind).toBe('themesOnly');
    expect(listLocalProviders()).toContain('REED');
    expect(isLocalProvider('REED')).toBe(true);
  });

  it('drops a removed runsLocally provider when a later reload fails at the choices', async () => {
    const pluginDir = path.join(npmDir, 'qtap-plugin-reed');
    writeLocalProviderPlugin(pluginDir, 'qtap-plugin-reed', 'REED');
    expect((await initializePlugins()).kind).toBe('loaded');
    expect(listLocalProviders()).toContain('REED');

    fs.rmSync(pluginDir, { recursive: true, force: true });
    const fake = useFakeRepositories({
      promptTemplates: { seedSamplePrompts: async () => undefined },
    });
    fake.failReads('pluginConfigs', 'findEnablementChoicesOrThrow');

    const reloaded = await reloadPlugins();

    expect(reloaded.kind).toBe('themesOnly');
    expect(listLocalProviders()).not.toContain('REED');
  });

  it('keeps a runsLocally provider whose manifest could not be read when a reload fails at the choices', async () => {
    const pluginDir = path.join(npmDir, 'qtap-plugin-reed');
    writeLocalProviderPlugin(pluginDir, 'qtap-plugin-reed', 'REED');
    expect((await initializePlugins()).kind).toBe('loaded');
    expect(listLocalProviders()).toContain('REED');

    const manifestPath = path.join(pluginDir, 'manifest.json');
    const realReadFile = fsPromises.readFile.bind(fsPromises);
    jest.spyOn(fsPromises, 'readFile').mockImplementation((async (target: unknown, options?: unknown) => {
      if (String(target) === manifestPath) {
        const err = new Error(`EACCES: permission denied, open '${manifestPath}'`) as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      }
      return realReadFile(target as never, options as never);
    }) as typeof fsPromises.readFile);

    const fake = useFakeRepositories({
      promptTemplates: { seedSamplePrompts: async () => undefined },
    });
    fake.failReads('pluginConfigs', 'findEnablementChoicesOrThrow');

    const reloaded = await reloadPlugins();

    expect(reloaded.kind).toBe('themesOnly');
    expect(listLocalProviders()).toContain('REED');
  });

  it('lists local providers on a load that succeeds (guard)', async () => {
    writeLocalProviderPlugin(path.join(npmDir, 'qtap-plugin-reed'), 'qtap-plugin-reed', 'REED');

    const result = await initializePlugins();

    expect(result.kind).toBe('loaded');
    expect(listLocalProviders()).toContain('REED');
    expect(isLocalProvider('REED')).toBe(true);
  });
});
