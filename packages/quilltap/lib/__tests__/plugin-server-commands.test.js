/**
 * `quilltap plugins ls|check|upgrade` (refactor-4-17-plugin-contract.md §5.10,
 * Phase 10): the installed plugins, the update check and the upgrade, all
 * asked of the running server. Each line runs through the real dispatcher
 * in-process against a stand-in server (`fetch` replaced; the identity check
 * answered by helpers/server-stub.js) that holds a small plugin list, the
 * start-up update check, the Upgrades view's check and the install route.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { runLine } = require('./helpers/invoke');
const { writeServerLock, fetchWithStatus, jsonResponse, apiCalls } = require('./helpers/server-stub');
const { validate } = require('./helpers/schema-validate');
const { loadSchemas } = require('../cli/catalogue/schemas');
const { loadCatalogue } = require('../cli/catalogue');

let root;
let server;

/** The schema the catalogue names for `command`. */
function schemaFor(command) {
  return loadSchemas()[loadCatalogue().byName.get(command).output];
}

/**
 * A stand-in server. `plugins` and `errors` are its list; `checks` its update
 * check (`upgrades` as the route answers); `startup` its start-up check;
 * `install(body)` answers an install ({ status, body }) and may change the
 * list.
 */
function makeServer() {
  const s = {
    plugins: [
      { name: 'qtap-plugin-curl', title: 'curl', version: '4.17.0', enabled: true, capabilities: ['TOOL_PROVIDER'], source: 'included', packageName: null, contract: 1, registryErrors: [], loadErrors: [] },
      { name: 'qtap-plugin-word-count', title: 'Word Count', version: '1.0.0', enabled: true, capabilities: ['TOOL_PROVIDER'], source: 'npm', packageName: 'qtap-plugin-word-count', contract: 1, registryErrors: [], loadErrors: [] },
      { name: 'qtap-plugin-brass-tally', title: 'Brass Tally', version: '1.0.0', enabled: true, capabilities: ['SEARCH_PROVIDER'], source: 'npm', packageName: 'qtap-plugin-brass-tally', contract: 1, registryErrors: [], loadErrors: ['Failed to load plugin module: the cogs are jammed'] },
      { name: 'qtap-plugin-gadget', title: 'Gadget', version: '0.1.0', enabled: false, capabilities: ['TOOL_PROVIDER'], source: 'linked', packageName: null, contract: 1, registryErrors: [], loadErrors: [] },
    ],
    errors: [
      { name: '@quilltap--qtap-plugin-old-lamp', packageName: '@quilltap/qtap-plugin-old-lamp', source: 'npm', error: 'qtap-plugin-old-lamp was built for an older Quilltap plugin contract.' },
    ],
    checks: [
      { packageName: 'qtap-plugin-word-count', currentVersion: '1.0.0', latestVersion: '1.1.0', isNonBreaking: true, newerNeedsQuilltap: { version: '2.0.0', needsQuilltapVersion: 'plugin contract 2' } },
      { packageName: '@quilltap/qtap-plugin-old-lamp', currentVersion: '0.9.0', latestVersion: '2.0.0', isNonBreaking: false },
      { packageName: 'qtap-plugin-brass-tally', currentVersion: '1.0.0', latestVersion: '3.0.0', isNonBreaking: false, needsQuilltapVersion: 'plugin contract 2' },
    ],
    failed: [],
    startup: 'default',
    installs: [],
    install: (body) => {
      const row = s.plugins.find((p) => (p.packageName || p.name) === body.packageName);
      if (row) row.version = body.version;
      return { status: 201, body: { success: true, plugin: { name: body.packageName, version: body.version } } };
    },
  };
  return s;
}

