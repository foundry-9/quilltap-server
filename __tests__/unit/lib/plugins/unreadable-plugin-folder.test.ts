/**
 * Unreadable plugin folders (S15.P6): a plugin folder that cannot be read
 * (e.g. EACCES on readdir) is never treated as empty. Plugins already loaded
 * from it stay loaded, their exports are not disposed, the saved on/off
 * choices are still re-applied, and the load result names the unreadable
 * folder.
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
    // Counted: under Jest a second require of a file returns the module the
    // first gave, so only the call shows whether a plugin was read again.
    loadPluginModuleFile: jest.fn((...args: unknown[]) => actual.loadPluginModuleFile(...args)),
    bundledPluginsDir: () => nodePath.join(nodeOs.tmpdir(), 'qt-unreadable-folder-no-bundled-plugins'),
  };
});

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { initialize: jest.fn(async () => undefined) },
}));

jest.mock('@/lib/themes/theme-registry', () => ({
  initializeThemeRegistry: jest.fn(async () => undefined),
  themeRegistry: { reset: jest.fn() },
}));

import { stampManifest } from '@quilltap/plugin-sdk';
import { loadPluginModuleFile } from '@/lib/cli-core/plugins/load-module';
import { logger } from '@/lib/logger';
import * as paths from '@/lib/paths';
import { initializePlugins, reloadPlugins, resetPluginSystem } from '@/lib/plugins/loader';
import { scanPlugins } from '@/lib/plugins/manifest-loader';
import { listLocalProviders } from '@/lib/plugins/provider-locality';
import { pluginRegistry } from '@/lib/plugins/registry';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { useFakeRepositories } from '../../../helpers/fake-repositories';

function fsError(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

/** Write a small contract-1 tool plugin into a folder, recording dispose() calls in events.log. */
function writeToolPlugin(pluginDir: string, name: string, toolName: string): void {
  fs.mkdirSync(pluginDir, { recursive: true });
  const manifest = stampManifest({
    name,
    title: name,
    description: 'Fixture tool plugin for unreadable folder tests',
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
  const eventsFile = path.join(pluginDir, 'events.log');
  fs.writeFileSync(
    path.join(pluginDir, 'index.js'),
    `const fs = require('node:fs');
const record = (event) => fs.appendFileSync(${JSON.stringify(eventsFile)}, event + '\\n');
module.exports = {
  plugin: {
    metadata: { toolName: '${toolName}', displayName: '${toolName}', description: 'fixture tool' },
    getToolDefinitions: () => [{ type: 'function', function: { name: '${toolName}', description: 'x', parameters: { type: 'object', properties: {} } } }],
    executeByName: async () => ({ success: true }),
    validateInput: () => true,
    formatResults: () => '',
    dispose: async () => record('dispose:${toolName}'),
  },
};
`,
  );
}

function readEvents(pluginDir: string): string[] {
  const eventsFile = path.join(pluginDir, 'events.log');
  return fs.existsSync(eventsFile)
    ? fs.readFileSync(eventsFile, 'utf-8').split('\n').filter(Boolean)
    : [];
}

let root: string;
let npmDir: string;
let devDir: string;
let savedChoices: Array<{ pluginName: string; enabled: boolean }>;

beforeEach(() => {
  jest.clearAllMocks();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-unreadable-folder-')));
  npmDir = path.join(root, 'p', 'npm');
  devDir = path.join(root, 'p', 'dev');
  fs.mkdirSync(npmDir, { recursive: true });
  fs.mkdirSync(devDir, { recursive: true });

  jest.mocked(paths.getNpmPluginsDir).mockReturnValue(npmDir);
  jest.mocked(paths.getDevPluginsDir).mockReturnValue(devDir);

  savedChoices = [];
  useFakeRepositories({
    pluginConfigs: {
      findEnablementChoicesOrThrow: async () => savedChoices,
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

describe('unreadable plugin folders (S15.P6)', () => {
  it('keeps loaded plugins from an unreadable npm folder on reload, without disposing them', async () => {
    const pluginDir = path.join(npmDir, 'qtap-plugin-moss');
    writeToolPlugin(pluginDir, 'qtap-plugin-moss', 'moss_tool');

    const initial = await initializePlugins();
    expect(initial.kind).toBe('loaded');
    expect(pluginRegistry.get('qtap-plugin-moss')?.enabled).toBe(true);
    expect(toolRegistry.hasPlugin('moss_tool')).toBe(true);

    const realReaddir = fsPromises.readdir.bind(fsPromises);
    jest.spyOn(fsPromises, 'readdir').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
      if (String(target) === npmDir) {
        throw fsError('EACCES', `EACCES: permission denied, scandir '${npmDir}'`);
      }
      return realReaddir(target, options as never);
    }) as typeof fsPromises.readdir);

    const reloaded = await reloadPlugins();

    expect(pluginRegistry.get('qtap-plugin-moss')?.enabled).toBe(true);
    expect(toolRegistry.hasPlugin('moss_tool')).toBe(true);
    expect(readEvents(pluginDir)).toEqual([]);
    expect(reloaded.kind).toBe('loaded');
    if (reloaded.kind === 'loaded') {
      expect(reloaded.unreadFolders).toEqual(['npm']);
    }
    expect(reloaded.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          plugin: 'system',
          warnings: expect.arrayContaining([expect.stringMatching(/installed/i)]),
        }),
      ]),
    );
  });

  it('re-applies saved on/off choices to carried-over plugins from an unreadable folder', async () => {
    const pluginDir = path.join(npmDir, 'qtap-plugin-moss');
    writeToolPlugin(pluginDir, 'qtap-plugin-moss', 'moss_tool');

    await initializePlugins();
    expect(pluginRegistry.get('qtap-plugin-moss')?.enabled).toBe(true);
    expect(toolRegistry.hasPlugin('moss_tool')).toBe(true);

    // Switch the plugin off in saved choices between the two loads.
    savedChoices = [{ pluginName: 'qtap-plugin-moss', enabled: false }];

    const realReaddir = fsPromises.readdir.bind(fsPromises);
    jest.spyOn(fsPromises, 'readdir').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
      if (String(target) === npmDir) {
        throw fsError('EACCES', `EACCES: permission denied, scandir '${npmDir}'`);
      }
      return realReaddir(target, options as never);
    }) as typeof fsPromises.readdir);

    const reloaded = await reloadPlugins();

    expect(pluginRegistry.get('qtap-plugin-moss')).not.toBeNull();
    expect(pluginRegistry.get('qtap-plugin-moss')?.enabled).toBe(false);
    expect(toolRegistry.hasPlugin('moss_tool')).toBe(false);
    expect(readEvents(pluginDir)).toEqual(['dispose:moss_tool']);
    expect(reloaded.kind).toBe('loaded');
    if (reloaded.kind === 'loaded') {
      expect(reloaded.unreadFolders).toEqual(['npm']);
    }
  });

  it('reports an absent dev folder as absent with no warning and empty unreadFolders', async () => {
    fs.rmSync(devDir, { recursive: true, force: true });

    const scan = await scanPlugins();
    expect(scan.folders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'linked', status: 'absent' }),
      ]),
    );

    const warnCalls = jest.mocked(logger.warn).mock.calls;
    expect(
      warnCalls.some(([, meta]) => (meta as { source?: string } | undefined)?.source === 'linked'),
    ).toBe(false);

    const loaded = await initializePlugins();
    expect(loaded.kind).toBe('loaded');
    if (loaded.kind === 'loaded') {
      expect(loaded.unreadFolders).toEqual([]);
    }
  });

  it('records an error for one unreadable plugin folder while loading the other', async () => {
    const firstDir = path.join(npmDir, 'qtap-plugin-first');
    const secondDir = path.join(npmDir, 'qtap-plugin-second');
    writeToolPlugin(firstDir, 'qtap-plugin-first', 'first_tool');
    writeToolPlugin(secondDir, 'qtap-plugin-second', 'second_tool');

    const realStat = fsPromises.stat.bind(fsPromises);
    jest.spyOn(fsPromises, 'stat').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
      if (String(target) === firstDir) {
        throw fsError('EACCES', `EACCES: permission denied, stat '${firstDir}'`);
      }
      return realStat(target, options as never);
    }) as typeof fsPromises.stat);

    const result = await initializePlugins();

    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          plugin: 'qtap-plugin-first',
          source: 'npm',
        }),
      ]),
    );
    expect(pluginRegistry.get('qtap-plugin-second')?.enabled).toBe(true);
    expect(toolRegistry.hasPlugin('second_tool')).toBe(true);
  });

  it('drops and disposes a carried plugin whose own path is gone (ENOENT) while its parent folder is unreadable', async () => {
    const pluginDir = path.join(npmDir, 'qtap-plugin-moss');
    writeToolPlugin(pluginDir, 'qtap-plugin-moss', 'moss_tool');

    await initializePlugins();
    expect(pluginRegistry.get('qtap-plugin-moss')?.enabled).toBe(true);
    expect(toolRegistry.hasPlugin('moss_tool')).toBe(true);

    const realReaddir = fsPromises.readdir.bind(fsPromises);
    jest.spyOn(fsPromises, 'readdir').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
      if (String(target) === npmDir) {
        throw fsError('EACCES', `EACCES: permission denied, scandir '${npmDir}'`);
      }
      return realReaddir(target, options as never);
    }) as typeof fsPromises.readdir);

    const realStat = fsPromises.stat.bind(fsPromises);
    jest.spyOn(fsPromises, 'stat').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
      if (String(target) === pluginDir) {
        throw fsError('ENOENT', `ENOENT: no such file or directory, stat '${pluginDir}'`);
      }
      return realStat(target, options as never);
    }) as typeof fsPromises.stat);

    const reloaded = await reloadPlugins();

    expect(pluginRegistry.get('qtap-plugin-moss')).toBeNull();
    expect(toolRegistry.hasPlugin('moss_tool')).toBe(false);
    expect(readEvents(pluginDir)).toEqual(['dispose:moss_tool']);
    expect(reloaded.kind).toBe('loaded');
    if (reloaded.kind === 'loaded') {
      expect(reloaded.unreadFolders).toEqual(['npm']);
    }
  });

  it('does not throw on a first load when the npm folder is unreadable', async () => {
    const realReaddir = fsPromises.readdir.bind(fsPromises);
    jest.spyOn(fsPromises, 'readdir').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
      if (String(target) === npmDir) {
        throw fsError('EACCES', `EACCES: permission denied, scandir '${npmDir}'`);
      }
      return realReaddir(target, options as never);
    }) as typeof fsPromises.readdir);

    const result = await initializePlugins();

    expect(result.kind).toBe('loaded');
    if (result.kind === 'loaded') {
      expect(result.unreadFolders).toEqual(['npm']);
    }
    expect(pluginRegistry.getAll().filter((p) => p.source === 'npm')).toEqual([]);
  });

  describe('development symlink targets (#1458)', () => {
    it('reports an error naming the plugin when fs.stat on a dev symlink rejects with EACCES', async () => {
      const targetDir = path.join(root, 'targets', 'qtap-plugin-devlink');
      writeToolPlugin(targetDir, 'qtap-plugin-devlink', 'devlink_tool');
      const linkPath = path.join(devDir, 'qtap-plugin-devlink');
      fs.symlinkSync(targetDir, linkPath);

      const realStat = fsPromises.stat.bind(fsPromises);
      jest.spyOn(fsPromises, 'stat').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
        if (String(target) === linkPath) {
          throw fsError('EACCES', `EACCES: permission denied, stat '${linkPath}'`);
        }
        return realStat(target, options as never);
      }) as typeof fsPromises.stat);

      const scan = await scanPlugins();

      expect(scan.plugins.find((p) => p.manifest.name === 'qtap-plugin-devlink')).toBeUndefined();
      expect(scan.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            pluginName: 'qtap-plugin-devlink',
            source: 'linked',
          }),
        ]),
      );
    });

    it('keeps a loaded dev-linked plugin registered and undisposed on reload when its symlink stat fails with EACCES', async () => {
      const targetDir = path.join(root, 'targets', 'qtap-plugin-devlink');
      writeToolPlugin(targetDir, 'qtap-plugin-devlink', 'devlink_tool');
      const linkPath = path.join(devDir, 'qtap-plugin-devlink');
      fs.symlinkSync(targetDir, linkPath);

      const initial = await initializePlugins();
      expect(initial.kind).toBe('loaded');
      expect(pluginRegistry.get('qtap-plugin-devlink')?.enabled).toBe(true);
      expect(toolRegistry.hasPlugin('devlink_tool')).toBe(true);

      const realStat = fsPromises.stat.bind(fsPromises);
      jest.spyOn(fsPromises, 'stat').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
        if (String(target) === linkPath) {
          throw fsError('EACCES', `EACCES: permission denied, stat '${linkPath}'`);
        }
        return realStat(target, options as never);
      }) as typeof fsPromises.stat);

      // What cannot be followed cannot be read either: a fresh require of the
      // plugin's main file would fail.
      fs.renameSync(path.join(targetDir, 'index.js'), path.join(targetDir, 'index.js.unreachable'));
      const readsBefore = jest.mocked(loadPluginModuleFile).mock.calls.length;

      const reloaded = await reloadPlugins();

      // The kept plugin runs the module it had: its files are not read again.
      expect(jest.mocked(loadPluginModuleFile).mock.calls.length).toBe(readsBefore);

      expect(reloaded.kind).toBe('loaded');
      expect(JSON.stringify(reloaded.errors)).not.toContain('Failed to load plugin module');
      expect(pluginRegistry.get('qtap-plugin-devlink')?.enabled).toBe(true);
      expect(toolRegistry.hasPlugin('devlink_tool')).toBe(true);
      expect(readEvents(targetDir)).toEqual([]);

      // Readable again, it is read afresh as a development plugin always is.
      jest.mocked(fsPromises.stat).mockRestore();
      fs.renameSync(path.join(targetDir, 'index.js.unreachable'), path.join(targetDir, 'index.js'));
      expect((await reloadPlugins()).errors).toEqual([]);
      expect(jest.mocked(loadPluginModuleFile).mock.calls.length).toBe(readsBefore + 1);
      expect(toolRegistry.hasPlugin('devlink_tool')).toBe(true);
    });

    it('keeps a loaded scoped npm plugin whose install folder cannot be read on reload', async () => {
      const installDir = path.join(npmDir, '@acme--qtap-plugin-fern');
      const pluginDir = path.join(installDir, 'node_modules', '@acme', 'qtap-plugin-fern');
      writeToolPlugin(pluginDir, '@acme/qtap-plugin-fern', 'fern_tool');

      expect((await initializePlugins()).kind).toBe('loaded');
      expect(toolRegistry.hasPlugin('fern_tool')).toBe(true);

      const realStat = fsPromises.stat.bind(fsPromises);
      jest.spyOn(fsPromises, 'stat').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
        if (String(target).startsWith(installDir)) {
          throw fsError('EACCES', `EACCES: permission denied, stat '${String(target)}'`);
        }
        return realStat(target, options as never);
      }) as typeof fsPromises.stat);

      const reloaded = await reloadPlugins();

      expect(reloaded.errors.map((e) => e.plugin)).toContain('@acme--qtap-plugin-fern');
      expect(pluginRegistry.get('@acme/qtap-plugin-fern')?.enabled).toBe(true);
      expect(toolRegistry.hasPlugin('fern_tool')).toBe(true);
      expect(readEvents(pluginDir)).toEqual([]);
    });

    it('keeps a loaded plugin whose manifest file cannot be read on reload, and drops one whose manifest is no longer valid', async () => {
      const mossDir = path.join(npmDir, 'qtap-plugin-moss');
      const reedDir = path.join(npmDir, 'qtap-plugin-reed');
      writeToolPlugin(mossDir, 'qtap-plugin-moss', 'moss_tool');
      writeToolPlugin(reedDir, 'qtap-plugin-reed', 'reed_tool');
      expect((await initializePlugins()).kind).toBe('loaded');

      const mossManifest = path.join(mossDir, 'manifest.json');
      const realReadFile = fsPromises.readFile.bind(fsPromises);
      jest.spyOn(fsPromises, 'readFile').mockImplementation((async (target: unknown, options?: unknown) => {
        if (String(target) === mossManifest) {
          throw fsError('EACCES', `EACCES: permission denied, open '${mossManifest}'`);
        }
        return realReadFile(target as never, options as never);
      }) as typeof fsPromises.readFile);
      fs.writeFileSync(path.join(reedDir, 'manifest.json'), '{ not json');

      const scan = await scanPlugins();
      expect(scan.errors.find((e) => e.pluginName === 'qtap-plugin-moss')?.unreadable).toBe(true);
      expect(scan.errors.find((e) => e.pluginName === 'qtap-plugin-reed')?.unreadable).toBeUndefined();

      await reloadPlugins();

      expect(toolRegistry.hasPlugin('moss_tool')).toBe(true);
      expect(readEvents(mossDir)).toEqual([]);
      expect(pluginRegistry.get('qtap-plugin-reed')).toBeFalsy();
      expect(toolRegistry.hasPlugin('reed_tool')).toBe(false);
    });

    it('skips a dangling dev symlink (ENOENT) with no error', async () => {
      const linkPath = path.join(devDir, 'qtap-plugin-dangling');
      fs.symlinkSync(path.join(root, 'does-not-exist'), linkPath);

      const scan = await scanPlugins();

      expect(scan.plugins.find((p) => p.manifest.name === 'qtap-plugin-dangling')).toBeUndefined();
      expect(scan.errors.find((e) => e.pluginName === 'qtap-plugin-dangling')).toBeUndefined();
    });

    it('skips a dev symlink pointing to a plain file with no error', async () => {
      const plainFile = path.join(root, 'not-a-dir.txt');
      fs.writeFileSync(plainFile, 'hello');
      const linkPath = path.join(devDir, 'qtap-plugin-filelink');
      fs.symlinkSync(plainFile, linkPath);

      const scan = await scanPlugins();

      expect(scan.plugins.find((p) => p.manifest.name === 'qtap-plugin-filelink')).toBeUndefined();
      expect(scan.errors.find((e) => e.pluginName === 'qtap-plugin-filelink')).toBeUndefined();
    });

    it('keeps a carried-over runsLocally provider in listLocalProviders when its manifest.json cannot be read on reload (#1469)', async () => {
      const pluginDir = path.join(npmDir, 'qtap-plugin-hearth');
      fs.mkdirSync(pluginDir, { recursive: true });
      const manifest = stampManifest({
        name: 'qtap-plugin-hearth',
        title: 'Hearth Local Provider',
        description: 'Fixture local provider plugin',
        version: '1.0.0',
        author: { name: 'Test Author' },
        license: 'MIT',
        capabilities: ['LLM_PROVIDER'],
        category: 'PROVIDER',
        main: 'index.js',
        enabledByDefault: true,
        providerConfig: {
          providerName: 'HEARTH',
          displayName: 'Hearth',
          description: 'Fixture local model server',
          abbreviation: 'HRT',
          requiresApiKey: false,
          requiresBaseUrl: true,
          runsLocally: true,
        },
      });
      fs.writeFileSync(path.join(pluginDir, 'manifest.json'), JSON.stringify(manifest));
      fs.writeFileSync(
        path.join(pluginDir, 'package.json'),
        JSON.stringify({ name: 'qtap-plugin-hearth', version: '1.0.0', main: 'index.js' }),
      );
      fs.writeFileSync(
        path.join(pluginDir, 'index.js'),
        `module.exports = {
  plugin: {
    metadata: {
      providerName: 'HEARTH',
      displayName: 'Hearth',
      description: 'Fixture local model server',
      abbreviation: 'HRT',
    },
    config: { requiresApiKey: false, requiresBaseUrl: true },
    validateApiKey: async () => true,
    text: {
      capabilities: { chat: true, streaming: false, tools: false, vision: false },
      createProvider: () => ({ sendMessage: async () => ({ content: '' }) }),
      getAvailableModels: async () => ['hearth-1'],
    },
  },
};
`,
      );

      expect((await initializePlugins()).kind).toBe('loaded');
      expect(listLocalProviders()).toContain('HEARTH');

      const manifestPath = path.join(pluginDir, 'manifest.json');
      const realReadFile = fsPromises.readFile.bind(fsPromises);
      jest.spyOn(fsPromises, 'readFile').mockImplementation((async (target: unknown, options?: unknown) => {
        if (String(target) === manifestPath) {
          throw fsError('EACCES', `EACCES: permission denied, open '${manifestPath}'`);
        }
        return realReadFile(target as never, options as never);
      }) as typeof fsPromises.readFile);

      const reloaded = await reloadPlugins();
      expect(reloaded.kind).toBe('loaded');
      expect(listLocalProviders()).toContain('HEARTH');
    });
  });
});
