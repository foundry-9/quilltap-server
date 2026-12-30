/**
 * Theme Registry Client
 *
 * Manages remote theme registries that users can add to discover and install themes.
 * Registry sources are stored in `<base>/themes/sources.json`, which only
 * `theme-files.ts` reads and writes (for the CLI too), and registry indexes are
 * cached in `<base>/themes/.cache/<name>.json` with a 1-hour TTL.
 *
 * @module themes/registry-client
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { logger } from '@/lib/logger';
import { writeFileAtomic } from '@/lib/files/atomic-write';
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch';
import { getThemesDir } from '@/lib/paths';
import { getErrorMessage } from '@/lib/error-utils';
import { compareVersions, parseVersion } from '@/lib/utils/semver';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { installThemeBundle, readIndex, writeIndex } from '@/lib/themes/bundle-loader';
import { CURRENT_THEME_FORMAT_VERSION, type RefusedTheme } from '@/lib/themes/refused';
import { OFFICIAL_REGISTRY_PUBLIC_KEY } from '@/lib/themes/crypto';
import { assessRegistryIndex, checkBundleSignature, RegistryVerificationError } from '@/lib/themes/registry-trust';
import {
  addThemeSource,
  markThemeSourcesFetched,
  mergeThemeSources,
  removeThemeSource,
  startingThemeSources,
  themeSourcesStore,
  unusableSourceName,
  type ThemeSources,
  type ThemeSourcesStore,
} from '@/lib/themes/theme-files';
import {
  type RegistrySource,
  type RegistryIndex,
  type RegistryTheme,
  type ThemeUpdate,
  type ThemeBundleIndexEntry,
  RegistryIndexSchema,
} from '@/lib/themes/types';

const registryLogger = logger.child({ module: 'theme-registry-client' });

// ============================================================================
// CONSTANTS
// ============================================================================

const CACHE_DIR_NAME = '.cache';
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const MAX_INDEX_BYTES = 10 * 1024 * 1024; // registry index
const MAX_BUNDLE_DOWNLOAD_BYTES = 50 * 1024 * 1024; // matches the bundle loader's limit

// ============================================================================
// PATH HELPERS
// ============================================================================

function getCacheDir(): string {
  return path.join(getThemesDir(), CACHE_DIR_NAME);
}

function getCachePath(sourceName: string): string {
  // Sanitize the source name for use as a filename
  const safeName = sourceName.replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(getCacheDir(), `${safeName}.json`);
}

// ============================================================================
// VERSION COMPARISON
// ============================================================================

export { parseVersion };

/**
 * Returns true if versionB is newer than versionA, by semver 2.0.0 precedence
 * (`compareVersions`), so a prerelease is older than its release and
 * `-beta.1` is older than `-beta.2`. When either version does not parse, any
 * difference counts as newer.
 */
export function isNewerVersion(versionA: string, versionB: string): boolean {
  if (!parseVersion(versionA) || !parseVersion(versionB)) return versionA !== versionB;
  return compareVersions(versionA, versionB) < 0;
}

// ============================================================================
// INDEX FILE HELPERS
// ============================================================================

// The installed-theme index is read and written by the bundle loader, which
// validates it and rebuilds a malformed one from the theme directories.
const readBundleIndex = readIndex;
const writeBundleIndex = writeIndex;

/**
 * Whether a registry entry is a theme this Quilltap can wear. An entry that
 * states an earlier format version is not offered; one that states none is
 * left to install, which refuses an earlier bundle before writing anything.
 */
export function isOfferableRegistryTheme(theme: RegistryTheme): boolean {
  return theme.formatVersion === undefined || theme.formatVersion >= CURRENT_THEME_FORMAT_VERSION;
}

// ============================================================================
// SOURCE MANAGEMENT
// ============================================================================

/** This instance's list of registries. While there is no file, it holds `starting`. */
function sourcesStore(starting = startingThemeSources(OFFICIAL_REGISTRY_PUBLIC_KEY)): ThemeSourcesStore {
  return themeSourcesStore(getThemesDir(), starting);
}

