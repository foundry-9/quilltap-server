'use strict';

/**
 * `quilltap plugins`: the plugin author's kit (refactor-4-17-plugin-contract.md
 * §5.10).
 *
 * - `create <kind> [dir] [--name x]` writes a new contract-1 plugin.
 * - `validate [dir]` holds a plugin folder to what Quilltap will ask of it.
 * - `link [dir] [--force]` validates, then links the folder into an
 *   instance's development folder (`<instance>/plugins/dev/`, the one plugin
 *   folder where links are followed) and, when that instance's server is
 *   running, asks it to reload its plugins.
 * - `unlink <name>` removes such a link and reloads likewise.
 *
 * The check, the templates and the names come from the server's own code,
 * bundled into ./plugin-kit.generated.js (lib/cli-core/plugins/ in the server
 * repository, by scripts/build-cli-core.mjs). The check loads a plugin through
 * the host's module loader, lending it the SDK from a Quilltap checkout or
 * from the plugin's own node_modules.
 *
 * Handlers print their text through the CLI's sink and return their data;
 * failures are CliErrors (lib/cli/errors.js).
 *
 * @module quilltap/lib/plugin-commands
 */

const fs = require('fs');
const path = require('path');

const { out } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');
const { palette } = require('./cli/colour');

const c = palette(process.stdout);

/** The kit, loaded when a plugins command runs. */
function kit() {
  return require('./plugin-kit.generated');
}

/** How long a reload request may take: a reload rescans and re-requires every plugin. */
const RELOAD_TIMEOUT_MS = 60_000;

// ============================================================================
// CREATE
// ============================================================================

/**
 * Write a new plugin of `kind` into `dir` (default `./<name>`). The name is
 * `--name`, else taken from the folder's name, else `qtap-plugin-my-<kind>`.
 * Refuses a folder that exists and is not empty (DEST_EXISTS, 7). `data`:
 * `{ kind, name, dir, files }`.
 */
