'use strict';

/**
 * `quilltap plugins ls|check|upgrade`: the installed plugins, as the running
 * server reports them (refactor-4-17-plugin-contract.md §5.10, Phase 10).
 * Every verb asks the server: it is the authority on what is loaded, it holds
 * the update check, and it runs the safe install (§5.6). The CLI keeps no
 * copy of any of them.
 *
 * - `ls` reads `GET /api/v1/plugins` (each plugin with its source, switch,
 *   contract stamp, registry and load errors, plus the plugins the scan
 *   refused) and the startup update check, `GET
 *   /api/v1/system/plugins?action=upgrades`, which costs no network call.
 * - `check` runs the update check afresh, `GET
 *   /api/v1/plugins?action=check-upgrades` (the Upgrades view's read: it asks
 *   npm and records nothing), and reports each npm plugin. A plugin npm could
 *   not be asked about is `check-failed`, with a warning, never `no-update`.
 * - `upgrade [name] [--to v]` plans from the same two reads, previews,
 *   asks the `--write` guard, then installs each plugin with
 *   `POST /api/v1/plugins?action=install { packageName, version }`, the
 *   staged install the Upgrades view's button uses: a failure keeps the old
 *   version loaded. It reads the list again afterwards and reports the version
 *   each plugin now runs.
 *
 * Handlers print their text through the CLI's sink and return their data;
 * failures are CliErrors (lib/cli/errors.js).
 *
 * @module quilltap/lib/plugin-server-commands
 */

const { out, result, pageOf, listBounds } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');
const { palette } = require('./cli/colour');
const { LONG_TIMEOUT_MS } = require('./cli/server-client');
const { cliCore } = require('./db-helpers');

const c = palette(process.stdout);

/** The update check asks npm once per npm plugin, one after another. */
const CHECK_TIMEOUT_MS = 2 * 60 * 1000;
/** An install downloads a tarball, checks it and reloads every plugin. */
const INSTALL_TIMEOUT_MS = LONG_TIMEOUT_MS;

const LIST_PATH = '/api/v1/plugins';
const CHECK_PATH = '/api/v1/plugins?action=check-upgrades';
const STARTUP_CHECK_PATH = '/api/v1/system/plugins?action=upgrades';
const INSTALL_PATH = '/api/v1/plugins?action=install';

/** The server's plugin sources, as the CLI names them. */
const SOURCE_NAMES = { included: 'bundled', npm: 'npm', linked: 'linked' };

function sourceName(source) {
  return SOURCE_NAMES[source] || (source ? String(source) : null);
}

const why = (what) => `quilltap plugins ${what} asks the running Quilltap server, which knows what is installed and loaded.`;

// ============================================================================
// THE SERVER'S ANSWERS
// ============================================================================

/** The server's plugin list: `{ plugins, errors }` as `GET /api/v1/plugins` answers. */
async function readPluginList(client) {
  const body = await client.request('GET', LIST_PATH, { prefix: 'Could not read the plugin list' });
  return {
    plugins: Array.isArray(body && body.plugins) ? body.plugins : [],
    errors: Array.isArray(body && body.errors) ? body.errors : [],
  };
}

/**
 * One row per plugin: the registered ones, then the ones the scan refused.
 * `state` is `loaded`, `off` (switched off), `failed` (switched on, but its
 * module did not load: `reason` says why) or `refused` (the scan would not
 * register it: `reason` says why).
 */
