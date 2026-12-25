/**
 * `quilltap plugins create | validate | link | unlink` (refactor-4-17-plugin-contract.md
 * §5.10, §7 Phase 7), run as the real binary: the check loads plugins through
 * the host's module loader, which patches Node's resolver, and Jest's module
 * system would hide that.
 *
 * - validate, against the fixtures in __tests__/fixtures/plugins/kit/ (inside
 *   this checkout, so the SDK is lent from plugins/dist/_sdk/): one good
 *   plugin per kind, and the #479, #480, undeclared-effect, two-family,
 *   inline-SDK, stamp-mismatch, unstamped and reserved-name cases; and the
 *   plugins built against SDK 1.0.0 in __tests__/fixtures/plugins/sdk-1.0.0-built/;
 * - create → build → the template's own tests → validate, for every kind, in
 *   a temp folder whose node_modules holds the in-tree SDK (outside the
 *   checkout, so the SDK is lent from the plugin's node_modules); the scaffold
 *   built with the SDK inline, which validate warns of by the runtime marker
 *   (#574);
 * - validate outside the checkout for a plugin folder with the published SDK
 *   1.0.0 installed;
 * - link and unlink against a temp instance: the link, its guards, and the
 *   reload request to a stand-in server named by the instance's lock.
 */

'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const { installPluginSdk, installPublishedSdk100, REPO } = require('./helpers/plugin-sdk-install');

jest.setTimeout(60_000);

const BIN = path.join(__dirname, '..', '..', 'bin', 'quilltap.js');
const FIXTURES = path.join(REPO, '__tests__', 'fixtures', 'plugins', 'kit');
const fixture = (name) => path.join(FIXTURES, name);
const BUILT_ON_100 = path.join(REPO, '__tests__', 'fixtures', 'plugins', 'sdk-1.0.0-built');
const SDK_VERSION = JSON.parse(fs.readFileSync(path.join(REPO, 'packages', 'plugin-sdk', 'package.json'), 'utf8')).version;

let scratch;
let home;

beforeAll(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-plugin-kit-'));
  home = path.join(scratch, 'home');
  fs.mkdirSync(home);
});
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function cliEnv() {
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData'), NO_COLOR: '1' };
  delete env.QUILLTAP_DATA_DIR;
  delete env.QUILLTAP_READONLY;
  return env;
}

/** Run the CLI without blocking this process (a stand-in server may need to answer). */
function cli(args, { cwd = scratch } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd, env: cliEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (code) => {
      let json = null;
      try {
        json = JSON.parse(stdout);
      } catch {
        // text mode
      }
      resolve({ code, stdout, stderr, json });
    });
  });
}

