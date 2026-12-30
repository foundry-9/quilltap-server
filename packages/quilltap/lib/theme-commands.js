#!/usr/bin/env node
'use strict';

/**
 * Theme CLI Commands
 *
 * Handles theme management from the command line:
 * - list: Show installed themes
 * - install: Install a .qtap-theme bundle
 * - uninstall: Remove a bundle theme
 * - validate: Check a .qtap-theme file or a bundle directory
 * - export: Export a theme as .qtap-theme
 *
 * Bundles are validated, extracted and packed by the app's own theme engine,
 * bundled into ./theme-engine.generated.js (scripts/build-cli-theme-engine.mjs
 * in the server repository), and the list of theme registries is read and
 * written by it (lib/themes/theme-files.ts there). Only version 2 bundles are
 * accepted; one made for an earlier Quilltap is refused by every command that
 * takes a bundle.
 *
 * Output goes through the CLI's sink (lib/cli/output.js): each command prints
 * its text report and returns its data, which `--json` wraps in the envelope.
 * Failures are CliErrors (lib/cli/errors.js); the code picks the exit status.
 *
 * @module quilltap/lib/theme-commands
 */

const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const engine = require('./theme-engine.generated');
const { out } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');
const { locateServer, LONG_TIMEOUT_MS } = require('./cli/server-client');

// ============================================================================
// COLOR HELPERS
// ============================================================================

// Escapes for stdout; each is empty when the stream may not carry colour
// (and always under --json, where the dispatcher turns colour off).
const { palette } = require('./cli/colour');
const c = palette(process.stdout);

// ============================================================================
// PATH RESOLUTION
// ============================================================================

function getThemesDir(instanceRoot) {
  return path.join(instanceRoot, 'themes');
}

// ============================================================================
// INDEX MANAGEMENT
// ============================================================================

function cliErrorFromStore(err) {
  return new CliError(err.code === 'CONTENDED' ? 'CONFLICT' : 'ERROR', err.message, { hint: `The file is ${err.path}` });
}

/**
 * If a server can be located for this instance (by --server-url, QUILLTAP_URL,
 * --port, or a live instance lock), connect with `need: 'always'` so any
 * failure to reach or confirm it stops the command rather than falling back to
 * writing files beside the server. Returns null only when no server is located.
 */
async function runningServerClient(ctx, resolved, why) {
  if (!ctx) return null;
  const located = locateServer(ctx.globals, resolved);
  if (!located.baseUrl) {
    // A held lock with no address is still a server: writing beside it is
    // what this door exists to prevent.
    const state = located.lock && located.lock.state;
    if (state === 'active' || state === 'suspect') {
      throw new CliError('CONFLICT',
        `Quilltap appears to be running for this instance, but ${located.reason}. ${why}`,
        { hint: 'Give its address with --port or --server-url, or stop Quilltap and run the command again.' });
    }
    return null;
  }
  return ctx.server({ need: 'always', why });
}

async function withThemeIndex(instanceRoot, work) {
  try {
    return await work(engine.themeIndexStore(getThemesDir(instanceRoot)));
  } catch (err) {
    if (!(err instanceof engine.JsonStoreError)) throw err;
    throw cliErrorFromStore(err);
  }
}

// ============================================================================
// BUNDLE HELPERS
// ============================================================================

const THEME_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

/** The install directory for a theme id, or null when the id is not one. */
function installPathFor(themeId, dataDir) {
  if (typeof themeId !== 'string' || !THEME_ID_PATTERN.test(themeId)) return null;
  return path.join(getThemesDir(dataDir), themeId);
}

/**
 * The bundle a person named, as an absolute path. A web address is refused:
 * resolved as a path, it would be looked for under the current folder.
 */
function localPath(source, command) {
  if (/^https?:\/\//i.test(source)) {
    throw new CliUsageError('BAD_VALUE', `${command} takes a .qtap-theme file, not a web address. Download the file first, then give its path.`);
  }
  return path.resolve(source);
}

