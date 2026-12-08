/**
 * Plugin Installer
 *
 * Handles installation and uninstallation of plugins from npm registry.
 * All plugins are installed site-wide. An install or upgrade is staged beside
 * the working copy and swapped in by rename, so a failure never removes a
 * plugin that was working (#477).
 */

import path from 'path';
import fs from 'fs/promises';
import { randomBytes } from 'crypto';
import { logger } from '@/lib/logger';
import { writeFileAtomic } from '@/lib/files/atomic-write';
import { safeValidatePluginManifest, pluginRequiresRestart, type PluginManifest } from '@/lib/schemas/plugin-manifest';
import { isPluginCompatible } from './manifest-loader';
import { hotLoadProviderPlugin } from './provider-registry';
import { hotLoadSearchProviderPlugin } from './search-provider-registry';
import { hotLoadModerationProviderPlugin } from './moderation-provider-registry';
import { getNpmPluginsDir } from '@/lib/paths';
import { installPackageFromRegistry } from './registry-client';
import { processSingleton } from '@/lib/utils/process-singleton';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import packageJson from '@/package.json';

// ============================================================================
// TYPES
// ============================================================================

export interface InstallResult {
  success: boolean;
  error?: string;
  manifest?: PluginManifest;
  version?: string;
  /** Whether the plugin requires a server restart to activate */
  requiresRestart?: boolean;
}

export interface UninstallResult {
  success: boolean;
  error?: string;
}

export interface PluginRegistryEntry {
  name: string;
  version: string;
  installedAt: string;
  source: 'npm' | 'local';
}

export interface PluginRegistry {
  plugins: PluginRegistryEntry[];
}

export interface InstalledPluginInfo {
  name: string;
  version: string;
  source: 'bundled' | 'site';
  manifest: PluginManifest;
  installedAt?: string;
}

// ============================================================================
// CONSTANTS
// ============================================================================

const PLUGINS_BASE_DIR = path.join(process.cwd(), 'plugins');
const PLUGINS_DIST_DIR = path.join(PLUGINS_BASE_DIR, 'dist');

/**
 * Get the npm plugins directory path
 * Uses the data directory for persistence across app updates
 */
function getPluginsNpmDir(): string {
  return getNpmPluginsDir();
}

// Regex for unscoped plugins: qtap-plugin-*
const UNSCOPED_PLUGIN_REGEX = /^qtap-plugin-[a-z0-9-]+$/;
// Regex for scoped plugins: @org/qtap-plugin-*
const SCOPED_PLUGIN_REGEX = /^@[a-z0-9-]+\/qtap-plugin-[a-z0-9-]+$/;

/**
 * Check if a package name is a valid Quilltap plugin
 * Matches both unscoped (qtap-plugin-*) and scoped (@org/qtap-plugin-*) packages
 */
function isValidPluginName(name: string): boolean {
  return UNSCOPED_PLUGIN_REGEX.test(name) || SCOPED_PLUGIN_REGEX.test(name);
}

/**
 * Convert a scoped package name to a safe directory name
 * @org/qtap-plugin-foo -> @org--qtap-plugin-foo
 */
function packageNameToDir(packageName: string): string {
  if (packageName.startsWith('@')) {
    return packageName.replace('/', '--');
  }
  return packageName;
}

/**
 * Convert a directory name back to a package name
 * @org--qtap-plugin-foo -> @org/qtap-plugin-foo
 */
function dirToPackageName(dirName: string): string {
  if (dirName.startsWith('@') && dirName.includes('--')) {
    return dirName.replace('--', '/');
  }
  return dirName;
}

// ============================================================================
// STAGING, SWAP AND RECOVERY
// ============================================================================

/**
 * A new download is extracted here first: `<npm>/.staging/<dir>-<random>/`.
 * The scanner ignores both folders (plugin folder names start with
 * `qtap-plugin-` or `@`).
 */
const STAGING_DIR_NAME = '.staging';
/** The working copy waits here while a swap is under way: `<npm>/.previous/<dir>/`. */
const PREVIOUS_DIR_NAME = '.previous';