function pluginRows(list) {
  const rows = list.plugins.map((p) => {
    const loadErrors = Array.isArray(p.loadErrors) ? p.loadErrors.map(String) : [];
    const state = !p.enabled ? 'off' : loadErrors.length ? 'failed' : 'loaded';
    return {
      name: String(p.name),
      title: p.title ? String(p.title) : null,
      packageName: p.packageName ? String(p.packageName) : null,
      version: p.version ? String(p.version) : null,
      source: sourceName(p.source),
      enabled: Boolean(p.enabled),
      state,
      reason: loadErrors.length ? loadErrors.join('; ') : null,
      contract: Number.isInteger(p.contract) ? p.contract : null,
      capabilities: Array.isArray(p.capabilities) ? p.capabilities.map(String) : [],
      registryErrors: Array.isArray(p.registryErrors) ? p.registryErrors.map(String) : [],
      update: null,
    };
  });
  for (const e of list.errors) {
    if (!e || !e.name) continue;
    rows.push({
      name: String(e.name),
      title: null,
      packageName: e.packageName ? String(e.packageName) : null,
      version: null,
      source: sourceName(e.source),
      enabled: null,
      state: 'refused',
      reason: e.error ? String(e.error) : null,
      contract: null,
      capabilities: [],
      registryErrors: [],
      update: null,
    });
  }
  return rows;
}

/** The npm package a row installs from: its package name, else its manifest name. */
function packageOf(row) {
  return row.packageName || row.name;
}

/** The name a person reads for a row. */
function shownName(row) {
  return packageOf(row);
}

/**
 * One update entry of the server's check, made plain: the version offered
 * (null when none can be installed), whether it is a new major, and the
 * newest version not offered with why.
 */
function judgeUpdate(u) {
  const name = String(u.packageName);
  const current = u.currentVersion ? String(u.currentVersion) : null;
  if (u.needsQuilltapVersion) {
    return { name, current, latest: null, breaking: null, status: 'needs-newer-quilltap', newest: String(u.latestVersion), why: `needs a newer Quilltap (${u.needsQuilltapVersion})` };
  }
  if (u.builtForOlderContract) {
    return { name, current, latest: null, breaking: null, status: 'built-for-older-contract', newest: String(u.latestVersion), why: String(u.builtForOlderContract) };
  }
  const newer = u.newerNeedsQuilltap || null;
  return {
    name,
    current,
    latest: String(u.latestVersion),
    breaking: u.isNonBreaking === false,
    status: 'update',
    newest: newer ? String(newer.version) : null,
    why: newer ? `needs a newer Quilltap (${newer.needsQuilltapVersion})` : null,
  };
}

/**
 * A plugin the server's check could not ask npm about (`failed[]`, #587):
 * nothing is known of its versions, which is not the same as nothing newer.
 */
function checkFailure(f) {
  return {
    name: String(f.packageName),
    current: f.currentVersion ? String(f.currentVersion) : null,
    latest: null,
    breaking: null,
    status: 'check-failed',
    newest: null,
    why: f.error ? String(f.error) : 'the update check could not reach npm',
  };
}

/** Why `upgrade` passes over a plugin the check offered nothing installable for. */
function skipReason(judged) {
  return judged.status === 'check-failed' ? `the update check failed: ${judged.why}` : `${judged.newest} ${judged.why}`;
}

/**
 * Run the server's update check: `{ checkedAt, updates }` (by package name:
 * each update judged, and each plugin the check could not make as
 * `check-failed`). A server older than the `failed` field answers none.
 */
async function runUpdateCheck(client) {
  const body = await client.request('GET', CHECK_PATH, {
    timeoutMs: CHECK_TIMEOUT_MS,
    action: 'check-upgrades',
    prefix: 'The update check failed',
    why: why('check'),
  });
  const updates = new Map();
  for (const u of Array.isArray(body && body.upgrades) ? body.upgrades : []) {
    if (u && u.packageName) updates.set(String(u.packageName), judgeUpdate(u));
  }
  for (const f of Array.isArray(body && body.failed) ? body.failed : []) {
    if (f && f.packageName) updates.set(String(f.packageName), checkFailure(f));
  }
  return { checkedAt: body && body.lastChecked ? String(body.lastChecked) : new Date().toISOString(), updates };
}

/** The npm plugins of the list (registered, or refused by the scan). */
function npmRows(rows) {
  return rows.filter((r) => r.source === 'npm');
}