/**
 * Read the list of registries. A list that cannot be read is an error and not
 * an empty one. With no file yet, the official registry is written into a new
 * one, so the CLI finds it too.
 */
async function readSources(): Promise<ThemeSources> {
  const starting = startingThemeSources(OFFICIAL_REGISTRY_PUBLIC_KEY);
  const official = starting[0];
  const store = sourcesStore(starting);
  let list = await store.read();
  if (official && list.sources.includes(official)) {
    list = await store.update((now) => ({ next: now.sources.includes(official) ? now : null, result: now }));
    registryLogger.info('Bootstrapped official registry source', { url: official.url });
  }
  if (list.unusable.length > 0) {
    registryLogger.warn('Theme registries that cannot be used are left out', {
      names: list.unusable.map((row) => unusableSourceName(row) ?? '(no name)'),
    });
  }
  registryLogger.debug('Loaded registry sources', { count: list.sources.length });
  return list;
}

/**
 * Add a new registry source.
 * @returns The created RegistrySource entry
 */
export async function addSource(source: { name: string; url: string; publicKey?: string }): Promise<RegistrySource> {
  const newSource = await addThemeSource(sourcesStore(), source);
  registryLogger.info('Added registry source', { name: newSource.name, url: newSource.url });
  return newSource;
}

/**
 * Remove a registry source by name.
 * @returns true if the source was found and removed
 */
export async function removeSource(name: string): Promise<boolean> {
  if (!(await removeThemeSource(sourcesStore(), name))) {
    registryLogger.debug('Registry source not found for removal', { name });
    return false;
  }

  // Remove cached index for this source
  const cachePath = getCachePath(name);
  try {
    await fs.unlink(cachePath);
    registryLogger.debug('Removed cached index for source', { name });
  } catch {
    // Cache file may not exist
  }

  registryLogger.info('Removed registry source', { name });
  return true;
}

/**
 * Get all registry sources.
 */
export async function getSources(): Promise<RegistrySource[]> {
  const sources = await readSources();
  return sources.sources;
}

/**
 * Merge the theme registries from an extracted backup's `themes` folder into
 * this instance's list. An archive with no `sources.json` reads as an empty
 * list. Throws when either file cannot be read or does not fit the schema.
 */
export async function mergeRestoredSources(archiveThemesDir: string): Promise<number> {
  const incoming = await themeSourcesStore(archiveThemesDir).read();
  if (incoming.sources.length === 0 && incoming.unusable.length === 0) {
    registryLogger.debug('No theme registries in backup to merge', { archiveThemesDir });
    return 0;
  }
  const added = await mergeThemeSources(sourcesStore(), incoming);
  registryLogger.info('Merged theme registries from backup', { added });
  return added;
}

// ============================================================================
// REGISTRY FETCHING
// ============================================================================

/**
 * Fetch and validate a registry index from a source.
 * Uses cache if available and fresh (within TTL).
 * Verifies Ed25519 signature if the source has a publicKey.
 */