/**
 * Plugin folders whose install is between its swap and its final cleanup in
 * this process. Recovery at the start of a (re)load leaves them alone: the
 * install's own reload runs while `.previous/<dir>` still exists, and that
 * copy is the rollback, not an interrupted swap.
 */
const installState = processSingleton('plugins.installer.state', () => ({
  inFlight: new Set<string>(),
}));

const installLock = createKeyedLock('plugins.installer.install');
const INSTALL_KEY = 'install';

/** Run installs one at a time in this process. */
function serializeInstall<T>(task: () => Promise<T>): Promise<T> {
  return installLock(INSTALL_KEY, task);
}

async function pathExists(target: string): Promise<boolean> {
  return fs.access(target).then(() => true).catch(() => false);
}

/**
 * Restore any swap a previous run did not finish, and delete leftover staging
 * folders. Called at the start of every plugin (re)load — startup and every
 * forced rescan — before the scan.
 *
 * A leftover `.previous/<dir>` is the copy that was working before the swap:
 * it is put back over whatever is at `<dir>`. The job-runner child never does
 * this; the parent owns the plugin folders.
 */
export async function recoverInterruptedPluginInstalls(
  baseDir: string = getPluginsNpmDir(),
): Promise<{ restored: string[]; stagingRemoved: string[] }> {
  const outcome = { restored: [] as string[], stagingRemoved: [] as string[] };

  if (process.env.QUILLTAP_JOB_CHILD === '1') {
    logger.debug('Skipping interrupted-install recovery in the job child', {
      context: 'PluginInstaller.recoverInterruptedPluginInstalls',
    });
    return outcome;
  }

  const previousRoot = path.join(baseDir, PREVIOUS_DIR_NAME);
  const stagingRoot = path.join(baseDir, STAGING_DIR_NAME);

  const previousEntries = await fs.readdir(previousRoot).catch(() => [] as string[]);
  for (const dirName of previousEntries) {
    if (installState.inFlight.has(dirName)) {
      logger.debug('Previous copy belongs to an install in progress; leaving it', {
        context: 'PluginInstaller.recoverInterruptedPluginInstalls',
        dirName,
      });
      continue;
    }
    const target = path.join(baseDir, dirName);
    logger.warn('Restoring a plugin whose swap was interrupted', {
      context: 'PluginInstaller.recoverInterruptedPluginInstalls',
      dirName,
    });
    await fs.rm(target, { recursive: true, force: true });
    await fs.rename(path.join(previousRoot, dirName), target);
    outcome.restored.push(dirName);
  }

  const stagingEntries = await fs.readdir(stagingRoot).catch(() => [] as string[]);
  for (const entry of stagingEntries) {
    const owned = [...installState.inFlight].some(dirName => entry.startsWith(`${dirName}-`));
    if (owned) continue;
    await fs.rm(path.join(stagingRoot, entry), { recursive: true, force: true });
    outcome.stagingRemoved.push(entry);
  }

  if (outcome.restored.length > 0 || outcome.stagingRemoved.length > 0) {
    logger.info('Recovered interrupted plugin installs', {
      context: 'PluginInstaller.recoverInterruptedPluginInstalls',
      ...outcome,
    });
  } else {
    logger.debug('No interrupted plugin installs to recover', {
      context: 'PluginInstaller.recoverInterruptedPluginInstalls',
    });
  }

  return outcome;
}

/** Read the installed package's version from its package.json, else the manifest's. */
async function readPackageVersion(installedPath: string, fallback: string): Promise<string> {
  try {
    const pkgJson = await fs.readFile(path.join(installedPath, 'package.json'), 'utf-8');
    return JSON.parse(pkgJson).version || fallback;
  } catch {
    return fallback;
  }
}

/**
 * Check an extracted package in staging: the package name matches, the
 * manifest parses and validates, this Quilltap can run it, and the main file
 * exists. Returns the manifest, or the reason it was refused.
 */