/** A run that must succeed in a child process (a plugin's build or tests). */
function mustRun(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: cliEnv() });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status}):\n${r.stdout}\n${r.stderr}`);
  return r;
}

const codes = (problems) => problems.map((p) => p.code);

// ============================================================================
// validate
// ============================================================================

describe('plugins validate, inside a Quilltap checkout', () => {
  it.each(['good-tool', 'good-provider', 'good-search', 'good-moderation', 'good-system-prompt'])(
    '%s is valid, checked against the checkout\'s lent SDK',
    async (name) => {
      const r = await cli(['plugins', 'validate', fixture(name), '--json']);
      expect(r.code).toBe(0);
      expect(r.json.ok).toBe(true);
      expect(r.json.command).toBe('plugins validate');
      expect(r.json.instance).toBeNull();
      expect(r.json.data).toMatchObject({ valid: true, errors: [], warnings: [], contract: 1 });
      expect(r.json.data.sdk).toMatchObject({ source: 'checkout', path: path.join(REPO, 'plugins', 'dist', '_sdk', 'index.js') });
    },
  );

  it('prints the declared permissions and each tool with its effect', async () => {
    const r = await cli(['plugins', 'validate', fixture('good-tool')]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/Permissions:\s+network: api\.example\.com/);
    expect(r.stdout).toMatch(/Tool:\s+kit_tally \(none\)/);
    expect(r.stdout).toMatch(/Valid/);
  });

  it('defaults to the current folder', async () => {
    const r = await cli(['plugins', 'validate', '--json'], { cwd: fixture('good-search') });
    expect(r.code).toBe(0);
    expect(r.json.data.name).toBe('qtap-plugin-kit-search');
  });

  it('#479: an export the host never reads fails the moderation shape (exit 8)', async () => {
    const r = await cli(['plugins', 'validate', fixture('scoring-479'), '--json']);
    expect(r.code).toBe(8);
    expect(r.json.ok).toBe(false);
    expect(r.json.error.code).toBe('PROBLEMS_FOUND');
    const report = r.json.error.details;
    expect(report.valid).toBe(false);
    expect(report.errors).toEqual([
      expect.objectContaining({ code: 'EXPORT_SHAPE', path: 'index.js', message: expect.stringContaining('moderationPlugin') }),
    ]);
  });

  it('#480: a manifest the schema refuses is reported with the path of each problem', async () => {
    const r = await cli(['plugins', 'validate', fixture('manifest-480'), '--json']);
    expect(r.code).toBe(8);
    const report = r.json.error.details;
    expect(codes(report.errors)).toEqual(['MANIFEST_INVALID', 'MANIFEST_INVALID', 'MANIFEST_INVALID']);
    expect(report.errors.map((e) => e.path)).toEqual([
      'manifest.json: capabilities[0]',
      'manifest.json: category',
      'manifest.json: status',
    ]);
    expect(report.errors[0].message).toMatch(/^capabilities\[0\]: /);
  });

  it('the text report of a broken manifest names each path, and the error line says how many', async () => {
    const r = await cli(['plugins', 'validate', fixture('manifest-480')]);
    expect(r.code).toBe(8);
    expect(r.stdout).toMatch(/error .*\(manifest\.json: capabilities\[0\]\)/);
    expect(r.stderr).toMatch(/Error: qtap-plugin-kit-utility is not valid \(3 errors\)\./);
  });

  it('a tool with no declared effect is valid, with a warning', async () => {
    const r = await cli(['plugins', 'validate', fixture('undeclared-effect'), '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.tools).toEqual([{ name: 'kit_echo', effect: null }]);
    expect(r.json.data.warnings).toEqual([
      expect.objectContaining({ code: 'TOOL_EFFECT_UNDECLARED', path: 'getToolEffects().kit_echo' }),
    ]);
  });

  it('a module that declares two families is refused', async () => {
    const r = await cli(['plugins', 'validate', fixture('two-families'), '--json']);
    expect(r.code).toBe(8);
    expect(codes(r.json.error.details.errors)).toEqual(['TWO_FAMILIES']);
  });

  it('a bundle that carries the SDK inline is valid, with a warning', async () => {
    const r = await cli(['plugins', 'validate', fixture('inline-runtime'), '--json']);
    expect(r.code).toBe(0);
    expect(codes(r.json.data.warnings)).toEqual(['RUNTIME_INLINE']);
  });

  it('a package.json stamp that differs from the manifest\'s is refused, with its path', async () => {
    const r = await cli(['plugins', 'validate', fixture('stamp-mismatch'), '--json']);
    expect(r.code).toBe(8);
    expect(r.json.error.details.errors).toEqual([
      expect.objectContaining({
        code: 'STAMP_MISMATCH',
        path: 'package.json: quilltap.sdkVersion',
        message: expect.stringContaining('"0.9.0"'),
      }),
    ]);
  });

  it('an unstamped (contract 0) plugin is refused with assessContract\'s message', async () => {
    const r = await cli(['plugins', 'validate', fixture('unstamped'), '--json']);
    expect(r.code).toBe(8);
    expect(r.json.error.details.errors).toEqual([
      expect.objectContaining({ code: 'CONTRACT_MISSING', message: expect.stringContaining('@quilltap/plugin-sdk (contract 1)') }),
    ]);
  });

  it('a tool that takes a built-in tool\'s name is refused', async () => {
    const r = await cli(['plugins', 'validate', fixture('reserved-tool'), '--json']);
    expect(r.code).toBe(8);
    expect(codes(r.json.error.details.errors)).toEqual(['TOOL_NAME_RESERVED']);
  });

  it('nothing at the path is not found (exit 3)', async () => {
    const r = await cli(['plugins', 'validate', path.join(scratch, 'nowhere'), '--json']);
    expect(r.code).toBe(3);
    expect(r.json.error.code).toBe('NOT_FOUND');
  });

  it('is a read: --read-only lets it run', async () => {
    const r = await cli(['plugins', 'validate', fixture('good-system-prompt'), '--read-only', '--json']);
    expect(r.code).toBe(0);
  });
});

// ============================================================================
// create
// ============================================================================

describe('plugins create → build → its own tests → validate, outside a checkout', () => {
  const kinds = ['tool', 'provider', 'search', 'moderation', 'system-prompt'];

  it.each(kinds)('a new %s plugin builds, passes its own tests and validates', async (kind) => {
    const work = fs.mkdtempSync(path.join(scratch, `create-${kind}-`));
    const created = await cli(['plugins', 'create', kind, `./qtap-plugin-brass-${kind}`, '--json'], { cwd: work });
    expect(created.code).toBe(0);
    const dir = path.join(work, `qtap-plugin-brass-${kind}`);
    expect(fs.realpathSync(created.json.data.dir)).toBe(fs.realpathSync(dir));
    expect(created.json.data).toEqual({
      kind,
      name: `qtap-plugin-brass-${kind}`,
      dir: expect.any(String),
      files: ['package.json', 'manifest.json', 'tsconfig.json', 'build.mjs', 'src/index.ts', 'test/plugin.test.mjs', 'README.md', '.gitignore'],
    });

    installPluginSdk(dir, scratch);
    mustRun(process.execPath, ['build.mjs'], dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    expect({ contract: manifest.contract, sdkVersion: manifest.sdkVersion }).toEqual({ contract: 1, sdkVersion: SDK_VERSION });
    expect(pkg.quilltap).toEqual({ contract: 1, sdkVersion: SDK_VERSION });

    const tests = mustRun(process.execPath, ['--test', 'test/plugin.test.mjs'], dir);
    expect(tests.stdout).toMatch(/# fail 0|ℹ fail 0/);

    // The bundle leaves the lent modules to the host.
    const bundle = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
    expect(bundle).not.toContain('__quilltap_logger_factory');

    const validated = await cli(['plugins', 'validate', dir, '--json']);
    expect(validated.code).toBe(0);
    expect(validated.json.data).toMatchObject({ valid: true, errors: [], warnings: [], name: `qtap-plugin-brass-${kind}` });
    expect(validated.json.data.sdk.source).toBe('node-modules');
  });

  it('takes the name from --name, and the folder from it when no folder is given', async () => {
    const work = fs.mkdtempSync(path.join(scratch, 'create-name-'));
    const r = await cli(['plugins', 'create', 'tool', '--name', '@kit/qtap-plugin-tally', '--json'], { cwd: work });
    expect(r.code).toBe(0);
    expect(r.json.data.name).toBe('@kit/qtap-plugin-tally');
    expect(fs.existsSync(path.join(work, 'qtap-plugin-tally', 'manifest.json'))).toBe(true);
  });

  it('makes a plugin name from a folder name', async () => {
    const work = fs.mkdtempSync(path.join(scratch, 'create-folder-'));
    const r = await cli(['plugins', 'create', 'search', 'Brass Tally', '--json'], { cwd: work });
    expect(r.code).toBe(0);
    expect(r.json.data.name).toBe('qtap-plugin-brass-tally');
  });

  it('refuses a folder that exists and is not empty (exit 7), and writes nothing', async () => {
    const work = fs.mkdtempSync(path.join(scratch, 'create-exists-'));
    fs.mkdirSync(path.join(work, 'qtap-plugin-taken'));
    fs.writeFileSync(path.join(work, 'qtap-plugin-taken', 'notes.txt'), 'mine');
    const r = await cli(['plugins', 'create', 'tool', 'qtap-plugin-taken', '--json'], { cwd: work });
    expect(r.code).toBe(7);
    expect(r.json.error.code).toBe('DEST_EXISTS');
    expect(fs.readdirSync(path.join(work, 'qtap-plugin-taken'))).toEqual(['notes.txt']);
  });

  it.each([
    [['plugins', 'create', 'theme'], 'BAD_VALUE'],
    [['plugins', 'create', 'tool', '--name', 'Not A Name'], 'BAD_VALUE'],
    [['plugins', 'create'], 'MISSING_ARGUMENT'],
  ])('%j is a usage error (exit 2)', async (args, code) => {
    const work = fs.mkdtempSync(path.join(scratch, 'create-bad-'));
    const r = await cli([...args, '--json'], { cwd: work });
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe(code);
    expect(fs.readdirSync(work)).toEqual([]);
  });

  it('writes files, so --read-only refuses it', async () => {
    const work = fs.mkdtempSync(path.join(scratch, 'create-ro-'));
    const r = await cli(['plugins', 'create', 'tool', '--read-only', '--json'], { cwd: work });
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('READ_ONLY');
    expect(fs.readdirSync(work)).toEqual([]);
  });
});

// ============================================================================
// plugins built against SDK 1.0.0 (S1.P15: the SDK is 1.1.0, the contract still 1)
// ============================================================================

describe('plugins built against SDK 1.0.0', () => {
  const kinds = ['tool', 'provider', 'search'];

  it.each(kinds)('a %s plugin stamped 1.0.0 is valid against the checkout\'s lent SDK', async (kind) => {
    const r = await cli(['plugins', 'validate', path.join(BUILT_ON_100, kind), '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data).toMatchObject({ valid: true, errors: [], warnings: [], contract: 1, sdkVersion: '1.0.0' });
    expect(r.json.data.sdk).toMatchObject({ source: 'checkout', version: SDK_VERSION });
  });

  it.each(kinds)('a %s plugin folder with the published SDK 1.0.0 installed is valid, checked against that SDK', async (kind) => {
    const dir = path.join(fs.mkdtempSync(path.join(scratch, `sdk100-${kind}-`)), `qtap-plugin-on-100-${kind}`);
    fs.cpSync(path.join(BUILT_ON_100, kind), dir, { recursive: true });
    installPublishedSdk100(dir);

    const r = await cli(['plugins', 'validate', dir, '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data).toMatchObject({ valid: true, errors: [], warnings: [], sdkVersion: '1.0.0' });
    expect(r.json.data.sdk).toMatchObject({ source: 'node-modules', version: '1.0.0' });
  });
});

// ============================================================================
// the SDK inline (#574)
// ============================================================================

describe('a scaffold built with the SDK inline', () => {
  /** A tool scaffold in a temp folder with the in-tree SDK installed, its build no longer leaving the SDK to the host. */
  async function inlineScaffold(name) {
    const work = fs.mkdtempSync(path.join(scratch, `inline-${name}-`));
    const created = await cli(['plugins', 'create', 'tool', `./${name}`, '--json'], { cwd: work });
    expect(created.code).toBe(0);
    const dir = path.join(work, name);
    installPluginSdk(dir, scratch);
    const buildFile = path.join(dir, 'build.mjs');
    const build = fs.readFileSync(buildFile, 'utf8');
    expect(build).toContain('  ...HOST_PROVIDED_MODULES,\n');
    fs.writeFileSync(buildFile, build.replace('  ...HOST_PROVIDED_MODULES,\n', "  'zod',\n"));
    return dir;
  }

  const marker = () => {
    const runtime = fs.readFileSync(path.join(REPO, 'plugins', 'dist', '_sdk', 'runtime.js'), 'utf8');
    return /SDK_RUNTIME_MARKER = "([^"]+)"/.exec(runtime)[1];
  };

  it('carries the runtime marker, and validate warns', async () => {
    const dir = await inlineScaffold('qtap-plugin-brass-inline');
    mustRun(process.execPath, ['build.mjs'], dir);
    expect(fs.readFileSync(path.join(dir, 'index.js'), 'utf8')).toContain(marker());

    const r = await cli(['plugins', 'validate', dir, '--json']);
    expect(r.code).toBe(0);
    expect(codes(r.json.data.warnings)).toEqual(['RUNTIME_INLINE']);
  });
});

// ============================================================================
// link and unlink
// ============================================================================

describe('plugins link and unlink, into a temp instance', () => {
  let root;
  let devDir;
  const toolLink = () => path.join(devDir, 'qtap-plugin-kit-tool');

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(scratch, 'instance-'));
    fs.mkdirSync(path.join(root, 'data'));
    devDir = path.join(root, 'plugins', 'dev');
  });

  it('links a valid plugin under its name, and says no server is running', async () => {
    const r = await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root, '--json']);
    expect(r.code).toBe(0);
    expect(r.json.instance).toMatchObject({ source: 'data-dir-flag' });
    expect(r.json.data).toMatchObject({
      name: 'qtap-plugin-kit-tool',
      link: toolLink(),
      alreadyLinked: false,
      replaced: false,
      reload: { state: 'not-running', url: null },
    });
    expect(fs.lstatSync(toolLink()).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(toolLink())).toBe(fs.realpathSync(fixture('good-tool')));
  });

  it('a scoped plugin is linked under the scanner\'s folder name (@scope--name)', async () => {
    const work = fs.mkdtempSync(path.join(scratch, 'scoped-'));
    await cli(['plugins', 'create', 'system-prompt', '--name', '@kit/qtap-plugin-scoped'], { cwd: work });
    const dir = path.join(work, 'qtap-plugin-scoped');
    installPluginSdk(dir, scratch);
    mustRun(process.execPath, ['build.mjs'], dir);
    const r = await cli(['plugins', 'link', dir, '--data-dir', root, '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.link).toBe(path.join(devDir, '@kit--qtap-plugin-scoped'));
  });

  it('linking the same folder again keeps the link', async () => {
    await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root]);
    const r = await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root, '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.alreadyLinked).toBe(true);
  });

  it('--dry-run without --force is the preview: no link, nothing made in the instance', async () => {
    const r = await cli(['plugins', 'link', fixture('good-tool'), '--dry-run', '--data-dir', root, '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data).toMatchObject({ dryRun: true, link: toolLink(), alreadyLinked: false, replaces: null });
    expect(r.json.data.reload).toBeUndefined();
    expect(fs.existsSync(path.join(root, 'plugins'))).toBe(false);
  });

  it('an invalid plugin is not linked (exit 8) and nothing is made in the instance', async () => {
    const r = await cli(['plugins', 'link', fixture('scoring-479'), '--data-dir', root, '--json']);
    expect(r.code).toBe(8);
    expect(r.json.error.message).toMatch(/^Not linked: /);
    expect(fs.existsSync(path.join(root, 'plugins'))).toBe(false);
  });

  it('is a write: --read-only refuses it before anything is made', async () => {
    const r = await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root, '--read-only', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('READ_ONLY');
    expect(fs.existsSync(path.join(root, 'plugins'))).toBe(false);
  });

  it('refuses an instance folder that does not exist (exit 3)', async () => {
    const r = await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', path.join(root, 'missing'), '--json']);
    expect(r.code).toBe(3);
    expect(fs.existsSync(path.join(root, 'missing'))).toBe(false);
  });

  describe('a link already there to another folder', () => {
    let elsewhere;
    beforeEach(() => {
      elsewhere = fs.mkdtempSync(path.join(scratch, 'elsewhere-'));
      fs.mkdirSync(devDir, { recursive: true });
      fs.symlinkSync(elsewhere, toolLink(), 'dir');
    });
    const target = () => fs.realpathSync(toolLink());

    it('is kept without --force (exit 7)', async () => {
      const r = await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root, '--json']);
      expect(r.code).toBe(7);
      expect(r.json.error.code).toBe('DEST_EXISTS');
      expect(target()).toBe(fs.realpathSync(elsewhere));
    });

    it('--force without --write previews, changes nothing and exits 2 off a terminal', async () => {
      const r = await cli(['plugins', 'link', fixture('good-tool'), '--force', '--data-dir', root, '--json']);
      expect(r.code).toBe(2);
      expect(r.json.error.code).toBe('WRITE_REQUIRED');
      expect(r.json.error.details).toMatchObject({ replaces: elsewhere, alreadyLinked: false });
      expect(target()).toBe(fs.realpathSync(elsewhere));
    });

    it('--force --dry-run is the preview (exit 0, dryRun) and changes nothing', async () => {
      const r = await cli(['plugins', 'link', fixture('good-tool'), '--force', '--dry-run', '--data-dir', root, '--json']);
      expect(r.code).toBe(0);
      expect(r.json.data.dryRun).toBe(true);
      expect(target()).toBe(fs.realpathSync(elsewhere));
    });

    it('--force --write replaces it', async () => {
      const r = await cli(['plugins', 'link', fixture('good-tool'), '--force', '--write', '--data-dir', root, '--json']);
      expect(r.code).toBe(0);
      expect(r.json.data.replaced).toBe(true);
      expect(target()).toBe(fs.realpathSync(fixture('good-tool')));
    });
  });

  it('never replaces something that is not a link, even with --force --write (exit 7)', async () => {
    fs.mkdirSync(toolLink(), { recursive: true });
    fs.writeFileSync(path.join(toolLink(), 'manifest.json'), '{}');
    const r = await cli(['plugins', 'link', fixture('good-tool'), '--force', '--write', '--data-dir', root, '--json']);
    expect(r.code).toBe(7);
    expect(fs.readFileSync(path.join(toolLink(), 'manifest.json'), 'utf8')).toBe('{}');
  });

  describe('with a server running for the instance', () => {
    let server;
    let requests;
    let answer;

    beforeEach(async () => {
      requests = [];
      answer = (res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          stats: { total: 1, enabled: 1, disabled: 0, errors: 0 },
          errors: [],
          plugins: [{ name: 'qtap-plugin-kit-tool', version: '1.0.0', source: 'linked', enabled: true, registryErrors: [] }],
        }));
      };
      const now = new Date().toISOString();
      server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
          // The CLI's identity check: this server holds the lock written below.
          if (req.url === '/api/v1/system/status') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ service: 'quilltap', version: '4.17.0', uptimeSeconds: 1, ready: true, locked: false, lock: { pid: process.pid, startedAt: now } }));
            return;
          }
          requests.push({ method: req.method, url: req.url, body });
          answer(res);
        });
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      // This process stands in for the server: a live node process.
      fs.writeFileSync(path.join(root, 'data', 'quilltap.lock'), JSON.stringify({
        pid: process.pid,
        hostname: os.hostname(),
        startedAt: now,
        lastHeartbeat: now,
        environment: 'local',
        processTitle: 'node',
        processArgv0: process.argv[0],
        history: [],
        port: server.address().port,
      }));
    });
    afterEach(() => new Promise((resolve) => server.close(resolve)));

    it('link asks it to reload, and reports the plugin as loaded', async () => {
      const r = await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root, '--json']);
      expect(r.code).toBe(0);
      expect(requests).toEqual([{ method: 'POST', url: '/api/v1/plugins?action=reload', body: '{}' }]);
      expect(r.json.data.reload).toMatchObject({
        state: 'reloaded',
        plugin: { name: 'qtap-plugin-kit-tool', source: 'linked', enabled: true },
        errors: [],
      });
    });

    it('link --dry-run makes no link and asks for no reload', async () => {
      const r = await cli(['plugins', 'link', fixture('good-tool'), '--dry-run', '--data-dir', root, '--json']);
      expect(r.code).toBe(0);
      expect(requests).toEqual([]);
      expect(fs.existsSync(devDir)).toBe(false);
    });

    it('a load error the server reports is a warning', async () => {
      answer = (res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: false,
          errors: [{ plugin: 'qtap-plugin-kit-tool', error: 'boom' }],
          plugins: [{ name: 'qtap-plugin-kit-tool', source: 'linked', enabled: true, registryErrors: [] }],
        }));
      };
      const r = await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root, '--json']);
      expect(r.code).toBe(0);
      expect(r.json.data.reload.errors).toEqual(['boom']);
      expect(codes(r.json.warnings)).toContain('LOAD_ERRORS');
    });

    it('a failed reload leaves the link made and warns (exit 0)', async () => {
      answer = (res) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end('{"error":"nope"}');
      };
      const r = await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root, '--json']);
      expect(r.code).toBe(0);
      expect(r.json.data.reload.state).toBe('failed');
      expect(codes(r.json.warnings)).toContain('RELOAD_FAILED');
      expect(fs.lstatSync(toolLink()).isSymbolicLink()).toBe(true);
    });

    it('unlink removes the link, leaves the plugin folder, and asks for a reload', async () => {
      await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root]);
      requests = [];
      const r = await cli(['plugins', 'unlink', 'qtap-plugin-kit-tool', '--data-dir', root, '--json']);
      expect(r.code).toBe(0);
      expect(fs.existsSync(toolLink())).toBe(false);
      expect(fs.existsSync(path.join(fixture('good-tool'), 'manifest.json'))).toBe(true);
      expect(requests.map((q) => q.url)).toEqual(['/api/v1/plugins?action=reload']);
      expect(r.json.data.reload.state).toBe('reloaded');
    });

    describe('unlink reports the reload in its own words (#600)', () => {
      /** The server's answer after an unlink: the plugin gone, another still loaded. */
      const answerWithout = (res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          stats: { total: 1, enabled: 1, disabled: 0, errors: 0 },
          errors: [],
          plugins: [{ name: 'qtap-plugin-other', version: '1.0.0', source: 'linked', enabled: true, registryErrors: [] }],
        }));
      };

      beforeEach(async () => {
        await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root]);
        requests = [];
      });

      it('the plugin absent after the reload is success: no warning, and it says so', async () => {
        answer = answerWithout;
        const r = await cli(['plugins', 'unlink', 'qtap-plugin-kit-tool', '--data-dir', root, '--json']);
        expect(r.code).toBe(0);
        expect(r.json.warnings || []).toEqual([]);
        expect(r.json.data.reload).toMatchObject({ state: 'reloaded', plugin: null, errors: [] });

        answer = answerWithout;
        await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root]);
        answer = answerWithout;
        const text = await cli(['plugins', 'unlink', 'qtap-plugin-kit-tool', '--data-dir', root]);
        expect(text.code).toBe(0);
        expect(text.stdout).toMatch(/no longer loads qtap-plugin-kit-tool/);
        expect(`${text.stdout}${text.stderr}`).not.toMatch(/is not among them/);
      });

      it('the plugin still loaded after the reload is the warning', async () => {
        // The default answer lists qtap-plugin-kit-tool as loaded.
        const r = await cli(['plugins', 'unlink', 'qtap-plugin-kit-tool', '--data-dir', root, '--json']);
        expect(r.code).toBe(0);
        expect(codes(r.json.warnings)).toEqual(['STILL_LOADED']);
        expect(r.json.warnings[0].message).toMatch(/still loads qtap-plugin-kit-tool/);
      });

      it('a refused reload says "Unlinked, but", not "Linked, but"', async () => {
        answer = (res) => {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end('{"error":"nope"}');
        };
        const r = await cli(['plugins', 'unlink', 'qtap-plugin-kit-tool', '--data-dir', root, '--json']);
        expect(r.code).toBe(0);
        expect(r.json.data.reload.state).toBe('failed');
        expect(codes(r.json.warnings)).toEqual(['RELOAD_FAILED']);
        expect(r.json.warnings[0].message).toMatch(/^Unlinked, but the server refused the reload with HTTP 500\./);
        expect(r.json.warnings[0].message).toMatch(/Restart Quilltap to unload the plugin\.$/);
      });

      it('a server that cannot be reached says "Unlinked, but"', async () => {
        const r = await cli([
          'plugins', 'unlink', 'qtap-plugin-kit-tool', '--data-dir', root, '--server-url', 'http://127.0.0.1:1', '--json',
        ]);
        expect(r.code).toBe(0);
        expect(r.json.data.reload.state).toBe('failed');
        expect(r.json.warnings[0].message).toMatch(/^Unlinked, but the server did not reload: /);
        expect(r.json.warnings[0].message).not.toMatch(/Linked, but/);
      });
    });
  });

  it('unlink with no server running says the plugin is gone at the next start (#600)', async () => {
    await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root]);
    const r = await cli(['plugins', 'unlink', 'qtap-plugin-kit-tool', '--data-dir', root]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/No server is running for this instance; the plugin is not loaded at its next start\./);
    expect(r.stdout).not.toMatch(/the plugin loads at its next start/);
  });

  it('unlink of a plugin that is not linked is not found (exit 3)', async () => {
    const r = await cli(['plugins', 'unlink', 'qtap-plugin-kit-tool', '--data-dir', root, '--json']);
    expect(r.code).toBe(3);
  });

  it('unlink never removes a folder (exit 7)', async () => {
    fs.mkdirSync(toolLink(), { recursive: true });
    const r = await cli(['plugins', 'unlink', 'qtap-plugin-kit-tool', '--data-dir', root, '--json']);
    expect(r.code).toBe(7);
    expect(r.json.error.code).toBe('CONFLICT');
    expect(fs.existsSync(toolLink())).toBe(true);
  });

  it('unlink is a write: --read-only refuses it', async () => {
    await cli(['plugins', 'link', fixture('good-tool'), '--data-dir', root]);
    const r = await cli(['plugins', 'unlink', 'qtap-plugin-kit-tool', '--data-dir', root, '--read-only', '--json']);
    expect(r.code).toBe(2);
    expect(fs.lstatSync(toolLink()).isSymbolicLink()).toBe(true);
  });
});