/** Whether anything is at `p`. */
async function exists(p) {
  try {
    await fsp.stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Validate a .qtap-theme file or a bundle directory with the theme engine. */
async function validateSource(sourcePath) {
  let stat;
  try {
    stat = await fsp.stat(sourcePath);
  } catch {
    return { valid: false, missing: true, errors: ['Bundle file not found or not readable'], warnings: [], fileCount: 0, totalSize: 0 };
  }
  return stat.isDirectory() ? engine.validateThemeDirectory(sourcePath) : engine.validateThemeBundle(sourcePath);
}

/** A validation result as `data`: the engine's result with every field present. */
function validationData(result) {
  return {
    valid: Boolean(result.valid),
    refused: Boolean(result.refused),
    manifest: result.manifest || null,
    fileCount: result.fileCount || 0,
    totalSize: result.totalSize || 0,
    errors: result.errors || [],
    warnings: result.warnings || [],
  };
}

function printProblems(result, indent) {
  const o = out();
  for (const error of result.errors) o.line(`${indent}${c.red}Error:${c.reset} ${error}`);
  if (result.refused) o.line(`${indent}${c.dim}Only version ${engine.CURRENT_THEME_FORMAT_VERSION} theme bundles are accepted.${c.reset}`);
}

/**
 * The bundle's own warnings, part of the validation report (stdout, as the
 * errors above); in `data` they are the report's `warnings`.
 */
function printWarnings(result, indent) {
  if (!result.warnings || result.warnings.length === 0) return;
  const o = out();
  o.line('');
  for (const warning of result.warnings) o.line(`${indent}${c.yellow}Warning:${c.reset} ${warning}`);
}

function authorName(author) {
  if (!author) return '';
  return typeof author === 'string' ? author : author.name || '';
}

/** The PROBLEMS_FOUND error for a bundle that failed validation. */
function problemsFound(summary, details) {
  return new CliError('PROBLEMS_FOUND', summary, { details });
}

const BUSY_THEME_HINT = 'Another quilltap themes command, or Quilltap starting up, is working on this theme. Try again in a moment.';

// ============================================================================
// COMMANDS
// ============================================================================

/**
 * List installed themes.
 * `data`: `[{ id, name, version, source, installedAt, description }]`.
 */
async function listThemes(dataDir) {
  const o = out();
  const themesDir = getThemesDir(dataDir);
  const index = await withThemeIndex(dataDir, (store) => store.read());
  const rows = [];

  o.line(`\n${c.bold}Installed Theme Bundles${c.reset}\n`);

  if (index.themes.length === 0) {
    o.line(`  ${c.dim}No theme bundles installed.${c.reset}`);
    o.line(`  ${c.dim}Use "quilltap themes install <file>" to install a .qtap-theme bundle.${c.reset}`);
    o.line('');
    return rows;
  }

  for (const entry of index.themes) {
    const themeDir = path.join(themesDir, entry.id);
    const themeJsonPath = path.join(themeDir, 'theme.json');

    let name = entry.id;
    let description = '';
    let version = entry.version;
    let source = entry.source || 'file';

    try {
      const manifest = JSON.parse(await fsp.readFile(themeJsonPath, 'utf-8'));
      name = manifest.name || entry.id;
      description = manifest.description || '';
      version = manifest.version || entry.version;
    } catch {
      // Use index data
    }

    rows.push({
      id: entry.id,
      name,
      version: version === undefined ? null : version,
      source,
      installedAt: entry.installedAt || null,
      description,
    });

    const installedDate = entry.installedAt
      ? new Date(entry.installedAt).toLocaleDateString()
      : 'unknown';

    o.line(`  ${c.bold}${name}${c.reset} ${c.dim}(${entry.id})${c.reset}`);
    o.line(`    Version: ${version}  Source: ${source}  Installed: ${installedDate}`);
    if (description) {
      o.line(`    ${c.dim}${description.substring(0, 80)}${description.length > 80 ? '...' : ''}${c.reset}`);
    }
    o.line('');
  }
  return rows;
}

/**
 * Validate a .qtap-theme file or a bundle directory.
 * `data`: `{ path, valid, refused, manifest, fileCount, totalSize, errors,
 * warnings }`. A missing path is NOT_FOUND (3); an invalid bundle is
 * PROBLEMS_FOUND (8) with that record as `details`.
 */
async function validateTheme(filePath) {
  const o = out();
  const resolvedPath = localPath(filePath, 'themes validate');

  const result = await validateSource(resolvedPath);
  const data = { path: resolvedPath, ...validationData(result) };

  // Nothing at the path: one error, on stderr (no report to print).
  if (result.missing) {
    throw new CliError('NOT_FOUND', `No theme bundle at ${resolvedPath}.`, { details: data });
  }

  o.line(`\n${c.bold}Validating:${c.reset} ${resolvedPath}\n`);

  if (result.valid) {
    o.line(`  ${c.green}Valid${c.reset} version ${engine.CURRENT_THEME_FORMAT_VERSION} theme bundle\n`);
    if (result.manifest) {
      const author = authorName(result.manifest.author);
      o.line(`  Name:        ${result.manifest.name}`);
      o.line(`  ID:          ${result.manifest.id}`);
      o.line(`  Version:     ${result.manifest.version}`);
      o.line(`  Dark Mode:   ${result.manifest.supportsDarkMode ? 'Yes' : 'No'}`);
      if (author) o.line(`  Author:      ${author}`);
      if (result.manifest.description) {
        o.line(`  Description: ${result.manifest.description.substring(0, 60)}${result.manifest.description.length > 60 ? '...' : ''}`);
      }
    }
    o.line(`  Files:       ${result.fileCount}`);
    o.line(`  Size:        ${(result.totalSize / 1024).toFixed(1)} KB`);
  } else {
    o.line(`  ${c.red}Invalid${c.reset} theme bundle\n`);
    printProblems(result, '  ');
  }

  printWarnings(result, '  ');
  o.line('');

  if (!result.valid) {
    const n = data.errors.length;
    throw problemsFound(`The theme bundle is not valid (${n} error${n === 1 ? '' : 's'}).`, data);
  }
  return data;
}

/**
 * Install a .qtap-theme file.
 * `data`: `{ id, name, version, path, warnings }`.
 */
async function installTheme(source, dataDir, ctx) {
  const o = out();
  const resolvedSource = localPath(source, 'themes install');

  o.line(`\n${c.bold}Installing theme from:${c.reset} ${resolvedSource}\n`);

  const missing = !(await exists(resolvedSource));
  const validation = await engine.validateThemeBundle(resolvedSource);
  if (!validation.valid || !validation.manifest) {
    o.line(`  ${c.red}Validation failed:${c.reset}`);
    printProblems(validation, '    ');
    o.line('');
    const details = { path: resolvedSource, ...validationData(validation) };
    if (missing) throw new CliError('NOT_FOUND', `No theme bundle at ${resolvedSource}.`, { details });
    throw problemsFound('The theme bundle did not pass validation; nothing was installed.', details);
  }

  const client = await runningServerClient(
    ctx,
    ctx ? ctx.instance() : null,
    'When Quilltap is running, themes are installed through the server so they take effect at once.',
  );

  let themeId;
  let version;
  let installPath;
  let name = validation.manifest.name;

  if (client) {
    const bytes = await fsp.readFile(resolvedSource);
    const form = new FormData();
    form.append('theme', new File([bytes], path.basename(resolvedSource), { type: 'application/zip' }));
    const body = await client.request('POST', '/api/v1/themes?action=install', {
      body: form,
      timeoutMs: LONG_TIMEOUT_MS,
      action: 'install',
    });
    themeId = (body && body.themeId) || validation.manifest.id;
    version = (body && body.version) || validation.manifest.version;
    installPath = path.join(getThemesDir(dataDir), themeId);
  } else {
    const result = await engine.installThemeBundleIntoDir(getThemesDir(dataDir), resolvedSource, { kind: 'file' });
    if (!result.ok) {
      if (result.busy) {
        throw new CliError('CONFLICT', result.error, { hint: BUSY_THEME_HINT });
      }
      if (result.storeError) {
        throw cliErrorFromStore(result.storeError);
      }
      if (result.error) {
        throw new CliError('ERROR', `Installation failed: ${result.error}`);
      }
      o.line(`  ${c.red}Validation failed:${c.reset}`);
      printProblems(result.validation, '    ');
      o.line('');
      const details = { path: resolvedSource, ...validationData(result.validation) };
      throw problemsFound('The theme bundle did not pass validation; nothing was installed.', details);
    }
    themeId = result.manifest.id;
    version = result.manifest.version;
    installPath = result.installPath;
    name = result.manifest.name;
  }

  o.line(`  ${c.green}Installed successfully${c.reset}`);
  o.line(`  Theme: ${name} (${themeId}) v${version}`);
  o.line(`  Path:  ${installPath}`);
  printWarnings(validation, '  ');
  o.line('');
  return {
    id: themeId,
    name,
    version,
    path: installPath,
    warnings: validation.warnings || [],
  };
}

/**
 * Uninstall a theme bundle.
 * `data`: `{ id, path }`. An id with no install (or one that is no theme id)
 * is NOT_FOUND (3).
 */
async function uninstallTheme(themeId, dataDir, ctx) {
  const o = out();

  o.line(`\n${c.bold}Uninstalling theme:${c.reset} ${themeId}\n`);

  const installPath = installPathFor(themeId, dataDir);
  if (!installPath || !(await exists(installPath))) {
    throw new CliError('NOT_FOUND', `Theme "${themeId}" not found.`);
  }

  const client = await runningServerClient(
    ctx,
    ctx ? ctx.instance() : null,
    'When Quilltap is running, themes are uninstalled through the server so it unloads them at once.',
  );

  let finalPath = installPath;
  if (client) {
    await client.request('DELETE', `/api/v1/themes/${encodeURIComponent(themeId)}`);
  } else {
    const result = await engine.uninstallThemeFromDir(getThemesDir(dataDir), themeId);
    if (!result.ok) {
      if (result.notFound) {
        throw new CliError('NOT_FOUND', `Theme "${themeId}" not found.`);
      }
      if (result.busy) {
        throw new CliError('CONFLICT', result.error, { hint: BUSY_THEME_HINT });
      }
      if (result.storeError) {
        throw cliErrorFromStore(result.storeError);
      }
      throw new CliError('ERROR', `Uninstall failed: ${result.error}`);
    }
    finalPath = result.path;
  }

  o.line(`  ${c.green}Uninstalled successfully.${c.reset}`);
  o.line('');
  return { id: themeId, path: finalPath };
}

/**
 * Export an installed theme as a .qtap-theme bundle. The installed directory
 * is validated first; a theme made for an earlier Quilltap is refused
 * (PROBLEMS_FOUND, 8). `data`: `{ id, output }`.
 */
async function exportTheme(themeId, outputPath, dataDir) {
  const o = out();
  const themesDir = getThemesDir(dataDir);
  const themePath = installPathFor(themeId, dataDir);

  o.line(`\n${c.bold}Exporting theme:${c.reset} ${themeId}\n`);

  if (!themePath || !(await exists(path.join(themePath, 'theme.json')))) {
    throw new CliError('NOT_FOUND', `Theme "${themeId}" not found in ${themesDir}.`);
  }

  const validation = await engine.validateThemeDirectory(themePath);
  if (!validation.valid) {
    o.line(`  ${c.red}Not exported:${c.reset}`);
    printProblems(validation, '    ');
    o.line('');
    throw problemsFound(`Theme "${themeId}" did not pass validation; nothing was exported.`,
      { path: themePath, ...validationData(validation) });
  }

  const resolvedOutput = path.resolve(outputPath || `${themeId}.qtap-theme`);
  try {
    await engine.packThemeDirectory(themePath, resolvedOutput);
  } catch (err) {
    throw new CliError('ERROR', `Export failed: ${err.message}`);
  }
  o.line(`  ${c.green}Exported successfully${c.reset}`);
  o.line(`  Output: ${resolvedOutput}`);
  o.line('');
  return { id: themeId, output: resolvedOutput };
}

// ============================================================================
// SOURCES / REGISTRY HELPERS
// ============================================================================

/** The official registry's public key, from the variables the server reads it from (lib/themes/crypto.ts). */
function officialRegistryKey() {
  return process.env.QTAP_OFFICIAL_REGISTRY_PUBLIC_KEY ?? process.env.QUILLTAP_OFFICIAL_REGISTRY_PUBLIC_KEY;
}

/**
 * Run `work` on the instance's list of registries (`sources.json`), which the
 * engine reads and writes for the CLI as it does for the server. A list that
 * cannot be read or saved is an error that names the file; it is never taken
 * for an empty one. While there is no list yet, it starts as the server's does.
 */
async function withSources(dataDir, work) {
  try {
    return await work(engine.themeSourcesStore(getThemesDir(dataDir), engine.startingThemeSources(officialRegistryKey())));
  } catch (err) {
    if (!(err instanceof engine.JsonStoreError)) throw err;
    throw new CliError(err.code === 'CONTENDED' ? 'CONFLICT' : 'ERROR', err.message, { hint: `The file is ${err.path}` });
  }
}

const textOrNull = (value) => (typeof value === 'string' && value !== '' ? value : null);

/**
 * A registry source as `data`: `{ name, url, enabled, publicKey, lastFetched }`.
 * A row removed because it could not be used may lack any of them but the name.
 */
function sourceData(source) {
  return {
    name: source.name,
    url: textOrNull(source.url) || '',
    enabled: source.enabled !== false,
    publicKey: textOrNull(source.publicKey),
    lastFetched: textOrNull(source.lastFetched),
  };
}

/** The "no cached registry data" line, and its warning for the envelope. */
function noRegistryCache() {
  const o = out();
  o.warn('NO_REGISTRY_CACHE', 'No cached registry data. Run "quilltap themes registry refresh" first.', { text: false });
  o.line(`\n  ${c.dim}No cached registry data. Run "quilltap themes registry refresh" first.${c.reset}\n`);
}

/** Read cached themes for every enabled registry through the shared engine cache. */
async function readEnabledCachedThemes(dataDir) {
  const sources = await withSources(dataDir, store => store.read());
  const enabledSources = sources.sources.filter(s => s.enabled !== false);
  const cache = engine.registryCache(getThemesDir(dataDir));
  const found = [];
  let hasCache = false;
  for (const source of enabledSources) {
    const entry = await cache.read(source);
    if (!entry) continue;
    // The cache is shared with the app and stores no "verified" mark: an
    // entry is used only if it verifies under its source's key now.
    try {
      engine.assessRegistryIndex(entry.index, source);
    } catch (err) {
      if (!(err instanceof engine.RegistryVerificationError)) throw err;
      out().warn('REGISTRY_NOT_VERIFIED', `The cached index of "${source.name}" does not verify under its key and is not used.`);
      continue;
    }
    hasCache = true;
    for (const theme of entry.index.themes) {
      found.push({ theme, registry: source.name, registryUrl: source.url });
    }
  }
  return { hasCache, themes: found };
}

// ============================================================================
// REGISTRY COMMANDS
// ============================================================================

/**
 * List configured registries.
 * `data`: `[{ name, url, enabled, publicKey, lastFetched }]`.
 */
async function registryList(dataDir) {
  const o = out();
  const sources = await withSources(dataDir, store => store.read());

  for (const row of sources.unusable) {
    const name = engine.unusableSourceName(row);
    const sentence = engine.unusableSourceSentence(name);
    o.warn('UNUSABLE_REGISTRY', name
      ? `${sentence} Remove it with "quilltap themes registry remove" and add it again.`
      : sentence);
  }

  o.line(`\n${c.bold}Configured Theme Registries${c.reset}\n`);

  if (sources.sources.length === 0) {
    o.line(`  ${c.dim}No registries configured.${c.reset}`);
    o.line(`  ${c.dim}Use "quilltap themes registry add <url>" to add one.${c.reset}`);
    o.line('');
    return [];
  }

  for (const source of sources.sources) {
    const status = source.enabled !== false ? `${c.green}enabled${c.reset}` : `${c.red}disabled${c.reset}`;
    const keyDisplay = source.publicKey
      ? `${source.publicKey.substring(0, 20)}...`
      : `${c.dim}none${c.reset}`;
    const lastFetched = source.lastFetched
      ? new Date(source.lastFetched).toLocaleString()
      : `${c.dim}never${c.reset}`;

    o.line(`  ${c.bold}${source.name}${c.reset}  [${status}]`);
    o.line(`    URL:          ${source.url}`);
    o.line(`    Public Key:   ${keyDisplay}`);
    o.line(`    Last Fetched: ${lastFetched}`);
    o.line('');
  }
  return sources.sources.map(sourceData);
}

/**
 * Add a new registry source.
 * `data`: the source added, `{ name, url, enabled, publicKey, lastFetched }`.
 * A name already taken is CONFLICT (7).
 */
async function registryAdd(url, options, dataDir, ctx) {
  const o = out();
  if (!url) {
    throw new CliUsageError('MISSING_ARGUMENT',
      'registry add requires a URL\nUsage: quilltap themes registry add <url> [--key <pubkey>] [--name <name>]');
  }

  // Derive name from URL hostname if not provided
  let name = options.name;
  if (!name) {
    try {
      const parsed = new URL(url);
      name = parsed.hostname.replace(/\./g, '-');
    } catch {
      name = 'registry-' + Date.now();
    }
  }

  const client = await runningServerClient(
    ctx,
    ctx ? ctx.instance() : null,
    'When Quilltap is running, theme registries are changed through the server.',
  );

  let newSource;
  if (client) {
    const payload = { url, name };
    if (options.key) payload.publicKey = options.key;
    const body = await client.request('POST', '/api/v1/themes?action=add-source', {
      body: payload,
      action: 'add-source',
    });
    newSource = (body && body.source) || { name, url, enabled: true, publicKey: options.key || null, lastFetched: null };
  } else {
    try {
      newSource = await withSources(dataDir, store => engine.addThemeSource(store, { name, url, publicKey: options.key }));
    } catch (err) {
      if (!(err instanceof engine.ThemeSourceError)) throw err;
      if (err.code !== 'NAME_TAKEN') throw new CliUsageError('BAD_VALUE', err.message);
      throw new CliError('CONFLICT', `A registry named "${name}" already exists.`, {
        hint: `Use "quilltap themes registry remove ${name}" first, or choose a different --name.`,
      });
    }
  }

  const added = sourceData(newSource);
  o.line(`\n  ${c.green}Registry added successfully${c.reset}`);
  o.line(`  Name: ${added.name}`);
  o.line(`  URL:  ${added.url}`);
  if (added.publicKey) {
    o.line(`  Key:  ${added.publicKey.substring(0, 20)}...`);
  }
  o.line('');
  return added;
}

/**
 * Remove a registry source by name.
 * `data`: the source removed, `{ name, url, enabled, publicKey, lastFetched }`.
 * An unknown name is NOT_FOUND (3).
 */
async function registryRemove(name, dataDir, ctx) {
  const o = out();
  if (!name) {
    throw new CliUsageError('MISSING_ARGUMENT',
      'registry remove requires a registry name\nUsage: quilltap themes registry remove <name>');
  }

  const client = await runningServerClient(
    ctx,
    ctx ? ctx.instance() : null,
    'When Quilltap is running, theme registries are changed through the server.',
  );

  let removed;
  if (client) {
    const body = await client.request('POST', '/api/v1/themes?action=remove-source', {
      body: { name },
      action: 'remove-source',
    });
    removed = (body && body.source) || { name };
  } else {
    removed = await withSources(dataDir, store => engine.removeThemeSource(store, name));
    if (!removed) {
      throw new CliError('NOT_FOUND', `No registry named "${name}" found.`);
    }

    // Also remove cached index if present
    if (typeof removed.name === 'string' && typeof removed.url === 'string' && removed.url) {
      try {
        await engine.registryCache(getThemesDir(dataDir)).remove({ name: removed.name, url: removed.url });
      } catch {
        // Ignore if cache removal fails
      }
    }
  }

  o.line(`\n  ${c.green}Registry "${name}" removed.${c.reset}\n`);
  return sourceData(removed);
}

/**
 * Refresh all registry indexes. Each enabled registry is fetched in turn; one
 * that fails is reported on its line and the rest carry on. When any failed,
 * the command fails (ERROR, 1) after the others are saved, with the
 * per-registry results as `details`.
 * `data`: `[{ name, url, ok, themeCount, error }]`.
 */
async function registryRefresh(dataDir, ctx) {
  const o = out();
  const client = await runningServerClient(
    ctx,
    ctx ? ctx.instance() : null,
    'When Quilltap is running, theme registries are refreshed through the server.',
  );

  if (client) {
    const body = await client.request('POST', '/api/v1/themes?action=refresh', {
      timeoutMs: LONG_TIMEOUT_MS,
      action: 'refresh',
    });
    if (!body || !Array.isArray(body.registries)) {
      throw new CliError(
        'ERROR',
        'The running Quilltap server is older than this CLI and does not report per-registry refresh results. Update Quilltap or stop it before refreshing registries.',
      );
    }

    const results = body.registries;
    if (results.length === 0) {
      o.line(`\n  ${c.dim}No enabled registries to refresh.${c.reset}\n`);
      return results;
    }

    o.line(`\n${c.bold}Refreshing registries...${c.reset}\n`);
    for (const entry of results) {
      o.write(`  ${entry.name}: `);
      if (entry.ok) {
        o.line(`${c.green}OK${c.reset} (${entry.themeCount} themes)`);
      } else {
        o.line(`${c.red}${entry.error || 'failed'}${c.reset}`);
      }
    }
    o.line('');

    const failed = results.filter(r => !r.ok).length;
    if (failed > 0) {
      throw new CliError('ERROR',
        `${failed} of ${results.length} registr${results.length === 1 ? 'y' : 'ies'} could not be refreshed.`,
        { details: results });
    }
    return results;
  }

  const sources = await withSources(dataDir, store => store.read());
  const cache = engine.registryCache(getThemesDir(dataDir));

  const enabledSources = sources.sources.filter(s => s.enabled !== false);
  const activeUnusable = sources.unusable.filter(row => !row || row.enabled !== false);
  const results = [];
  const fetched = [];

  if (enabledSources.length === 0 && activeUnusable.length === 0) {
    o.line(`\n  ${c.dim}No enabled registries to refresh.${c.reset}\n`);
    return results;
  }

  o.line(`\n${c.bold}Refreshing registries...${c.reset}\n`);

  for (const source of enabledSources) {
    const entry = { name: source.name, url: source.url, ok: false, themeCount: null, error: null };
    results.push(entry);
    o.write(`  ${source.name}: `);
    try {
      const response = await fetch(source.url);
      if (!response.ok) {
        entry.error = `HTTP ${response.status}`;
        o.line(`${c.red}HTTP ${response.status}${c.reset}`);
        continue;
      }

      const text = await response.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        entry.error = 'invalid JSON';
        o.line(`${c.red}invalid JSON${c.reset}`);
        continue;
      }

      const parsed = engine.RegistryIndexSchema.safeParse(data);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const where = issue && issue.path.length ? `${issue.path.join('.')}: ` : '';
        entry.error = `invalid registry format (${where}${issue ? issue.message : 'schema mismatch'})`;
        o.line(`${c.red}${entry.error}${c.reset}`);
        continue;
      }

      // A source with a key must verify before its index replaces the cached
      // copy the app also reads; a failure keeps the older copy.
      try {
        engine.assessRegistryIndex(parsed.data, source);
      } catch (err) {
        if (!(err instanceof engine.RegistryVerificationError)) throw err;
        entry.error = 'the index does not verify under this registry\'s key';
        o.line(`${c.red}${entry.error}${c.reset}`);
        continue;
      }

      const now = new Date().toISOString();
      await cache.write(source, parsed.data, now);
      fetched.push({ name: source.name, url: source.url, at: now });

      entry.ok = true;
      entry.themeCount = parsed.data.themes.length;
      o.line(`${c.green}OK${c.reset} (${parsed.data.themes.length} themes)`);
    } catch (err) {
      entry.error = err.message;
      o.line(`${c.red}${err.message}${c.reset}`);
    }
  }

  for (const row of activeUnusable) {
    const rawName = engine.unusableSourceName(row);
    const displayName = rawName || '(no name)';
    const sentence = engine.unusableSourceSentence(rawName);
    results.push({
      name: displayName,
      url: textOrNull(row && row.url) || '',
      ok: false,
      themeCount: null,
      error: sentence,
    });
    o.line(`  ${displayName}: ${c.red}${sentence}${c.reset}`);
  }

  if (fetched.length > 0) {
    try {
      await withSources(dataDir, store => engine.markThemeSourcesFetched(store, fetched));
    } catch (err) {
      o.warn('FETCH_DATES_NOT_SAVED', `Could not record when registries were fetched: ${err.message}`);
    }
  }

  const owners = [
    ...sources.sources.map(s => ({ name: s.name, url: s.url })),
    ...sources.unusable
      .map(row => {
        const name = engine.unusableSourceName(row);
        const url = textOrNull(row && row.url);
        return name && url ? { name, url } : null;
      })
      .filter(Boolean),
  ];
  await cache.sweep(owners);

  o.line('');

  const failed = results.filter(r => !r.ok).length;
  if (failed > 0) {
    throw new CliError('ERROR',
      `${failed} of ${results.length} registr${results.length === 1 ? 'y' : 'ies'} could not be refreshed.`,
      { details: results });
  }
  return results;
}

