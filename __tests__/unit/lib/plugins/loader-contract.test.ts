/**
 * The plugin loader on the contract (refactor-4-17-plugin-contract.md §5.5,
 * §5.7, §5.11, §7 Phase 5).
 *
 * A stamped contract-1 plugin and an unstamped contract-0 one load side by
 * side: the contract-1 module is checked against the shape each of its
 * declared capabilities needs (`checkExportShape`) and refused with a load
 * error when it falls short; a provider part present without its capability
 * is left out; a contract-0 flat provider is adapted, and a contract-0
 * module without the export a row reads is passed over as before.
 *
 * The scan is stubbed with fixture plugins written to a temp folder; the rest
 * of the load is the real code.
 *
 * @jest-environment node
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
  validatePluginSecurity: jest.fn(() => []),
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
    pluginConfigs: { findByUserId: async () => [] },
    promptTemplates: { seedSamplePrompts: jest.fn(async () => undefined) },
  }),
}));

import { initializePlugins, resetPluginSystem } from '@/lib/plugins/loader';
import { scanPlugins, type LoadedPlugin } from '@/lib/plugins/manifest-loader';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { toolRegistry } from '@/lib/plugins/tool-registry';

interface Fixture {
  name: string;
  /** Contract-1 fixtures carry the stamp; contract-0 ones have none. */
  contract?: 1;
  capabilities: string[];
  body: string;
}

let root: string;
let fixtures: Fixture[];

