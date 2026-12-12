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
import { assessContract } from '@quilltap/plugin-sdk';
import { safeValidateManifest, type PluginManifest } from '@/lib/schemas/plugin-manifest';
import { getNpmPluginsDir } from '@/lib/paths';
import { getPublishedVersions, installPackageFromRegistry } from './registry-client';
import { chooseInstallableVersion } from './published-versions';
import { compareVersions, parseVersion } from '@/lib/utils/semver';
import { processSingleton } from '@/lib/utils/process-singleton';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';

// ============================================================================
// TYPES
// ============================================================================

export interface InstallResult {
  success: boolean;
  error?: string;
  /**
   * Set when an install with no version was refused because the newest
   * version this Quilltap can install is older than the installed one (#576).
   * `version` is then that newest version and `installedVersion` the
   * installed one.
   */
  code?: 'WOULD_DOWNGRADE';
  manifest?: PluginManifest;
  version?: string;
  /** The version installed before this call, when the refusal or `unchanged` answer names it. */
  installedVersion?: string;
  /**
   * Set when an install with no version found the installed version already
   * the newest this Quilltap can install: nothing was downloaded or changed.
   */
  unchanged?: boolean;
  /** What happened, for an `unchanged` answer. */
  message?: string;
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

/**
 * What the installed-plugin listing knows of a plugin's manifest: enough to
 * name it and link to it. An npm plugin built for an older plugin contract is
 * still listed (so the update check can offer a rebuilt version), from these
 * fields of its raw manifest; it does not load.
 */
export type InstalledPluginManifest = Pick<PluginManifest, 'name' | 'title' | 'description' | 'homepage' | 'repository'>;

export interface InstalledPluginInfo {
  name: string;
  version: string;
  source: 'bundled' | 'site';
  manifest: InstalledPluginManifest;
  installedAt?: string;
  /** Why this plugin does not load (an npm plugin with no contract stamp). */
  loadError?: string;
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

/**
 * Run changes to the installed set (installs and uninstalls) one at a time in
 * this process: an uninstall started during an install waits for it (#608).
 */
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

