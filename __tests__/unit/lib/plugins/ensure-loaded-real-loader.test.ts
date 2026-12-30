/**
 * Concurrent callers of `ensurePluginsLoaded()` share one real plugin load
 * through `lib/plugins/loader.ts` (without mocking the loader) (#1469).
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
    bundledPluginsDir: () => nodePath.join(nodeOs.tmpdir(), 'qt-ensure-loaded-real-no-bundled-plugins'),
  };
});

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { initialize: jest.fn(async () => undefined) },
}));

jest.mock('@/lib/themes/theme-registry', () => ({
  initializeThemeRegistry: jest.fn(async () => undefined),
  themeRegistry: { reset: jest.fn() },
}));

import * as paths from '@/lib/paths';
import { ensurePluginsLoaded } from '@/lib/plugins/ensure-loaded';
import { isPluginSystemInitialized, resetPluginSystem } from '@/lib/plugins/loader';
import { useFakeRepositories } from '../../../helpers/fake-repositories';

let root: string;
let npmDir: string;
let devDir: string;

beforeEach(() => {
  jest.clearAllMocks();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-ensure-loaded-real-')));
  npmDir = path.join(root, 'p', 'npm');
  devDir = path.join(root, 'p', 'dev');
  fs.mkdirSync(npmDir, { recursive: true });
  fs.mkdirSync(devDir, { recursive: true });

  jest.mocked(paths.getNpmPluginsDir).mockReturnValue(npmDir);
  jest.mocked(paths.getDevPluginsDir).mockReturnValue(devDir);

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

describe('ensurePluginsLoaded with the real loader (#1469)', () => {
  it('three concurrent calls share one plugin scan', async () => {
    expect(isPluginSystemInitialized()).toBe(false);

    const realReaddir = fsPromises.readdir.bind(fsPromises);
    let npmScans = 0;
    jest.spyOn(fsPromises, 'readdir').mockImplementation((async (target: fs.PathLike, options?: unknown) => {
      if (String(target) === npmDir) {
        npmScans++;
      }
      return realReaddir(target, options as never);
    }) as typeof fsPromises.readdir);

    await Promise.all([
      ensurePluginsLoaded(),
      ensurePluginsLoaded(),
      ensurePluginsLoaded(),
    ]);

    expect(isPluginSystemInitialized()).toBe(true);
    expect(npmScans).toBe(1);
  });
});
