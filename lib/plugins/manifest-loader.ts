/**
 * Plugin Manifest Loader
 *
 * Utilities for loading and validating plugin manifests from the filesystem.
 */

import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { logger } from '@/lib/logger';
import { assessContract, type ContractStampSource } from '@quilltap/plugin-sdk';
import {
  safeValidateManifest,
  type PluginManifest,
  type PluginCapability,
} from '@/lib/schemas/plugin-manifest';
import { isSitePluginEnabled } from './site-plugins';
import { getNpmPluginsDir, getDevPluginsDir } from '@/lib/paths';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { bundledPluginsDir } from '@/lib/cli-core/plugins/load-module';

// ============================================================================
// TYPES
// ============================================================================

/**
 * Where a plugin was found: `'included'` (bundled, the app's `plugins/dist/`),
 * `'npm'` (installed from npm, `<data>/plugins/npm/`) or `'linked'` (a
 * development plugin, `<data>/plugins/dev/`). Only these three folders are
 * scanned.
 */
export type PluginSource = 'included' | 'npm' | 'linked';


export interface LoadedPlugin {
  /** The manifest, as the contract has it. */
  manifest: PluginManifest;
  pluginPath: string;
  manifestPath: string;
  enabled: boolean;
  /** What the manifest declared. */
  capabilities: PluginCapability[];
  source: PluginSource;
  /** Version from package.json (preferred for display) */
  packageVersion?: string;
  /** Package name from package.json (for npm packages, may be scoped like @org/name) */
  packageName?: string;
}

export interface PluginLoadError {
  pluginName: string;
  pluginPath: string;
  error: string;
  details?: unknown;
  /** The folder the plugin was found in, when a scan refused it. */
  source?: PluginSource;
  /** Its package name (`@scope/name` for a scoped npm plugin), when a scan refused it. */
  packageName?: string;
  /** Set when the entry, or its manifest file, is there and could not be read (`EACCES` on a stat or a read): a copy already loaded is kept. */
  unreadable?: true;
}

export interface FolderScan {
  source: PluginSource;
  status: 'read' | 'absent' | 'unreadable';
  /** Set when status is 'unreadable'. */
  error?: string;
}

export interface PluginScanResult {
  plugins: LoadedPlugin[];
  errors: PluginLoadError[];
  folders: FolderScan[];
  /**
   * The `providerConfig.providerName` of every manifest the scan read whose
   * `providerConfig.runsLocally` is true: the plugins listed in `plugins`,
   * and also those the site configuration leaves out and those refused by
   * their contract stamp after their manifest was read. The source of
   * `lib/plugins/provider-locality.ts`. Absent, the plugin registry takes it
   * from `plugins`.
   */
  localProviderNames?: string[];
}

// ============================================================================
// CONSTANTS
// ============================================================================

const PLUGINS_DIST_DIR = bundledPluginsDir();
const MANIFEST_FILENAME = 'manifest.json';

function errnoCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch (error) {
    const code = errnoCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/** True only when the path is known to be gone (ENOENT or ENOTDIR). An unreadable path is not gone. */
export async function pluginPathIsGone(pluginPath: string): Promise<boolean> {
  try {
    await fs.stat(pluginPath);
    return false;
  } catch (error) {
    const code = errnoCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      logger.debug('Carried plugin path is gone', { pluginPath, code });
      return true;
    }
    logger.debug('Could not stat carried plugin path; keeping plugin', {
      pluginPath,
      code,
      error: getErrorMessage(error),
    });
    return false;
  }
}

/**
 * Get the npm plugins directory path
 * Uses the data directory for persistence across app updates
 */
function getPluginsNpmDir(): string {
  return getNpmPluginsDir();
}

/**
 * Get the development plugins directory path (<data>/plugins/dev).
 * The only plugin folder where symlinks are followed.
 */
function getPluginsDevDir(): string {
  return getDevPluginsDir();
}

/**
 * Check if a directory name is a valid plugin directory
 * Handles both unscoped (qtap-plugin-*) and scoped (@org--qtap-plugin-*) directories
 */
