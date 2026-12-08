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
 * in the server repository). Only version 2 bundles are accepted; one made
 * for an earlier Quilltap is refused by every command that takes a bundle.
 *
 * @module quilltap/lib/theme-commands
 */

const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const engine = require('./theme-engine.generated');

// ============================================================================
// COLOR HELPERS
// ============================================================================

// Escapes for stdout (`c`) and stderr (`e`); each is empty when its stream
// may not carry colour.
const { palette } = require('./cli/colour');
const c = palette(process.stdout);
const e = palette(process.stderr);

// ============================================================================
// PATH RESOLUTION
// ============================================================================

function getThemesDir(instanceRoot) {
  return path.join(instanceRoot, 'themes');
}

function getIndexPath(instanceRoot) {
  return path.join(getThemesDir(instanceRoot), 'themes-index.json');
}

// ============================================================================
// INDEX MANAGEMENT
// ============================================================================

async function readIndex(instanceRoot) {
  const indexPath = getIndexPath(instanceRoot);
  try {
    const data = await fsp.readFile(indexPath, 'utf-8');
    return JSON.parse(data);
  } catch {
    return { version: 1, themes: [] };
  }
}

async function writeIndex(index, instanceRoot) {
  const indexPath = getIndexPath(instanceRoot);
  await fsp.mkdir(path.dirname(indexPath), { recursive: true });
  await fsp.writeFile(indexPath, JSON.stringify(index, null, 2), 'utf-8');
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

/** Validate a .qtap-theme file or a bundle directory with the theme engine. */
async function validateSource(sourcePath) {
  let stat;
  try {
    stat = await fsp.stat(sourcePath);
  } catch {
    return { valid: false, errors: ['Bundle file not found or not readable'], warnings: [], fileCount: 0, totalSize: 0 };
  }
  return stat.isDirectory() ? engine.validateThemeDirectory(sourcePath) : engine.validateThemeBundle(sourcePath);
}

function printProblems(result, indent) {
  for (const error of result.errors) console.log(`${indent}${c.red}Error:${c.reset} ${error}`);
  if (result.refused) console.log(`${indent}${c.dim}Only version ${engine.CURRENT_THEME_FORMAT_VERSION} theme bundles are accepted.${c.reset}`);
}

function printWarnings(result, indent) {
  if (!result.warnings || result.warnings.length === 0) return;
  console.log('');
  for (const warning of result.warnings) console.log(`${indent}${c.yellow}Warning:${c.reset} ${warning}`);
}

/**
 * Validate a downloaded or local .qtap-theme file and install it: the old
 * install is removed only after validation passes, the archive is extracted
 * through the engine's one extraction routine, and the index is updated.
 * Returns { ok, manifest?, validation, error? }.
 */
async function installBundleFile(zipPath, dataDir, indexFields) {
  const validation = await engine.validateThemeBundle(zipPath);
  if (!validation.valid || !validation.manifest) return { ok: false, validation };

  const manifest = validation.manifest;
  const installPath = installPathFor(manifest.id, dataDir);
  if (!installPath) return { ok: false, validation, error: `Invalid theme id: ${manifest.id}` };

  try {
    await fsp.rm(installPath, { recursive: true, force: true });
    await engine.extractThemeBundle(zipPath, installPath);

    const index = await readIndex(dataDir);
    index.themes = index.themes.filter(t => t.id !== manifest.id);
    index.themes.push({
      id: manifest.id,
      version: manifest.version,
      installedAt: new Date().toISOString(),
      source: 'file',
      sourceUrl: null,
      registrySource: null,
      signatureVerified: false,
      ...indexFields,
    });
    await writeIndex(index, dataDir);
    return { ok: true, manifest, validation, installPath };
  } catch (err) {
    await fsp.rm(installPath, { recursive: true, force: true }).catch(() => {});
    return { ok: false, validation, error: err.message };
  }
}

function authorName(author) {
  if (!author) return '';
  return typeof author === 'string' ? author : author.name || '';
}

// ============================================================================
// COMMANDS
// ============================================================================

/**
 * List installed themes
 */
async function listThemes(dataDir) {
  const themesDir = getThemesDir(dataDir);
  const index = await readIndex(dataDir);

  console.log(`\n${c.bold}Installed Theme Bundles${c.reset}\n`);

  if (index.themes.length === 0) {
    console.log(`  ${c.dim}No theme bundles installed.${c.reset}`);
    console.log(`  ${c.dim}Use "quilltap themes install <file>" to install a .qtap-theme bundle.${c.reset}`);
    console.log('');
    return;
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

    const installedDate = entry.installedAt
      ? new Date(entry.installedAt).toLocaleDateString()
      : 'unknown';

    console.log(`  ${c.bold}${name}${c.reset} ${c.dim}(${entry.id})${c.reset}`);
    console.log(`    Version: ${version}  Source: ${source}  Installed: ${installedDate}`);
    if (description) {
      console.log(`    ${c.dim}${description.substring(0, 80)}${description.length > 80 ? '...' : ''}${c.reset}`);
    }
    console.log('');
  }
}

/**
 * Validate a .qtap-theme file or a bundle directory
 */
async function validateTheme(filePath) {
  const resolvedPath = path.resolve(filePath);

  console.log(`\n${c.bold}Validating:${c.reset} ${resolvedPath}\n`);

  const result = await validateSource(resolvedPath);

  if (result.valid) {
    console.log(`  ${c.green}Valid${c.reset} version ${engine.CURRENT_THEME_FORMAT_VERSION} theme bundle\n`);
    if (result.manifest) {
      const author = authorName(result.manifest.author);
      console.log(`  Name:        ${result.manifest.name}`);
      console.log(`  ID:          ${result.manifest.id}`);
      console.log(`  Version:     ${result.manifest.version}`);
      console.log(`  Dark Mode:   ${result.manifest.supportsDarkMode ? 'Yes' : 'No'}`);
      if (author) console.log(`  Author:      ${author}`);
      if (result.manifest.description) {
        console.log(`  Description: ${result.manifest.description.substring(0, 60)}${result.manifest.description.length > 60 ? '...' : ''}`);
      }
    }
    console.log(`  Files:       ${result.fileCount}`);
    console.log(`  Size:        ${(result.totalSize / 1024).toFixed(1)} KB`);
  } else {
    console.log(`  ${c.red}Invalid${c.reset} theme bundle\n`);
    printProblems(result, '  ');
  }

  printWarnings(result, '  ');
  console.log('');
  return result.valid;
}

/**
 * Install a .qtap-theme file
 */
async function installTheme(source, dataDir) {
  const resolvedSource = path.resolve(source);

  console.log(`\n${c.bold}Installing theme from:${c.reset} ${resolvedSource}\n`);

  const result = await installBundleFile(resolvedSource, dataDir, {});
  if (!result.ok) {
    if (result.error) console.log(`  ${c.red}Installation failed:${c.reset} ${result.error}`);
    else {
      console.log(`  ${c.red}Validation failed:${c.reset}`);
      printProblems(result.validation, '    ');
    }
    console.log('');
    return false;
  }

  console.log(`  ${c.green}Installed successfully${c.reset}`);
  console.log(`  Theme: ${result.manifest.name} (${result.manifest.id}) v${result.manifest.version}`);
  console.log(`  Path:  ${result.installPath}`);
  printWarnings(result.validation, '  ');
  console.log('');
  return true;
}

/**
 * Uninstall a theme bundle
 */
async function uninstallTheme(themeId, dataDir) {
  const installPath = installPathFor(themeId, dataDir);

  console.log(`\n${c.bold}Uninstalling theme:${c.reset} ${themeId}\n`);

  // Check if theme exists
  try {
    if (!installPath) throw new Error('not a theme id');
    await fsp.access(installPath);
  } catch {
    console.log(`  ${c.red}Theme "${themeId}" not found.${c.reset}`);
    console.log('');
    return false;
  }

  // Remove directory
  await fsp.rm(installPath, { recursive: true, force: true });

  // Update index
  const index = await readIndex(dataDir);
  index.themes = index.themes.filter(t => t.id !== themeId);
  await writeIndex(index, dataDir);

  console.log(`  ${c.green}Uninstalled successfully.${c.reset}`);
  console.log('');
  return true;
}

/**
 * Export an installed theme as a .qtap-theme bundle. The installed directory
 * is validated first; a theme made for an earlier Quilltap is refused.
 */
async function exportTheme(themeId, outputPath, dataDir) {
  const themesDir = getThemesDir(dataDir);
  const themePath = installPathFor(themeId, dataDir);

  console.log(`\n${c.bold}Exporting theme:${c.reset} ${themeId}\n`);

  try {
    if (!themePath) throw new Error('not a theme id');
    await fsp.access(path.join(themePath, 'theme.json'));
  } catch {
    console.log(`  ${c.red}Theme "${themeId}" not found in ${themesDir}.${c.reset}`);
    console.log('');
    return false;
  }

  const validation = await engine.validateThemeDirectory(themePath);
  if (!validation.valid) {
    console.log(`  ${c.red}Not exported:${c.reset}`);
    printProblems(validation, '    ');
    console.log('');
    return false;
  }

  const resolvedOutput = path.resolve(outputPath || `${themeId}.qtap-theme`);
  try {
    await engine.packThemeDirectory(themePath, resolvedOutput);
    console.log(`  ${c.green}Exported successfully${c.reset}`);
    console.log(`  Output: ${resolvedOutput}`);
    console.log('');
    return true;
  } catch (err) {
    console.log(`  ${c.red}Export failed:${c.reset} ${err.message}`);
    console.log('');
    return false;
  }
}

// ============================================================================
// SOURCES / REGISTRY HELPERS
// ============================================================================

function getSourcesPath(dataDir) {
  return path.join(getThemesDir(dataDir), 'sources.json');
}

function getCacheDir(dataDir) {
  return path.join(getThemesDir(dataDir), '.cache');
}

async function readSources(dataDir) {
  const sourcesPath = getSourcesPath(dataDir);
  try {
    const data = await fsp.readFile(sourcesPath, 'utf-8');
    return JSON.parse(data);
  } catch {
    return { version: 1, sources: [] };
  }
}

async function writeSources(sources, dataDir) {
  const sourcesPath = getSourcesPath(dataDir);
  await fsp.mkdir(path.dirname(sourcesPath), { recursive: true });
  await fsp.writeFile(sourcesPath, JSON.stringify(sources, null, 2), 'utf-8');
}

// ============================================================================
// REGISTRY COMMANDS
// ============================================================================

/**
 * List configured registries
 */
async function registryList(dataDir) {
  const sources = await readSources(dataDir);

  console.log(`\n${c.bold}Configured Theme Registries${c.reset}\n`);

  if (sources.sources.length === 0) {
    console.log(`  ${c.dim}No registries configured.${c.reset}`);
    console.log(`  ${c.dim}Use "quilltap themes registry add <url>" to add one.${c.reset}`);
    console.log('');
    return;
  }

  for (const source of sources.sources) {
    const status = source.enabled !== false ? `${c.green}enabled${c.reset}` : `${c.red}disabled${c.reset}`;
    const keyDisplay = source.publicKey
      ? `${source.publicKey.substring(0, 20)}...`
      : `${c.dim}none${c.reset}`;
    const lastFetched = source.lastFetched
      ? new Date(source.lastFetched).toLocaleString()
      : `${c.dim}never${c.reset}`;

    console.log(`  ${c.bold}${source.name}${c.reset}  [${status}]`);
    console.log(`    URL:          ${source.url}`);
    console.log(`    Public Key:   ${keyDisplay}`);
    console.log(`    Last Fetched: ${lastFetched}`);
    console.log('');
  }
}

/**
 * Add a new registry source
 */
async function registryAdd(url, options, dataDir) {
  if (!url) {
    console.error('Error: registry add requires a URL');
    console.error('Usage: quilltap themes registry add <url> [--key <pubkey>] [--name <name>]');
    process.exit(1);
  }

  const sources = await readSources(dataDir);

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

  // Check for duplicate name
  if (sources.sources.find(s => s.name === name)) {
    console.error(`\n  ${e.red}Error:${e.reset} A registry named "${name}" already exists.`);
    console.error(`  Use "quilltap themes registry remove ${name}" first, or choose a different --name.\n`);
    process.exit(1);
  }

  const newSource = {
    name,
    url,
    enabled: true,
    publicKey: options.key || null,
    lastFetched: null,
  };

  sources.sources.push(newSource);
  await writeSources(sources, dataDir);

  console.log(`\n  ${c.green}Registry added successfully${c.reset}`);
  console.log(`  Name: ${name}`);
  console.log(`  URL:  ${url}`);
  if (options.key) {
    console.log(`  Key:  ${options.key.substring(0, 20)}...`);
  }
  console.log('');
}

/**
 * Remove a registry source by name
 */
async function registryRemove(name, dataDir) {
  if (!name) {
    console.error('Error: registry remove requires a registry name');
    console.error('Usage: quilltap themes registry remove <name>');
    process.exit(1);
  }

  const sources = await readSources(dataDir);
  const before = sources.sources.length;
  sources.sources = sources.sources.filter(s => s.name !== name);

  if (sources.sources.length === before) {
    console.error(`\n  ${e.red}Error:${e.reset} No registry named "${name}" found.\n`);
    process.exit(1);
  }

  await writeSources(sources, dataDir);

  // Also remove cached index if present
  const cacheFile = path.join(getCacheDir(dataDir), `${name}.json`);
  try {
    await fsp.unlink(cacheFile);
  } catch {
    // Ignore if not cached
  }

  console.log(`\n  ${c.green}Registry "${name}" removed.${c.reset}\n`);
}

/**
 * Refresh all registry indexes
 */
async function registryRefresh(dataDir) {
  const sources = await readSources(dataDir);
  const cacheDir = getCacheDir(dataDir);
  await fsp.mkdir(cacheDir, { recursive: true });

  const enabledSources = sources.sources.filter(s => s.enabled !== false);

  if (enabledSources.length === 0) {
    console.log(`\n  ${c.dim}No enabled registries to refresh.${c.reset}\n`);
    return;
  }

  console.log(`\n${c.bold}Refreshing registries...${c.reset}\n`);

  for (const source of enabledSources) {
    process.stdout.write(`  ${source.name}: `);
    try {
      const response = await fetch(source.url);
      if (!response.ok) {
        console.log(`${c.red}HTTP ${response.status}${c.reset}`);
        continue;
      }

      const text = await response.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        console.log(`${c.red}invalid JSON${c.reset}`);
        continue;
      }

      // Basic structure validation
      if (!data.themes || !Array.isArray(data.themes)) {
        console.log(`${c.red}invalid registry format (missing themes array)${c.reset}`);
        continue;
      }

      // Write cache
      const cacheFile = path.join(cacheDir, `${source.name}.json`);
      await fsp.writeFile(cacheFile, JSON.stringify(data, null, 2), 'utf-8');

      // Update lastFetched
      source.lastFetched = new Date().toISOString();

      console.log(`${c.green}OK${c.reset} (${data.themes.length} themes)`);
    } catch (err) {
      console.log(`${c.red}${err.message}${c.reset}`);
    }
  }

  await writeSources(sources, dataDir);
  console.log('');
}

