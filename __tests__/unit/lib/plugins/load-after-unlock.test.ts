/**
 * When plugin modules are loaded on a passphrase-protected instance.
 *
 * While the instance is locked the database has no key, so the saved plugin
 * on/off choices cannot be read. A load started then (the unlock page's theme
 * requests start one) fills the theme registry, which the unlock page needs,
 * and evaluates no plugin module. The first load after the unlock reads the
 * saved choices and loads the plugins: a plugin saved as off is never
 * evaluated, and a plugin saved as on, or with no saved choice and a default
 * of on, is.
 *
 * A process that runs start-up (`runServerStartup()`, from `server/main.ts`) also
 * holds back the full load until its database migrations have run: after an
 * unlock, start-up runs again while the server answers requests, and the
 * saved choices are read only from a migrated database. A full load whose
 * read of the saved choices fails evaluates no module either.
 *
 * The scan is stubbed to return fixture plugins written to a temp folder;
 * each fixture module records its own evaluation by appending its name to a
 * file there. The rest of the load is the real loader.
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
  themeRegistry: { reset: jest.fn(), getAll: jest.fn(() => []), getServedAssets: jest.fn(() => new Set()) },
}));

jest.mock('@/lib/themes/bundle-loader', () => ({
  recoverInterruptedThemeInstalls: jest.fn(async () => ({ restored: [], stagingRemoved: [], skippedHeld: [], failed: [] })),
}));

jest.mock('@/lib/themes/drafts/serve', () => ({
  registryAnswers: jest.fn(() => false),
  serveDraftThemeFile: jest.fn(async () => null),
}));

jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
}));

/** The saved on/off choices (`plugin_configs.enabled`), by plugin name. */
const savedChoices = new Map<string, boolean>();
/** When set, reading the saved choices fails. */
const readFailure: { error: Error | null } = { error: null };

function savedRows() {
  return Array.from(savedChoices.entries()).map(([pluginName, enabled]) => ({ pluginName, enabled }));
}

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    pluginConfigs: {
      // The lenient read reports a failed read as no rows; the strict one throws.
      findAll: async () => (readFailure.error ? [] : savedRows()),
      findEnablementChoicesOrThrow: async () => {
        if (readFailure.error) throw readFailure.error;
        return savedRows();
      },
    },
    promptTemplates: { seedSamplePrompts: async () => undefined },
  }),
}));

import { GET as getThemeAsset } from '@/server/routes/themes/assets/[...path]/route';
import { initializePlugins, isPluginSystemInitialized, resetPluginSystem } from '@/lib/startup/plugin-initialization';
import { scanPlugins, type LoadedPlugin } from '@/lib/plugins/manifest-loader';
import { initializeThemeRegistry } from '@/lib/themes/theme-registry';
import { recoverInterruptedThemeInstalls } from '@/lib/themes/bundle-loader';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { pluginRegistry } from '@/lib/plugins/registry';
import { reloadPlugins, setPluginReloadListener, PLUGIN_CHOICES_RETRY_MS } from '@/lib/plugins/loader';
import { startupState } from '@/lib/startup/startup-state';


interface Fixture {
  name: string;
  toolName: string;
  enabledByDefault: boolean;
}

const FIXTURES: Fixture[] = [
  { name: 'qtap-plugin-saved-off', toolName: 'saved_off', enabledByDefault: true },
  { name: 'qtap-plugin-saved-on', toolName: 'saved_on', enabledByDefault: false },
  { name: 'qtap-plugin-default-on', toolName: 'default_on', enabledByDefault: true },
];

/** A tool plugin module that records, when evaluated, that it was. */
function recordingToolModule(f: Fixture): string {
  return `require('fs').appendFileSync(${JSON.stringify(evaluationLog())}, '${f.name}\\n');
module.exports = { plugin: {
  metadata: { toolName: '${f.toolName}', displayName: '${f.toolName}', description: 'fixture tool' },
  getToolDefinitions: () => [{ type: 'function', function: { name: '${f.toolName}', description: 'x', parameters: { type: 'object', properties: {} } } }],
  executeByName: async () => ({ success: true }),
  validateInput: () => true,
  formatResults: () => '',
} };\n`;
}