function route(url, init) {
  const u = new URL(url);
  const action = u.searchParams.get('action');
  const method = (init && init.method) || 'GET';
  if (u.pathname === '/api/v1/plugins' && method === 'GET' && !action) {
    return jsonResponse(200, { plugins: server.plugins, errors: server.errors, stats: {}, count: server.plugins.length });
  }
  if (u.pathname === '/api/v1/plugins' && method === 'GET' && action === 'check-upgrades') {
    return jsonResponse(200, { upgrades: server.checks, failed: server.failed, lastChecked: '2026-12-09T10:00:00.000Z', count: server.checks.length });
  }
  if (u.pathname === '/api/v1/system/plugins' && action === 'upgrades') {
    if (server.startup === 'old-server') return jsonResponse(400, { error: 'Unknown action: upgrades' });
    const check = server.startup === 'default'
      ? {
        checkedAt: '2026-12-09T09:00:00.000Z',
        available: server.checks.filter((c) => !c.needsQuilltapVersion),
        needsNewerQuilltap: server.checks.filter((c) => c.needsQuilltapVersion),
      }
      : server.startup;
    return jsonResponse(200, { success: true, ready: true, pending: false, notify: false, check });
  }
  if (u.pathname === '/api/v1/plugins' && method === 'POST' && action === 'install') {
    const body = JSON.parse(init.body);
    server.installs.push(body);
    const answer = server.install(body);
    return jsonResponse(answer.status, answer.body);
  }
  return jsonResponse(404, { error: `no stand-in for ${method} ${u.pathname}?action=${action}` });
}

/** A line against the stand-in server (named by --port; the lock matches its status). */
function line(...words) {
  return [...words, '--data-dir', root, '-p', '3999'];
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-plugin-server-'));
  server = makeServer();
  global.fetch = fetchWithStatus(writeServerLock(root), async (url, init) => route(url, init));
});

afterEach(() => {
  jest.restoreAllMocks();
  delete global.fetch;
  fs.rmSync(root, { recursive: true, force: true });
});

const installCalls = () => apiCalls(global.fetch).filter(([url]) => /action=install/.test(String(url)));

// ============================================================================
// LS
// ============================================================================