/**
 * Search across cached registry indexes.
 * `data`: the matching registry entries, each as the registry lists it plus
 * `registry` (the registry it came from).
 */
async function searchThemes(query, dataDir) {
  const o = out();
  if (!query) {
    throw new CliUsageError('MISSING_ARGUMENT', 'search requires a query\nUsage: quilltap themes search <query>');
  }

  const queryLower = query.toLowerCase();
  const results = [];
  const { hasCache, themes } = await readEnabledCachedThemes(dataDir);

  if (!hasCache) {
    noRegistryCache();
    return results;
  }

  for (const { theme, registry } of themes) {
    const searchable = [
      theme.id || '',
      theme.name || '',
      theme.description || '',
      ...(theme.tags || []),
    ].join(' ').toLowerCase();

    if (searchable.includes(queryLower)) {
      results.push({ ...theme, registry });
    }
  }

  o.line(`\n${c.bold}Search Results for "${query}"${c.reset}\n`);

  if (results.length === 0) {
    o.line(`  ${c.dim}No themes found matching "${query}".${c.reset}\n`);
    return results;
  }

  for (const theme of results) {
    const author = authorName(theme.author) || 'unknown';
    o.line(`  ${c.bold}${theme.name || theme.id}${c.reset} ${c.dim}(${theme.id})${c.reset}`);
    o.line(`    Version: ${theme.version || 'unknown'}  Author: ${author}  Registry: ${theme.registry}`);
    if (theme.description) {
      o.line(`    ${c.dim}${theme.description.substring(0, 80)}${theme.description.length > 80 ? '...' : ''}${c.reset}`);
    }
    o.line('');
  }
  return results;
}