function install(fixture: Fixture): void {
  const dir = path.join(root, fixture.name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.js'), fixture.body);
  fixtures.push(fixture);
}

function scanResult(): { plugins: LoadedPlugin[]; errors: [] } {
  return {
    plugins: fixtures.map((f) => {
      const pluginPath = path.join(root, f.name);
      return {
        manifest: {
          name: f.name,
          title: f.name,
          version: '1.0.0',
          description: 'fixture',
          author: 'Test',
          license: 'MIT',
          main: 'index.js',
          capabilities: f.capabilities,
          keywords: [],
          enabledByDefault: true,
          ...(f.contract ? { contract: f.contract, sdkVersion: '1.0.0' } : {}),
        },
        pluginPath,
        manifestPath: path.join(pluginPath, 'manifest.json'),
        enabled: true,
        capabilities: f.capabilities,
        source: 'included',
        packageVersion: '1.0.0',
      } as unknown as LoadedPlugin;
    }),
    errors: [],
  };
}

const identity = (name: string) => `metadata: { providerName: '${name}', displayName: '${name}', description: 'fixture', abbreviation: 'FIX' },
    config: { requiresApiKey: false, requiresBaseUrl: false },
    validateApiKey: async () => true,`;

const textPart = `text: {
      createProvider: () => ({ kind: 'text' }),
      capabilities: { webSearch: true, toolUse: true },
      attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'none' },
      getAvailableModels: async () => ['m-1'],
      tools: { format: 'google' },
    },`;

beforeEach(() => {
  jest.clearAllMocks();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-plugin-contract-')));
  fixtures = [];
  jest.mocked(scanPlugins).mockImplementation(async () => scanResult() as never);
  resetPluginSystem();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('contract-1 and contract-0 plugins side by side', () => {
  it('loads a stamped provider and an unstamped flat one together', async () => {
    install({
      name: 'qtap-plugin-stamped',
      contract: 1,
      capabilities: ['LLM_PROVIDER'],
      body: `module.exports = { plugin: { ${identity('STAMPED')} ${textPart} } };`,
    });
    install({
      name: 'qtap-plugin-flat',
      capabilities: ['LLM_PROVIDER', 'EMBEDDING_PROVIDER'],
      body: `module.exports = { plugin: { ${identity('FLAT')}
    capabilities: { chat: true, imageGeneration: false, embeddings: true, webSearch: false },
    attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'none' },
    createProvider: () => ({ kind: 'flat-text' }),
    createEmbeddingProvider: () => ({ kind: 'flat-embedding' }),
    getAvailableModels: async () => [],
    toolFormat: 'anthropic',
  } };`,
    });

    const result = await initializePlugins();

    expect(result.errors).toEqual([]);
    expect(providerRegistry.getProviderNames().sort()).toEqual(['FLAT', 'STAMPED']);
    expect(providerRegistry.getCapabilities('STAMPED')).toEqual({
      chat: true,
      imageGeneration: false,
      embeddings: false,
      webSearch: true,
      toolUse: true,
    });
    expect(providerRegistry.getToolFormat('STAMPED')).toBe('google');
    expect(providerRegistry.getCapabilities('FLAT')).toEqual({
      chat: true,
      imageGeneration: false,
      embeddings: true,
      webSearch: false,
    });
    expect(providerRegistry.getToolFormat('FLAT')).toBe('anthropic');
    expect(providerRegistry.createEmbeddingProvider('FLAT')).toEqual({ kind: 'flat-embedding' });
  });

  it('feeds an image-only contract-1 provider to the provider registry', async () => {
    install({
      name: 'qtap-plugin-painter',
      contract: 1,
      capabilities: ['IMAGE_PROVIDER'],
      body: `module.exports = { plugin: { ${identity('PAINTER')} image: { createProvider: () => ({ kind: 'image' }) } } };`,
    });

    await initializePlugins();

    expect(providerRegistry.createImageProvider('PAINTER')).toEqual({ kind: 'image' });
    expect(providerRegistry.getCapabilities('PAINTER')).toMatchObject({ chat: false, imageGeneration: true });
  });
});

describe('the shape of a contract-1 module', () => {
  it('leaves out a provider part the manifest does not declare', async () => {
    install({
      name: 'qtap-plugin-undeclared-image',
      contract: 1,
      capabilities: ['LLM_PROVIDER'],
      body: `module.exports = { plugin: { ${identity('PARTIAL')} ${textPart} image: { createProvider: () => ({ kind: 'image' }) } } };`,
    });

    const result = await initializePlugins();

    expect(result.errors).toEqual([]);
    expect(providerRegistry.getCapabilities('PARTIAL')).toMatchObject({ chat: true, imageGeneration: false });
    expect(() => providerRegistry.createImageProvider('PARTIAL')).toThrow("Provider 'PARTIAL' does not support image generation");
  });

  it('refuses a declared capability whose part is missing, and loads the others', async () => {
    install({
      name: 'qtap-plugin-no-embedding',
      contract: 1,
      capabilities: ['LLM_PROVIDER', 'EMBEDDING_PROVIDER'],
      body: `module.exports = { plugin: { ${identity('NOEMBED')} ${textPart} } };`,
    });
    install({
      name: 'qtap-plugin-sound',
      contract: 1,
      capabilities: ['LLM_PROVIDER'],
      body: `module.exports = { plugin: { ${identity('SOUND')} ${textPart} } };`,
    });

    const result = await initializePlugins();

    expect(result.errors).toEqual([
      { plugin: 'qtap-plugin-no-embedding', error: 'EMBEDDING_PROVIDER: `plugin.embedding` is missing.' },
    ]);
    expect(providerRegistry.getProviderNames()).toEqual(['SOUND']);
  });

  it('refuses a contract-1 tool plugin without the methods the host calls', async () => {
    install({
      name: 'qtap-plugin-half-tool',
      contract: 1,
      capabilities: ['TOOL_PROVIDER'],
      body: `module.exports = { plugin: {
    metadata: { toolName: 'half_tool', displayName: 'Half', description: 'x' },
    getToolDefinitions: async () => [],
    executeByName: async () => ({ success: true }),
    validateInput: () => true,
  } };`,
    });

    const result = await initializePlugins();

    expect(result.errors).toEqual([
      { plugin: 'qtap-plugin-half-tool', error: 'TOOL_PROVIDER: `plugin.formatResults` must be a function.' },
    ]);
    expect(toolRegistry.getPluginNames()).toEqual([]);
  });

  it('passes over a contract-0 module without the export a row reads, as before', async () => {
    install({
      name: 'qtap-plugin-old-tool',
      capabilities: ['TOOL_PROVIDER'],
      body: `module.exports = { somethingElse: {} };`,
    });

    const result = await initializePlugins();

    expect(result.errors).toEqual([]);
    expect(toolRegistry.getPluginNames()).toEqual([]);
  });
});
