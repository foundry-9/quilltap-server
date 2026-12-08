/**
 * Plugin Manifest Loader
 *
 * Utilities for loading and validating plugin manifests from the filesystem.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { logger } from '@/lib/logger';
import {
  PluginManifest,
  validatePluginManifest,
  safeValidatePluginManifest,
  type PluginCapability,
} from '@/lib/schemas/plugin-manifest';
import { isSitePluginEnabled } from './site-plugins';
import { getNpmPluginsDir, getDevPluginsDir } from '@/lib/paths';
import { parseVersion } from '@/lib/utils/semver';
import { getErrorMessage } from '@/lib/error-utils';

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
 * The sources of the removed `<cwd>/plugins/` scan. Nothing produces them any
 * more; `LoadedPlugin.source` still admits them only because existing test
 * fixtures name `'manual'` (refactor-4-17-plugin-contract.md §9, Phase 4).
 */
type RetiredPluginSource = 'git' | 'manual';

export interface LoadedPlugin {
  manifest: PluginManifest;
  pluginPath: string;
  manifestPath: string;
  enabled: boolean;
  capabilities: PluginCapability[];
  source: PluginSource | RetiredPluginSource;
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
}

export interface PluginScanResult {
  plugins: LoadedPlugin[];
  errors: PluginLoadError[];
}

// ============================================================================
// CONSTANTS
// ============================================================================

const PLUGINS_DIST_DIR = path.join(process.cwd(), 'plugins', 'dist');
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

/**
 * Loads and validates a plugin manifest from a file
 * @param manifestPath - Path to the manifest.json file
 * @returns Validated manifest or null if invalid
 */
export async function loadPluginManifest(manifestPath: string): Promise<PluginManifest | null> {
  try {
    const content = await fs.readFile(manifestPath, 'utf-8');
    const data = JSON.parse(content);
    return validatePluginManifest(data);
  } catch (error) {
    logger.error('Failed to load plugin manifest:', { manifestPath, error });
    return null;
  }
}

/**
 * Loads a plugin manifest with detailed error information
 * @param manifestPath - Path to the manifest.json file
 * @returns Success or error result
 */
export async function loadPluginManifestSafe(manifestPath: string): Promise<
  | { success: true; manifest: PluginManifest }
  | { success: false; error: string; details?: unknown }
> {
  try {
    const content = await fs.readFile(manifestPath, 'utf-8');
    const data = JSON.parse(content);

    const result = safeValidatePluginManifest(data);
    if (result.success) {
      return { success: true, manifest: result.data };
    }

    return {
      success: false,
      error: 'Manifest validation failed',
      details: result.errors.issues,
    };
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

        const loadResult = await loadPluginManifestSafe(manifestPath);

        if (!loadResult.success) {
          result.errors.push({
            pluginName: entry.name,
            pluginPath,
            error: loadResult.error,
            details: loadResult.details,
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
          capabilities: [...manifest.capabilities],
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

  const loadResult = await loadPluginManifestSafe(manifestPath);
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
    capabilities: [...manifest.capabilities],
    source,
    packageVersion,
  };
}

// ============================================================================
// VALIDATION HELPERS
// ============================================================================

/**
 * Checks if a plugin meets minimum version requirements
 * @param manifest - Plugin manifest
 * @param quilltapVersion - Current Quilltap version
 * @returns True if compatible
 */
export function isPluginCompatible(
  manifest: PluginManifest,
  quilltapVersion: string
): boolean {
  const ZERO = { major: 0, minor: 0, patch: 0 };
  const toTriple = (v: string): [number, number, number] => {
    const p = parseVersion(v) ?? ZERO;
    return [p.major, p.minor, p.patch];
  };

  const current = toTriple(quilltapVersion);
  const minMatch = new RegExp(/>=?(.+)/).exec(manifest.compatibility.quilltapVersion);
  const maxMatch = manifest.compatibility.quilltapMaxVersion?.match(/<=?(.+)/);

  if (minMatch) {
    const min = toTriple(minMatch[1]);
    for (let i = 0; i < 3; i++) {
      if (current[i] < min[i]) return false;
      if (current[i] > min[i]) break;
    }
  }

  if (maxMatch) {
    const max = toTriple(maxMatch[1]);
    for (let i = 0; i < 3; i++) {
      if (current[i] > max[i]) return false;
      if (current[i] < max[i]) break;
    }
  }

  return true;
}

/**
 * Validates plugin permissions against security policy
 * @param manifest - Plugin manifest
 * @returns Array of security warnings/errors
 */
export function validatePluginSecurity(manifest: PluginManifest): string[] {
  const warnings: string[] = [];

  if (!manifest.sandboxed) {
    warnings.push('Plugin runs without sandboxing - security risk');
  }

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
