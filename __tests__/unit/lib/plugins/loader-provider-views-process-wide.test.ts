/**
 * A provider's registry view is process-wide, like the loader's state
 * (docs/developer/features/complete/refactor-4-17-layering.md §5.4).
 *
 * When a provider plugin's module carries a part its manifest does not
 * declare, the loader hands the registry a view without that part, and keeps
 * the view so a reload hands over the same object. `state.active` (a
 * processSingleton) remembers that view; a reload through another bundle copy
 * of the loader, with its own map of views, made a second view, counted the
 * first as departed and disposed the plugin while it stayed loaded. These
 * tests load the loader twice, as two bundles would.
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

const mockScanPlugins = jest.fn();
jest.mock('@/lib/plugins/manifest-loader', () => ({
  ...jest.requireActual('@/lib/plugins/manifest-loader'),
  scanPlugins: (...args: unknown[]) => mockScanPlugins(...args),
}));
jest.mock('@/lib/plugins/installer', () => ({
  recoverInterruptedPluginInstalls: async () => undefined,
}));
jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { initialize: async () => undefined },
}));
jest.mock('@/lib/themes/theme-registry', () => ({
  initializeThemeRegistry: async () => undefined,
  themeRegistry: { reset: () => undefined },
}));
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    pluginConfigs: { findEnablementChoicesOrThrow: async () => [] },
    promptTemplates: { seedSamplePrompts: async () => undefined },
  }),
}));

type LoaderModule = typeof import('@/lib/plugins/loader');

/** A fresh copy of the loader, as a second bundle would evaluate it. */
function freshCopy(): LoaderModule {
  let loaded: LoaderModule | undefined;
  jest.isolateModules(() => {
    loaded = require('@/lib/plugins/loader') as LoaderModule;
  });
  return loaded as LoaderModule;
}

const NAME = 'qtap-plugin-provider-views';
let root: string;

function events(): string[] {
  const log = path.join(root, NAME, 'events.log');
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').split('\n').filter(Boolean) : [];
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-provider-views-')));
  const dir = path.join(root, NAME);
  fs.mkdirSync(dir, { recursive: true });
  // A text provider whose module also carries an image part its manifest does
  // not declare, so the registry gets a view, not the export itself.
  fs.writeFileSync(
    path.join(dir, 'index.js'),
    `const fs = require('fs');
const record = (event) => fs.appendFileSync(${JSON.stringify(path.join(dir, 'events.log'))}, event + '\\n');
record('load');
module.exports = { plugin: {
  metadata: { providerName: 'VIEWS', displayName: 'VIEWS', description: 'fixture', abbreviation: 'VWS' },
  config: { requiresApiKey: false, requiresBaseUrl: false },
  validateApiKey: async () => true,
  text: {
    createProvider: () => ({ kind: 'text' }),
    capabilities: { webSearch: false, toolUse: false },
    attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'none' },
    getAvailableModels: async () => ['m-1'],
    tools: { format: 'openai' },
  },
  image: { createProvider: () => ({ kind: 'image' }) },
  dispose: async () => record('dispose'),
} };
`,
  );
  mockScanPlugins.mockImplementation(async () => ({
    plugins: [
      {
        manifest: {
          name: NAME,
          title: NAME,
          version: '1.0.0',
          description: 'fixture',
          author: 'Test',
          license: 'MIT',
          main: 'index.js',
          contract: 1,
          sdkVersion: '1.0.0',
          capabilities: ['LLM_PROVIDER'],
          enabledByDefault: true,
        },
        pluginPath: dir,
        manifestPath: path.join(dir, 'manifest.json'),
        enabled: true,
        capabilities: ['LLM_PROVIDER'],
        source: 'npm',
        packageVersion: '1.0.0',
      },
    ],
    errors: [],
    folders: [
      { source: 'included', status: 'read' },
      { source: 'npm', status: 'read' },
      { source: 'linked', status: 'read' },
    ],
  }));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('provider views across loader copies', () => {
  it('a reload through a second copy keeps the provider loaded and does not dispose it', async () => {
    const startupCopy = freshCopy();
    const reloadCopy = freshCopy();
    startupCopy.resetPluginSystem();

    const first = await startupCopy.initializePlugins();
    expect(first.errors).toEqual([]);

    await reloadCopy.reloadPlugins();

    expect(events()).toEqual(['load']);
    startupCopy.resetPluginSystem();
  });
});
