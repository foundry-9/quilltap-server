/**
 * Plugin API route handlers load through the plugin loader (#581,
 * refactor-4-17-plugin-contract.md §6 item 14).
 *
 * `/api/plugin-routes/[...path]` used to `import()` a route's handler file
 * itself, so the handler missed the modules the host lends (the plugin SDK and
 * `zod`) and the loader's module cache (an upgraded plugin could go on being
 * served its old handler), and it asked for a session in an app with no login.
 * Now the handler is required by the loader's one require
 * (`loadPluginModuleFile`, through `loadPluginRouteHandler`), kept by plugin
 * path and version like a plugin's main module, and dropped at a reload for a
 * development plugin.
 *
 * Jest replaces Node's module system, so inside it the lending and a re-read
 * from disk cannot be observed (`lent-modules.test.ts`): the route's cases
 * check which loads were asked for, and two cases run the loader in a plain
 * Node child (through `tsx`, from the repository root) against handler files
 * in the OS temp folder, where no `node_modules` sits above them, so a plain
 * `require('zod')` there can only succeed through the lent copy.
 */

import { spawnSync } from 'child_process';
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

// The real require, watched.
jest.mock('@/lib/cli-core/plugins/load-module', () => {
  const actual = jest.requireActual('@/lib/cli-core/plugins/load-module');
  return { ...actual, loadPluginModuleFile: jest.fn(actual.loadPluginModuleFile) };
});

// The server's start-up state, which the route's readiness gate reads
// (`checkServerReadiness`, the request middleware's own gate).
const mockReadiness = { pepperResolved: true, pepperState: 'resolved' };
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isPepperResolved: () => mockReadiness.pepperResolved,
    getPepperState: () => mockReadiness.pepperState,
    isReady: () => true,
    waitForReady: async () => true,
    getPhase: () => 'ready',
    isLockedMode: () => mockReadiness.pepperState === 'needs-passphrase',
    areStartupMigrationsPending: () => false,
  },
}));

jest.mock('@/lib/auth/session', () => ({
  getServerSession: jest.fn(async () => ({
    user: { id: 'ffffffff-ffff-ffff-ffff-ffffffffffff', email: 'user@localhost.localdomain' },
    expires: '2099-01-01T00:00:00.000Z',
  })),
}));

jest.mock('@/lib/plugins/route-loader', () => ({
  ...jest.requireActual('@/lib/plugins/route-loader'),
  findPluginRoute: jest.fn(),
}));

// What a reload needs, stubbed as the loader's own tests stub it: no plugins
// in the scan, no saved choices.
jest.mock('@/lib/plugins/manifest-loader', () => ({
  ...jest.requireActual('@/lib/plugins/manifest-loader'),
  scanPlugins: jest.fn(async () => ({
    plugins: [],
    errors: [],
    folders: [
      { source: 'included', status: 'read' },
      { source: 'npm', status: 'read' },
      { source: 'linked', status: 'read' },
    ],
  })),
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
    promptTemplates: { seedSamplePrompts: async () => undefined },
  }),
}));

import { GET, POST } from '@/server/routes/plugin-routes/[...path]/route';
import { findPluginRoute, type PluginRouteInfo } from '@/lib/plugins/route-loader';
import { loadPluginModuleFile } from '@/lib/cli-core/plugins/load-module';
import { getServerSession } from '@/lib/auth/session';
import { reloadPlugins, resetPluginSystem } from '@/lib/plugins/loader';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import type { LoadedPlugin, PluginSource } from '@/lib/plugins/manifest-loader';

let root: string;

