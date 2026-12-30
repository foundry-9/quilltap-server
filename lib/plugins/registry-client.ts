/**
 * Plugin Registry Client
 *
 * A lightweight npm registry client that talks directly to the npm registry
 * HTTP API, replacing the need to shell out to the npm CLI for plugin
 * installation and version checking.
 *
 * Quilltap plugins bundle their own dependencies, so this client only
 * downloads and extracts the single package tarball — no dependency
 * resolution is performed. The downloaded bytes are checked against the
 * registry's integrity value for that version before anything is extracted.
 */

import crypto from 'crypto';
import path from 'path';
import fs from 'fs/promises';
import * as tar from 'tar';
import { logger } from '@/lib/logger';
import { SafeFetchError, safeFetch } from '@/lib/net/safe-fetch';
import type { PublishedVersion } from './published-versions';
import { getErrorMessage } from '@/lib/error-utils';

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
  /** The plugin's contract stamp, as its `package.json` was published (`stampPackageJson`). */
  quilltap?: unknown;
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
      const kind = registryFailureKind(error);
      if (kind === 'timeout') {
        log.warn('Timeout checking registry for package version', { packageName });
      } else if (kind === 'unreachable') {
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

/** The SRI algorithms a download can be checked with, strongest first. */
const INTEGRITY_ALGORITHMS = ['sha512', 'sha384', 'sha256'] as const;

/**
 * The check a downloaded tarball must pass: every entry of the strongest
 * algorithm (sha512, then sha384, then sha256) in `dist.integrity` (SRI,
 * space-separated entries), of which the bytes must match one; or, when
 * `integrity` is absent or holds none of those, `dist.shasum` (sha1, hex).
 * Null when the registry gives no value this can check.
 */
function expectedDigests(
  dist: NpmVersionDist,
): { algorithm: string; encoding: 'base64' | 'hex'; digests: string[] } | null {
  const integrity = typeof dist.integrity === 'string' ? dist.integrity.trim() : '';
  if (integrity) {
    const entries = new Map<string, string[]>();
    for (const entry of integrity.split(/\s+/)) {
      const dash = entry.indexOf('-');
      if (dash <= 0) continue;
      const algorithm = entry.slice(0, dash).toLowerCase();
      // An SRI entry may carry `?options` after the digest.
      const digest = entry.slice(dash + 1).split('?')[0];
      if (digest) entries.set(algorithm, [...(entries.get(algorithm) ?? []), digest]);
    }
    for (const algorithm of INTEGRITY_ALGORITHMS) {
      const digests = entries.get(algorithm);
      if (digests) return { algorithm, encoding: 'base64', digests };
    }
    log.debug('Registry integrity value holds no sha512, sha384 or sha256 entry; trying shasum', {
      algorithms: [...entries.keys()],
    });
  }
  const shasum = typeof dist.shasum === 'string' ? dist.shasum.trim().toLowerCase() : '';
  if (/^[0-9a-f]{40}$/.test(shasum)) return { algorithm: 'sha1', encoding: 'hex', digests: [shasum] };
  return null;
}

/**
 * Check downloaded bytes against the registry's integrity value for that
 * version. Returns an error message to refuse the install with, or null when
 * the bytes match.
 */
function checkTarballIntegrity(
  packageName: string,
  version: string,
  dist: NpmVersionDist,
  bytes: Buffer,
): string | null {
  const expected = expectedDigests(dist);
  if (!expected) {
    log.warn('Refused a plugin download: the registry gave no integrity value to check it against', {
      packageName,
      version,
      hasIntegrity: !!dist.integrity,
      hasShasum: !!dist.shasum,
    });
    return `The registry gave no integrity value for ${packageName}@${version} that Quilltap can check, so it was not installed.`;
  }
  const actual = crypto.createHash(expected.algorithm).update(bytes).digest(expected.encoding);
  if (!expected.digests.includes(actual)) {
    log.warn('Refused a plugin download: its bytes do not match the registry integrity value', {
      packageName,
      version,
      algorithm: expected.algorithm,
      entries: expected.digests.length,
    });
    return `The download of ${packageName}@${version} does not match the registry's integrity value (${expected.algorithm}), so it was not installed. Try again later.`;
  }
  log.debug('Plugin download matches the registry integrity value', {
    packageName,
    version,
    algorithm: expected.algorithm,
    bytes: bytes.byteLength,
  });
  return null;
}

/**
 * Pick the version to install: the explicit one when given, else the
 * `latest` dist-tag. Returns the version, its tarball URL and its `dist`
 * (for the integrity check), or an error.
 */
function resolveVersion(
  metadata: NpmPackageMetadata,
  packageName: string,
  requested: string | undefined,
): { version: string; tarballUrl: string; dist: NpmVersionDist } | { error: string } {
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
  return { version, tarballUrl, dist: versionInfo.dist };
}

export interface RegistryInstallOptions {
  /** The version to install; the `latest` dist-tag when omitted (the installer always names one). */
  version?: string;
  /** Base registry URL (defaults to https://registry.npmjs.org) */
  registryUrl?: string;
}

/** Every published version of a package with its contract stamp, and its `latest` dist-tag. */
export interface PublishedVersions {
  latest?: string;
  versions: PublishedVersion[];
}

/**
 * Read every published version of a package and the `quilltap` contract
 * stamp of each from the full packument, which carries each version's
 * `package.json` fields (custom ones included). Nothing is downloaded beyond
 * the packument.
 *
 * @returns The versions and the `latest` tag, or null when the packument cannot be read
 */
export async function getPublishedVersions(
  packageName: string,
  registryUrl: string = DEFAULT_REGISTRY_URL,
): Promise<PublishedVersions | null> {
  try {
    const metadata = await fetchPackument(packageName, registryUrl);
    const versions = Object.values(metadata.versions ?? {})
      .filter((info): info is NpmVersionInfo => !!info && typeof info.version === 'string')
      .map((info) => ({ version: info.version, quilltap: info.quilltap }));
    const latest = metadata['dist-tags']?.latest;
    log.debug('Read published versions', {
      packageName,
      latest: latest ?? null,
      versions: versions.length,
      stamped: versions.filter((v) => v.quilltap !== undefined).length,
    });
    return { latest, versions };
  } catch (error) {
    log.warn('Error reading published versions', {
      packageName,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * Install a package from the npm registry by downloading and extracting
 * its tarball directly — no npm CLI or dependency resolution required.
 * The download is refused, before anything is extracted, unless it matches
 * the registry's integrity value for the version (see {@link expectedDigests}).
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
/**
 * What kind of failure a registry call ended in, from the error's class, name
 * or code. Never from its message: a message quotes the package's name, and a
 * package called `qtap-plugin-abort-x` is not a timeout (#1468).
 */
export function registryFailureKind(error: unknown): 'timeout' | 'unreachable' | 'other' {
  const seen = new Set<unknown>();
  for (let current: unknown = error; current instanceof Error && !seen.has(current); current = current.cause) {
    seen.add(current);
    if (current instanceof SafeFetchError) {
      if (current.code === 'TIMEOUT') return 'timeout';
      if (current.code === 'DNS_FAILED' || current.code === 'NETWORK') return 'unreachable';
      continue;
    }
    if (current.name === 'AbortError' || current.name === 'TimeoutError') return 'timeout';
    const code = (current as NodeJS.ErrnoException).code;
    if (code === 'ETIMEDOUT') return 'timeout';
    if (code === 'ENOTFOUND' || code === 'ECONNREFUSED' || code === 'EAI_AGAIN') return 'unreachable';
  }
  return 'other';
}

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
    const { version, tarballUrl, dist } = resolved;

    // 2. Download the tarball and check it against the registry's integrity
    //    value before anything touches the disk.
    const tarballBuffer = await downloadBuffer(tarballUrl, DOWNLOAD_TIMEOUT, isCustomRegistry(registryUrl));
    const integrityError = checkTarballIntegrity(packageName, version, dist, tarballBuffer);
    if (integrityError) {
      return { success: false, error: integrityError };
    }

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
    const message = getErrorMessage(error);

    if (error instanceof Error) {
      const kind = registryFailureKind(error);
      if (kind === 'timeout') {
        log.error('Installation timed out', { packageName });
        return { success: false, error: 'Installation timed out - please try again' };
      }
      if (kind === 'unreachable') {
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
