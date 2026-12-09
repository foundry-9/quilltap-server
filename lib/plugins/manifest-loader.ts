/**
 * Plugin Manifest Loader
 *
 * Utilities for loading and validating plugin manifests from the filesystem.
 */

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
import {
  adaptLegacyManifest,
  isLegacyManifestData,
  isPluginCompatible,
  safeValidatePluginManifest as safeValidateLegacyManifest,
  type PluginCapability as LegacyPluginCapability,
} from './legacy-contract';
import { getNpmPluginsDir, getDevPluginsDir } from '@/lib/paths';
import { getErrorMessage } from '@/lib/error-utils';
import { bundledPluginsDir } from '@/lib/cli-core/plugins/load-module';
import packageJson from '@/package.json';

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

/**
 * A capability a plugin declared. A contract-1 plugin can declare only the
 * contract's capabilities; a contract-0 one keeps whatever its manifest
 * listed, so the theme registry can still refuse a contract-0 `THEME` plugin.
 */
export type LoadedPluginCapability = PluginCapability | LegacyPluginCapability;

export interface LoadedPlugin {
  /**
   * The manifest, as contract 1 has it. A contract-0 manifest is held in its
   * contract-1 form (`adaptLegacyManifest`) and has no `contract` field.
   */
  manifest: PluginManifest;
  pluginPath: string;
  manifestPath: string;
  enabled: boolean;
  /** What the manifest declared (see {@link LoadedPluginCapability}). */
  capabilities: LoadedPluginCapability[];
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
}

export interface PluginScanResult {
  plugins: LoadedPlugin[];
  errors: PluginLoadError[];
}

// ============================================================================
// CONSTANTS
// ============================================================================

const PLUGINS_DIST_DIR = bundledPluginsDir();
const MANIFEST_FILENAME = 'manifest.json';

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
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
  | { success: true; manifest: PluginManifest; capabilities: LoadedPluginCapability[] }
  | { success: false; error: string; details?: unknown };

/** The name and stamp fields of raw manifest data, for `assessContract`. */
function contractStampOf(data: unknown): ContractStampSource {
  if (!data || typeof data !== 'object') return {};
  const { name, contract, sdkVersion } = data as Record<string, unknown>;
  return { name: typeof name === 'string' ? name : undefined, contract, sdkVersion };
}

/**
 * Judge parsed manifest data under the contract it was built for.
 *
 * A manifest with a `contract` field is contract 1: it must pass the
 * contract's schema and `assessContract`, whose message is the plugin's load
 * error. One without is contract 0. A bundled plugin (`'included'`) still
 * loads through `lib/plugins/legacy-contract.ts` (the frozen schema and its
 * `compatibility` range; the host holds its contract-1 form) until that file
 * goes (refactor-4-17-plugin-contract.md §5.7). An npm or linked plugin
 * without a stamp is refused with `assessContract`'s `CONTRACT_MISSING`
 * message, which tells its author to rebuild it against the plugin SDK.
 *
 * @param data - Parsed `manifest.json`
 * @param source - The folder the plugin was found in
 */