function isPluginDirectoryName(dirName: string): boolean {
  // Unscoped: qtap-plugin-openai
  if (dirName.startsWith('qtap-plugin-')) return true;
  // Scoped (converted): @quilltap--qtap-plugin-gab-ai
  if (dirName.startsWith('@') && dirName.includes('--qtap-plugin-')) return true;
  return false;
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
// HELPERS
// ============================================================================

/**
 * Reads the version from a plugin's package.json
 * @param pluginPath - Path to the plugin directory
 * @returns Version string or undefined if not found
 */
async function getPackageVersion(pluginPath: string): Promise<string | undefined> {
  const packageJson = await readPackageJson(pluginPath);
  return typeof packageJson?.version === 'string' ? packageJson.version : undefined;
}

/**
 * Get the package name from package.json
 * @param pluginPath - Path to the plugin directory
 * @returns Package name (may be scoped like @org/name) or undefined
 */
async function getPackageName(pluginPath: string): Promise<string | undefined> {
  const packageJson = await readPackageJson(pluginPath);
  return typeof packageJson?.name === 'string' ? packageJson.name : undefined;
}

type PackageJsonShape = {
  name?: string;
  version?: string;
};

async function readPackageJson(pluginPath: string): Promise<PackageJsonShape | null> {
  try {
    const packageJsonPath = path.join(pluginPath, 'package.json');
    const packageJson = JSON.parse(await fs.readFile(packageJsonPath, 'utf-8')) as PackageJsonShape;
    return packageJson;
  } catch {
    return null;
  }
}

// ============================================================================
// MANIFEST LOADING
// ============================================================================

/** A manifest read and judged: the form the host holds, and what it declared. */
export type ManifestReadResult =
  | { success: true; manifest: PluginManifest; capabilities: PluginCapability[] }
  /**
   * `manifest` is set when the manifest passed the contract's schema and was
   * refused by its contract stamp: it was read, and what it declares about
   * itself (whether its provider runs locally) still holds.
   */
  | {
      success: false;
      error: string;
      details?: unknown;
      manifest?: PluginManifest;
      /** The manifest file is there and could not be read (`EACCES`, `EIO`, …): nothing is known about the plugin. */
      unreadable?: true;
    };

/** The name and stamp fields of raw manifest data, for `assessContract`. */
function contractStampOf(data: unknown): ContractStampSource {
  if (!data || typeof data !== 'object') return {};
  const { name, contract, sdkVersion } = data as Record<string, unknown>;
  return { name: typeof name === 'string' ? name : undefined, contract, sdkVersion };
}

/**
 * Judge parsed manifest data against the plugin contract.
 *
 * A manifest must carry the contract stamp and pass the contract's schema and
 * `assessContract`, whose message is the plugin's load error. One without a
 * `contract` field, from any folder, is refused with `assessContract`'s
 * `CONTRACT_MISSING` message, which tells its author to rebuild it against the
 * plugin SDK.
 *
 * @param data - Parsed `manifest.json`
 * @param source - The folder the plugin was found in
 */
export function readManifestData(data: unknown, source: PluginSource): ManifestReadResult {
  const stamp = assessContract(contractStampOf(data));
  if (!stamp.ok && stamp.code === 'CONTRACT_MISSING') {
    logger.warn('Plugin refused: built for an older plugin contract', { source, plugin: contractStampOf(data).name });
    return { success: false, error: stamp.message, details: { code: stamp.code } };
  }

  const result = safeValidateManifest(data);
  if (!result.success) {
    return { success: false, error: 'Manifest validation failed', details: result.errors.issues };
  }
  const assessment = assessContract(result.data);
  if (!assessment.ok) {
    logger.warn('Plugin refused by its contract stamp', {
      plugin: result.data.name,
      code: assessment.code,
      contract: result.data.contract,
      sdkVersion: result.data.sdkVersion,
    });
    return { success: false, error: assessment.message, details: { code: assessment.code }, manifest: result.data };
  }
  return { success: true, manifest: result.data, capabilities: [...result.data.capabilities] };
}

/**
 * Loads and validates a plugin manifest from a file
 * @param manifestPath - Path to the manifest.json file
 * @param source - The folder it was found in (see {@link readManifestData})
 * @returns Validated manifest or null if invalid
 */
export async function loadPluginManifest(
  manifestPath: string,
  source: PluginSource,
): Promise<PluginManifest | null> {
  const result = await loadPluginManifestSafe(manifestPath, source);
  if (result.success) return result.manifest;
  logger.error('Failed to load plugin manifest:', { manifestPath, error: result.error, details: result.details });
  return null;
}

/**
 * Loads a plugin manifest with detailed error information
 * @param manifestPath - Path to the manifest.json file
 * @param source - The folder it was found in (see {@link readManifestData})
 * @returns Success or error result
 */
export async function loadPluginManifestSafe(
  manifestPath: string,
  source: PluginSource,
): Promise<ManifestReadResult> {
  try {
    const content = await fs.readFile(manifestPath, 'utf-8');
    const data = JSON.parse(content);
    return readManifestData(data, source);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return {
        success: false,
        error: 'Invalid JSON in manifest file',
        details: error.message,
      };
    }

    // "Could not read" is not "not a plugin": only a file that is gone is a
    // plain failure. Anything else says nothing about the plugin, and a copy
    // already loaded is kept (#1458).
    const code = errnoCode(error);
    return {
      success: false,
      error: 'Failed to read manifest file',
      details: getErrorMessage(error),
      ...(code === 'ENOENT' || code === 'ENOTDIR' ? {} : { unreadable: true as const }),
    };
  }
}