async function checkStagedPackage(
  packageName: string,
  stagedPackagePath: string,
): Promise<{ manifest: PluginManifest } | { error: string }> {
  const context = 'PluginInstaller.checkStagedPackage';

  if (!(await pathExists(stagedPackagePath))) {
    logger.error('Package not found after download', { context, stagedPackagePath });
    return { error: 'Package installation failed - package not found after install' };
  }

  try {
    const pkgJson = JSON.parse(await fs.readFile(path.join(stagedPackagePath, 'package.json'), 'utf-8'));
    if (pkgJson.name && pkgJson.name !== packageName) {
      logger.error('Downloaded package name does not match', { context, expected: packageName, found: pkgJson.name });
      return { error: `Downloaded package is ${pkgJson.name}, not ${packageName}` };
    }
  } catch {
    logger.debug('Staged package has no readable package.json; relying on the manifest', { context, packageName });
  }

  const manifestPath = path.join(stagedPackagePath, 'manifest.json');
  if (!(await pathExists(manifestPath))) {
    logger.error('Plugin missing manifest.json', { context, manifestPath });
    return { error: 'Plugin does not contain a manifest.json - not a valid Quilltap plugin' };
  }

  let manifestData: unknown;
  try {
    manifestData = JSON.parse(await fs.readFile(manifestPath, 'utf-8'));
  } catch {
    logger.error('manifest.json is not valid JSON', { context, manifestPath });
    return { error: 'Invalid JSON in manifest.json' };
  }

  const validation = safeValidatePluginManifest(manifestData);
  if (!validation.success) {
    logger.error('Manifest validation failed', { context, errors: validation.errors.issues });
    return { error: `Invalid manifest: ${validation.errors.issues.map(i => i.message).join(', ')}` };
  }
  const manifest = validation.data;

  const quilltapVersion = packageJson.version;
  if (!isPluginCompatible(manifest, quilltapVersion)) {
    logger.warn('Plugin version incompatible', {
      context,
      required: manifest.compatibility.quilltapVersion,
      current: quilltapVersion,
    });
    return { error: `Plugin requires Quilltap ${manifest.compatibility.quilltapVersion}, but you have ${quilltapVersion}` };
  }

  const mainFile = manifest.main || 'index.js';
  if (!(await pathExists(path.join(stagedPackagePath, mainFile)))) {
    logger.error('Plugin main file missing', { context, mainFile });
    return { error: `Plugin's main file ${mainFile} is missing from the package` };
  }

  logger.debug('Staged package passed its checks', { context, packageName, version: manifest.version });
  return { manifest };
}

/** The reload's error for this plugin, if it has one. */
function findLoadError(
  errors: Array<{ plugin: string; error: string }>,
  packageName: string,
  safeDirName: string,
): string | undefined {
  return errors.find(e => e.plugin === packageName || e.plugin === safeDirName)?.error;
}

/** Force a full plugin rescan (the reload of Phase 1; `reloadPlugins()` later). */
async function reloadPluginSystem(): Promise<Array<{ plugin: string; error: string }>> {
  const { initializePlugins } = await import('@/lib/startup/plugin-initialization');
  const result = await initializePlugins(true);
  logger.debug('Plugin system reloaded after install step', {
    context: 'PluginInstaller.reloadPluginSystem',
    success: result.success,
    errors: result.errors.length,
  });
  return result.errors;
}

// ============================================================================
// INSTALLATION
// ============================================================================

export interface InstallOptions {
  /** The version to install; the registry's `latest` when omitted. */
  version?: string;
}

/**
 * Installs or upgrades a plugin from the npm registry, never removing a
 * working copy until its replacement has loaded:
 *
 * 1. Pick `version`, else `latest`.
 * 2. Download and extract into `<npm>/.staging/<dir>-<random>/`.
 * 3. Check the staged package; any failure deletes staging and returns.
 * 4. Swap: `<dir>` → `.previous/<dir>`, staging → `<dir>`.
 * 5. Reload the plugin system; on a load error for this plugin, put the
 *    previous copy back, reload again, and report "Kept version X".
 * 6. Delete `.previous/<dir>`, update `registry.json`, return the version.
 *
 * Installs run one at a time. The plugin system is reloaded here; callers
 * need not rescan again.
 *
 * @param packageName - npm package name (qtap-plugin-* or @org/qtap-plugin-*)
 * @param options - The version to install
 * @returns Installation result with manifest on success
 */
