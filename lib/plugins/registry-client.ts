/**
 * Plugin Registry Client
 *
 * A lightweight npm registry client that talks directly to the npm registry
 * HTTP API, replacing the need to shell out to the npm CLI for plugin
 * installation and version checking.
 *
 * Quilltap plugins bundle their own dependencies, so this client only
 * downloads and extracts the single package tarball — no dependency
 * resolution is performed.
 */

import path from 'path';
import fs from 'fs/promises';
import * as tar from 'tar';
import { logger } from '@/lib/logger';
import { safeFetch } from '@/lib/net/safe-fetch';

const log = logger.child({ module: 'RegistryClient' });

// ============================================================================
// CONSTANTS
// ============================================================================

const DEFAULT_REGISTRY_URL = 'https://registry.npmjs.org';
const VERSION_CHECK_TIMEOUT = 30_000;   // 30 seconds
const DOWNLOAD_TIMEOUT = 120_000;       // 2 minutes
const MAX_METADATA_BYTES = 50 * 1024 * 1024; // full npm packuments can be large
const MAX_TARBALL_BYTES = 100 * 1024 * 1024;

/**
 * The default registry is a public host and is held to public destinations.
 * A registry URL the operator configured explicitly (for example a mirror on
 * the local network) may be private; that choice is theirs.
 */
function isCustomRegistry(registryUrl: string): boolean {
  return registryUrl.replace(/\/+$/, '') !== DEFAULT_REGISTRY_URL;
}

// ============================================================================
// TYPES
// ============================================================================

interface NpmDistTags {
  latest: string;
  [tag: string]: string;
}

interface NpmVersionDist {
  tarball: string;
  shasum?: string;
  integrity?: string;
}

interface NpmVersionInfo {
  version: string;
  dist: NpmVersionDist;
}

interface NpmPackageMetadata {
  name: string;
  'dist-tags': NpmDistTags;
  versions: Record<string, NpmVersionInfo>;
}

export interface RegistryInstallResult {
  success: boolean;
  error?: string;
  version?: string;
}

// ============================================================================
// INTERNAL HELPERS
// ============================================================================

/**
 * Encode a package name for use in a registry URL.
 * Scoped packages like @org/pkg become @org%2Fpkg.
 */
function encodePackageName(packageName: string): string {
  if (packageName.startsWith('@')) {
    return packageName.replace('/', '%2F');
  }
  return packageName;
}

/**
 * Fetch JSON from the npm registry with a timeout.
 */