let pluginsDir: string;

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
          capabilities: ['TOOL_PROVIDER'],
          enabledByDefault: f.enabledByDefault,
        },
        pluginPath,
        manifestPath: path.join(pluginPath, 'manifest.json'),
        enabled: f.enabledByDefault,
        capabilities: ['TOOL_PROVIDER'],
        // An installed (npm) plugin is read afresh from disk at each load, so
        // every evaluation is recorded.
        source: 'npm',
        packageVersion: '1.0.0',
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

function evaluationLog(): string {
  return path.join(pluginsDir, 'evaluated.log');
}

function evaluated(): string[] {
  if (!fs.existsSync(evaluationLog())) return [];
  return fs.readFileSync(evaluationLog(), 'utf8').split('\n').filter(Boolean);
}

function setLocked(locked: boolean): void {
  jest.mocked(startupState.isLockedMode).mockReturnValue(locked);
}

/** Whether this process's start-up has yet to finish its database migrations. */
function setMigrationsPending(pending: boolean): void {
  jest.mocked(startupState.areStartupMigrationsPending).mockReturnValue(pending);
}

/** Ask for a theme asset the way the unlock page does. */
function requestThemeAsset() {
  const url = 'http://localhost/api/themes/assets/bundle:fixture-theme/preview.png';
  const req = { url };
  return getThemeAsset(req as never, { params: Promise.resolve({ path: ['bundle:fixture-theme', 'preview.png'] }) });
}

let root: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-load-after-unlock-'));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  jest.clearAllMocks();
  // A fresh folder for each test: a module already required stays in the
  // test runner's module registry, so each test's fixtures get new paths.
  pluginsDir = fs.mkdtempSync(path.join(root, 'plugins-'));
  for (const f of FIXTURES) {
    const dir = path.join(pluginsDir, f.name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.js'), recordingToolModule(f));
  }
  savedChoices.clear();
  savedChoices.set('qtap-plugin-saved-off', false);
  savedChoices.set('qtap-plugin-saved-on', true);
  jest.mocked(scanPlugins).mockImplementation(async () => scanResult() as never);
  readFailure.error = null;
  setLocked(false);
  setMigrationsPending(false);
  resetPluginSystem();
});