export async function fetchRegistryIndex(
  source: RegistrySource
): Promise<{ index: RegistryIndex; verified: boolean }> {
  const cachePath = getCachePath(source.name);

  // Check cache freshness
  try {
    const stat = await fs.stat(cachePath);
    const age = Date.now() - stat.mtimeMs;
    if (age < CACHE_TTL_MS) {
      const cachedData = await fs.readFile(cachePath, 'utf-8');
      const cached = JSON.parse(cachedData) as { index?: unknown };
      // A cached index is re-validated and re-verified on every read; the
      // stored `verified` flag is never trusted.
      const cachedParse = RegistryIndexSchema.safeParse(cached?.index);
      if (cachedParse.success) {
        try {
          const { verified } = assessRegistryIndex(cachedParse.data, source);
          registryLogger.debug('Using cached registry index', {
            source: source.name,
            ageMs: age,
            verified,
          });
          return { index: cachedParse.data, verified };
        } catch (err) {
          if (!(err instanceof RegistryVerificationError)) throw err;
          registryLogger.debug('Cached registry index failed verification; refetching', { source: source.name });
        }
      } else {
        registryLogger.debug('Cached registry index is invalid; refetching', { source: source.name });
      }
      await fs.unlink(cachePath).catch(() => undefined);
    } else {
      registryLogger.debug('Cache expired for registry', { source: source.name, ageMs: age });
    }
  } catch {
    registryLogger.debug('No cache found for registry', { source: source.name });
  }

  // Fetch from remote
  registryLogger.info('Fetching registry index', { source: source.name, url: source.url });
  // Registries are public hosts; private and loopback destinations are refused.
  const response = await safeFetch(source.url, { maxBytes: MAX_INDEX_BYTES, timeoutMs: 30_000 });
  if (!response.ok) {
    throw new Error(`Failed to fetch registry index: HTTP ${response.status} from ${source.url}`);
  }

  const rawData = response.json();
  const parseResult = RegistryIndexSchema.safeParse(rawData);
  if (!parseResult.success) {
    const errors = parseResult.error.issues.map(e => `${e.path.join('.')}: ${e.message}`);
    registryLogger.warn('Invalid registry index data', { source: source.name, errors });
    throw new Error(`Invalid registry index from ${source.name}: ${errors.join('; ')}`);
  }

  const index = parseResult.data;

  // A source with a public key must verify; a failure throws here, before
  // anything is cached, so the index is never used.
  const { verified } = assessRegistryIndex(index, source);

  // Cache the result
  const cacheData = { index, verified };
  await fs.mkdir(getCacheDir(), { recursive: true });
  await writeFileAtomic(cachePath, JSON.stringify(cacheData, null, 2));
  registryLogger.debug('Cached registry index', { source: source.name, themeCount: index.themes.length });

  // The index is fetched and cached; a date that cannot be recorded does not undo that.
  try {
    await markThemeSourcesFetched(sourcesStore(), [{ name: source.name, url: source.url, at: new Date().toISOString() }]);
  } catch (err) {
    registryLogger.warn('Could not record when a registry was fetched', { source: source.name, error: getErrorMessage(err) });
  }

  return { index, verified };
}

/**
 * Refresh all enabled registries and return a combined list of themes.
 */
export async function refreshAllRegistries(): Promise<RegistryTheme[]> {
  const sources = await readSources();
  const enabledSources = sources.sources.filter(s => s.enabled);
  const allThemes: RegistryTheme[] = [];

  registryLogger.info('Refreshing all registries', { count: enabledSources.length });

  for (const source of enabledSources) {
    try {
      const { index } = await fetchRegistryIndex(source);
      allThemes.push(...index.themes.filter(isOfferableRegistryTheme));
      registryLogger.debug('Refreshed registry', {
        source: source.name,
        themeCount: index.themes.length,
      });
    } catch (err) {
      registryLogger.warn('Failed to refresh registry', {
        source: source.name,
        error: getErrorMessage(err),
      });
      // Continue with other registries
    }
  }

  registryLogger.info('Registry refresh complete', { totalThemes: allThemes.length });
  return allThemes;
}

/**
 * Search for themes across all enabled registries' cached indexes.
 * Matches against theme id, name, description, and tags.
 */
export async function searchThemes(
  query: string
): Promise<Array<RegistryTheme & { registryName: string; registryUrl: string; verified: boolean }>> {
  const sources = await readSources();
  const enabledSources = sources.sources.filter(s => s.enabled);
  const results: Array<RegistryTheme & { registryName: string; registryUrl: string; verified: boolean }> = [];
  const lowerQuery = query.toLowerCase();

  registryLogger.debug('Searching themes across registries', { query, sourceCount: enabledSources.length });

  for (const source of enabledSources) {
    try {
      const { index, verified } = await fetchRegistryIndex(source);

      for (const theme of index.themes) {
        if (!isOfferableRegistryTheme(theme)) {
          registryLogger.debug('Not offering registry theme of an earlier format', {
            source: source.name,
            themeId: theme.id,
            formatVersion: theme.formatVersion,
          });
          continue;
        }
        const searchableFields = [
          theme.id,
          theme.name,
          theme.description || '',
          ...(theme.tags || []),
        ];

        const matches = searchableFields.some(field =>
          field.toLowerCase().includes(lowerQuery)
        );

        if (matches) {
          results.push({
            ...theme,
            registryName: source.name,
            registryUrl: source.url,
            verified,
          });
        }
      }
    } catch (err) {
      registryLogger.warn('Failed to search registry', {
        source: source.name,
        error: getErrorMessage(err),
      });
      // Continue with other registries
    }
  }

  registryLogger.debug('Theme search complete', { query, resultCount: results.length });
  return results;
}