/**
 * Update themes from registry. Each update is downloaded and installed in
 * turn; one that fails is reported on its line and the rest carry on. When
 * any failed, the command fails (ERROR, 1) at the end with the record as
 * `details`. A theme id that is not installed is NOT_FOUND (3).
 * `data`: `{ updates: [{ id, name, from, to, registry, status, error }] }`,
 * `status` one of updated, skipped (no download URL), failed.
 */
async function updateThemes(themeId, dataDir, ctx) {
  const o = out();
  const index = await withThemeIndex(dataDir, (store) => store.read());
  const record = { updates: [] };

  const themesToCheck = themeId
    ? index.themes.filter(t => t.id === themeId)
    : index.themes;

  if (themeId && themesToCheck.length === 0) {
    throw new CliError('NOT_FOUND', `Theme "${themeId}" is not installed.`);
  }

  if (themeId && themesToCheck[0].source !== 'registry') {
    const origin = themesToCheck[0].source === 'url' ? 'a URL' : 'a file';
    o.line(`\n  "${themesToCheck[0].id}" was installed from ${origin}, so it has no registry to update from.\n`);
    return record;
  }

  // Build registry lookup from cached indexes
  const { hasCache, themes } = await readEnabledCachedThemes(dataDir);
  if (!hasCache) {
    noRegistryCache();
    return record;
  }

  // As the app's update check: for each id, the first registry entry this
  // Quilltap can wear, in registry order.
  const registryThemes = {};
  for (const { theme, registry, registryUrl } of themes) {
    if (!theme.id || registryThemes[theme.id] || !engine.isOfferableRegistryTheme(theme)) continue;
    registryThemes[theme.id] = { ...theme, _registry: registry, _registryUrl: registryUrl };
  }

  // Find updates
  const updates = [];

  for (const installed of themesToCheck) {
    const available = registryThemes[installed.id];
    if (available && available.version && engine.isThemeUpdate(installed, available.version)) {
      updates.push({ installed, available });
    }
  }

  if (updates.length === 0) {
    o.line(`\n  ${c.green}All themes are up to date.${c.reset}\n`);
    return record;
  }

  const client = await runningServerClient(
    ctx,
    ctx ? ctx.instance() : null,
    'When Quilltap is running, themes are updated through the server so they take effect at once.',
  );

  o.line(`\n${c.bold}Available Updates${c.reset}\n`);

  for (const { installed, available } of updates) {
    const item = {
      id: installed.id,
      name: available.name || installed.id,
      from: installed.version === undefined ? null : installed.version,
      to: available.version,
      registry: available._registry,
      status: 'failed',
      error: null,
    };
    record.updates.push(item);

    o.line(`  ${c.bold}${available.name || installed.id}${c.reset}`);
    o.line(`    ${installed.version} -> ${c.green}${available.version}${c.reset}`);

    if (client) {
      try {
        const body = await client.request('POST', '/api/v1/themes?action=install-registry', {
          body: { themeId: installed.id, registryUrl: available._registryUrl },
          timeoutMs: LONG_TIMEOUT_MS,
          action: 'install-registry',
        });
        const installedVersion = (body && body.version) || available.version;
        o.write(`    Downloading... `);
        o.line(`${c.green}OK${c.reset}`);
        o.write(`    Installing... `);
        item.status = 'updated';
        item.to = installedVersion;
        o.line(`${c.green}OK${c.reset} (v${installedVersion})`);
      } catch (err) {
        if (err instanceof CliError && (err.exitCode === 6 || err.exitCode === 5 || (err.details && err.details.status >= 500))) {
          // The server is gone or failing: stop, and say what was already
          // updated, so the caller knows which themes changed.
          item.error = err.message;
          err.details = { ...(err.details || {}), updates: record.updates };
          throw err;
        }
        item.error = err.message;
        o.line(`    ${c.red}${err.message}${c.reset}`);
      }
      o.line('');
      continue;
    }

    if (!available.downloadUrl) {
      item.status = 'skipped';
      item.error = 'No download URL available';
      o.line(`    ${c.yellow}No download URL available, skipping.${c.reset}`);
      o.line('');
      continue;
    }

    o.write(`    Downloading... `);
    try {
      const response = await fetch(available.downloadUrl);
      if (!response.ok) {
        item.error = `HTTP ${response.status}`;
        o.line(`${c.red}HTTP ${response.status}${c.reset}`);
        continue;
      }

      const buffer = Buffer.from(await response.arrayBuffer());

      // Verify SHA-256 hash if provided
      if (available.sha256) {
        const hash = crypto.createHash('sha256').update(buffer).digest('hex');
        if (hash !== available.sha256) {
          item.error = `hash mismatch (expected ${available.sha256}, got ${hash})`;
          o.line(`${c.red}hash mismatch${c.reset}`);
          o.line(`      Expected: ${available.sha256}`);
          o.line(`      Got:      ${hash}`);
          continue;
        }
      }

      // Write to temp file and install
      const tmpFile = path.join(os.tmpdir(), `quilltap-update-${installed.id}-${Date.now()}.qtap-theme`);
      await fsp.writeFile(tmpFile, buffer);

      o.line(`${c.green}OK${c.reset}`);
      o.write(`    Installing... `);

      const result = await engine.installThemeBundleIntoDir(getThemesDir(dataDir), tmpFile, {
        kind: 'registry',
        name: available._registry,
        url: available.downloadUrl,
        signatureVerified: false,
      });
      await fsp.unlink(tmpFile).catch(() => {});
      if (!result.ok) {
        item.error = result.error || 'validation failed';
        if (result.busy) item.busy = true;
        o.line(`${c.red}${result.error || 'validation failed'}${c.reset}`);
        if (!result.error) printProblems(result.validation, '      ');
        o.line('');
        continue;
      }
      const manifest = result.manifest;

      item.status = 'updated';
      item.to = manifest.version;
      o.line(`${c.green}OK${c.reset} (v${manifest.version})`);
    } catch (err) {
      item.error = err.message;
      o.line(`${c.red}${err.message}${c.reset}`);
    }
    o.line('');
  }

  const failed = record.updates.filter(u => u.status === 'failed').length;
  const busy = record.updates.filter(u => u.status === 'failed' && u.busy).length;
  if (failed > 0 && busy === failed) {
    // Every failure was a theme another process is installing or removing:
    // nothing is wrong, and running the command again is the answer.
    throw new CliError('CONFLICT',
      `${busy} of ${record.updates.length} theme update${record.updates.length === 1 ? '' : 's'} could not start: another install or removal of the theme is under way.`,
      { hint: BUSY_THEME_HINT, details: record });
  }
  if (failed > 0) {
    throw new CliError('ERROR',
      `${failed} of ${record.updates.length} theme update${record.updates.length === 1 ? '' : 's'} failed.`,
      { details: record });
  }
  return record;
}

