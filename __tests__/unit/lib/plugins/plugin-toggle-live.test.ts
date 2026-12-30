/**
 * The plugin on/off switch applies at once (#476).
 *
 * Turning a plugin off or on in Settings > Plugins (PUT /api/v1/plugins/[name])
 * must change what the capability registries hold without a restart, and tell
 * the background-job child to reload its own registries.
 *
 * The scan is stubbed to return fixture plugins written to a temp folder; the
 * rest of the load — saved choices, the plugin registry, each capability
 * registry — is the real code. Saved choices live in an in-memory stand-in for
 * `plugin_configs`.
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

jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler:
    (handler: (req: unknown, ctx: unknown, params: unknown) => Promise<unknown>) =>
    async (req: unknown, ctx: { params: Promise<unknown> }) =>
      handler(req, { user: { id: 'user-1' }, repos: {} }, await ctx.params),
}));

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

jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
}));

/** The saved on/off choices (`plugin_configs.enabled`), by plugin name. */
const savedChoices = new Map<string, boolean>();
/** When set, reading the saved choices fails (writing them still works). */
const readFailure: { error: Error | null } = { error: null };
const seedSamplePrompts = jest.fn(async () => undefined);

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    pluginConfigs: {
      findEnablementChoicesOrThrow: async () => {
        if (readFailure.error) throw readFailure.error;
        return Array.from(savedChoices.entries()).map(([pluginName, enabled]) => ({ pluginName, enabled }));
      },
      upsertForPlugin: async (pluginName: string, _config: unknown, enabled: boolean) => {
        savedChoices.set(pluginName, enabled);
      },
    },
    promptTemplates: { seedSamplePrompts },
  }),
}));

import { PUT } from '@/server/routes/v1/plugins/[name]/route';
import { initializePlugins, resetPluginSystem } from '@/lib/startup/plugin-initialization';
import { scanPlugins, type LoadedPlugin } from '@/lib/plugins/manifest-loader';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { sendToChild } from '@/lib/background-jobs/host/processor-host';
import type { PluginCapability } from '@/lib/schemas/plugin-manifest';

interface Fixture {
  name: string;
  capabilities: PluginCapability[];
  enabledByDefault: boolean;
  /** Module source: must assign `module.exports`. */
  source: string;
}

function toolModule(toolName: string): string {
  return `module.exports = { plugin: {
    metadata: { toolName: '${toolName}', displayName: '${toolName}', description: 'fixture tool' },
    getToolDefinitions: () => [{ type: 'function', function: { name: '${toolName}', description: 'x', parameters: { type: 'object', properties: {} } } }],
    executeByName: async () => ({ success: true }),
    validateInput: () => true,
    formatResults: () => '',
  } };\n`;
}

function providerModule(providerName: string): string {
  return `module.exports = { plugin: {
    metadata: { providerName: '${providerName}', displayName: '${providerName}', description: 'fixture provider' },
    config: { requiresApiKey: false, requiresBaseUrl: false },
    validateApiKey: async () => true,
    text: {
      createProvider: () => ({}),
      getAvailableModels: async () => [],
      capabilities: { webSearch: false },
      attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'none' },
    },
  } };\n`;
}

const FIXTURES: Fixture[] = [
  { name: 'qtap-plugin-curl', capabilities: ['TOOL_PROVIDER'], enabledByDefault: true, source: toolModule('curl') },
  { name: 'qtap-plugin-mcp', capabilities: ['TOOL_PROVIDER'], enabledByDefault: true, source: toolModule('mcp') },
  { name: 'qtap-plugin-dormant-tool', capabilities: ['TOOL_PROVIDER'], enabledByDefault: false, source: toolModule('dormant_tool') },
  { name: 'qtap-plugin-fixture-llm', capabilities: ['LLM_PROVIDER'], enabledByDefault: true, source: providerModule('FIXTURE_LLM') },
];

let pluginsDir: string;