async function fetchRegistryJson<T>(
  url: string,
  timeoutMs: number,
  allowPrivate: boolean,
): Promise<T> {
  const response = await safeFetch(url, {
    maxBytes: MAX_METADATA_BYTES,
    timeoutMs,
    allowPrivate,
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    throw new Error(`Registry returned HTTP ${response.status} for ${url}`);
  }

  return response.json<T>();
}

/**
 * Download a file from a URL and return it as a Buffer.
 */
async function downloadBuffer(
  url: string,
  timeoutMs: number,
  allowPrivate: boolean,
): Promise<Buffer> {
  const response = await safeFetch(url, {
    maxBytes: MAX_TARBALL_BYTES,
    timeoutMs,
    allowPrivate,
  });

  if (!response.ok) {
    throw new Error(`Download failed with HTTP ${response.status} for ${url}`);
  }

  return response.body;
}

// ============================================================================
// PUBLIC API
// ============================================================================

/**
 * Get the latest version of a package from the npm registry.
 *
 * @param packageName - npm package name (scoped or unscoped)
 * @param registryUrl - Base registry URL (defaults to https://registry.npmjs.org)
 * @returns Latest version string, or null if unable to fetch
 */
export async function getLatestVersion(
  packageName: string,
  registryUrl: string = DEFAULT_REGISTRY_URL,
): Promise<string | null> {
  try {
    const encoded = encodePackageName(packageName);
    const url = `${registryUrl}/${encoded}`;

    const metadata = await fetchRegistryJson<NpmPackageMetadata>(
      url,
      VERSION_CHECK_TIMEOUT,
      isCustomRegistry(registryUrl),
    );

    const latest = metadata['dist-tags']?.latest;
    if (!latest) {
      log.warn('No latest dist-tag found in registry response', { packageName });
      return null;
    }
    return latest;
  } catch (error) {
    if (error instanceof Error) {
      if (error.name === 'AbortError' || error.message.includes('abort')) {
        log.warn('Timeout checking registry for package version', { packageName });
      } else if (error.message.includes('ENOTFOUND') || error.message.includes('fetch failed')) {
        log.warn('Cannot reach npm registry', { packageName });
      } else if (error.message.includes('404')) {
        log.warn('Package not found on npm registry', { packageName });
      } else {
        log.warn('Error checking registry for package version', {
          packageName,
          error: error.message,
        });
      }
    }
    return null;
  }
}

/**
 * Fetch a package's packument (full registry metadata).
 */
async function fetchPackument(packageName: string, registryUrl: string): Promise<NpmPackageMetadata> {
  const url = `${registryUrl}/${encodePackageName(packageName)}`;
  log.debug('Fetching packument', { packageName, url });
  return fetchRegistryJson<NpmPackageMetadata>(url, VERSION_CHECK_TIMEOUT, isCustomRegistry(registryUrl));
}

/**
 * Pick the version to install: the explicit one when given, else the
 * `latest` dist-tag. Returns the version and its tarball URL, or an error.
 */
function resolveVersion(
  metadata: NpmPackageMetadata,
  packageName: string,
  requested: string | undefined,
): { version: string; tarballUrl: string } | { error: string } {
  const version = requested ?? metadata['dist-tags']?.latest;
  if (!version) {
    return { error: 'No latest version found in registry' };
  }

  const versionInfo = metadata.versions?.[version];
  if (!versionInfo) {
    return {
      error: requested
        ? `Version ${requested} of ${packageName} is not in the registry`
        : `Version ${version} not found in registry metadata`,
    };
  }

  const tarballUrl = versionInfo.dist?.tarball;
  if (!tarballUrl) {
    return { error: `No tarball URL found for version ${version}` };
  }

  log.debug('Resolved package version', { packageName, requested: requested ?? null, version });
  return { version, tarballUrl };
}

export interface RegistryInstallOptions {
  /** The version to install; the `latest` dist-tag when omitted. */
  version?: string;
  /** Base registry URL (defaults to https://registry.npmjs.org) */
  registryUrl?: string;
}

/**
 * Read a published version's `manifest.json` straight from its tarball,
 * without extracting anything to disk. The update check uses it to judge
 * compatibility before anything is installed.
 *
 * @returns The parsed manifest, or null when it cannot be read
 */
export async function readPublishedManifest(
  packageName: string,
  version: string,
  registryUrl: string = DEFAULT_REGISTRY_URL,
): Promise<unknown> {
  try {
    const metadata = await fetchPackument(packageName, registryUrl);
    const resolved = resolveVersion(metadata, packageName, version);
    if ('error' in resolved) {
      log.warn('Cannot read published manifest', { packageName, version, error: resolved.error });
      return null;
    }

    const tarballBuffer = await downloadBuffer(resolved.tarballUrl, DOWNLOAD_TIMEOUT, isCustomRegistry(registryUrl));

    // npm tarballs hold one top-level folder (normally `package/`).
    let manifestText: string | null = null;
    await tar.list({
      input: tarballBuffer,
      onEntry: async (entry) => {
        if (manifestText === null && entry.path.split('/').slice(1).join('/') === 'manifest.json') {
          manifestText = await entry.text();
        }
      },
    });

    if (manifestText === null) {
      log.debug('Published package has no manifest.json', { packageName, version });
      return null;
    }

    log.debug('Read published manifest', { packageName, version });
    return JSON.parse(manifestText);
  } catch (error) {
    log.warn('Error reading published manifest', {
      packageName,
      version,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Install a package from the npm registry by downloading and extracting
 * its tarball directly — no npm CLI or dependency resolution required.
 *
 * The tarball is extracted to `targetDir/node_modules/{packageName}/`.
 * For scoped packages the scope directory (e.g. `node_modules/@org/`) is
 * created automatically. The installer passes a staging folder here, never
 * the working install.
 *
 * @param packageName - npm package name (scoped or unscoped)
 * @param targetDir   - Directory in which to create node_modules/
 * @param options     - The version to install (else `latest`) and the registry URL
 * @returns Result object with success flag, optional error, and installed version
 */
export async function installPackageFromRegistry(
  packageName: string,
  targetDir: string,
  options: RegistryInstallOptions = {},
): Promise<RegistryInstallResult> {
  const registryUrl = options.registryUrl ?? DEFAULT_REGISTRY_URL;
  try {
    // 1. Fetch package metadata and pick the version
    const metadata = await fetchPackument(packageName, registryUrl);
    const resolved = resolveVersion(metadata, packageName, options.version);
    if ('error' in resolved) {
      return { success: false, error: resolved.error };
    }
    const { version, tarballUrl } = resolved;

    // 2. Download the tarball
    const tarballBuffer = await downloadBuffer(tarballUrl, DOWNLOAD_TIMEOUT, isCustomRegistry(registryUrl));

    // 3. Prepare the extraction target
    const extractDir = path.join(targetDir, 'node_modules', packageName);
    await fs.mkdir(extractDir, { recursive: true });

    // 4. Extract the tarball, stripping the top-level `package/` directory.
    //    npm tarballs are gzipped and always contain a single top-level
    //    `package/` folder. The `tar` module handles gzip decompression
    //    automatically, and takes the downloaded bytes as its input.
    log.debug('Extracting package tarball', {
      packageName,
      bytes: tarballBuffer.byteLength,
      extractDir,
    });
    await tar.extract({
      input: tarballBuffer,
      cwd: extractDir,
      strip: 1,
    });

    // 5. Verify the extraction produced something
    const entries = await fs.readdir(extractDir);
    if (entries.length === 0) {
      return { success: false, error: 'Tarball extraction produced no files' };
    }

    log.info('Package installed from registry', {
      packageName,
      version,
      targetDir,
      fileCount: entries.length,
    });

    return { success: true, version };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (error instanceof Error) {
      if (error.name === 'AbortError' || message.includes('abort')) {
        log.error('Installation timed out', { packageName });
        return { success: false, error: 'Installation timed out - please try again' };
      }
      if (message.includes('ENOTFOUND') || message.includes('fetch failed')) {
        log.error('Could not reach npm registry', { packageName });
        return { success: false, error: 'Could not reach npm registry - check your internet connection' };
      }
    }

    log.error('Package installation from registry failed', {
      packageName,
      error: message,
    });
    return { success: false, error: message };
  }
}