  if (isJobChild()) {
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

/** The name and stamp fields of raw manifest data, for `assessContract`. */
function rawStamp(data: unknown, fallbackName: string): { name: string; contract?: unknown; sdkVersion?: unknown } {
  const fields = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  return {
    name: typeof fields.name === 'string' ? fields.name : fallbackName,
    contract: fields.contract,
    sdkVersion: fields.sdkVersion,
  };
}

/**
 * Step 1 when no version was asked for: the newest published version whose
 * `package.json` stamp passes `assessContract`, judged from the packument
 * (a plugin installed at a prerelease may also be given a version above it;
 * see `chooseInstallableVersion`). Whether that is older than the installed
 * version is the caller's question ({@link judgeAgainstInstalled}).
 * Newer versions that fail are logged; when none passes, the newest refusal
 * is the error, so the user reads why (an older contract, or a newer Quilltap
 * needed) before anything is downloaded.
 */
async function chooseVersionToInstall(
  packageName: string,
  installedVersion: string | null,
): Promise<{ version: string } | { error: string }> {
  const context = 'PluginInstaller.chooseVersionToInstall';
  const published = await getPublishedVersions(packageName);
  if (!published) {
    return { error: `Could not read ${packageName} from the npm registry` };
  }
  const choice = chooseInstallableVersion(packageName, published.versions, published.latest, {
    installed: installedVersion ?? undefined,
  });
  if (choice.refused.length > 0) {
    logger.info('Published versions this Quilltap cannot run were passed over', {
      context,
      packageName,
      refused: choice.refused.map((r) => `${r.version} (${r.assessment.code})`),
    });
  }
  if (!choice.version) {
    const newest = choice.refused[0];
    return {
      error: newest
        ? `Version ${newest.version}: ${newest.assessment.message}`
        : `No published version of ${packageName} to install`,
    };
  }
  logger.debug('Chose the version to install', { context, packageName, version: choice.version, latest: published.latest ?? null });
  return { version: choice.version };
}

/**
 * An install with no version must never go backwards, nor reinstall what is
 * already the newest (#576; owner's decision of 2026-12-10: a would-be
 * downgrade is refused with the reason, not confirmed). Returns the answer to
 * give instead of installing, or null to go on. An explicit version is never
 * judged here: it installs, an older one included. An installed version that
 * is not a version number ("unknown") cannot be compared, so the install goes
 * on.
 */
export function judgeAgainstInstalled(
  packageName: string,
  installedVersion: string | null,
  chosenVersion: string,
): InstallResult | null {
  const context = 'PluginInstaller.judgeAgainstInstalled';
  if (installedVersion === null || !parseVersion(installedVersion)) {
    logger.debug('No comparable installed version; installing the chosen one', { context, packageName, installedVersion, chosenVersion });
    return null;
  }
  const order = compareVersions(chosenVersion, installedVersion);
  logger.debug('Compared the chosen version with the installed one', { context, packageName, installedVersion, chosenVersion, order });
  if (order > 0) return null;
  if (order === 0) {
    return {
      success: true,
      unchanged: true,
      version: installedVersion,
      installedVersion,
      message: `${packageName} ${installedVersion} is already installed, and it is the newest version this Quilltap can install. Nothing was changed.`,
    };
  }
  return {
    success: false,
    code: 'WOULD_DOWNGRADE',
    installedVersion,
    version: chosenVersion,
    error:
      `${packageName} ${installedVersion} is installed, which is newer than ${chosenVersion}, the newest version this Quilltap can install. ` +
      `Nothing was changed. To install ${chosenVersion} anyway, ask for that version by number.`,
  };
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

  // A plugin must carry the contract stamp: one without `contract` is refused
  // with assessContract's CONTRACT_MISSING message.
  const stamp = assessContract(rawStamp(manifestData, packageName));
  if (!stamp.ok && stamp.code === 'CONTRACT_MISSING') {
    logger.warn('Staged package built for an older plugin contract', { context, packageName });
    return { error: stamp.message };
  }

  const validation = safeValidateManifest(manifestData);
  if (!validation.success) {
    logger.error('Manifest validation failed', { context, errors: validation.errors.issues });
    return { error: `Invalid manifest: ${validation.errors.issues.map(i => i.message).join(', ')}` };
  }
  const assessment = assessContract(validation.data);
  if (!assessment.ok) {
    logger.warn('Plugin refused by its contract stamp', { context, code: assessment.code });
    return { error: assessment.message };
  }
  const manifest: PluginManifest = validation.data;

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

/**
 * Reload the plugins (`reloadPlugins()`, which also tells the job child) and
 * return the load errors and whether the reload loaded the plugins at all (a
 * theme-only reload, when the saved on/off choices could not be read, loads
 * none). Imported lazily: the loader imports this module for its install
 * recovery.
 */
async function reloadAfterInstallStep(): Promise<{ errors: Array<{ plugin: string; error: string }>; loaded: boolean }> {
  const { reloadPlugins } = await import('./loader');
  const result = await reloadPlugins();
  const loaded = !result.themesOnly;
  logger.debug('Plugins reloaded after install step', {
    context: 'PluginInstaller.reloadAfterInstallStep',
    success: result.success,
    loaded,
    errors: result.errors.length,
  });
  return { errors: result.errors, loaded };
}

// ============================================================================
// INSTALLATION
// ============================================================================

export interface InstallOptions {
  /**
   * The version to install, exactly (an older one too). When omitted, the
   * newest version this Quilltap can install, unless that is the installed
   * version (nothing changes) or older than it (refused, `WOULD_DOWNGRADE`).
   */
  version?: string;
}

/**
 * Installs or upgrades a plugin from the npm registry, never removing a
 * working copy until its replacement has loaded:
 *
 * 1. Pick `version`, else the newest published version whose `package.json`
 *    contract stamp passes `assessContract` (read from the packument). Newer
 *    versions that fail are logged, not offered; when none passes, the
 *    newest one's refusal is the error. Without `version`, a choice older
 *    than the installed version is refused (`WOULD_DOWNGRADE`) and one equal
 *    to it is answered `unchanged`; neither downloads anything (#576).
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

    // Step 1: the version asked for, else the newest whose stamp passes,
    // never older than the installed one and never the same again (#576)
    const chosen = options.version
      ? { version: options.version }
      : await chooseVersionToInstall(packageName, previousVersion);
    if ('error' in chosen) {
      return { success: false, error: chosen.error };
    }
    if (!options.version) {
      const instead = judgeAgainstInstalled(packageName, previousVersion, chosen.version);
      if (instead) {
        if (instead.unchanged) {
          logger.info('Plugin already at the newest installable version; nothing installed', { context, packageName, version: chosen.version });
        } else {
          logger.warn('Install with no version refused: it would downgrade the plugin', {
            context,
            packageName,
            installedVersion: previousVersion,
            newestInstallable: chosen.version,
          });
        }
        return instead;
      }
    }

    // Step 2: download into staging
    await fs.mkdir(stagingDir, { recursive: true });
    logger.debug('Downloading into staging', { context, packageName, version: chosen.version, stagingDir });
    const download = await installPackageFromRegistry(packageName, stagingDir, { version: chosen.version });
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
      const reload = await reloadAfterInstallStep();
      // A reload that loaded no plugin has not shown the new version loads:
      // it is not a verified install, so the previous version is kept.
      loadError = reload.loaded
        ? findLoadError(reload.errors, packageName, safeDirName)
        : `the plugins could not be loaded to check the new version (${
            reload.errors.map((e) => e.error).join('; ') || 'the saved plugin on/off choices could not be read'
          }). Try again in a moment.`;
    } catch (reloadError) {
      loadError = getErrorMessage(reloadError);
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
      await reloadAfterInstallStep().catch((error) => {
        logger.error('Plugin reload after rollback failed', {
          context,
          packageName,
          error: getErrorMessage(error),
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

    logger.info('Plugin installed successfully', {
      context,
      packageName,
      fromVersion: previousVersion,
      version: installedVersion,
    });

    return { success: true, manifest, version: installedVersion };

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
          error: getErrorMessage(rollbackError),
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
  logger.debug('Uninstall queued behind any install or uninstall in progress', {
    context: 'PluginInstaller.uninstallPlugin',
    packageName,
  });
  return serializeInstall(() => uninstallPluginNow(packageName));
}

/** {@link uninstallPlugin}'s work, run inside the install lock. */
async function uninstallPluginNow(packageName: string): Promise<UninstallResult> {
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
      error: getErrorMessage(error),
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

type ListedManifest =
  | { success: true; manifest: InstalledPluginManifest; version: string; loadError?: string }
  | { success: false; issues: unknown };

/**
 * Read a manifest for the installed-plugin listing. A stamped manifest must
 * pass the contract's schema. An unstamped one is listed by its name and
 * links, with the CONTRACT_MISSING message as its load error, so the update
 * check can still offer a rebuilt version.
 */
function readListedManifest(data: unknown, packageName: string): ListedManifest {
  const assessment = assessContract(rawStamp(data, packageName));
  if (assessment.ok || assessment.code !== 'CONTRACT_MISSING') {
    const validation = safeValidateManifest(data);
    return validation.success
      ? { success: true, manifest: validation.data, version: validation.data.version }
      : { success: false, issues: validation.errors.issues };
  }
  const fields = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const text = (key: string): string | undefined => (typeof fields[key] === 'string' ? (fields[key] as string) : undefined);
  const name = text('name') ?? packageName;
  return {
    success: true,
    manifest: {
      name,
      title: text('title') ?? name,
      description: text('description') ?? '',
      homepage: text('homepage'),
      repository: fields.repository as InstalledPluginManifest['repository'],
    },
    version: text('version') ?? '0.0.0',
    loadError: assessment.message,
  };
}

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
        const listed = readListedManifest(manifestData, packageName);

        if (!listed.success) {
          logger.warn('Invalid plugin manifest during scan', {
            context: 'PluginInstaller.scanPluginDirectory',
            plugin: entry.name,
            errors: listed.issues,
          });
          continue;
        }

        // Get version from package.json if available
        let version = listed.version;
        try {
          const pkgJson = await fs.readFile(path.join(pluginPath, 'package.json'), 'utf-8');
          version = JSON.parse(pkgJson).version || version;
        } catch {
          // Use manifest version
        }

        // Find installation date from registry (uses package name, not directory name)
        const registryEntry = registry.plugins.find(p => p.name === packageName);

        plugins.push({
          name: listed.manifest.name,
          version,
          source,
          manifest: listed.manifest,
          installedAt: registryEntry?.installedAt,
          ...(listed.loadError ? { loadError: listed.loadError } : {}),
        });

      } catch (error) {
        logger.warn('Failed to load plugin manifest', {
          context: 'PluginInstaller.scanPluginDirectory',
          plugin: entry.name,
          error: getErrorMessage(error),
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