/**
 * Search across cached registry indexes
 */
async function searchThemes(query, dataDir) {
  if (!query) {
    console.error('Error: search requires a query');
    console.error('Usage: quilltap themes search <query>');
    process.exit(1);
  }

  const cacheDir = getCacheDir(dataDir);
  const queryLower = query.toLowerCase();
  const results = [];

  let cacheFiles;
  try {
    cacheFiles = await fsp.readdir(cacheDir);
  } catch {
    console.log(`\n  ${c.dim}No cached registry data. Run "quilltap themes registry refresh" first.${c.reset}\n`);
    return;
  }

  for (const file of cacheFiles) {
    if (!file.endsWith('.json')) continue;
    const registryName = path.basename(file, '.json');
    try {
      const data = JSON.parse(await fsp.readFile(path.join(cacheDir, file), 'utf-8'));
      if (!data.themes || !Array.isArray(data.themes)) continue;

      for (const theme of data.themes) {
        const searchable = [
          theme.id || '',
          theme.name || '',
          theme.description || '',
          ...(theme.tags || []),
        ].join(' ').toLowerCase();

        if (searchable.includes(queryLower)) {
          results.push({ ...theme, _registry: registryName });
        }
      }
    } catch {
      // Skip malformed cache files
    }
  }

  console.log(`\n${c.bold}Search Results for "${query}"${c.reset}\n`);

  if (results.length === 0) {
    console.log(`  ${c.dim}No themes found matching "${query}".${c.reset}\n`);
    return;
  }

  for (const theme of results) {
    console.log(`  ${c.bold}${theme.name || theme.id}${c.reset} ${c.dim}(${theme.id})${c.reset}`);
    console.log(`    Version: ${theme.version || 'unknown'}  Author: ${theme.author || 'unknown'}  Registry: ${theme._registry}`);
    if (theme.description) {
      console.log(`    ${c.dim}${theme.description.substring(0, 80)}${theme.description.length > 80 ? '...' : ''}${c.reset}`);
    }
    console.log('');
  }
}