// ============================================================================
// LS
// ============================================================================

/**
 * What the startup update check found, by package name, or null when it has
 * not run (no npm plugins, still running) or the server is older than the
 * action. Never fails the listing.
 */
async function readStartupCheck(client) {
  let res;
  try {
    res = await client.send('GET', STARTUP_CHECK_PATH, {});
  } catch (err) {
    if (err instanceof CliError) return null;
    throw err;
  }
  const check = res.ok && res.body ? res.body.check : null;
  if (!check) return null;
  const updates = new Map();
  for (const u of [...(check.available || []), ...(check.needsNewerQuilltap || [])]) {
    if (u && u.packageName) updates.set(String(u.packageName), judgeUpdate(u));
  }
  return { checkedAt: check.checkedAt ? String(check.checkedAt) : null, updates };
}

/** The state as a table cell (plain: the table measures its cells). */
function stateText(row) {
  return row.state === 'refused' ? 'not loaded' : row.state;
}

function updateText(update) {
  if (!update) return '';
  if (update.latest) return `${update.latest}${update.breaking ? ' (major)' : ''}`;
  return `${update.newest}: ${update.why}`;
}

/** `plugins ls`: every plugin the server knows, with what it found at startup about updates. */
async function lsPlugins(input, ctx) {
  const o = out();
  const bounds = listBounds(input.flags);
  const client = await ctx.server({ need: 'always', why: why('ls') });
  const rows = pluginRows(await readPluginList(client));
  const startup = await readStartupCheck(client);
  if (startup) {
    for (const row of rows) {
      if (row.source === 'npm') row.update = startup.updates.get(packageOf(row)) || null;
    }
  }
  const sorted = rows.sort((a, b) => shownName(a).localeCompare(shownName(b)));
  const { rows: data, page } = pageOf(sorted, bounds);
  if (!o.json) {
    if (data.length === 0) {
      o.line('(no plugins)');
    } else {
      o.table(data.map((r) => ({
        name: shownName(r),
        version: r.version || '',
        source: r.source || '',
        state: stateText(r),
        contract: r.contract === null ? '' : String(r.contract),
        capabilities: r.capabilities.join(', '),
        update: updateText(r.update),
      })));
      for (const r of data) {
        if (r.reason) o.line(`  ${c.red}${shownName(r)}${c.reset}: ${r.reason}`);
        for (const e of r.registryErrors) o.line(`  ${c.yellow}${shownName(r)}${c.reset}: ${e}`);
      }
    }
    if (rows.some((r) => r.source === 'npm')) {
      o.note(startup && startup.checkedAt
        ? `Updates are as of the check at start-up (${startup.checkedAt}); "quilltap plugins check" asks npm again.`
        : 'No update check has finished since start-up; "quilltap plugins check" asks npm.');
    }
  }
  return result(data, { page });
}

// ============================================================================
// CHECK
// ============================================================================

/**
 * `plugins check`: ask npm, through the server, for a newer version of every
 * npm-installed plugin. A row per npm plugin: the version offered (the newest
 * this Quilltap can run), whether it is a new major, and the newest version
 * not offered with why. A plugin npm could not be asked about is
 * `check-failed`, with the reason in `why` and a CHECK_FAILED warning.
 * Bundled plugins update with Quilltap; development plugins are their
 * author's.
 */