/**
 * Generate Ed25519 keypair for registry signing.
 * `data`: `{ publicKey, privateKey, publicKeyPath, privateKeyPath }`; with
 * --output the keys are written to files and `privateKey` is null.
 */
async function registryKeygen(outputDir) {
  const o = out();
  o.line(`\n${c.bold}Generating Ed25519 Keypair${c.reset}\n`);

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });

  const pubKeyStr = `ed25519:${publicKey.toString('base64')}`;
  const privKeyStr = `ed25519:${privateKey.toString('base64')}`;
  let data;

  if (outputDir) {
    const resolvedDir = path.resolve(outputDir);
    await fsp.mkdir(resolvedDir, { recursive: true });

    const pubPath = path.join(resolvedDir, 'registry-key.pub');
    const privPath = path.join(resolvedDir, 'registry-key.priv');

    await fsp.writeFile(pubPath, pubKeyStr + '\n', 'utf-8');
    await fsp.writeFile(privPath, privKeyStr + '\n', { mode: 0o600, encoding: 'utf-8' });

    o.line(`  ${c.green}Keys written:${c.reset}`);
    o.line(`    Public:  ${pubPath}`);
    o.line(`    Private: ${privPath}`);
    o.line(`\n  ${c.yellow}Keep the private key secret!${c.reset}`);
    data = { publicKey: pubKeyStr, privateKey: null, publicKeyPath: pubPath, privateKeyPath: privPath };
  } else {
    o.line(`  ${c.bold}Public Key:${c.reset}`);
    o.line(`  ${pubKeyStr}`);
    o.line('');
    o.line(`  ${c.bold}Private Key:${c.reset}`);
    o.line(`  ${privKeyStr}`);
    o.line(`\n  ${c.yellow}Keep the private key secret!${c.reset}`);
    data = { publicKey: pubKeyStr, privateKey: privKeyStr, publicKeyPath: null, privateKeyPath: null };
  }
  o.line('');
  return data;
}