/**
 * Update themes from registry
 */
async function updateThemes(themeId, dataDir) {
  const cacheDir = getCacheDir(dataDir);
  const index = await readIndex(dataDir);

  // Build registry lookup from cached indexes
  const registryThemes = {};
  let cacheFiles;
  try {
    cacheFiles = await fsp.readdir(cacheDir);
  } catch {
    console.log(`\n  ${c.dim}No cached registry data. Run "quilltap themes registry refresh" first.${c.reset}\n`);
    return;
  }

  for (const file of cacheFiles) {
    if (!file.endsWith('.json')) continue;
    const registryName = path.basename(file, '.json');
    try {
      const data = JSON.parse(await fsp.readFile(path.join(cacheDir, file), 'utf-8'));
      if (!data.themes || !Array.isArray(data.themes)) continue;
      for (const theme of data.themes) {
        if (theme.id) {
          registryThemes[theme.id] = { ...theme, _registry: registryName };
        }
      }
    } catch {
      // Skip malformed cache files
    }
  }

  // Find updates
  const updates = [];
  const themesToCheck = themeId
    ? index.themes.filter(t => t.id === themeId)
    : index.themes;

  if (themeId && themesToCheck.length === 0) {
    console.log(`\n  ${c.red}Theme "${themeId}" is not installed.${c.reset}\n`);
    return;
  }

  for (const installed of themesToCheck) {
    const available = registryThemes[installed.id];
    if (available && available.version && available.version !== installed.version) {
      updates.push({ installed, available });
    }
  }

  if (updates.length === 0) {
    console.log(`\n  ${c.green}All themes are up to date.${c.reset}\n`);
    return;
  }

  console.log(`\n${c.bold}Available Updates${c.reset}\n`);

  for (const { installed, available } of updates) {
    console.log(`  ${c.bold}${available.name || installed.id}${c.reset}`);
    console.log(`    ${installed.version} -> ${c.green}${available.version}${c.reset}`);

    if (!available.downloadUrl) {
      console.log(`    ${c.yellow}No download URL available, skipping.${c.reset}`);
      console.log('');
      continue;
    }

    process.stdout.write(`    Downloading... `);
    try {
      const response = await fetch(available.downloadUrl);
      if (!response.ok) {
        console.log(`${c.red}HTTP ${response.status}${c.reset}`);
        continue;
      }

      const buffer = Buffer.from(await response.arrayBuffer());

      // Verify SHA-256 hash if provided
      if (available.sha256) {
        const hash = crypto.createHash('sha256').update(buffer).digest('hex');
        if (hash !== available.sha256) {
          console.log(`${c.red}hash mismatch${c.reset}`);
          console.log(`      Expected: ${available.sha256}`);
          console.log(`      Got:      ${hash}`);
          continue;
        }
      }

      // Write to temp file and install
      const tmpFile = path.join(os.tmpdir(), `quilltap-update-${installed.id}-${Date.now()}.qtap-theme`);
      await fsp.writeFile(tmpFile, buffer);

      console.log(`${c.green}OK${c.reset}`);
      process.stdout.write(`    Installing... `);

      const result = await installBundleFile(tmpFile, dataDir, {
        source: 'registry',
        sourceUrl: available.downloadUrl,
        registrySource: available._registry,
      });
      await fsp.unlink(tmpFile).catch(() => {});
      if (!result.ok) {
        console.log(`${c.red}${result.error || 'validation failed'}${c.reset}`);
        if (!result.error) printProblems(result.validation, '      ');
        console.log('');
        continue;
      }
      const manifest = result.manifest;

      console.log(`${c.green}OK${c.reset} (v${manifest.version})`);
    } catch (err) {
      console.log(`${c.red}${err.message}${c.reset}`);
    }
    console.log('');
  }
}