async function checkPlugins(input, ctx) {
  const o = out();
  const client = await ctx.server({ need: 'always', why: why('check') });
  const rows = npmRows(pluginRows(await readPluginList(client)));
  const { checkedAt, updates } = await runUpdateCheck(client);

  const seen = new Set();
  const plugins = [];
  for (const row of rows) {
    const name = packageOf(row);
    if (seen.has(name)) continue;
    seen.add(name);
    const judged = updates.get(name);
    plugins.push(judged
      ? { ...judged, current: judged.current || row.version }
      : { name, current: row.version, latest: null, breaking: null, status: 'no-update', newest: null, why: null });
  }
  // The check covers what is in the npm folder; a package the list did not
  // name is still reported.
  for (const [name, judged] of updates) {
    if (!seen.has(name)) plugins.push(judged);
  }
  plugins.sort((a, b) => a.name.localeCompare(b.name));
  const data = { checkedAt, available: plugins.filter((p) => p.status === 'update').length, plugins };
  const failed = plugins.filter((p) => p.status === 'check-failed');
  if (failed.length) {
    o.warn(
      'CHECK_FAILED',
      `npm could not be asked about ${failed.length === 1 ? '1 plugin' : `${failed.length} plugins`}, so whether a newer version exists is unknown: ${failed.map((p) => `${p.name}: ${p.why}`).join('; ')}`,
    );
  }

  if (!o.json) {
    if (plugins.length === 0) {
      o.line('No plugins are installed from npm. Bundled plugins are updated with Quilltap itself.');
    } else {
      o.table(plugins.map((p) => ({
        plugin: p.name,
        current: p.current || '',
        offered: p.latest ? `${p.latest}${p.breaking ? ' (major)' : ''}` : '',
        status: p.status === 'no-update' ? 'no update found' : p.status === 'check-failed' ? 'check failed' : p.status,
        'not offered': p.newest ? `${p.newest}: ${p.why}` : '',
      })));
      o.line(data.available
        ? `\n${data.available} update${data.available === 1 ? '' : 's'} available. Install with "quilltap plugins upgrade --write".`
        : failed.length
          ? '\nNothing to upgrade among the plugins that could be checked.'
          : '\nNothing to upgrade.');
    }
  }
  return data;
}

// ============================================================================
// UPGRADE
// ============================================================================

const lc = (s) => String(s || '').toLowerCase();

/**
 * The row `query` names: exactly (manifest name, package name, or the npm
 * folder's `@scope--name` form, case aside), else the one whose name contains
 * it. NOT_FOUND (3) or AMBIGUOUS (4) otherwise.
 */
function findPlugin(rows, query) {
  const q = lc(query);
  const names = (r) => [r.name, r.packageName, r.packageName && r.packageName.replace('/', '--')].filter(Boolean).map(lc);
  const exact = rows.filter((r) => names(r).includes(q));
  const matches = exact.length ? exact : rows.filter((r) => names(r).some((n) => n.includes(q)));
  const unique = [...new Map(matches.map((r) => [packageOf(r), r])).values()];
  if (unique.length === 1) return unique[0];
  if (unique.length === 0) {
    throw new CliError('NOT_FOUND', `No installed plugin is named "${query}".`, {
      hint: 'List them with "quilltap plugins ls". To install a new plugin, use Settings > Plugins > Browse npm.',
    });
  }
  throw new CliError('AMBIGUOUS', `${unique.length} plugins match "${query}": ${unique.map(shownName).join(', ')}.`, {
    hint: 'Give the full name.',
    candidates: unique.map((r) => ({ name: shownName(r), version: r.version, source: r.source })),
  });
}

/** Refuse a plugin `upgrade` cannot act on: a bundled or development one (CONFLICT, 7). */
function refuseNotNpm(row) {
  if (row.source === 'npm') return;
  const name = shownName(row);
  if (row.source === 'bundled') {
    throw new CliError('CONFLICT', `${name} is bundled with Quilltap; it is upgraded with Quilltap itself.`);
  }
  if (row.source === 'linked') {
    throw new CliError('CONFLICT', `${name} is a development plugin (linked into plugins/dev); rebuild it in its own folder, then "quilltap plugins link" it again.`);
  }
  throw new CliError('CONFLICT', `${name} was not installed from npm (source: ${row.source || 'unknown'}); only npm plugins can be upgraded.`);
}