/**
 * Sign a registry directory with an Ed25519 private key.
 * `data`: `{ dir, fileCount, signaturePath, signedAt }`. A key that is neither
 * "ed25519:<base64>" nor a readable file holding one is BAD_VALUE (2).
 */
async function registrySign(dir, privateKeyStr) {
  const o = out();
  const usage = 'Usage: quilltap themes registry sign <dir> --key <private-key>';
  if (!dir) {
    throw new CliUsageError('MISSING_ARGUMENT', `registry sign requires a directory path\n${usage}`);
  }
  if (!privateKeyStr) {
    throw new CliUsageError('MISSING_ARGUMENT', `registry sign requires --key <private-key>\n${usage}`);
  }

  const resolvedDir = path.resolve(dir);
  o.line(`\n${c.bold}Signing registry directory:${c.reset} ${resolvedDir}\n`);

  // Parse the private key
  let keyBuffer;
  if (privateKeyStr.startsWith('ed25519:')) {
    keyBuffer = Buffer.from(privateKeyStr.slice(8), 'base64');
  } else {
    // Try reading as a file path
    let fileContent;
    try {
      fileContent = (await fsp.readFile(privateKeyStr, 'utf-8')).trim();
    } catch {
      throw new CliUsageError('BAD_VALUE', 'Invalid key format and not a readable file path.');
    }
    if (!fileContent.startsWith('ed25519:')) {
      throw new CliUsageError('BAD_VALUE', 'Invalid key format. Expected "ed25519:<base64>".');
    }
    keyBuffer = Buffer.from(fileContent.slice(8), 'base64');
  }

  const privateKey = crypto.createPrivateKey({
    key: keyBuffer,
    format: 'der',
    type: 'pkcs8',
  });

  // Collect all files recursively (excluding signature.json)
  async function collectFiles(dirPath, basePath) {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      const relPath = path.relative(basePath, fullPath);
      if (entry.isDirectory()) {
        files.push(...await collectFiles(fullPath, basePath));
      } else if (entry.name !== 'signature.json') {
        files.push(relPath);
      }
    }
    return files.sort();
  }

  const files = await collectFiles(resolvedDir, resolvedDir);
  const fileHashes = {};

  for (const relPath of files) {
    const fullPath = path.join(resolvedDir, relPath);
    const content = await fsp.readFile(fullPath);
    const hash = crypto.createHash('sha256').update(content).digest('hex');
    fileHashes[relPath] = hash;
  }

  // Create canonical hash data string
  const hashData = Object.entries(fileHashes)
    .map(([file, hash]) => `${hash}  ${file}`)
    .join('\n');

  // Sign the hash data
  const signature = crypto.sign(null, Buffer.from(hashData, 'utf-8'), privateKey);
  const signatureB64 = signature.toString('base64');

  // Write signature.json
  const signatureDoc = {
    version: 1,
    algorithm: 'ed25519',
    signature: signatureB64,
    files: fileHashes,
    signedAt: new Date().toISOString(),
  };

  const sigPath = path.join(resolvedDir, 'signature.json');
  await fsp.writeFile(sigPath, JSON.stringify(signatureDoc, null, 2), 'utf-8');

  o.line(`  ${c.green}Signed ${files.length} files${c.reset}`);
  o.line(`  Signature written to: ${sigPath}`);
  o.line('');
  return { dir: resolvedDir, fileCount: files.length, signaturePath: sigPath, signedAt: signatureDoc.signedAt };
}