describe('plugins ls', () => {
  it('lists every plugin with its source, state, contract and update', async () => {
    const r = await runLine([...line('plugins', 'ls'), '--json']);
    expect(r.code).toBe(0);
    expect(validate(schemaFor('plugins ls'), r.json.data)).toEqual([]);
    const byName = Object.fromEntries(r.json.data.map((p) => [p.name, p]));
    expect(byName['qtap-plugin-curl']).toMatchObject({ source: 'bundled', state: 'loaded', contract: 1, update: null });
    expect(byName['qtap-plugin-word-count']).toMatchObject({
      source: 'npm', state: 'loaded', version: '1.0.0',
      update: { latest: '1.1.0', breaking: false, status: 'update', newest: '2.0.0' },
    });
    expect(byName['qtap-plugin-brass-tally']).toMatchObject({
      state: 'failed', reason: 'Failed to load plugin module: the cogs are jammed',
      update: { latest: null, status: 'needs-newer-quilltap', newest: '3.0.0' },
    });
    expect(byName['qtap-plugin-gadget']).toMatchObject({ source: 'linked', state: 'off', enabled: false });
    expect(byName['@quilltap--qtap-plugin-old-lamp']).toMatchObject({
      source: 'npm', state: 'refused', enabled: null, packageName: '@quilltap/qtap-plugin-old-lamp',
      reason: expect.stringContaining('older Quilltap plugin contract'),
    });
    expect(r.json.page).toMatchObject({ returned: 5, total: 5, more: false });
  });

  it('prints a table and each failure in text mode', async () => {
    const r = await runLine(line('plugins', 'ls'));
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/qtap-plugin-word-count\s+1\.0\.0\s+npm\s+loaded\s+1\s+TOOL_PROVIDER\s+1\.1\.0/);
    expect(r.stdout).toContain('qtap-plugin-brass-tally: Failed to load plugin module: the cogs are jammed');
    expect(r.stderr).toContain('as of the check at start-up (2026-12-09T09:00:00.000Z)');
  });

  it('still lists when the start-up check has not run, or the server lacks it', async () => {
    server.startup = null;
    let r = await runLine([...line('plugins', 'ls'), '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.every((p) => p.update === null)).toBe(true);
    server.startup = 'old-server';
    r = await runLine([...line('plugins', 'ls'), '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.every((p) => p.update === null)).toBe(true);
  });

  it('runs under --read-only', async () => {
    const r = await runLine([...line('plugins', 'ls'), '--read-only', '--json']);
    expect(r.code).toBe(0);
  });

  it('exits 6 when no server is running for the instance', async () => {
    const r = await runLine(['plugins', 'ls', '--data-dir', fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-no-server-')), '--json']);
    expect(r.code).toBe(6);
    expect(r.json.error.code).toBe('SERVER_NOT_RUNNING');
  });
});

// ============================================================================
// CHECK
// ============================================================================

describe('plugins check', () => {
  it('reports each npm plugin: the version offered, and why a newer one is not', async () => {
    const r = await runLine([...line('plugins', 'check'), '--json']);
    expect(r.code).toBe(0);
    expect(validate(schemaFor('plugins check'), r.json.data)).toEqual([]);
    expect(r.json.data.checkedAt).toBe('2026-12-09T10:00:00.000Z');
    expect(r.json.data.available).toBe(2);
    expect(r.json.data.plugins).toEqual([
      { name: '@quilltap/qtap-plugin-old-lamp', current: '0.9.0', latest: '2.0.0', breaking: true, status: 'update', newest: null, why: null },
      { name: 'qtap-plugin-brass-tally', current: '1.0.0', latest: null, breaking: null, status: 'needs-newer-quilltap', newest: '3.0.0', why: 'needs a newer Quilltap (plugin contract 2)' },
      { name: 'qtap-plugin-word-count', current: '1.0.0', latest: '1.1.0', breaking: false, status: 'update', newest: '2.0.0', why: 'needs a newer Quilltap (plugin contract 2)' },
    ]);
    // It asks npm through the server and installs nothing.
    expect(installCalls()).toEqual([]);
  });

  it('reports an npm plugin with nothing newer as no-update, and an older-contract version as not offered', async () => {
    server.checks = [{ packageName: 'qtap-plugin-brass-tally', currentVersion: '1.0.0', latestVersion: '1.0.1', isNonBreaking: true, builtForOlderContract: 'qtap-plugin-brass-tally was built for an older Quilltap plugin contract.' }];
    const r = await runLine([...line('plugins', 'check'), '--json']);
    const byName = Object.fromEntries(r.json.data.plugins.map((p) => [p.name, p]));
    expect(byName['qtap-plugin-word-count']).toMatchObject({ status: 'no-update', latest: null, current: '1.0.0' });
    expect(byName['qtap-plugin-brass-tally']).toMatchObject({ status: 'built-for-older-contract', latest: null, newest: '1.0.1' });
    expect(r.json.data.available).toBe(0);
  });

  it('reports a plugin npm could not be asked about as check-failed, with a warning, not as no-update (#587)', async () => {
    server.checks = [];
    server.failed = [{ packageName: 'qtap-plugin-word-count', pluginTitle: 'Word Count', currentVersion: '1.0.0', error: 'Could not read qtap-plugin-word-count from the npm registry' }];
    const r = await runLine([...line('plugins', 'check'), '--json']);
    expect(r.code).toBe(0);
    expect(validate(schemaFor('plugins check'), r.json.data)).toEqual([]);
    const byName = Object.fromEntries(r.json.data.plugins.map((p) => [p.name, p]));
    expect(byName['qtap-plugin-word-count']).toEqual({
      name: 'qtap-plugin-word-count', current: '1.0.0', latest: null, breaking: null, status: 'check-failed', newest: null,
      why: 'Could not read qtap-plugin-word-count from the npm registry',
    });
    expect(byName['qtap-plugin-brass-tally']).toMatchObject({ status: 'no-update' });
    expect(r.json.warnings).toEqual([
      expect.objectContaining({ code: 'CHECK_FAILED', message: expect.stringContaining('qtap-plugin-word-count: Could not read qtap-plugin-word-count from the npm registry') }),
    ]);
  });

  it('says in text mode which plugins could not be checked', async () => {
    server.checks = [];
    server.failed = [{ packageName: 'qtap-plugin-word-count', pluginTitle: 'Word Count', currentVersion: '1.0.0', error: 'Could not read qtap-plugin-word-count from the npm registry' }];
    const r = await runLine(line('plugins', 'check'));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('check failed');
    expect(r.stdout).not.toContain('Nothing to upgrade.');
    expect(r.stderr).toContain('qtap-plugin-word-count: Could not read qtap-plugin-word-count from the npm registry');
  });

  it('says so when no plugin came from npm', async () => {
    server.plugins = server.plugins.filter((p) => p.source !== 'npm');
    server.errors = [];
    server.checks = [];
    const r = await runLine(line('plugins', 'check'));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('No plugins are installed from npm');
  });

  it('exits 6 when no server is running for the instance', async () => {
    const r = await runLine(['plugins', 'check', '--data-dir', fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-no-server-')), '--json']);
    expect(r.code).toBe(6);
  });
});

// ============================================================================
// UPGRADE
// ============================================================================

describe('plugins upgrade: the guard', () => {
  it('without --write changes nothing and exits 2 with the plan in error.details', async () => {
    const r = await runLine([...line('plugins', 'upgrade'), '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('WRITE_REQUIRED');
    expect(r.json.error.details.plugins.map((p) => [p.name, p.from, p.to, p.breaking])).toEqual([
      ['@quilltap/qtap-plugin-old-lamp', '0.9.0', '2.0.0', true],
      ['qtap-plugin-word-count', '1.0.0', '1.1.0', false],
    ]);
    expect(installCalls()).toEqual([]);
  });

  it('--dry-run previews from the same check and exits 0', async () => {
    const r = await runLine([...line('plugins', 'upgrade'), '--dry-run', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.dryRun).toBe(true);
    expect(r.json.data.plugins).toHaveLength(2);
    expect(r.json.data.skipped).toEqual([{ name: 'qtap-plugin-brass-tally', reason: '3.0.0 needs a newer Quilltap (plugin contract 2)' }]);
    expect(validate(schemaFor('plugins upgrade'), r.json.data)).toEqual([]);
    expect(installCalls()).toEqual([]);
  });

  it('prints the plan in text mode', async () => {
    const r = await runLine([...line('plugins', 'upgrade'), '--dry-run']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('qtap-plugin-word-count  1.0.0 -> 1.1.0');
    expect(r.stdout).toMatch(/@quilltap\/qtap-plugin-old-lamp {2}0\.9\.0 -> 2\.0\.0 {2}\(new major version/);
    expect(r.stdout).toContain('qtap-plugin-brass-tally: not upgraded, 3.0.0 needs a newer Quilltap');
  });

  it('--read-only refuses it before the server is asked', async () => {
    const r = await runLine([...line('plugins', 'upgrade'), '--write', '--read-only', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('READ_ONLY');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('exits 6 when no server is running for the instance', async () => {
    const r = await runLine(['plugins', 'upgrade', '--write', '--data-dir', fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-no-server-')), '--json']);
    expect(r.code).toBe(6);
    expect(r.json.error.code).toBe('SERVER_NOT_RUNNING');
  });
});

describe('plugins upgrade --write', () => {
  it('installs every offered update through the safe install and reports what now runs', async () => {
    const r = await runLine([...line('plugins', 'upgrade'), '--write', '--json']);
    expect(r.code).toBe(0);
    expect(validate(schemaFor('plugins upgrade'), r.json.data)).toEqual([]);
    expect(server.installs).toEqual([
      { packageName: '@quilltap/qtap-plugin-old-lamp', version: '2.0.0' },
      { packageName: 'qtap-plugin-word-count', version: '1.1.0' },
    ]);
    expect(r.json.data).toMatchObject({ upgraded: 2, failed: 0 });
    const wordCount = r.json.data.plugins.find((p) => p.name === 'qtap-plugin-word-count');
    expect(wordCount).toMatchObject({ state: 'upgraded', installed: '1.1.0', loadedVersion: '1.1.0', nowState: 'loaded' });
  });

  it('upgrades one plugin named in part', async () => {
    const r = await runLine([...line('plugins', 'upgrade', 'word-count'), '--write', '--json']);
    expect(r.code).toBe(0);
    expect(server.installs).toEqual([{ packageName: 'qtap-plugin-word-count', version: '1.1.0' }]);
  });

  it('upgrades an npm plugin the scan refused (an unstamped one), by its package name', async () => {
    const r = await runLine([...line('plugins', 'upgrade', '@quilltap/qtap-plugin-old-lamp'), '--write', '--json']);
    expect(r.code).toBe(0);
    expect(server.installs).toEqual([{ packageName: '@quilltap/qtap-plugin-old-lamp', version: '2.0.0' }]);
  });

  it('--to installs exactly that version, an older one too, without running the check', async () => {
    const r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin-word-count', '--to', '0.9.0'), '--write', '--json']);
    expect(r.code).toBe(0);
    expect(server.installs).toEqual([{ packageName: 'qtap-plugin-word-count', version: '0.9.0' }]);
    expect(r.json.data.plugins[0]).toMatchObject({ from: '1.0.0', to: '0.9.0', downgrade: true });
    expect(apiCalls(global.fetch).some(([url]) => /check-upgrades/.test(String(url)))).toBe(false);
  });

  it('--to the release of an installed prerelease installs it, not "already installed" (#576)', async () => {
    server.plugins.find((p) => p.name === 'qtap-plugin-word-count').version = '1.2.0-beta.1';
    const r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin-word-count', '--to', '1.2.0'), '--write', '--json']);
    expect(r.code).toBe(0);
    expect(server.installs).toEqual([{ packageName: 'qtap-plugin-word-count', version: '1.2.0' }]);
    expect(r.json.data.plugins[0]).toMatchObject({ from: '1.2.0-beta.1', to: '1.2.0', downgrade: false });
  });

  it('--to a prerelease of the installed release is marked older (#576)', async () => {
    server.plugins.find((p) => p.name === 'qtap-plugin-word-count').version = '1.2.0';
    const r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin-word-count', '--to', '1.2.0-rc.1'), '--write', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.plugins[0]).toMatchObject({ from: '1.2.0', to: '1.2.0-rc.1', downgrade: true });
  });

  it('--to the installed version, build metadata aside, changes nothing', async () => {
    const r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin-word-count', '--to', '1.0.0+build.7'), '--write', '--json']);
    expect(r.code).toBe(0);
    expect(server.installs).toEqual([]);
    expect(r.json.data.skipped).toEqual([{ name: 'qtap-plugin-word-count', reason: '1.0.0+build.7 is already installed' }]);
  });

  it('--to without a plugin, or not a version, is a usage error', async () => {
    let r = await runLine([...line('plugins', 'upgrade', '--to', '1.2.0'), '--write', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('MISSING_ARGUMENT');
    r = await runLine([...line('plugins', 'upgrade', 'word-count', '--to', 'newest'), '--write', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('BAD_VALUE');
    expect(installCalls()).toEqual([]);
  });
});

describe('plugins upgrade: nothing to do, and refusals', () => {
  it('skips a plugin npm could not be asked about, saying the check failed (#587)', async () => {
    server.checks = [];
    server.failed = [{ packageName: 'qtap-plugin-word-count', pluginTitle: 'Word Count', currentVersion: '1.0.0', error: 'Could not read qtap-plugin-word-count from the npm registry' }];
    let r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin-word-count'), '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.skipped).toEqual([
      { name: 'qtap-plugin-word-count', reason: 'the update check failed: Could not read qtap-plugin-word-count from the npm registry' },
    ]);
    r = await runLine([...line('plugins', 'upgrade'), '--dry-run', '--json']);
    expect(r.json.data.skipped).toEqual([
      { name: 'qtap-plugin-word-count', reason: 'the update check failed: Could not read qtap-plugin-word-count from the npm registry' },
    ]);
    expect(installCalls()).toEqual([]);
  });

  it('exits 0 and installs nothing when the named plugin has no update', async () => {
    server.checks = [];
    const r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin-word-count'), '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data).toEqual({ plugins: [], skipped: [{ name: 'qtap-plugin-word-count', reason: 'no newer version found' }], upgraded: 0, failed: 0 });
    expect(installCalls()).toEqual([]);
  });

  it('exits 0 when no npm plugin has an installable update', async () => {
    server.checks = server.checks.filter((c) => c.needsQuilltapVersion);
    const r = await runLine(line('plugins', 'upgrade'));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('qtap-plugin-brass-tally: not upgraded, 3.0.0 needs a newer Quilltap');
    expect(r.stdout).toContain('Nothing to upgrade.');
    expect(installCalls()).toEqual([]);
  });

  it('refuses a bundled plugin (7)', async () => {
    const r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin-curl'), '--write', '--json']);
    expect(r.code).toBe(7);
    expect(r.json.error.code).toBe('CONFLICT');
    expect(r.json.error.message).toContain('bundled with Quilltap');
    expect(installCalls()).toEqual([]);
  });

  it('refuses a development (linked) plugin (7)', async () => {
    const r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin-gadget'), '--write', '--json']);
    expect(r.code).toBe(7);
    expect(r.json.error.message).toContain('development plugin');
    expect(installCalls()).toEqual([]);
  });

  it('an unknown plugin is not found (3)', async () => {
    const r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin-nowhere'), '--write', '--json']);
    expect(r.code).toBe(3);
    expect(r.json.error.code).toBe('NOT_FOUND');
  });

  it('a name several plugins share is ambiguous (4), with the candidates', async () => {
    const r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin'), '--write', '--json']);
    expect(r.code).toBe(4);
    expect(r.json.error.code).toBe('AMBIGUOUS');
    expect(r.json.error.candidates.length).toBeGreaterThan(1);
    expect(installCalls()).toEqual([]);
  });
});

describe('plugins upgrade: failures', () => {
  it('a failed upgrade exits 1 and reports the old version still loaded', async () => {
    server.install = () => ({ status: 400, body: { error: 'Kept version 1.0.0: Failed to load plugin module: boom' } });
    const r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin-word-count'), '--write', '--json']);
    expect(r.code).toBe(1);
    expect(r.json.error.code).toBe('ERROR');
    expect(r.json.error.message).toContain('Kept version 1.0.0');
    expect(r.json.error.details).toMatchObject({ upgraded: 0, failed: 1 });
    expect(r.json.error.details.plugins[0]).toMatchObject({
      name: 'qtap-plugin-word-count', state: 'failed', installed: null, loadedVersion: '1.0.0', nowState: 'loaded',
    });
    expect(validate(schemaFor('plugins upgrade'), r.json.error.details)).toEqual([]);
  });

  it('says in text mode which version is still running', async () => {
    server.install = () => ({ status: 400, body: { error: 'Kept version 1.0.0: boom' } });
    const r = await runLine([...line('plugins', 'upgrade', 'qtap-plugin-word-count'), '--write']);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('Failed   qtap-plugin-word-count: Kept version 1.0.0: boom');
    expect(r.stdout).toContain('qtap-plugin-word-count is still running 1.0.0.');
  });

  it('a partial failure runs the rest, reports each, and exits 1', async () => {
    const ok = server.install;
    server.install = (body) => (body.packageName === '@quilltap/qtap-plugin-old-lamp'
      ? { status: 400, body: { error: 'Version 2.0.0 is not published' } }
      : ok(body));
    const r = await runLine([...line('plugins', 'upgrade'), '--write', '--json']);
    expect(r.code).toBe(1);
    expect(r.json.error.message).toMatch(/^1 of 2 upgrades failed/);
    expect(server.installs).toHaveLength(2);
    const details = r.json.error.details;
    expect(details).toMatchObject({ upgraded: 1, failed: 1 });
    expect(details.plugins.map((p) => [p.name, p.state])).toEqual([
      ['@quilltap/qtap-plugin-old-lamp', 'failed'],
      ['qtap-plugin-word-count', 'upgraded'],
    ]);
  });
});