// ============================================================================
// PLUGIN DISCOVERY
// ============================================================================

/**
 * Checks if a directory is a valid plugin directory
 * @param dirPath - Path to check
 * @returns True if the directory contains a valid plugin
 */
async function isPluginDirectory(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dirPath);
    if (!stat.isDirectory()) return false;

    const manifestPath = path.join(dirPath, MANIFEST_FILENAME);
    const manifestStat = await fs.stat(manifestPath);
    return manifestStat.isFile();
  } catch (error) {
    const code = errnoCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/**
 * Checks whether a symlink resolves to a directory. A dangling link (`ENOENT`
 * or `ENOTDIR`), or a link to a file, is logged and skipped. Any other error
 * (such as `EACCES` or `ELOOP`) is thrown so the entry's scan catch records it
 * as that plugin's error.
 * @param linkPath - Path of the symlink
 */
async function isSymlinkToDirectory(linkPath: string): Promise<boolean> {
  try {
    const target = await fs.stat(linkPath);
    if (target.isDirectory()) return true;
    logger.debug('Skipping development plugin symlink that is not a directory', { linkPath });
    return false;
  } catch (error) {
    const code = errnoCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      logger.warn('Skipping development plugin symlink whose target is missing', {
        linkPath,
        error: getErrorMessage(error),
      });
      return false;
    }
    throw error;
  }
}

/** A folder the scan reads, and the source of what it finds there. */
interface PluginFolder {
  dirPath: string;
  source: PluginSource;
}

/**
 * The three plugin folders, in scan order: bundled (`plugins/dist/`), npm
 * installs (`<data>/plugins/npm/`) and development plugins
 * (`<data>/plugins/dev/`, the only folder where symlinks are followed). A
 * plugin found in a later folder replaces one of the same name found earlier.
 */
function pluginFolders(): PluginFolder[] {
  return [
    { dirPath: PLUGINS_DIST_DIR, source: 'included' },
    { dirPath: getPluginsNpmDir(), source: 'npm' },
    { dirPath: getPluginsDevDir(), source: 'linked' },
  ];
}

/**
 * Where a plugin folder's manifest is. An npm install keeps the package under
 * `<dir>/node_modules/<package name>/` (the package name, with its `/`, not
 * the safe directory name); the other folders hold the plugin itself.
 */
async function locatePlugin(
  folder: PluginFolder,
  dirName: string,
  packageName: string,
): Promise<{ pluginPath: string; manifestPath: string }> {
  const pluginPath = path.join(folder.dirPath, dirName);
  if (folder.source === 'npm') {
    const npmPluginPath = path.join(pluginPath, 'node_modules', packageName);
    const npmManifestPath = path.join(npmPluginPath, MANIFEST_FILENAME);
    if (await pathExists(npmManifestPath)) {
      return { pluginPath: npmPluginPath, manifestPath: npmManifestPath };
    }
  }
  return { pluginPath, manifestPath: path.join(pluginPath, MANIFEST_FILENAME) };
}

/**
 * Scans the three plugin folders for plugins: the app's `plugins/dist/`
 * (bundled), the data directory's `plugins/npm/` (npm installs) and
 * `plugins/dev/` (development plugins; the only folder where symlinks are
 * followed).
 * @returns Scan results with loaded plugins and errors
 */