// ============================================================================
// INSTALLATION FROM REGISTRY
// ============================================================================

/**
 * Install a theme from a registry by theme ID and registry URL.
 * Downloads the bundle, verifies its SHA-256 hash, installs it,
 * and updates the index with registry metadata.
 */
export async function installFromRegistry(
  themeId: string,
  registryUrl: string
): Promise<{ success: boolean; error?: string; refused?: RefusedTheme; themeId?: string; version?: string }> {
  registryLogger.info('Installing theme from registry', { themeId, registryUrl });

  // Find the registry source
  const sources = await readSources();
  const source = sources.sources.find(s => s.url === registryUrl);
  if (!source) {
    registryLogger.warn('Registry source not found', { registryUrl });
    return { success: false, error: `Registry source not found for URL: ${registryUrl}` };
  }

  // Fetch or use cached registry index
  let index: RegistryIndex;
  let verified: boolean;
  try {
    const result = await fetchRegistryIndex(source);
    index = result.index;
    verified = result.verified;
  } catch (err) {
    const errorMsg = getErrorMessage(err);
    registryLogger.error('Failed to fetch registry index for install', {
      source: source.name,
      error: errorMsg,
    });
    return { success: false, error: `Failed to fetch registry: ${errorMsg}` };
  }

  // Find the theme in the registry
  const registryTheme = index.themes.find(t => t.id === themeId);
  if (!registryTheme) {
    registryLogger.warn('Theme not found in registry', { themeId, source: source.name });
    return { success: false, error: `Theme "${themeId}" not found in registry "${source.name}"` };
  }
  if (!isOfferableRegistryTheme(registryTheme)) {
    registryLogger.warn('Registry theme is of an earlier format; not installing', {
      themeId,
      source: source.name,
      formatVersion: registryTheme.formatVersion,
    });
    return { success: false, error: `Theme "${themeId}" in registry "${source.name}" was made for an earlier Quilltap` };
  }

  // Download the bundle to a temp file
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtap-registry-install-'));
  const tempFile = path.join(tempDir, `${themeId}.qtap-theme`);

  try {
    registryLogger.debug('Downloading theme bundle', {
      themeId,
      url: registryTheme.downloadUrl,
    });

    let response;
    try {
      response = await safeFetch(registryTheme.downloadUrl, { maxBytes: MAX_BUNDLE_DOWNLOAD_BYTES, timeoutMs: 60_000 });
    } catch (err) {
      if (err instanceof SafeFetchError && err.code === 'TOO_LARGE') {
        return { success: false, error: 'Download exceeds the maximum bundle size' };
      }
      throw err;
    }
    if (!response.ok) {
      return { success: false, error: `Download failed: HTTP ${response.status}` };
    }

    const buffer = response.body;

    // Verify SHA-256 hash
    const actualHash = sha256OfBuffer(buffer);
    if (actualHash !== registryTheme.sha256) {
      registryLogger.error('SHA-256 hash mismatch for downloaded bundle', {
        themeId,
        expected: registryTheme.sha256,
        actual: actualHash,
      });
      return { success: false, error: 'SHA-256 hash verification failed — the downloaded file may be corrupted or tampered with' };
    }
    registryLogger.debug('SHA-256 hash verified', { themeId, hash: actualHash });

    // A bundle that carries its own signature must verify under the source's
    // key before it is installed.
    const bundleSignature = await checkBundleSignature(buffer, source);
    if (!bundleSignature.ok) {
      registryLogger.error('Bundle signature verification failed', {
        themeId,
        source: source.name,
        errors: bundleSignature.errors,
      });
      return {
        success: false,
        error: `Bundle signature verification failed: ${bundleSignature.errors.join('; ') || 'unknown error'}`,
      };
    }
    registryLogger.debug('Bundle signature check passed', {
      themeId,
      signed: bundleSignature.signed,
      verified: bundleSignature.verified,
    });

    // Write to temp file
    await fs.writeFile(tempFile, buffer);

    // Install via bundle-loader
    const installResult = await installThemeBundle(tempFile);
    if (!installResult.success) {
      return { success: false, error: installResult.error, refused: installResult.refused };
    }

    // Update the themes-index.json entry with registry metadata
    const bundleIndex = await readBundleIndex();
    const entry = bundleIndex.themes.find(t => t.id === installResult.themeId);
    if (entry) {
      entry.source = 'registry';
      entry.registrySource = source.name;
      entry.signatureVerified = verified;
      await writeBundleIndex(bundleIndex);
    }

    registryLogger.info('Theme installed from registry', {
      themeId: installResult.themeId,
      version: installResult.version,
      registry: source.name,
      verified,
    });

    return {
      success: true,
      themeId: installResult.themeId,
      version: installResult.version,
    };
  } catch (err) {
    const errorMsg = getErrorMessage(err);
    registryLogger.error('Failed to install theme from registry', {
      themeId,
      registry: source.name,
      error: errorMsg,
    });
    return { success: false, error: errorMsg };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

// ============================================================================
// UPDATE CHECKING
// ============================================================================

/**
 * Check installed bundle themes against registry entries for available updates.
 * Only checks themes that were originally installed from a registry.
 */
export async function checkForUpdates(): Promise<ThemeUpdate[]> {
  registryLogger.info('Checking for theme updates');

  const bundleIndex = await readBundleIndex();
  const registryThemes = bundleIndex.themes.filter(t => t.source === 'registry');

  if (registryThemes.length === 0) {
    registryLogger.debug('No registry-installed themes to check for updates');
    return [];
  }

  // Build a map of all themes from enabled registries
  const sources = await readSources();
  const enabledSources = sources.sources.filter(s => s.enabled);
  const registryThemeMap = new Map<string, { theme: RegistryTheme; sourceName: string; sourceUrl: string }>();

  for (const source of enabledSources) {
    try {
      const { index } = await fetchRegistryIndex(source);
      for (const theme of index.themes) {
        if (!isOfferableRegistryTheme(theme)) continue;
        // Prefer the theme entry from the source it was originally installed from
        const existing = registryThemeMap.get(theme.id);
        if (!existing) {
          registryThemeMap.set(theme.id, {
            theme,
            sourceName: source.name,
            sourceUrl: source.url,
          });
        }
      }
    } catch (err) {
      registryLogger.warn('Failed to fetch registry for update check', {
        source: source.name,
        error: getErrorMessage(err),
      });
    }
  }

  // Compare installed versions against registry
  const updates: ThemeUpdate[] = [];

  for (const installed of registryThemes) {
    const registryEntry = registryThemeMap.get(installed.id);
    if (!registryEntry) {
      registryLogger.debug('Installed theme not found in any registry', { themeId: installed.id });
      continue;
    }

    if (isNewerVersion(installed.version, registryEntry.theme.version)) {
      updates.push({
        themeId: installed.id,
        currentVersion: installed.version,
        availableVersion: registryEntry.theme.version,
        registryName: registryEntry.sourceName,
        registryUrl: registryEntry.sourceUrl,
        downloadUrl: registryEntry.theme.downloadUrl,
        sha256: registryEntry.theme.sha256,
      });

      registryLogger.info('Update available for theme', {
        themeId: installed.id,
        currentVersion: installed.version,
        availableVersion: registryEntry.theme.version,
        registry: registryEntry.sourceName,
      });
    }
  }

  registryLogger.info('Update check complete', {
    checkedCount: registryThemes.length,
    updatesAvailable: updates.length,
  });

  return updates;
}