/**
 * Create a blank theme bundle in ./<id>/, the id derived from the name as
 * the Atelier derives one. The files are the engine's blank bundle, the same
 * a new draft in the Atelier starts from. Refuses a directory that exists
 * (DEST_EXISTS, 7). `data`: `{ id, name, dir, files }`.
 */
async function createTheme(name, cwd = process.cwd()) {
  const o = out();
  const trimmed = name.trim();
  if (!trimmed) {
    throw new CliUsageError('MISSING_ARGUMENT', 'create requires a theme name\nUsage: quilltap themes create <name>');
  }
  const id = engine.themeIdFromName(trimmed);
  const dir = path.join(cwd, id);
  const relDir = `./${id}`;

  try {
    await fsp.mkdir(dir);
  } catch (err) {
    if (err.code === 'EEXIST') {
      throw new CliError('DEST_EXISTS', `${relDir} already exists; choose another name or move it aside.`);
    }
    throw new CliError('ERROR', `could not create ${relDir}: ${err.message}`);
  }

  const files = [];
  for (const file of engine.blankThemeBundle({ id, name: trimmed })) {
    await fsp.writeFile(path.join(dir, file.path), file.text, 'utf-8');
    files.push(file.path);
  }

  o.line(`\n${c.green}Created${c.reset} ${c.bold}${trimmed}${c.reset} in ${relDir}\n`);
  o.line(`${c.bold}Next steps:${c.reset}`);
  o.line(`  1. Check it:  quilltap themes validate ${relDir}`);
  o.line(`  2. Pack it:   cd ${id} && zip -r ../${id}.qtap-theme . && cd ..`);
  o.line(`  3. Open ${id}.qtap-theme in the Atelier (/calliope → "Open a theme file")`);
  o.line('     and carry on there.');
  o.line('');
  return { id, name: trimmed, dir, files };
}