function releaseOf(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * -1, 0 or 1 by semver precedence, a prerelease below its release (the
 * server's `compareVersions`, through the core bundle, #576); null when either
 * is not a version.
 */
function versionOrder(a, b) {
  if (!releaseOf(a) || !releaseOf(b)) return null;
  return cliCore().compareVersions(String(a), String(b));
}

/** One planned step: `{ name, from, to, breaking, downgrade }`. */
function step(name, from, to) {
  const order = versionOrder(to, from);
  const a = releaseOf(from);
  const b = releaseOf(to);
  return { name, from: from || null, to, breaking: Boolean(a && b && a[0] !== b[0]), downgrade: order === -1 };
}

/**
 * What `upgrade` would do: `{ plugins: [step], skipped: [{ name, reason }] }`.
 * With a name and --to: that version. With a name: the version the check
 * offers it. With neither: every version the check offers.
 */
async function planUpgrade(client, input) {
  const name = input.args[0];
  const version = input.flags.to;
  if (version !== undefined && !name) {
    throw new CliUsageError('MISSING_ARGUMENT', '--to needs the plugin it is for.', {
      hint: 'quilltap plugins upgrade <name> --to <version>',
    });
  }
  if (version !== undefined && !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new CliUsageError('BAD_VALUE', `"${version}" is not a version number (like 1.2.3).`);
  }
  const rows = pluginRows(await readPluginList(client));
  const skipped = [];

  if (name) {
    const row = findPlugin(rows, name);
    refuseNotNpm(row);
    const pkg = packageOf(row);
    if (version !== undefined) {
      if (row.version && versionOrder(version, row.version) === 0) {
        skipped.push({ name: pkg, reason: `${version} is already installed` });
        return { plugins: [], skipped };
      }
      return { plugins: [step(pkg, row.version, version)], skipped };
    }
    const { updates } = await runUpdateCheck(client);
    const judged = updates.get(pkg);
    if (!judged) {
      skipped.push({ name: pkg, reason: 'no newer version found' });
    } else if (!judged.latest) {
      skipped.push({ name: pkg, reason: skipReason(judged) });
    } else {
      return { plugins: [step(pkg, judged.current || row.version, judged.latest)], skipped };
    }
    return { plugins: [], skipped };
  }

  const npm = new Map(npmRows(rows).map((r) => [packageOf(r), r]));
  const { updates } = await runUpdateCheck(client);
  const plugins = [];
  for (const [pkg, judged] of [...updates].sort(([a], [b]) => a.localeCompare(b))) {
    if (judged.latest) {
      plugins.push(step(pkg, judged.current || (npm.get(pkg) && npm.get(pkg).version), judged.latest));
    } else {
      skipped.push({ name: pkg, reason: skipReason(judged) });
    }
  }
  return { plugins, skipped };
}

function printPlan(plan) {
  const o = out();
  if (plan.plugins.length) {
    o.line(`\n${c.bold}Upgrade${c.reset}`);
    for (const p of plan.plugins) {
      const notes = [p.breaking ? 'new major version: read its changelog' : null, p.downgrade ? 'an older version' : null].filter(Boolean);
      o.line(`  ${p.name}  ${p.from || '?'} -> ${p.to}${notes.length ? `  ${c.yellow}(${notes.join('; ')})${c.reset}` : ''}`);
    }
  }
  for (const s of plan.skipped) o.line(`  ${c.dim}${s.name}: not upgraded, ${s.reason}${c.reset}`);
  o.line('');
}

/**
 * Install one step through the server's staged install. Never throws for a
 * refusal (the server's 400 carries "Kept version X: …" when the new version
 * failed to load); a server that stops answering is thrown, since nothing
 * after it can be trusted.
 */
async function installStep(client, p) {
  const res = await client.send('POST', INSTALL_PATH, {
    body: { packageName: p.name, version: p.to },
    timeoutMs: INSTALL_TIMEOUT_MS,
    why: why('upgrade'),
  });
  if (res.ok) {
    const installed = res.body && res.body.plugin && res.body.plugin.version ? String(res.body.plugin.version) : p.to;
    return { ...p, state: 'upgraded', installed, error: null };
  }
  const body = res.body || {};
  let error = body.error || body.message || `HTTP ${res.status}`;
  if (res.status === 400 && /unknown action|invalid action|unsupported action/i.test(String(error))) {
    error += " (is the server older than this CLI? 'install' needs a matching Quilltap server)";
  }
  return { ...p, state: 'failed', installed: null, error: String(error) };
}

/**
 * `plugins upgrade [name] [--to v]`: plan, preview, ask the guard, then
 * install one plugin at a time. A failure does not stop the others; the
 * result reports each, with the version the server runs afterwards, and the
 * command fails (ERROR, 1) when any failed, the results in the error's details.
 */
async function upgradePlugins(input, ctx) {
  const o = out();
  const client = await ctx.server({ need: 'always', why: why('upgrade') });
  const plan = await planUpgrade(client, input);

  if (plan.plugins.length === 0) {
    ctx.nothingToChange();
    if (!o.json) {
      for (const s of plan.skipped) o.line(`${s.name}: not upgraded, ${s.reason}.`);
      o.line(plan.skipped.length ? 'Nothing to upgrade.' : 'Nothing to upgrade: every npm plugin is on the newest version this Quilltap can run.');
    }
    return { plugins: [], skipped: plan.skipped, upgraded: 0, failed: 0 };
  }

  if (!o.json) printPlan(plan);
  const preview = { plugins: plan.plugins, skipped: plan.skipped };
  if (!(await ctx.confirmWrite(preview))) return ctx.dryRun(preview);

  const results = [];
  for (const p of plan.plugins) {
    if (!o.json) o.note(`Installing ${p.name} ${p.to}…`);
    let r;
    try {
      r = await installStep(client, p);
    } catch (err) {
      if (err instanceof CliError) {
        err.details = { plugins: results, stoppedAt: p.name, skipped: plan.skipped };
      }
      throw err;
    }
    results.push(r);
    if (!o.json) {
      o.line(r.state === 'upgraded'
        ? `  ${c.green}Upgraded${c.reset} ${p.name} ${p.from || '?'} -> ${r.installed}`
        : `  ${c.red}Failed${c.reset}   ${p.name}: ${r.error}`);
    }
  }

  // What the server runs now: a failed upgrade must have left the old version.
  let after = null;
  try {
    after = pluginRows(await readPluginList(client));
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    o.warn('LIST_FAILED', `The upgrades ran, but the plugin list could not be read afterwards: ${err.message}`);
  }
  for (const r of results) {
    const row = after ? after.find((x) => packageOf(x) === r.name) : null;
    r.loadedVersion = row && row.state === 'loaded' ? row.version : null;
    r.nowState = row ? row.state : null;
  }

  const failed = results.filter((r) => r.state === 'failed');
  const data = { plugins: results, skipped: plan.skipped, upgraded: results.length - failed.length, failed: failed.length };
  if (!o.json) {
    for (const r of failed) {
      if (r.loadedVersion) o.line(`  ${r.name} is still running ${r.loadedVersion}.`);
    }
    o.line('');
  }
  if (failed.length) {
    throw new CliError(
      'ERROR',
      failed.length === results.length
        ? `${failed.length === 1 ? 'The upgrade' : `All ${failed.length} upgrades`} failed: ${failed.map((r) => `${r.name}: ${r.error}`).join('; ')}`
        : `${failed.length} of ${results.length} upgrades failed: ${failed.map((r) => `${r.name}: ${r.error}`).join('; ')}`,
      {
        hint: 'A failed upgrade keeps the version that was installed. "quilltap plugins ls" shows what is loaded.',
        details: data,
      },
    );
  }
  return data;
}

const handlers = {
  ls: lsPlugins,
  check: checkPlugins,
  upgrade: upgradePlugins,
};

module.exports = { handlers, pluginRows, judgeUpdate, findPlugin, versionOrder };