export function readManifestData(data: unknown, source: PluginSource): ManifestReadResult {
  if (isLegacyManifestData(data)) {
    if (source !== 'included') {
      const assessment = assessContract(contractStampOf(data));
      const message = assessment.ok ? 'Plugin has no contract stamp' : assessment.message;
      logger.warn('Plugin refused: built for an older plugin contract', { source, plugin: contractStampOf(data).name });
      return { success: false, error: message, details: { code: assessment.ok ? undefined : assessment.code } };
    }
    const legacy = safeValidateLegacyManifest(data);
    if (!legacy.success) {
      return { success: false, error: 'Manifest validation failed', details: legacy.errors.issues };
    }
    const quilltapVersion = packageJson.version;
    if (!isPluginCompatible(legacy.data, quilltapVersion)) {
      logger.warn('Plugin incompatible with current version', {
        plugin: legacy.data.name,
        required: legacy.data.compatibility.quilltapVersion,
        current: quilltapVersion,
      });
      return {
        success: false,
        error: `Incompatible with Quilltap ${quilltapVersion}. Requires: ${legacy.data.compatibility.quilltapVersion}`,
      };
    }
    logger.debug('Read a bundled contract-0 manifest through the legacy contract', { plugin: legacy.data.name });
    return {
      success: true,
      manifest: adaptLegacyManifest(legacy.data),
      capabilities: [...legacy.data.capabilities],
    };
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
    return { success: false, error: assessment.message, details: { code: assessment.code } };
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

    return {
      success: false,
      error: 'Failed to read manifest file',
      details: getErrorMessage(error),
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
  } catch {
    return false;
  }
}

/**
 * Checks whether a symlink resolves to a directory. A dangling link, or a
 * link to a file, is logged and skipped.
 * @param linkPath - Path of the symlink
 */
async function isSymlinkToDirectory(linkPath: string): Promise<boolean> {
  try {
    const target = await fs.stat(linkPath);
    if (target.isDirectory()) return true;
    logger.debug('Skipping development plugin symlink that is not a directory', { linkPath });
    return false;
  } catch (error) {
    logger.warn('Skipping development plugin symlink whose target cannot be read', {
      linkPath,
      error: getErrorMessage(error),
    });
    return false;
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
  };

  const scanDirectory = async (folder: PluginFolder) => {
    const { dirPath, source } = folder;
    try {
      if (!(await pathExists(dirPath))) {
        // The npm folder is created on first use; the others are skipped when absent.
        if (source !== 'npm') return;
        await fs.mkdir(dirPath, { recursive: true });
      }

      const entries = await fs.readdir(dirPath, { withFileTypes: true });

      for (const entry of entries) {
        // Skip non-plugin directories (handles both unscoped and scoped directory names)
        if (!isPluginDirectoryName(entry.name)) continue;
        // A Dirent for a symlink reports isDirectory() false. Symlinks are
        // followed in the dev folder only, and only to a directory.
        if (!entry.isDirectory()) {
          if (source !== 'linked' || !entry.isSymbolicLink()) continue;
          if (!(await isSymlinkToDirectory(path.join(dirPath, entry.name)))) continue;
        }

        const { pluginPath, manifestPath } = await locatePlugin(folder, entry.name, dirToPackageName(entry.name));

        if (!(await isPluginDirectory(pluginPath))) {
          continue;
        }

        const loadResult = await loadPluginManifestSafe(manifestPath, source);

        if (!loadResult.success) {
          result.errors.push({
            pluginName: entry.name,
            pluginPath,
            error: loadResult.error,
            details: loadResult.details,
            source,
            packageName: dirToPackageName(entry.name),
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
      }
    } catch (error) {
      logger.warn('Failed to scan plugin directory', {
        dirPath,
        source,
        error: getErrorMessage(error),
      });
    }
  };

  for (const folder of pluginFolders()) {
    await scanDirectory(folder);
  }

  logger.debug('Plugin folders scanned', {
    plugins: result.plugins.length,
    errors: result.errors.length,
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
// VALIDATION HELPERS
// ============================================================================

/**
 * Validates plugin permissions against security policy
 * @param manifest - Plugin manifest
 * @returns Array of security warnings/errors
 */
export function validatePluginSecurity(manifest: PluginManifest): string[] {
  const warnings: string[] = [];

  if (manifest.permissions?.userData) {
    warnings.push('Plugin requests access to user data');
  }

  if (manifest.permissions?.database) {
    warnings.push('Plugin requests database access');
  }

  if (manifest.permissions?.network && manifest.permissions.network.length > 0) {
    warnings.push(`Plugin requests network access to: ${manifest.permissions.network.join(', ')}`);
  }

  if (manifest.permissions?.fileSystem && manifest.permissions.fileSystem.length > 0) {
    warnings.push(`Plugin requests file system access to: ${manifest.permissions.fileSystem.join(', ')}`);
  }

  return warnings;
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