// ============================================================================
// HANDLERS
// ============================================================================

/**
 * The instance root a verb works in, resolved through the dispatcher
 * (`fallbacks: 'all'`, as every other command). `validate` and `create` work
 * on the paths given to them and never ask. A resolver refusal propagates as
 * its CliError.
 */
function instanceRoot(ctx) {
  return ctx.instance().root;
}

/** A verb's one required argument, or its usage error (MISSING_ARGUMENT, 2). */
function required(value, what, usage) {
  if (value) return value;
  throw new CliUsageError('MISSING_ARGUMENT', `${what}\nUsage: ${usage}`);
}

const handlers = {
  list: async (input, ctx) => listThemes(instanceRoot(ctx)),
  validate: async (input) => {
    const target = required(input.args[0], 'validate requires a file or directory path',
      'quilltap themes validate <file.qtap-theme | bundle-dir>');
    return validateTheme(target);
  },
  install: async (input, ctx) => {
    const root = instanceRoot(ctx);
    const file = required(input.args[0], 'install requires a file path', 'quilltap themes install <file.qtap-theme>');
    return installTheme(file, root, ctx);
  },
  uninstall: async (input, ctx) => {
    const root = instanceRoot(ctx);
    const id = required(input.args[0], 'uninstall requires a theme ID', 'quilltap themes uninstall <theme-id>');
    return uninstallTheme(id, root, ctx);
  },
  export: async (input, ctx) => {
    const root = instanceRoot(ctx);
    const id = required(input.args[0], 'export requires a theme ID', 'quilltap themes export <theme-id> [--output <path>]');
    return exportTheme(id, input.flags.output || '', root);
  },
  create: async (input) => {
    required(input.args[0], 'create requires a theme name', 'quilltap themes create <name>');
    return createTheme(input.args.join(' '));
  },
  search: async (input, ctx) => searchThemes(input.args[0], instanceRoot(ctx)),
  update: async (input, ctx) => updateThemes(input.args[0] || null, instanceRoot(ctx), ctx),
  registryList: async (input, ctx) => registryList(instanceRoot(ctx)),
  registryAdd: async (input, ctx) => {
    const root = instanceRoot(ctx);
    const options = {};
    if (input.flags.key !== undefined) options.key = input.flags.key;
    if (input.flags.name !== undefined) options.name = input.flags.name;
    return registryAdd(input.args[0], options, root, ctx);
  },
  registryRemove: async (input, ctx) => registryRemove(input.args[0], instanceRoot(ctx), ctx),
  registryRefresh: async (input, ctx) => registryRefresh(instanceRoot(ctx), ctx),
  // The registry tools work on the files named on the command line only, and
  // address no instance (#566; `instance: 'none'` in the catalogue).
  registryKeygen: async (input) => registryKeygen(input.flags.output),
  registrySign: async (input) => registrySign(input.args[0], input.flags.key),
};

module.exports = { handlers, createTheme };