beforeEach(() => {
  jest.clearAllMocks();
  mockReadiness.pepperResolved = true;
  mockReadiness.pepperState = 'resolved';
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-plugin-routes-')));
  resetPluginSystem();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..');
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');

/** A handler file that answers with a word and what it was passed; with `zod`, it requires zod. */
function writeHandler(pluginPath: string, word: string, { zod = false }: { zod?: boolean } = {}): string {
  fs.mkdirSync(path.join(pluginPath, 'routes'), { recursive: true });
  const handlerPath = path.join(pluginPath, 'routes', 'almanac.js');
  fs.writeFileSync(
    handlerPath,
    `${zod ? "const { z } = require('zod');\n" : ''}exports.GET = async (request, context) => Response.json({
  word: ${JSON.stringify(word)},
  ${zod ? "zod: z.string().safeParse('brass').success," : ''}
  method: request.method,
  context,
});
`,
  );
  return handlerPath;
}

/** A route on a plugin at `version`, as the route registry would match it. */
function route(
  name: string,
  source: PluginSource,
  version: string,
  word: string,
  { requiresAuth = true }: { requiresAuth?: boolean } = {},
): PluginRouteInfo {
  const pluginPath = path.join(root, source, name);
  const handlerPath = writeHandler(pluginPath, word);
  const plugin = {
    manifest: { name, version, main: 'index.js', capabilities: ['API_ROUTES'] },
    pluginPath,
    manifestPath: path.join(pluginPath, 'manifest.json'),
    enabled: true,
    capabilities: ['API_ROUTES'],
    source,
    packageVersion: version,
  } as unknown as LoadedPlugin;
  return {
    plugin,
    route: { path: '/api/almanac', methods: ['GET'], handler: 'routes/almanac.js', requiresAuth },
    fullPath: '/api/almanac',
    handlerPath,
  };
}

async function get(): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await GET(new Request('http://localhost/api/plugin-routes/almanac'), {
    params: Promise.resolve({ path: ['almanac'] }),
  });
  return { status: res.status, body: await res.json() };
}

/** The loads of a handler file, as `{ fresh }` per call. */
function loadsOf(handlerPath: string): Array<{ fresh: boolean }> {
  return jest
    .mocked(loadPluginModuleFile)
    .mock.calls.filter(([modulePath]) => modulePath === handlerPath)
    .map(([, options]) => ({ fresh: options.fresh }));
}

describe('plugin API route handlers (#581)', () => {
  it('are required through the loader\'s one require, and answer', async () => {
    const match = route('qtap-plugin-almanac', 'npm', '1.0.0', 'first');
    jest.mocked(findPluginRoute).mockReturnValue(match);

    const { status, body } = await get();

    expect(status).toBe(200);
    expect(body).toMatchObject({ word: 'first', method: 'GET' });
    expect(loadsOf(match.handlerPath)).toEqual([{ fresh: true }]);
  });

  it('are kept at the same version, and an upgrade is loaded afresh', async () => {
    const first = route('qtap-plugin-almanac', 'npm', '1.0.0', 'first');
    jest.mocked(findPluginRoute).mockReturnValue(first);
    await get();
    await get();
    expect(loadsOf(first.handlerPath)).toEqual([{ fresh: true }]);

    // The upgrade replaces the files in the same folder under a new version.
    jest.mocked(findPluginRoute).mockReturnValue(route('qtap-plugin-almanac', 'npm', '1.1.0', 'second'));
    await get();

    expect(loadsOf(first.handlerPath)).toEqual([{ fresh: true }, { fresh: true }]);
  });

  it('of a bundled plugin go through Node\'s require cache', async () => {
    const match = route('qtap-plugin-bundled-almanac', 'included', '4.17.0', 'bundled');
    jest.mocked(findPluginRoute).mockReturnValue(match);

    await get();
    await get();

    expect(loadsOf(match.handlerPath)).toEqual([{ fresh: false }]);
  });

  it('of a development plugin are kept until a reload, then read afresh, as its main module is', async () => {
    const match = route('qtap-plugin-dev-almanac', 'linked', '0.1.0', 'before');
    jest.mocked(findPluginRoute).mockReturnValue(match);
    await get();
    await get();
    expect(loadsOf(match.handlerPath)).toEqual([{ fresh: true }]);

    // Rebuilt under the same version, then `quilltap plugins link` asks for a reload.
    await reloadPlugins();
    await get();

    expect(loadsOf(match.handlerPath)).toEqual([{ fresh: true }, { fresh: true }]);
  });

  it('ask for no session, and are passed the single user\'s id as before', async () => {
    jest.mocked(findPluginRoute).mockReturnValue(route('qtap-plugin-almanac', 'npm', '1.0.0', 'first'));

    const { body } = await get();

    expect(getServerSession).not.toHaveBeenCalled();
    expect(body.context).toEqual({
      params: { path: ['almanac'] },
      plugin: 'qtap-plugin-almanac',
      apiPath: '/api/almanac',
      userId: SINGLE_USER_ID,
    });
  });

  it('of a route that declares requiresAuth: false are passed an empty userId, as before', async () => {
    jest.mocked(findPluginRoute).mockReturnValue(
      route('qtap-plugin-almanac', 'npm', '1.0.0', 'first', { requiresAuth: false }),
    );

    const { body } = await get();

    expect(getServerSession).not.toHaveBeenCalled();
    expect((body.context as Record<string, unknown>).userId).toBe('');
  });

  it('a handler file that fails to load is a 503, and a missing verb export a 503', async () => {
    const match = route('qtap-plugin-almanac', 'npm', '1.0.0', 'first');
    fs.writeFileSync(match.handlerPath, `throw new Error('the almanac is out of ink');\n`);
    jest.mocked(findPluginRoute).mockReturnValue(match);
    expect((await get()).status).toBe(503);

    const other = route('qtap-plugin-almanac', 'npm', '1.0.1', 'first');
    other.route.methods = ['GET', 'POST'];
    jest.mocked(findPluginRoute).mockReturnValue(other);
    const res = await POST(new Request('http://localhost/api/plugin-routes/almanac', { method: 'POST' }), {
      params: Promise.resolve({ path: ['almanac'] }),
    });
    expect(res.status).toBe(503);
  });
});

describe('plugin API routes wait for a ready, unlocked instance', () => {
  /** A GET and a POST to the route, with the status and body of each. */
  async function both(): Promise<Array<{ status: number; body: unknown }>> {
    const params = { params: Promise.resolve({ path: ['almanac'] }) };
    const answers = [
      await GET(new Request('http://localhost/api/plugin-routes/almanac'), params),
      await POST(new Request('http://localhost/api/plugin-routes/almanac', { method: 'POST' }), params),
    ];
    return Promise.all(answers.map(async (res) => ({ status: res.status, body: await res.json() })));
  }

  /** A route declaring both verbs, so either would reach its handler. */
  function twoVerbRoute(requiresAuth: boolean): PluginRouteInfo {
    const match = route('qtap-plugin-almanac', 'npm', '1.0.0', 'first', { requiresAuth });
    match.route.methods = ['GET', 'POST'];
    fs.appendFileSync(match.handlerPath, 'exports.POST = exports.GET;\n');
    return match;
  }

  it.each([true, false])('answer 423 while locked, and never load the handler (requiresAuth: %s)', async (requiresAuth) => {
    mockReadiness.pepperResolved = false;
    mockReadiness.pepperState = 'needs-passphrase';
    const match = twoVerbRoute(requiresAuth);
    jest.mocked(findPluginRoute).mockReturnValue(match);

    const locked = { error: 'Locked', unlockUrl: '/unlock', pepperState: 'needs-passphrase' };
    expect(await both()).toEqual([
      { status: 423, body: locked },
      { status: 423, body: locked },
    ]);
    expect(findPluginRoute).not.toHaveBeenCalled();
    expect(loadsOf(match.handlerPath)).toEqual([]);
  });

  it.each([true, false])('answer 503 while setup is needed, and never load the handler (requiresAuth: %s)', async (requiresAuth) => {
    mockReadiness.pepperResolved = false;
    mockReadiness.pepperState = 'needs-setup';
    const match = twoVerbRoute(requiresAuth);
    jest.mocked(findPluginRoute).mockReturnValue(match);

    const setup = { error: 'Setup required', setupUrl: '/setup', pepperState: 'needs-setup' };
    expect(await both()).toEqual([
      { status: 503, body: setup },
      { status: 503, body: setup },
    ]);
    expect(findPluginRoute).not.toHaveBeenCalled();
    expect(loadsOf(match.handlerPath)).toEqual([]);
  });

  it('run the handler once the instance is ready', async () => {
    const match = twoVerbRoute(true);
    jest.mocked(findPluginRoute).mockReturnValue(match);

    const answers = await both();

    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(answers[1].body).toMatchObject({ word: 'first', method: 'POST' });
  });
});

/** Load a handler through `loadPluginRouteHandler` in a plain Node child, as `steps` say. */
function loadInChild(steps: Array<{ version: string; write?: string }>, pluginPath: string): unknown[] {
  const runner = path.join(root, 'run-route-handler.ts');
  fs.writeFileSync(
    runner,
    `
import fs from 'fs';
import { loadPluginRouteHandler } from ${JSON.stringify(path.join(REPO_ROOT, 'lib', 'plugins', 'loader'))};
const handlerPath = ${JSON.stringify(path.join(pluginPath, 'routes', 'almanac.js'))};
const steps = ${JSON.stringify(steps)};
(async () => {
  const results: unknown[] = [];
  for (const step of steps) {
    if (step.write) fs.writeFileSync(handlerPath, step.write);
    const plugin = { manifest: { name: 'qtap-plugin-almanac', version: step.version }, pluginPath: ${JSON.stringify(pluginPath)}, source: 'npm', packageVersion: step.version };
    try {
      const mod = loadPluginRouteHandler(plugin as never, handlerPath) as { GET: (r: unknown, c: unknown) => Promise<Response> };
      const res = await mod.GET({ method: 'GET' }, {});
      results.push(await res.json());
    } catch (error) {
      results.push({ error: error instanceof Error ? error.message : String(error) });
    }
  }
  process.stdout.write(JSON.stringify(results));
})();
`,
  );
  const child = spawnSync(TSX, [runner], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    env: { ...process.env, LOG_OUTPUT: 'console', LOG_LEVEL: 'error', QUILLTAP_DATA_DIR: path.join(root, 'data') },
    timeout: 60_000,
  });
  const line = child.stdout.trim().split('\n').pop() ?? '';
  try {
    return JSON.parse(line);
  } catch {
    throw new Error(`child produced no result (status ${child.status}): ${child.stdout}\n${child.stderr}`);
  }
}

describe('plugin API route handlers in plain Node (#581)', () => {
  it('are lent zod, kept at one version, and read afresh after an upgrade', () => {
    const pluginPath = path.join(root, 'plugins', 'npm', 'qtap-plugin-almanac', 'node_modules', 'qtap-plugin-almanac');
    writeHandler(pluginPath, 'first', { zod: true });
    const second = fs
      .readFileSync(path.join(pluginPath, 'routes', 'almanac.js'), 'utf-8')
      .replace('"first"', '"second"');

    const results = loadInChild(
      [
        { version: '1.0.0' },
        // The same version is the kept module, whatever is on disk.
        { version: '1.0.0', write: second },
        // The upgrade's version is required afresh.
        { version: '1.1.0' },
      ],
      pluginPath,
    );

    expect(results).toEqual([
      { word: 'first', zod: true, method: 'GET', context: {} },
      { word: 'first', zod: true, method: 'GET', context: {} },
      { word: 'second', zod: true, method: 'GET', context: {} },
    ]);
  });
});