/** The time the loader sees; moved by {@link advanceClock}. */
let now = 1_000_000;
function advanceClock(ms: number): void {
  now += ms;
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(() => {
  setLocked(false);
  setMigrationsPending(false);
  jest.mocked(Date.now).mockRestore();
});

describe('a load while the instance is locked', () => {
  it('fills the theme registry and evaluates no plugin module', async () => {
    setLocked(true);

    await requestThemeAsset();

    expect(initializeThemeRegistry).toHaveBeenCalled();
    expect(evaluated()).toEqual([]);
    expect(toolRegistry.getPluginNames()).toEqual([]);
    expect(pluginRegistry.getAll()).toEqual([]);
  });

  it('is not reported as the plugin system being initialized', async () => {
    setLocked(true);

    await requestThemeAsset();

    expect(isPluginSystemInitialized()).toBe(false);
  });

  it('stays theme-only for later requests while still locked', async () => {
    setLocked(true);

    await requestThemeAsset();
    await requestThemeAsset();
    await initializePlugins();

    expect(evaluated()).toEqual([]);
    expect(scanPlugins).not.toHaveBeenCalled();
  });
});

describe('the first load after the unlock', () => {
  async function startLockedThenUnlock(): Promise<void> {
    setLocked(true);
    await requestThemeAsset();
    setLocked(false);
    // Start-up's own load once the passphrase is given.
    await initializePlugins();
  }

  it('never evaluates a plugin saved as off', async () => {
    await startLockedThenUnlock();

    expect(evaluated()).not.toContain('qtap-plugin-saved-off');
    expect(toolRegistry.hasPlugin('saved_off')).toBe(false);
    expect(pluginRegistry.get('qtap-plugin-saved-off')?.enabled).toBe(false);
  });

  it('evaluates a plugin saved as on, and one with no saved choice that defaults to on', async () => {
    await startLockedThenUnlock();

    expect(evaluated().sort()).toEqual(['qtap-plugin-default-on', 'qtap-plugin-saved-on']);
    expect(toolRegistry.getPluginNames().sort()).toEqual(['default_on', 'saved_on']);
    expect(isPluginSystemInitialized()).toBe(true);
  });

  it('does the full load even when a theme request after the unlock calls first', async () => {
    setLocked(true);
    await requestThemeAsset();
    setLocked(false);

    await requestThemeAsset();

    expect(isPluginSystemInitialized()).toBe(true);
    expect(evaluated().sort()).toEqual(['qtap-plugin-default-on', 'qtap-plugin-saved-on']);
  });

  it('loads once when several callers ask together after the unlock', async () => {
    setLocked(true);
    await requestThemeAsset();
    setLocked(false);

    await Promise.all([initializePlugins(), initializePlugins(), requestThemeAsset()]);

    expect(scanPlugins).toHaveBeenCalledTimes(1);
    expect(evaluated().sort()).toEqual(['qtap-plugin-default-on', 'qtap-plugin-saved-on']);
  });
});

describe('an instance that was never locked', () => {
  it('loads with the saved choices at the first load', async () => {
    await initializePlugins();

    expect(evaluated().sort()).toEqual(['qtap-plugin-default-on', 'qtap-plugin-saved-on']);
  });
});

describe('an instance locked after its plugins loaded', () => {
  it('keeps the loaded plugins while locked and needs no second load after the unlock', async () => {
    await initializePlugins();
    setLocked(true);

    await requestThemeAsset();

    expect(isPluginSystemInitialized()).toBe(true);
    expect(toolRegistry.getPluginNames().sort()).toEqual(['default_on', 'saved_on']);
    expect(scanPlugins).toHaveBeenCalledTimes(1);
  });

  it('a reload while locked evaluates no module and leaves the registries; the next load after the unlock is full', async () => {
    await initializePlugins();
    fs.rmSync(evaluationLog(), { force: true });
    setLocked(true);

    await reloadPlugins();

    expect(evaluated()).toEqual([]);
    expect(isPluginSystemInitialized()).toBe(false);
    expect(toolRegistry.getPluginNames().sort()).toEqual(['default_on', 'saved_on']);

    setLocked(false);
    await initializePlugins();

    expect(isPluginSystemInitialized()).toBe(true);
    expect(scanPlugins).toHaveBeenCalledTimes(2);
  });
});

describe('an unlocked instance whose start-up has not finished its migrations', () => {
  it('loads themes only and evaluates no module', async () => {
    setMigrationsPending(true);

    await requestThemeAsset();
    await initializePlugins();

    expect(initializeThemeRegistry).toHaveBeenCalled();
    expect(evaluated()).toEqual([]);
    expect(scanPlugins).not.toHaveBeenCalled();
    expect(isPluginSystemInitialized()).toBe(false);
  });

  it('loads in full with the saved choices once the migrations are done', async () => {
    setMigrationsPending(true);
    await requestThemeAsset();

    setMigrationsPending(false);
    await initializePlugins();

    expect(isPluginSystemInitialized()).toBe(true);
    expect(evaluated().sort()).toEqual(['qtap-plugin-default-on', 'qtap-plugin-saved-on']);
  });

  it('through the whole unlock path, never evaluates a plugin saved as off', async () => {
    // Locked at start: the unlock page's theme requests.
    setMigrationsPending(true);
    setLocked(true);
    await requestThemeAsset();
    expect(evaluated()).toEqual([]);

    // Unlocked; start-up runs again and has not reached its migrations' end.
    setLocked(false);
    await requestThemeAsset();
    await initializePlugins();
    expect(evaluated()).toEqual([]);
    expect(isPluginSystemInitialized()).toBe(false);

    // Migrations done: start-up's own load.
    setMigrationsPending(false);
    await initializePlugins();

    expect(isPluginSystemInitialized()).toBe(true);
    expect(evaluated()).not.toContain('qtap-plugin-saved-off');
    expect(evaluated().sort()).toEqual(['qtap-plugin-default-on', 'qtap-plugin-saved-on']);
  });
});

describe('a full load that cannot read the saved choices', () => {
  it('evaluates no module and leaves the loader uninitialized', async () => {
    readFailure.error = new Error('database is not open');

    const result = await initializePlugins();

    expect(result.kind).toBe('themesOnly');
    expect(result.errors.length).toBeGreaterThan(0);
    expect(evaluated()).toEqual([]);
    expect(toolRegistry.getPluginNames()).toEqual([]);
    expect(isPluginSystemInitialized()).toBe(false);
  });

  it('loads with the choices at the next call once the read succeeds', async () => {
    readFailure.error = new Error('database is not open');
    await initializePlugins();

    readFailure.error = null;
    advanceClock(PLUGIN_CHOICES_RETRY_MS);
    await initializePlugins();

    expect(isPluginSystemInitialized()).toBe(true);
    expect(evaluated().sort()).toEqual(['qtap-plugin-default-on', 'qtap-plugin-saved-on']);
  });

  it('is not tried again until the retry interval has passed', async () => {
    readFailure.error = new Error('database is not open');
    await initializePlugins();
    expect(scanPlugins).toHaveBeenCalledTimes(1);

    advanceClock(PLUGIN_CHOICES_RETRY_MS - 1);
    const early = await initializePlugins();
    await requestThemeAsset();

    expect(scanPlugins).toHaveBeenCalledTimes(1);
    expect(early.kind).toBe('themesOnly');

    advanceClock(1);
    await initializePlugins();

    expect(scanPlugins).toHaveBeenCalledTimes(2);
  });
});

describe('a reload that ends theme-only', () => {
  const listener = jest.fn();

  beforeEach(() => {
    listener.mockReset();
    setPluginReloadListener('load-after-unlock-test', listener);
  });

  it('says so in its result', async () => {
    await initializePlugins();
    readFailure.error = new Error('database is not open');

    const result = await reloadPlugins();

    expect(result.kind).toBe('themesOnly');
    expect(listener).not.toHaveBeenCalled();
  });

  it('tells the listeners once, at the next full load, after a failed read', async () => {
    await initializePlugins();
    readFailure.error = new Error('database is not open');
    await reloadPlugins();
    expect(listener).not.toHaveBeenCalled();

    readFailure.error = null;
    advanceClock(PLUGIN_CHOICES_RETRY_MS);
    await Promise.all([initializePlugins(), initializePlugins(), requestThemeAsset()]);
    await initializePlugins();

    expect(isPluginSystemInitialized()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('tells the listeners once, at the unlock\'s load, after a reload while locked', async () => {
    await initializePlugins();
    setLocked(true);
    await reloadPlugins();
    expect(listener).not.toHaveBeenCalled();

    setLocked(false);
    await initializePlugins();
    await initializePlugins();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('a reload queued behind a load already running is told about by its own load, not the earlier one', async () => {
    let scansAtListener = -1;
    listener.mockImplementation(() => {
      scansAtListener = jest.mocked(scanPlugins).mock.calls.length;
    });

    const first = initializePlugins();
    const reload = reloadPlugins();
    await Promise.all([first, reload]);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(scansAtListener).toBe(2);
  });

  it('a full reload tells the listeners once', async () => {
    await initializePlugins();

    const result = await reloadPlugins();

    expect(result.kind).toBe('loaded');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('theme swap recovery during plugin load (#1463)', () => {
  it('calls recoverInterruptedThemeInstalls on a full initializePlugins()', async () => {
    jest.mocked(recoverInterruptedThemeInstalls).mockClear();

    await initializePlugins();

    expect(recoverInterruptedThemeInstalls).toHaveBeenCalledTimes(1);
  });

  it('does not call recoverInterruptedThemeInstalls on a theme-only load while the instance is locked', async () => {
    jest.mocked(recoverInterruptedThemeInstalls).mockClear();
    setLocked(true);

    await initializePlugins();

    expect(recoverInterruptedThemeInstalls).not.toHaveBeenCalled();
  });
});