function createPlugin({ kind, dir, name }, cwd = process.cwd()) {
  const k = kit();
  const o = out();
  if (!kind) {
    throw new CliUsageError('MISSING_ARGUMENT', `create needs the kind of plugin: ${k.PLUGIN_KINDS.join(', ')}.\nUsage: quilltap plugins create <kind> [dir] [--name <name>]`);
  }
  if (!k.PLUGIN_KINDS.includes(kind)) {
    throw new CliUsageError('BAD_VALUE', `"${kind}" is not a kind of plugin create can write.`, {
      hint: `Choose one of: ${k.PLUGIN_KINDS.join(', ')}.`,
    });
  }

  let pluginName = name;
  if (pluginName !== undefined) {
    if (!k.isPluginName(pluginName)) {
      throw new CliUsageError('BAD_VALUE', `"${pluginName}" is not a plugin name.`, {
        hint: 'A plugin name is qtap-plugin-<words> or @scope/qtap-plugin-<words>, lower-case words joined by hyphens.',
      });
    }
  } else if (dir) {
    pluginName = k.pluginNameFromFolder(path.basename(path.resolve(cwd, dir)));
    if (!pluginName) {
      throw new CliUsageError('BAD_VALUE', `No plugin name can be made from the folder name "${path.basename(dir)}".`, {
        hint: 'Pass --name qtap-plugin-<words>.',
      });
    }
  } else {
    pluginName = `qtap-plugin-my-${kind}`;
  }

  const target = path.resolve(cwd, dir || pluginName.replace(/^@[a-z0-9-]+\//, ''));
  const shown = path.relative(cwd, target) || '.';
  if (fs.existsSync(target)) {
    if (!fs.statSync(target).isDirectory() || fs.readdirSync(target).length > 0) {
      throw new CliError('DEST_EXISTS', `${shown} already exists and is not an empty folder; choose another folder or move it aside.`);
    }
  }

  const files = k.pluginTemplateFiles({ kind, name: pluginName });
  for (const file of files) {
    const filePath = path.join(target, file.path);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, file.text, 'utf8');
  }

  o.line(`\n${c.green}Created${c.reset} ${c.bold}${pluginName}${c.reset} (${kind}) in ${shown}\n`);
  o.line(`${c.bold}Next steps:${c.reset}`);
  o.line(`  cd ${shown}`);
  o.line('  npm install');
  o.line('  npm test                                 # builds, then tests the bundle');
  o.line('  quilltap plugins validate .');
  o.line('  quilltap plugins link . --instance <name>');
  o.line('');
  return { kind, name: pluginName, dir: target, files: files.map((f) => f.path) };
}

// ============================================================================
// VALIDATE
// ============================================================================

/** Print a check report. */
function printReport(report) {
  const o = out();
  o.line(`\n${c.bold}Checking:${c.reset} ${report.dir}\n`);
  if (report.name) o.line(`  Plugin:       ${report.name}${report.version ? ` ${report.version}` : ''}`);
  if (report.capabilities.length) o.line(`  Capabilities: ${report.capabilities.join(', ')}`);
  if (report.contract !== null || report.sdkVersion) {
    o.line(`  Built for:    contract ${report.contract ?? '(none)'}, @quilltap/plugin-sdk ${report.sdkVersion ?? '(none)'}`);
  }
  if (report.sdk) {
    o.line(`  Checked with: @quilltap/plugin-sdk ${report.sdk.version} (${report.sdk.source === 'checkout' ? 'this Quilltap checkout' : "the plugin's node_modules"})`);
  }
  for (const tool of report.tools) {
    o.line(`  Tool:         ${tool.name} (${tool.effect || 'no declared effect: counts as write'})`);
  }
  const perms = report.permissions;
  if (perms) {
    const parts = [];
    for (const key of ['network', 'fileSystem', 'environment']) {
      if (Array.isArray(perms[key]) && perms[key].length) parts.push(`${key}: ${perms[key].join(', ')}`);
    }
    if (perms.database) parts.push('database');
    if (perms.userData) parts.push('user data');
    o.line(`  Permissions:  ${parts.length ? parts.join('; ') : 'none declared'} (declared only: not shown in the app, not enforced)`);
  }
  o.line('');
  for (const e of report.errors) o.line(`  ${c.red}error${c.reset}    ${e.message}${e.path ? `  ${c.dim}(${e.path})${c.reset}` : ''}`);
  for (const w of report.warnings) o.line(`  ${c.yellow}warning${c.reset}  ${w.message}${w.path ? `  ${c.dim}(${w.path})${c.reset}` : ''}`);
  if (report.output.length) {
    o.line(`  ${c.dim}The plugin printed ${report.output.length} line${report.output.length === 1 ? '' : 's'} while it was checked (in data.output under --json).${c.reset}`);
  }
  o.line(report.valid
    ? `  ${c.green}Valid${c.reset}${report.warnings.length ? ` with ${report.warnings.length} warning${report.warnings.length === 1 ? '' : 's'}` : ''}\n`
    : `  ${c.red}Not valid${c.reset}: ${report.errors.length} error${report.errors.length === 1 ? '' : 's'}\n`);
}

/** The PROBLEMS_FOUND (8) failure for an invalid plugin, with the report as its details. */
function problemsFound(report, prefix = '') {
  const n = report.errors.length;
  return new CliError('PROBLEMS_FOUND', `${prefix}${report.name || 'The plugin'} is not valid (${n} error${n === 1 ? '' : 's'}).`, {
    details: report,
  });
}

/** Check the plugin in `dir`; NOT_FOUND (3) when nothing is there. */
async function checkFolder(dir) {
  const resolved = path.resolve(dir);
  if (!fs.existsSync(resolved)) {
    throw new CliError('NOT_FOUND', `No plugin folder at ${resolved}.`);
  }
  return kit().checkPlugin(resolved);
}

/** `plugins validate [dir]`: the report, or PROBLEMS_FOUND (8) with it. */
async function validatePlugin(dir) {
  const report = await checkFolder(dir);
  printReport(report);
  if (!report.valid) throw problemsFound(report);
  return report;
}

// ============================================================================
// THE SERVER'S RELOAD
// ============================================================================

/**
 * What the reload report says after each command: the verb its failures begin
 * with, what a restart would do, and what no running server means (#600).
 */
const RELOAD_WORDS = {
  link: { done: 'Linked', restart: 'Restart Quilltap to load the plugin.', nextStart: 'the plugin loads at its next start' },
  unlink: { done: 'Unlinked', restart: 'Restart Quilltap to unload the plugin.', nextStart: 'the plugin is not loaded at its next start' },
};

/**
 * Ask the instance's running server to reload its plugins. The server is the
 * one --server-url, QUILLTAP_URL or --port names, else the one the instance's
 * lock records as running, checked by the CLI's server client; with none of
 * them, nothing is asked and the change takes effect at the next start. A
 * server that cannot be reached or is not the instance's, and a failed
 * request, are warnings: the link (or unlink) itself is done.
 *
 * `mode` says which command asked. After a link the plugin should be among
 * the reloaded plugins (absent is the NOT_LOADED warning); after an unlink it
 * should not (absent is success, present is the STILL_LOADED warning).
 *
 * @param {'link'|'unlink'} [mode='link']
 * @returns {{ state: 'reloaded'|'not-running'|'failed', url: string|null,
 *   plugin: object|null, errors: string[], message: string|null }}
 */
async function reloadServer(ctx, resolved, pluginName, mode = 'link') {
  const o = out();
  const words = RELOAD_WORDS[mode];
  const { locateServer } = require('./cli/server-client');
  if (!locateServer(ctx.globals, resolved).baseUrl) {
    o.line(`  No server is running for this instance; ${words.nextStart}.`);
    return { state: 'not-running', url: null, plugin: null, errors: [], message: null };
  }

  const failed = (url, message) => {
    o.warn('RELOAD_FAILED', message);
    return { state: 'failed', url, plugin: null, errors: [], message };
  };

  const route = '/api/v1/plugins?action=reload';
  let client;
  let res;
  try {
    client = await ctx.server({ need: 'always' });
    res = await client.send('POST', route, { body: {}, timeoutMs: RELOAD_TIMEOUT_MS });
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    const what = mode === 'unlink' ? 'the server did not reload' : 'the server did not reload it';
    return failed(client ? client.url(route) : null, `${words.done}, but ${what}: ${err.message} ${words.restart}`);
  }
  const url = client.url(route);
  if (!res.ok) {
    const hint = res.status === 400 && /action/i.test(res.text || '')
      ? ' (is the server older than this CLI?)'
      : '';
    return failed(url, `${words.done}, but the server refused the reload with HTTP ${res.status}${hint}. ${words.restart}`);
  }

  const body = res.body || {};
  const plugin = (Array.isArray(body.plugins) ? body.plugins : []).find((p) => p && p.name === pluginName) || null;
  const errors = [
    ...(Array.isArray(body.errors) ? body.errors : []).filter((e) => e && e.plugin === pluginName).map((e) => String(e.error)),
    ...(plugin && Array.isArray(plugin.registryErrors) ? plugin.registryErrors.map(String) : []),
  ];
  if (mode === 'unlink') {
    if (plugin) {
      o.warn('STILL_LOADED', `The server reloaded its plugins, but still loads ${pluginName} (${plugin.source}); another copy of it may be installed.`);
    } else {
      o.line(`  ${c.green}Reloaded${c.reset}: the server at ${client.baseUrl} no longer loads ${pluginName}.`);
    }
  } else if (!plugin) {
    o.warn('NOT_LOADED', `The server reloaded its plugins, but ${pluginName} is not among them; see its log for why.`);
  } else if (errors.length) {
    o.warn('LOAD_ERRORS', `${pluginName} reloaded with errors: ${errors.join('; ')}`);
  } else {
    o.line(`  ${c.green}Reloaded${c.reset}: the server at ${client.baseUrl} loaded ${pluginName} (${plugin.source}, ${plugin.enabled ? 'on' : 'off: turn it on under Settings > Plugins'}).`);
  }
  return { state: 'reloaded', url, plugin, errors, message: null };
}

// ============================================================================
// LINK AND UNLINK
// ============================================================================

/**
 * The instance's development plugins folder. The instance itself must exist
 * (NOT_FOUND, 3): a mistyped --data-dir must not grow a plugins folder.
 */
function devPluginsDir(resolved) {
  if (!fs.existsSync(resolved.root) || !fs.statSync(resolved.root).isDirectory()) {
    throw new CliError('NOT_FOUND', `No Quilltap instance folder at ${resolved.root}.`, {
      hint: 'Name an instance with --instance, or its folder with --data-dir.',
    });
  }
  return path.join(resolved.root, 'plugins', 'dev');
}

/** What is at `p`: null, `{ link: target }` for a symlink, or `{ link: null }` for anything else. */
function entryAt(p) {
  let stat;
  try {
    stat = fs.lstatSync(p);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  if (!stat.isSymbolicLink()) return { link: null };
  return { link: path.resolve(path.dirname(p), fs.readlinkSync(p)) };
}

/** A path's real location, or the path itself when it does not resolve (a dangling link's target). */
function realOrSelf(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * `plugins link [dir] [--force]`. Validates (PROBLEMS_FOUND, 8, links
 * nothing), then makes `<instance>/plugins/dev/<name>` a link to the folder.
 * A link already there to the same folder is kept; one to another folder is
 * replaced only with --force (which needs --write: it overwrites); anything
 * that is not a link is never touched (DEST_EXISTS, 7). Then reloads. With
 * --dry-run it shows the link and makes, replaces and reloads nothing.
 */
async function linkPlugin(input, ctx) {
  const o = out();
  const dir = input.args[0] || '.';
  const force = Boolean(input.flags.force);
  const report = await checkFolder(dir);
  if (!report.valid) {
    printReport(report);
    throw problemsFound(report, 'Not linked: ');
  }
  for (const w of report.warnings) o.warn(w.code, w.message);

  const resolved = ctx.instance();
  const devDir = devPluginsDir(resolved);
  const linkPath = path.join(devDir, kit().pluginFolderName(report.name));
  const target = fs.realpathSync(report.dir);
  const existing = entryAt(linkPath);

  if (existing && existing.link === null) {
    throw new CliError('DEST_EXISTS', `${linkPath} exists and is not a link; the CLI never replaces it. Move it aside and link again.`);
  }
  const alreadyLinked = Boolean(existing && realOrSelf(existing.link) === target);
  const replaces = existing && !alreadyLinked ? existing.link : null;
  if (replaces && !force) {
    throw new CliError('DEST_EXISTS', `${linkPath} already links to ${replaces}.`, {
      hint: `Pass --force --write to point it at ${target} instead.`,
    });
  }

  const preview = { name: report.name, dir: target, link: linkPath, instance: resolved.root, replaces, alreadyLinked };
  // --force asks (it overwrites); --dry-run previews, with or without it.
  if (force || ctx.flags['dry-run']) {
    o.line(`\n${c.bold}${alreadyLinked ? 'Already linked' : 'Link'}${c.reset} ${linkPath}\n  -> ${target}${replaces ? `\n  replacing the link to ${replaces}` : ''}\n`);
    if (!(await ctx.confirmWrite(preview))) return ctx.dryRun(preview);
  }

  if (!alreadyLinked) {
    fs.mkdirSync(devDir, { recursive: true });
    if (replaces) fs.unlinkSync(linkPath);
    fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  }
  o.line(alreadyLinked
    ? `\n${c.green}Already linked${c.reset}: ${linkPath} -> ${target}`
    : `\n${c.green}Linked${c.reset} ${report.name}: ${linkPath} -> ${target}`);

  const reload = await reloadServer(ctx, resolved, report.name);
  o.line('');
  return { ...preview, replaced: Boolean(replaces), reload, warnings: report.warnings };
}

/**
 * `plugins unlink <name>`: remove the instance's development link for a
 * plugin, then reload. Only a link is removed, never a folder (CONFLICT, 7);
 * the plugin's own folder is untouched.
 */
async function unlinkPlugin(input, ctx) {
  const o = out();
  const name = input.args[0];
  if (!name) throw new CliUsageError('MISSING_ARGUMENT', 'unlink needs the plugin name.\nUsage: quilltap plugins unlink <name>');
  if (!kit().isPluginName(name)) {
    throw new CliUsageError('BAD_VALUE', `"${name}" is not a plugin name.`, {
      hint: 'Give the name from the plugin\'s manifest.json, such as qtap-plugin-word-count.',
    });
  }
  const resolved = ctx.instance();
  const linkPath = path.join(devPluginsDir(resolved), kit().pluginFolderName(name));
  const existing = entryAt(linkPath);
  if (!existing) throw new CliError('NOT_FOUND', `${name} is not linked into this instance (nothing at ${linkPath}).`);
  if (existing.link === null) {
    throw new CliError('CONFLICT', `${linkPath} is not a link; the CLI removes only links it could have made. Remove it by hand.`);
  }
  fs.unlinkSync(linkPath);
  o.line(`\n${c.green}Unlinked${c.reset} ${name}: removed ${linkPath} (it pointed to ${existing.link})`);
  const reload = await reloadServer(ctx, resolved, name, 'unlink');
  o.line('');
  return { name, link: linkPath, target: existing.link, instance: resolved.root, reload };
}

// ============================================================================
// HANDLERS
// ============================================================================

const handlers = {
  create: async (input) => createPlugin({ kind: input.args[0], dir: input.args[1], name: input.flags.name }),
  validate: async (input) => validatePlugin(input.args[0] || '.'),
  link: linkPlugin,
  unlink: unlinkPlugin,
};

module.exports = { handlers, createPlugin, reloadServer };