/** A fresh scan result, as `scanPlugins` builds it: each plugin on its manifest default. */
function scanResult(): { plugins: LoadedPlugin[]; errors: []; folders: Array<{ source: 'included' | 'npm' | 'linked'; status: 'read' }> } {
  return {
    plugins: FIXTURES.map((f) => {
      const pluginPath = path.join(pluginsDir, f.name);
      return {
        manifest: {
          name: f.name,
          title: f.name,
          version: '1.0.0',
          description: 'fixture',
          author: 'Test',
          license: 'MIT',
          main: 'index.js',
          contract: 1,
          sdkVersion: '1.0.0',
          capabilities: f.capabilities,
          enabledByDefault: f.enabledByDefault,
        },
        pluginPath,
        manifestPath: path.join(pluginPath, 'manifest.json'),
        enabled: f.enabledByDefault,
        capabilities: f.capabilities,
        source: 'included',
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

function toggle(name: string, enabled: boolean) {
  const req = { json: async () => ({ enabled }), url: `http://localhost/api/v1/plugins/${name}` };
  return PUT(req as never, { params: Promise.resolve({ name }) });
}

beforeAll(() => {
  pluginsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-toggle-live-'));
  for (const f of FIXTURES) {
    const dir = path.join(pluginsDir, f.name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.js'), f.source);
  }
});

afterAll(() => {
  fs.rmSync(pluginsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  jest.clearAllMocks();
  savedChoices.clear();
  readFailure.error = null;
  jest.mocked(scanPlugins).mockImplementation(async () => scanResult() as never);
  resetPluginSystem();
  await initializePlugins();
  jest.mocked(sendToChild).mockClear();
});

describe('the plugin on/off switch applies at once (#476)', () => {
  it('starts with the enabled tool plugins registered and the dormant one absent', () => {
    expect(toolRegistry.getPluginNames().sort()).toEqual(['curl', 'mcp']);
    expect(providerRegistry.hasProvider('FIXTURE_LLM')).toBe(true);
  });

  it('turning curl off through the PUT handler removes it from the tool registry', async () => {
    const res = await toggle('qtap-plugin-curl', false);

    expect(res.status).toBe(200);
    expect(savedChoices.get('qtap-plugin-curl')).toBe(false);
    expect(toolRegistry.hasPlugin('curl')).toBe(false);
    expect(toolRegistry.hasPlugin('mcp')).toBe(true);
  });

  it('turning off both tool plugins empties the tool registry', async () => {
    await toggle('qtap-plugin-curl', false);
    await toggle('qtap-plugin-mcp', false);

    expect(toolRegistry.getPluginNames()).toEqual([]);
  });

  it('a forced rescan with no tool plugin on empties the tool registry', async () => {
    savedChoices.set('qtap-plugin-curl', false);
    savedChoices.set('qtap-plugin-mcp', false);

    await initializePlugins(true);

    expect(toolRegistry.getPluginNames()).toEqual([]);
  });

  it('turning on a plugin that was off at start registers it', async () => {
    expect(toolRegistry.hasPlugin('dormant_tool')).toBe(false);

    const res = await toggle('qtap-plugin-dormant-tool', true);

    expect(res.status).toBe(200);
    expect(toolRegistry.hasPlugin('dormant_tool')).toBe(true);
  });

  it('turning a provider plugin off removes it from the provider registry', async () => {
    await toggle('qtap-plugin-fixture-llm', false);

    expect(providerRegistry.hasProvider('FIXTURE_LLM')).toBe(false);
  });

  it('tells the background-job child that the plugins changed', async () => {
    await toggle('qtap-plugin-curl', false);

    expect(sendToChild).toHaveBeenCalledWith({ type: 'plugins-changed' });
  });

  it('re-seeds the built-in prompt templates after the switch', async () => {
    await toggle('qtap-plugin-curl', false);

    expect(seedSamplePrompts).toHaveBeenCalled();
  });

  it('answers 202, saved but not yet in effect, when the reload could not load the plugins', async () => {
    readFailure.error = new Error('database is not open');

    const res = await toggle('qtap-plugin-curl', false);
    const body = await (res as Response).json();

    expect(res.status).toBe(202);
    expect(body).toMatchObject({ success: true, pending: true, name: 'qtap-plugin-curl', enabled: false });
    expect(body.message).toMatch(/next load/i);
    expect(savedChoices.get('qtap-plugin-curl')).toBe(false);
  });
});