/**
 * Generate Ed25519 keypair for registry signing
 */
async function registryKeygen(outputDir) {
  console.log(`\n${c.bold}Generating Ed25519 Keypair${c.reset}\n`);

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });

  const pubKeyStr = `ed25519:${publicKey.toString('base64')}`;
  const privKeyStr = `ed25519:${privateKey.toString('base64')}`;

  if (outputDir) {
    const resolvedDir = path.resolve(outputDir);
    await fsp.mkdir(resolvedDir, { recursive: true });

    const pubPath = path.join(resolvedDir, 'registry-key.pub');
    const privPath = path.join(resolvedDir, 'registry-key.priv');

    await fsp.writeFile(pubPath, pubKeyStr + '\n', 'utf-8');
    await fsp.writeFile(privPath, privKeyStr + '\n', { mode: 0o600, encoding: 'utf-8' });

    console.log(`  ${c.green}Keys written:${c.reset}`);
    console.log(`    Public:  ${pubPath}`);
    console.log(`    Private: ${privPath}`);
    console.log(`\n  ${c.yellow}Keep the private key secret!${c.reset}`);
  } else {
    console.log(`  ${c.bold}Public Key:${c.reset}`);
    console.log(`  ${pubKeyStr}`);
    console.log('');
    console.log(`  ${c.bold}Private Key:${c.reset}`);
    console.log(`  ${privKeyStr}`);
    console.log(`\n  ${c.yellow}Keep the private key secret!${c.reset}`);
  }
  console.log('');
}

