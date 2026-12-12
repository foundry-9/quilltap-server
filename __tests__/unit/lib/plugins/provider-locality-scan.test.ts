/**
 * The plugin scan's list of local providers (profile-kernel spec Phase 13):
 * `scanPlugins` notes the `providerConfig.providerName` of every manifest it
 * reads that declares `runsLocally: true` — the bundled Ollama and llama.cpp
 * plugins, a plugin the site configuration leaves out, and one refused by its
 * contract stamp after its manifest passed the schema — and not a plugin
 * whose manifest cannot be read.
 *
 * Runs the real scan over the bundled plugins and a temp data folder.
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { stampManifest } from '@quilltap/plugin-sdk';
import * as paths from '@/lib/paths';
import { scanPlugins } from '@/lib/plugins/manifest-loader';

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

/** A stamped provider manifest for a provider that runs on the user's machine. */
function localProviderManifest(name: string, providerName: string): Record<string, unknown> {
  return {
    ...stampManifest({
      name,
      title: 'Hearth Fixture',
      description: 'A fixture local model server',
      version: '0.1.0',
      author: { name: 'Test Author' },
      license: 'MIT',
      capabilities: ['LLM_PROVIDER'],
      category: 'PROVIDER',
      main: 'index.js',
      providerConfig: {
        providerName,
        displayName: 'Hearth',
        description: 'A fixture local model server',
        abbreviation: 'HRT',
        requiresApiKey: false,
        requiresBaseUrl: true,
        runsLocally: true,
      },
    }),
  };
}

function writePlugin(dir: string, name: string, manifest: Record<string, unknown> | string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '0.1.0', main: 'index.js' }));
  fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = {};\n');
}

let root: string;
let devDir: string;
const savedDisabled = process.env.SITE_PLUGINS_DISABLED;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-locality-scan-')));
  const npmDir = path.join(root, 'data', 'plugins', 'npm');
  devDir = path.join(root, 'data', 'plugins', 'dev');
  fs.mkdirSync(npmDir, { recursive: true });
  fs.mkdirSync(devDir, { recursive: true });
  jest.mocked(paths.getNpmPluginsDir).mockReturnValue(npmDir);
  (paths as unknown as { getDevPluginsDir: jest.Mock }).getDevPluginsDir.mockReturnValue(devDir);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  if (savedDisabled === undefined) delete process.env.SITE_PLUGINS_DISABLED;
  else process.env.SITE_PLUGINS_DISABLED = savedDisabled;
});

describe('the scan notes every manifest that declares runsLocally', () => {
  it('finds the bundled Ollama and llama.cpp plugins, and no other bundled provider', async () => {
    const result = await scanPlugins();
    expect([...(result.localProviderNames ?? [])].sort()).toEqual(['LLAMA_CPP', 'OLLAMA']);
  });

  it('notes a third-party plugin that declares it', async () => {
    writePlugin(path.join(devDir, 'qtap-plugin-hearth'), 'qtap-plugin-hearth', localProviderManifest('qtap-plugin-hearth', 'HEARTH'));
    const result = await scanPlugins();
    expect(result.plugins.map((p) => p.manifest.name)).toContain('qtap-plugin-hearth');
    expect(result.localProviderNames).toContain('HEARTH');
  });

  it('notes one the site configuration leaves out, though the scan does not list it', async () => {
    process.env.SITE_PLUGINS_DISABLED = 'qtap-plugin-hearth,qtap-plugin-ollama';
    writePlugin(path.join(devDir, 'qtap-plugin-hearth'), 'qtap-plugin-hearth', localProviderManifest('qtap-plugin-hearth', 'HEARTH'));
    const result = await scanPlugins();
    const listed = result.plugins.map((p) => p.manifest.name);
    expect(listed).not.toContain('qtap-plugin-hearth');
    expect(listed).not.toContain('qtap-plugin-ollama');
    expect(result.localProviderNames).toEqual(expect.arrayContaining(['HEARTH', 'OLLAMA']));
  });

  it('notes one refused by its contract stamp after its manifest passed the schema', async () => {
    writePlugin(path.join(devDir, 'qtap-plugin-hearth'), 'qtap-plugin-hearth', {
      ...localProviderManifest('qtap-plugin-hearth', 'HEARTH'),
      contract: 99,
    });
    const result = await scanPlugins();
    expect(result.errors.map((e) => e.pluginName)).toContain('qtap-plugin-hearth');
    expect(result.localProviderNames).toContain('HEARTH');
  });

  it('does not note one whose manifest cannot be read', async () => {
    writePlugin(path.join(devDir, 'qtap-plugin-hearth'), 'qtap-plugin-hearth', '{ "name": "qtap-plugin-hearth", "providerConfig": { "providerName": "HEARTH", "runsLocally": true ');
    const result = await scanPlugins();
    expect(result.errors.map((e) => e.pluginName)).toContain('qtap-plugin-hearth');
    expect(result.localProviderNames).not.toContain('HEARTH');
  });
});