export async function installPlugin(
  packageName: string,
  options: InstallOptions = {},
): Promise<InstallResult> {
  logger.info('Starting plugin installation from npm', {
    context: 'PluginInstaller.installPlugin',
    packageName,
    version: options.version ?? 'latest',
  });

  // Validate package name format (supports both scoped and unscoped)
  if (!isValidPluginName(packageName)) {
    logger.warn('Invalid package name format', {
      context: 'PluginInstaller.installPlugin',
      packageName,
    });
    return {
      success: false,
      error: 'Invalid package name. Must be qtap-plugin-* or @org/qtap-plugin-* with lowercase letters, numbers, and hyphens.'
    };
  }

  return serializeInstall(() => runInstall(packageName, options));
}

async function runInstall(packageName: string, options: InstallOptions): Promise<InstallResult> {
  const context = 'PluginInstaller.installPlugin';

  // All plugins are installed site-wide
  const pluginBaseDir = getPluginsNpmDir();

  // Convert scoped package names to safe directory names (@org/pkg -> @org--pkg)
  const safeDirName = packageNameToDir(packageName);
  const pluginDir = path.join(pluginBaseDir, safeDirName);
  const stagingDir = path.join(
    pluginBaseDir,
    STAGING_DIR_NAME,
    `${safeDirName}-${randomBytes(6).toString('hex')}`,
  );
  const previousDir = path.join(pluginBaseDir, PREVIOUS_DIR_NAME, safeDirName);

  let previousVersion: string | null = null;
  let swapped = false;
  let hadPrevious = false;

  try {
    if (await pathExists(pluginDir)) {
      previousVersion = await readPackageVersion(path.join(pluginDir, 'node_modules', packageName), 'unknown');
      logger.info('Plugin already installed, will stage the update beside it', {
        context,
        packageName,
        previousVersion,
      });
    }

    // Steps 1–2: download into staging
    await fs.mkdir(stagingDir, { recursive: true });
    logger.debug('Downloading into staging', { context, packageName, stagingDir });
    const download = await installPackageFromRegistry(packageName, stagingDir, { version: options.version });
    if (!download.success) {
      logger.error('Registry install failed', { context, packageName, error: download.error });
      await fs.rm(stagingDir, { recursive: true, force: true });
      return { success: false, error: download.error || 'Installation from registry failed' };
    }

    // Step 3: check it where it stands
    const stagedPackagePath = path.join(stagingDir, 'node_modules', packageName);
    const checked = await checkStagedPackage(packageName, stagedPackagePath);
    if ('error' in checked) {
      await fs.rm(stagingDir, { recursive: true, force: true });
      logger.info('Staged package refused; working install untouched', {
        context,
        packageName,
        previousVersion,
        error: checked.error,
      });
      return { success: false, error: checked.error };
    }
    const manifest = checked.manifest;
    const installedVersion = await readPackageVersion(stagedPackagePath, manifest.version);

    // Step 4: swap
    installState.inFlight.add(safeDirName);
    hadPrevious = previousVersion !== null;
    if (hadPrevious) {
      await fs.mkdir(path.dirname(previousDir), { recursive: true });
      await fs.rm(previousDir, { recursive: true, force: true });
      await fs.rename(pluginDir, previousDir);
    }
    await fs.rename(stagingDir, pluginDir);
    swapped = true;
    logger.debug('Swapped the staged package into place', {
      context,
      packageName,
      fromVersion: previousVersion,
      toVersion: installedVersion,
    });

    // Step 5: reload, and roll back on a load error for this plugin
    let loadError: string | undefined;
    try {
      loadError = findLoadError(await reloadPluginSystem(), packageName, safeDirName);
    } catch (reloadError) {
      loadError = reloadError instanceof Error ? reloadError.message : String(reloadError);
    }

    if (loadError) {
      logger.warn('New plugin version failed to load; rolling back', {
        context,
        packageName,
        toVersion: installedVersion,
        error: loadError,
      });
      await rollBack(pluginDir, previousDir, hadPrevious);
      swapped = false;
      installState.inFlight.delete(safeDirName);
      await reloadPluginSystem().catch((error) => {
        logger.error('Plugin reload after rollback failed', {
          context,
          packageName,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      return {
        success: false,
        error: hadPrevious
          ? `Kept version ${previousVersion}: ${loadError}`
          : `${packageName} ${installedVersion} failed to load: ${loadError}`,
      };
    }

    // Step 6: finish. The new copy has loaded; from here nothing rolls back.
    swapped = false;
    await fs.rm(previousDir, { recursive: true, force: true });
    installState.inFlight.delete(safeDirName);

    await updateRegistry(pluginBaseDir, {
      name: packageName,
      version: installedVersion,
      installedAt: new Date().toISOString(),
      source: 'npm',
    });

    const installedPath = path.join(pluginDir, 'node_modules', packageName);
    const hotLoaded = hotLoadInstalledPlugin(installedPath, manifest, packageName);

    // If we hot-loaded the provider, no restart is needed for LLM_PROVIDER capability
    const requiresRestart = hotLoaded ? false : pluginRequiresRestart(manifest);

    logger.info('Plugin installed successfully', {
      context,
      packageName,
      fromVersion: previousVersion,
      version: installedVersion,
      requiresRestart,
      hotLoaded,
    });

    return { success: true, manifest, version: installedVersion, requiresRestart };

  } catch (error) {
    logger.error(
      'Plugin installation failed',
      { context, packageName },
      error instanceof Error ? error : new Error(String(error))
    );

    // Put things back as they were: never leave the plugin without its working copy.
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    if (swapped) {
      await rollBack(pluginDir, previousDir, hadPrevious).catch((rollbackError) => {
        logger.error('Rollback after a failed install failed; the next load will restore it', {
          context,
          packageName,
          error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        });
      });
    } else if (hadPrevious && !(await pathExists(pluginDir)) && (await pathExists(previousDir))) {
      // The swap stopped between its two renames.
      await fs.rename(previousDir, pluginDir).catch(() => {});
    }
    installState.inFlight.delete(safeDirName);

    if (error instanceof Error) {
      if (error.message.includes('ETIMEDOUT') || error.message.includes('timeout')) {
        return { success: false, error: 'Installation timed out - please try again' };
      }
      if (error.message.includes('ENOTFOUND')) {
        return { success: false, error: 'Could not reach npm registry - check your internet connection' };
      }
      return { success: false, error: error.message };
    }

    return { success: false, error: 'Unknown error during installation' };
  }
}

/** Undo a swap: remove the new copy and put the previous one back. */
async function rollBack(pluginDir: string, previousDir: string, hadPrevious: boolean): Promise<void> {
  await fs.rm(pluginDir, { recursive: true, force: true });
  if (hadPrevious) {
    await fs.rename(previousDir, pluginDir);
  }
  logger.debug('Rolled back plugin swap', {
    context: 'PluginInstaller.rollBack',
    pluginDir,
    restoredPrevious: hadPrevious,
  });
}

/**
 * Hot-load provider capabilities so they are available at once. Returns true
 * when any of them loaded.
 */
function hotLoadInstalledPlugin(installedPath: string, manifest: PluginManifest, packageName: string): boolean {
  const context = 'PluginInstaller.hotLoadInstalledPlugin';
  let hotLoaded = false;

  if (manifest.capabilities.includes('LLM_PROVIDER') && hotLoadProviderPlugin(installedPath, manifest)) {
    hotLoaded = true;
    logger.info('LLM provider plugin hot-loaded successfully', { context, packageName });
  }

  if (manifest.capabilities.includes('SEARCH_PROVIDER') && hotLoadSearchProviderPlugin(installedPath, manifest)) {
    hotLoaded = true;
    logger.info('Search provider plugin hot-loaded successfully', { context, packageName });
  }

  if (manifest.capabilities.includes('MODERATION_PROVIDER') && hotLoadModerationProviderPlugin(installedPath, manifest)) {
    hotLoaded = true;
    logger.info('Moderation provider plugin hot-loaded successfully', { context, packageName });
  }

  return hotLoaded;
}

// ============================================================================
// UNINSTALLATION
// ============================================================================

/**
 * Uninstalls a plugin
 *
 * @param packageName - Plugin package name
 * @returns Uninstall result
 */
export async function uninstallPlugin(
  packageName: string
): Promise<UninstallResult> {
  logger.info('Uninstalling plugin', {
    context: 'PluginInstaller.uninstallPlugin',
    packageName,
  });

  // Validate package name (supports both scoped and unscoped)
  if (!isValidPluginName(packageName)) {
    return { success: false, error: 'Invalid package name. Must be qtap-plugin-* or @org/qtap-plugin-*' };
  }

  // All plugins are in the site directory
  const pluginBaseDir = getPluginsNpmDir();

  // Convert scoped package names to safe directory names
  const safeDirName = packageNameToDir(packageName);
  const pluginDir = path.join(pluginBaseDir, safeDirName);

  try {
    // Check if plugin exists
    const exists = await fs.access(pluginDir).then(() => true).catch(() => false);
    if (!exists) {
      return { success: false, error: 'Plugin not found' };
    }

    // Remove the plugin directory
    await fs.rm(pluginDir, { recursive: true, force: true });

    // Update registry
    await removeFromRegistry(pluginBaseDir, packageName);

    logger.info('Plugin uninstalled successfully', {
      context: 'PluginInstaller.uninstallPlugin',
      packageName,
    });

    return { success: true };

  } catch (error) {
    logger.error(
      'Plugin uninstall failed',
      { context: 'PluginInstaller.uninstallPlugin', packageName },
      error instanceof Error ? error : new Error(String(error))
    );

    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

// ============================================================================
// PLUGIN LISTING
// ============================================================================

/**
 * Gets all installed plugins
 *
 * @param scope - Filter by scope ('all', 'bundled', 'site')
 * @returns List of installed plugins with their info
 */
export async function getInstalledPlugins(
  scope: 'all' | 'bundled' | 'site' = 'all'
): Promise<InstalledPluginInfo[]> {
  const plugins: InstalledPluginInfo[] = [];

  // Bundled plugins
  if (scope === 'all' || scope === 'bundled') {
    const bundled = await scanPluginDirectory(PLUGINS_DIST_DIR, 'bundled');
    plugins.push(...bundled);
  }

  // Site plugins
  if (scope === 'all' || scope === 'site') {
    const site = await scanPluginDirectory(getPluginsNpmDir(), 'site');
    plugins.push(...site);
  }

  return plugins;
}

/**
 * Checks if a plugin is installed
 *
 * @param packageName - Plugin package name
 * @returns True if installed in any scope
 */
export async function isPluginInstalled(
  packageName: string
): Promise<{ installed: boolean; scope?: 'bundled' | 'site' }> {
  // Convert scoped package names to safe directory names for path lookups
  const safeDirName = packageNameToDir(packageName);

  // Check bundled (bundled plugins use package name directly as directory)
  const bundledPath = path.join(PLUGINS_DIST_DIR, packageName, 'manifest.json');
  if (await fs.access(bundledPath).then(() => true).catch(() => false)) {
    return { installed: true, scope: 'bundled' };
  }

  // Check site (npm-installed plugins use safe directory name, but node_modules uses package name)
  const sitePath = path.join(getPluginsNpmDir(), safeDirName, 'node_modules', packageName, 'manifest.json');
  if (await fs.access(sitePath).then(() => true).catch(() => false)) {
    return { installed: true, scope: 'site' };
  }

  return { installed: false };
}

// ============================================================================
// HELPERS
// ============================================================================

/**
 * Scans a plugin directory for installed plugins
 */
async function scanPluginDirectory(
  baseDir: string,
  source: 'bundled' | 'site'
): Promise<InstalledPluginInfo[]> {
  const plugins: InstalledPluginInfo[] = [];

  try {
    const dirExists = await fs.access(baseDir).then(() => true).catch(() => false);
    if (!dirExists) {
      return plugins;
    }

    const entries = await fs.readdir(baseDir, { withFileTypes: true });

    // Load registry for installation dates
    let registry: PluginRegistry = { plugins: [] };
    if (source !== 'bundled') {
      try {
        const registryPath = path.join(baseDir, 'registry.json');
        const content = await fs.readFile(registryPath, 'utf-8');
        registry = JSON.parse(content);
      } catch {
        // Registry doesn't exist yet
      }
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      // Check for valid plugin directory names:
      // - Unscoped: qtap-plugin-*
      // - Scoped (converted): @org--qtap-plugin-*
      const isUnscopedPlugin = entry.name.startsWith('qtap-plugin-');
      const isScopedPlugin = entry.name.startsWith('@') && entry.name.includes('--qtap-plugin-');
      if (!isUnscopedPlugin && !isScopedPlugin) continue;

      // Convert directory name back to package name for scoped packages
      const packageName = dirToPackageName(entry.name);
      let pluginPath = path.join(baseDir, entry.name);

      // For npm-installed plugins, the actual plugin is in node_modules
      // node_modules uses the actual package name (with /), not the safe directory name
      if (source !== 'bundled') {
        const npmPath = path.join(pluginPath, 'node_modules', packageName);
        const npmExists = await fs.access(npmPath).then(() => true).catch(() => false);
        if (npmExists) {
          pluginPath = npmPath;
        }
      }

      const manifestPath = path.join(pluginPath, 'manifest.json');
      try {
        const manifestContent = await fs.readFile(manifestPath, 'utf-8');
        const manifestData = JSON.parse(manifestContent);
        const validation = safeValidatePluginManifest(manifestData);

        if (!validation.success) {
          logger.warn('Invalid plugin manifest during scan', {
            context: 'PluginInstaller.scanPluginDirectory',
            plugin: entry.name,
            errors: validation.errors.issues,
          });
          continue;
        }

        // Get version from package.json if available
        let version = validation.data.version;
        try {
          const pkgJson = await fs.readFile(path.join(pluginPath, 'package.json'), 'utf-8');
          version = JSON.parse(pkgJson).version || version;
        } catch {
          // Use manifest version
        }

        // Find installation date from registry (uses package name, not directory name)
        const registryEntry = registry.plugins.find(p => p.name === packageName);

        plugins.push({
          name: validation.data.name,
          version,
          source,
          manifest: validation.data,
          installedAt: registryEntry?.installedAt,
        });

      } catch (error) {
        logger.warn('Failed to load plugin manifest', {
          context: 'PluginInstaller.scanPluginDirectory',
          plugin: entry.name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } catch (error) {
  }

  return plugins;
}

/**
 * Updates the plugin registry with a new entry
 */
async function updateRegistry(
  baseDir: string,
  plugin: PluginRegistryEntry
): Promise<void> {
  const registryPath = path.join(baseDir, 'registry.json');

  let registry: PluginRegistry = { plugins: [] };
  try {
    const content = await fs.readFile(registryPath, 'utf-8');
    registry = JSON.parse(content);
  } catch {
    // Registry doesn't exist yet
  }

  // Remove existing entry for this plugin if any
  registry.plugins = registry.plugins.filter(p => p.name !== plugin.name);
  registry.plugins.push(plugin);

  await fs.mkdir(baseDir, { recursive: true });
  await writeFileAtomic(registryPath, JSON.stringify(registry, null, 2));
}

/**
 * Removes a plugin from the registry
 */
async function removeFromRegistry(
  baseDir: string,
  packageName: string
): Promise<void> {
  const registryPath = path.join(baseDir, 'registry.json');

  let registry: PluginRegistry = { plugins: [] };
  try {
    const content = await fs.readFile(registryPath, 'utf-8');
    registry = JSON.parse(content);
  } catch {
    return; // Registry doesn't exist
  }

  const previousCount = registry.plugins.length;
  registry.plugins = registry.plugins.filter(p => p.name !== packageName);

  if (registry.plugins.length !== previousCount) {
    await writeFileAtomic(registryPath, JSON.stringify(registry, null, 2));
  }
}

// ============================================================================
// EXPORTS
// ============================================================================

export {
  getPluginsNpmDir,
  PLUGINS_DIST_DIR,
};