export async function scanPlugins(): Promise<PluginScanResult> {
  const result: PluginScanResult = {
    plugins: [],
    errors: [],
    folders: [],
    localProviderNames: [],
  };

  // Where a provider's models run is the manifest's own statement: it is
  // noted for every manifest read, before the site filter, so a plugin left
  // out or refused after its manifest was read still answers.
  const noteLocality = (manifest: PluginManifest | undefined) => {
    const config = manifest?.providerConfig;
    if (!config?.runsLocally || !config.providerName) return;
    result.localProviderNames!.push(config.providerName);
    logger.debug('Plugin manifest declares a local provider', {
      plugin: manifest!.name,
      provider: config.providerName,
    });
  };

  const scanDirectory = async (folder: PluginFolder) => {
    const { dirPath, source } = folder;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') {
        result.folders.push({ source, status: 'absent' });
        if (source === 'npm') {
          try {
            await fs.mkdir(dirPath, { recursive: true });
          } catch (mkdirError) {
            logger.debug('Could not create absent npm plugins directory', {
              dirPath,
              source,
              error: getErrorMessage(mkdirError),
            });
          }
        }
        return;
      }
      const message = getErrorMessage(error);
      logger.warn('Failed to scan plugin directory', {
        dirPath,
        source,
        error: message,
      });
      result.folders.push({ source, status: 'unreadable', error: message });
      return;
    }

    result.folders.push({ source, status: 'read' });

    for (const entry of entries) {
      // Skip non-plugin directories (handles both unscoped and scoped directory names)
      if (!isPluginDirectoryName(entry.name)) continue;
      const entryPath = path.join(dirPath, entry.name);
      const packageName = dirToPackageName(entry.name);

      try {
        // A Dirent for a symlink reports isDirectory() false. Symlinks are
        // followed in the dev folder only, and only to a directory.
        if (!entry.isDirectory()) {
          if (source !== 'linked' || !entry.isSymbolicLink()) continue;
          if (!(await isSymlinkToDirectory(entryPath))) continue;
        }

        const { pluginPath, manifestPath } = await locatePlugin(folder, entry.name, packageName);

        if (!(await isPluginDirectory(pluginPath))) {
          continue;
        }

        const loadResult = await loadPluginManifestSafe(manifestPath, source);

        noteLocality(loadResult.manifest);

        if (!loadResult.success) {
          result.errors.push({
            pluginName: entry.name,
            pluginPath,
            error: loadResult.error,
            details: loadResult.details,
            source,
            packageName,
            ...(loadResult.unreadable ? { unreadable: true as const } : {}),
          });
          continue;
        }

        const manifest = loadResult.manifest;

        // Check if plugin is enabled by site configuration
        if (!isSitePluginEnabled(manifest.name)) {
          continue;
        }

        if (source === 'linked') {
          logger.debug('Development plugin found', {
            plugin: manifest.name,
            pluginPath,
            symlink: entry.isSymbolicLink(),
          });
        }
        const [packageVersion, npmPackageName] = await Promise.all([
          getPackageVersion(pluginPath),
          getPackageName(pluginPath),
        ]);

        result.plugins.push({
          manifest,
          pluginPath,
          manifestPath,
          enabled: manifest.enabledByDefault ?? false,
          capabilities: loadResult.capabilities,
          source,
          packageVersion,
          packageName: npmPackageName,
        });
      } catch (error) {
        logger.warn('Could not read plugin folder', {
          plugin: entry.name,
          pluginPath: entryPath,
          source,
          error: getErrorMessage(error),
        });
        result.errors.push({
          pluginName: entry.name,
          pluginPath: entryPath,
          error: `Could not read plugin folder: ${publicErrorMessage(error)}`,
          source,
          packageName,
          unreadable: true,
        });
      }
    }
  };

  for (const folder of pluginFolders()) {
    await scanDirectory(folder);
  }

  logger.debug('Plugin folders scanned', {
    plugins: result.plugins.length,
    errors: result.errors.length,
    folders: result.folders.map((f) => `${f.source}:${f.status}`),
  });

  return result;
}

/**
 * Loads a specific plugin by name, from the first of the three plugin
 * folders that holds it: bundled, then npm, then dev.
 * @param pluginName - Name of the plugin (directory name, or a scoped package name)
 * @returns Loaded plugin or null if not found/invalid
 */
export async function loadPlugin(pluginName: string): Promise<LoadedPlugin | null> {
  // Convert scoped package names to safe directory names for filesystem lookup
  // @quilltap/qtap-plugin-gab-ai -> @quilltap--qtap-plugin-gab-ai
  const safeDirName = pluginName.startsWith('@') && pluginName.includes('/')
    ? pluginName.replace('/', '--')
    : pluginName;

  let found: { pluginPath: string; manifestPath: string; source: PluginSource } | null = null;
  for (const folder of pluginFolders()) {
    const located = await locatePlugin(folder, safeDirName, pluginName);
    if (await isPluginDirectory(located.pluginPath)) {
      found = { ...located, source: folder.source };
      break;
    }
  }

  if (!found) {
    logger.warn('Plugin directory not found or invalid:', { pluginName });
    return null;
  }

  const { pluginPath, manifestPath, source } = found;

  const loadResult = await loadPluginManifestSafe(manifestPath, source);
  if (!loadResult.success) {
    logger.error('Failed to load plugin:', {
      pluginName,
      error: loadResult.error,
      details: loadResult.details,
    });
    return null;
  }

  const manifest = loadResult.manifest;
  const packageVersion = await getPackageVersion(pluginPath);

  return {
    manifest,
    pluginPath,
    manifestPath,
    enabled: manifest.enabledByDefault ?? false,
    capabilities: loadResult.capabilities,
    source,
    packageVersion,
  };
}

// ============================================================================
// EXPORTS
// ============================================================================

export {
  PLUGINS_DIST_DIR,
  getPluginsNpmDir,
  getPluginsDevDir,
  MANIFEST_FILENAME,
};