/**
 * Sign a registry directory with an Ed25519 private key
 */
async function registrySign(dir, privateKeyStr) {
  if (!dir) {
    console.error('Error: registry sign requires a directory path');
    console.error('Usage: quilltap themes registry sign <dir> --key <private-key>');
    process.exit(1);
  }
  if (!privateKeyStr) {
    console.error('Error: registry sign requires --key <private-key>');
    console.error('Usage: quilltap themes registry sign <dir> --key <private-key>');
    process.exit(1);
  }

  const resolvedDir = path.resolve(dir);
  console.log(`\n${c.bold}Signing registry directory:${c.reset} ${resolvedDir}\n`);

  // Parse the private key
  let keyBuffer;
  if (privateKeyStr.startsWith('ed25519:')) {
    keyBuffer = Buffer.from(privateKeyStr.slice(8), 'base64');
  } else {
    // Try reading as a file path
    try {
      const fileContent = (await fsp.readFile(privateKeyStr, 'utf-8')).trim();
      if (fileContent.startsWith('ed25519:')) {
        keyBuffer = Buffer.from(fileContent.slice(8), 'base64');
      } else {
        console.error(`  ${e.red}Error:${e.reset} Invalid key format. Expected "ed25519:<base64>".`);
        process.exit(1);
      }
    } catch {
      console.error(`  ${e.red}Error:${e.reset} Invalid key format and not a readable file path.`);
      process.exit(1);
    }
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

  console.log(`  ${c.green}Signed ${files.length} files${c.reset}`);
  console.log(`  Signature written to: ${sigPath}`);
  console.log('');
}

/**
 * Create a blank theme bundle in ./<id>/, the id derived from the name as
 * the Atelier derives one. The files are the engine's blank bundle, the same
 * a new draft in the Atelier starts from. Refuses a directory that exists.
 */
async function createTheme(name, cwd = process.cwd()) {
  const trimmed = name.trim();
  if (!trimmed) {
    console.error('Error: create requires a theme name');
    console.error('Usage: quilltap themes create <name>');
    return false;
  }
  const id = engine.themeIdFromName(trimmed);
  const dir = path.join(cwd, id);
  const relDir = `./${id}`;

  try {
    await fsp.mkdir(dir);
  } catch (err) {
    if (err.code === 'EEXIST') {
      console.error(`${e.red}Error:${e.reset} ${relDir} already exists; choose another name or move it aside.`);
    } else {
      console.error(`${e.red}Error:${e.reset} could not create ${relDir}: ${err.message}`);
    }
    return false;
  }

  for (const file of engine.blankThemeBundle({ id, name: trimmed })) {
    await fsp.writeFile(path.join(dir, file.path), file.text, 'utf-8');
  }

  console.log(`\n${c.green}Created${c.reset} ${c.bold}${trimmed}${c.reset} in ${relDir}\n`);
  console.log(`${c.bold}Next steps:${c.reset}`);
  console.log(`  1. Check it:  quilltap themes validate ${relDir}`);
  console.log(`  2. Pack it:   cd ${id} && zip -r ../${id}.qtap-theme . && cd ..`);
  console.log(`  3. Open ${id}.qtap-theme in the Atelier (/calliope → "Open a theme file")`);
  console.log('     and carry on there.');
  console.log('');
  return true;
}

// ============================================================================
// HANDLERS
// ============================================================================

/**
 * The instance root a verb works in, resolved through the dispatcher
 * (`fallbacks: 'all'`, as every other command). `validate` and `create` work
 * on the paths given to them and never ask.
 */
function instanceRoot(ctx) {
  try {
    return ctx.instance().root;
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

/** Exit 0 when `ok`, else 1: the verbs that report success with a boolean. */
function exitWith(ok) {
  process.exit(ok ? 0 : 1);
}

/** A verb's one required argument, or its usage error (exit 1). */
function required(value, what, usage) {
  if (value) return value;
  console.error(`Error: ${what}`);
  console.error(`Usage: ${usage}`);
  process.exit(1);
}

const handlers = {
  list: async (input, ctx) => {
    await listThemes(instanceRoot(ctx));
  },
  validate: async (input) => {
    const target = required(input.args[0], 'validate requires a file or directory path',
      'quilltap themes validate <file.qtap-theme | bundle-dir>');
    exitWith(await validateTheme(target));
  },
  install: async (input, ctx) => {
    const root = instanceRoot(ctx);
    const file = required(input.args[0], 'install requires a file path', 'quilltap themes install <file.qtap-theme>');
    exitWith(await installTheme(file, root));
  },
  uninstall: async (input, ctx) => {
    const root = instanceRoot(ctx);
    const id = required(input.args[0], 'uninstall requires a theme ID', 'quilltap themes uninstall <theme-id>');
    exitWith(await uninstallTheme(id, root));
  },
  export: async (input, ctx) => {
    const root = instanceRoot(ctx);
    const id = required(input.args[0], 'export requires a theme ID', 'quilltap themes export <theme-id> [--output <path>]');
    exitWith(await exportTheme(id, input.flags.output || '', root));
  },
  create: async (input) => {
    required(input.args[0], 'create requires a theme name', 'quilltap themes create <name>');
    exitWith(await createTheme(input.args.join(' ')));
  },
  search: async (input, ctx) => {
    await searchThemes(input.args[0], instanceRoot(ctx));
  },
  update: async (input, ctx) => {
    await updateThemes(input.args[0] || null, instanceRoot(ctx));
  },
  registryList: async (input, ctx) => {
    await registryList(instanceRoot(ctx));
  },
  registryAdd: async (input, ctx) => {
    const root = instanceRoot(ctx);
    const options = {};
    if (input.flags.key !== undefined) options.key = input.flags.key;
    if (input.flags.name !== undefined) options.name = input.flags.name;
    await registryAdd(input.args[0], options, root);
  },
  registryRemove: async (input, ctx) => {
    await registryRemove(input.args[0], instanceRoot(ctx));
  },
  registryRefresh: async (input, ctx) => {
    await registryRefresh(instanceRoot(ctx));
  },
  registryKeygen: async (input, ctx) => {
    instanceRoot(ctx);
    await registryKeygen(input.flags.output);
  },
  registrySign: async (input, ctx) => {
    instanceRoot(ctx);
    await registrySign(input.args[0], input.flags.key);
  },
};

module.exports = { handlers, createTheme };
