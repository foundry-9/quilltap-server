/**
 * Theme Registry Client
 *
 * Manages remote theme registries that users can add to discover and install themes.
 * Registry sources are stored in `<base>/themes/sources.json`, and registry
 * indexes are cached under `<base>/themes/.cache/` through `theme-files.ts`,
 * shared with the CLI.
 *
 * @module themes/registry-client
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { logger } from '@/lib/logger';
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch';
import { getThemesDir } from '@/lib/paths';
import { JsonStoreError } from '@/lib/files/json-store';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { compareVersions, parseVersion } from '@/lib/utils/semver';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { installThemeBundle } from '@/lib/themes/bundle-loader';
import { CURRENT_THEME_FORMAT_VERSION, type RefusedTheme } from '@/lib/themes/refused';
import { OFFICIAL_REGISTRY_PUBLIC_KEY } from '@/lib/themes/crypto';
import { assessRegistryIndex, checkBundleSignature, RegistryVerificationError } from '@/lib/themes/registry-trust';
import {
  addThemeSource,
  cacheEntryAgeMs,
  markThemeSourcesFetched,
  mergeThemeSources,
  registryCache,
  removeThemeSource,
  startingThemeSources,
  themeIndexStore,
  themeSourcesStore,
  unusableSourceName,
  unusableSourceSentence,
  type ThemeSources,
  type ThemeSourcesStore,
} from '@/lib/themes/theme-files';
import {
  type RegistrySource,
  type RegistryIndex,
  type RegistryTheme,
  type ThemeUpdate,
  RegistryIndexSchema,
} from '@/lib/themes/types';

const registryLogger = logger.child({ module: 'theme-registry-client' });

// ============================================================================
// CONSTANTS
// ============================================================================

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const MAX_INDEX_BYTES = 10 * 1024 * 1024; // registry index
const MAX_BUNDLE_DOWNLOAD_BYTES = 50 * 1024 * 1024; // matches the bundle loader's limit

/** Outcome of reaching one registry (for refresh and browse answers). */
export interface RegistryReach {
  name: string;
  url: string;
  ok: boolean;
  themeCount: number | null;
  error: string | null;
}

/** Sanitized view of an unusable row in `sources.json` (never exposes raw fields). */
export interface UnusableRegistrySource {
  name: string | null;
  enabled: boolean;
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
// REGISTRY FILTERING
// ============================================================================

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

/** Sanitized row returned when a registry source is removed. */
export interface RemovedRegistrySource {
  name: string;
  url: string;
  enabled: boolean;
  publicKey: string | null;
  lastFetched: string | null;
}

/**
 * Remove a registry source by name.
 * @returns Sanitized removed row, or null if no source with that name existed
 */
export async function removeSource(name: string): Promise<RemovedRegistrySource | null> {
  const removed = await removeThemeSource(sourcesStore(), name);
  if (!removed) {
    registryLogger.debug('Registry source not found for removal', { name });
    return null;
  }

  // Remove cached index for this source when it had a name and address
  if (typeof removed.name === 'string' && typeof removed.url === 'string' && removed.url) {
    try {
      await registryCache(getThemesDir()).remove({ name: removed.name, url: removed.url });
      registryLogger.debug('Removed cached index for source', { name: removed.name });
    } catch (err) {
      registryLogger.debug('Could not remove cached index for source', {
        name: removed.name,
        error: getErrorMessage(err),
      });
    }
  }

  registryLogger.info('Removed registry source', { name });
  return {
    name: typeof removed.name === 'string' && removed.name !== '' ? removed.name : name,
    url: typeof removed.url === 'string' ? removed.url : '',
    enabled: typeof removed.enabled === 'boolean' ? removed.enabled : true,
    publicKey: typeof removed.publicKey === 'string' && removed.publicKey !== '' ? removed.publicKey : null,
    lastFetched: typeof removed.lastFetched === 'string' && removed.lastFetched !== '' ? removed.lastFetched : null,
  };
}

/**
 * Get all usable registry sources.
 */
export async function getSources(): Promise<RegistrySource[]> {
  const sources = await readSources();
  return sources.sources;
}

/**
 * Get sanitized metadata for unusable rows in `sources.json` (never raw fields).
 */
export async function getUnusableSources(): Promise<UnusableRegistrySource[]> {
  const sources = await readSources();
  return sources.unusable.map((row) => ({
    name: unusableSourceName(row),
    enabled: (row as { enabled?: unknown } | null | undefined)?.enabled !== false,
  }));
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

function unusableReachRows(unusable: readonly unknown[]): RegistryReach[] {
  const rows: RegistryReach[] = [];
  for (const row of unusable) {
    const rec = row as { enabled?: unknown; url?: unknown } | null | undefined;
    if (rec?.enabled === false) continue;
    const rawName = unusableSourceName(row);
    rows.push({
      name: rawName ?? '(no name)',
      url: typeof rec?.url === 'string' ? rec.url : '',
      ok: false,
      themeCount: null,
      error: unusableSourceSentence(rawName),
    });
  }
  return rows;
}

/**
 * Fetch and validate a registry index from a source.
 * Uses cache if available and younger than `maxAgeMs`.
 * Verifies Ed25519 signature if the source has a publicKey.
 * If a fresh fetch fails and an older verified cache copy exists, answers
 * that copy with `stale` explaining why the fetch failed.
 */
export async function fetchRegistryIndex(
  source: RegistrySource,
  options: { maxAgeMs?: number } = {},
): Promise<{ index: RegistryIndex; verified: boolean; stale?: string }> {
  const maxAgeMs = options.maxAgeMs ?? CACHE_TTL_MS;
  const cache = registryCache(getThemesDir());

  let validCached: { index: RegistryIndex; verified: boolean } | null = null;
  const cached = await cache.read(source);
  if (cached) {
    try {
      const { verified } = assessRegistryIndex(cached.index, source);
      validCached = { index: cached.index, verified };
      const age = cacheEntryAgeMs(cached);
      if (age < maxAgeMs) {
        registryLogger.debug('Using cached registry index', {
          source: source.name,
          ageMs: age,
          verified,
        });
        return validCached;
      }
      registryLogger.debug('Cached registry index is older than maxAgeMs; refetching', {
        source: source.name,
        ageMs: age,
        maxAgeMs,
      });
    } catch (err) {
      if (!(err instanceof RegistryVerificationError)) throw err;
      registryLogger.debug('Cached registry index failed verification; removing and refetching', {
        source: source.name,
      });
      await cache.remove(source).catch(() => undefined);
    }
  } else {
    registryLogger.debug('No valid cache entry found for registry', { source: source.name });
  }

  let index: RegistryIndex;
  let verified: boolean;
  try {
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

    index = parseResult.data;

    // A source with a public key must verify; a failure throws here, before
    // anything is cached, so the index is never used.
    ({ verified } = assessRegistryIndex(index, source));
  } catch (err) {
    if (validCached) {
      registryLogger.warn('Registry fetch failed; serving older cached index', {
        source: source.name,
        error: getErrorMessage(err),
      });
      // `stale` goes into a 200's report and onto the page: no place on disk.
      return { ...validCached, stale: publicErrorMessage(err) };
    }
    throw err;
  }

  // The registry answered and its index is good. A cache that cannot be
  // written costs the next browse a fetch; it does not make this one fail.
  const fetchedAt = new Date().toISOString();
  try {
    await cache.write(source, index, fetchedAt);
    registryLogger.debug('Cached registry index', { source: source.name, themeCount: index.themes.length });
  } catch (err) {
    registryLogger.warn('Could not cache a fetched registry index; it is used uncached', {
      source: source.name,
      error: getErrorMessage(err),
    });
    return { index, verified };
  }

  // The index is fetched and cached; a date that cannot be recorded does not undo that.
  try {
    await markThemeSourcesFetched(sourcesStore(), [{ name: source.name, url: source.url, at: fetchedAt }]);
  } catch (err) {
    registryLogger.warn('Could not record when a registry was fetched', { source: source.name, error: getErrorMessage(err) });
  }

  return { index, verified };
}

/**
 * Refresh all enabled registries (always fetching fresh, `maxAgeMs: 0`) and
 * return per-registry outcomes and the combined list of offerable themes.
 * Sweeps stale cache files afterwards.
 */
export async function refreshAllRegistries(): Promise<{ registries: RegistryReach[]; themes: RegistryTheme[] }> {
  const sources = await readSources();
  const enabledSources = sources.sources.filter(s => s.enabled);
  const allThemes: RegistryTheme[] = [];
  const registries: RegistryReach[] = [];

  registryLogger.info('Refreshing all registries', { count: enabledSources.length });

  for (const source of enabledSources) {
    try {
      const { index, stale } = await fetchRegistryIndex(source, { maxAgeMs: 0 });
      const offerable = index.themes.filter(isOfferableRegistryTheme);
      allThemes.push(...offerable);
      if (stale) {
        registries.push({
          name: source.name,
          url: source.url,
          ok: false,
          themeCount: offerable.length,
          error: stale,
        });
      } else {
        registries.push({
          name: source.name,
          url: source.url,
          ok: true,
          themeCount: offerable.length,
          error: null,
        });
        registryLogger.debug('Refreshed registry', {
          source: source.name,
          themeCount: offerable.length,
        });
      }
    } catch (err) {
      const reason = publicErrorMessage(err);
      registryLogger.warn('Failed to refresh registry', {
        source: source.name,
        error: getErrorMessage(err),
      });
      registries.push({
        name: source.name,
        url: source.url,
        ok: false,
        themeCount: null,
        error: reason,
      });
    }
  }

  registries.push(...unusableReachRows(sources.unusable));

  // Sweep stale or old-format cache files; keep entries for all listed rows
  // (disabled ones included).
  const owners = [
    ...sources.sources.map((s) => ({ name: s.name, url: s.url })),
    ...sources.unusable
      .map((row) => {
        const name = unusableSourceName(row);
        const url = (row as { url?: unknown } | null | undefined)?.url;
        return name && typeof url === 'string' && url ? { name, url } : null;
      })
      .filter((o): o is { name: string; url: string } => o !== null),
  ];
  await registryCache(getThemesDir()).sweep(owners);

  registryLogger.info('Registry refresh complete', {
    totalThemes: allThemes.length,
    registries: registries.length,
    failed: registries.filter((r) => !r.ok).length,
  });
  return { registries, themes: allThemes };
}

/** A theme listed by `searchThemes` / `GET /api/v1/themes?action=registry`. */
export type ListedRegistryTheme = RegistryTheme & {
  registryName: string;
  registryUrl: string;
  verified: boolean;
  installed: boolean;
  installedVersion: string | null;
};

/**
 * Search for themes across all enabled registries' cached indexes (1-hour TTL).
 * Matches against theme id, name, description, and tags, and reports whether
 * each registry was reached.
 */
export async function searchThemes(
  query: string
): Promise<{
  themes: ListedRegistryTheme[];
  registries: RegistryReach[];
}> {
  const sources = await readSources();
  const enabledSources = sources.sources.filter(s => s.enabled);
  const results: ListedRegistryTheme[] = [];
  const registries: RegistryReach[] = [];
  const lowerQuery = query.toLowerCase();

  const installedById = new Map<string, string>();
  try {
    const index = await themeIndexStore(getThemesDir()).read();
    for (const entry of index.themes) {
      installedById.set(entry.id, entry.version);
    }
  } catch (err) {
    if (err instanceof JsonStoreError) {
      registryLogger.warn('Could not read installed themes index while listing registry themes; marking all as not installed', {
        error: getErrorMessage(err),
      });
    } else {
      throw err;
    }
  }

  registryLogger.debug('Searching themes across registries', { query, sourceCount: enabledSources.length });

  for (const source of enabledSources) {
    try {
      const { index, verified, stale } = await fetchRegistryIndex(source, { maxAgeMs: CACHE_TTL_MS });
      const offerable = index.themes.filter((theme) => {
        if (!isOfferableRegistryTheme(theme)) {
          registryLogger.debug('Not offering registry theme of an earlier format', {
            source: source.name,
            themeId: theme.id,
            formatVersion: theme.formatVersion,
          });
          return false;
        }
        return true;
      });

      registries.push(
        stale
          ? { name: source.name, url: source.url, ok: false, themeCount: offerable.length, error: stale }
          : { name: source.name, url: source.url, ok: true, themeCount: offerable.length, error: null },
      );

      for (const theme of offerable) {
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
          const installedVersion = installedById.get(theme.id) ?? null;
          results.push({
            ...theme,
            registryName: source.name,
            registryUrl: source.url,
            verified,
            installed: installedVersion !== null,
            installedVersion,
          });
        }
      }
    } catch (err) {
      const reason = publicErrorMessage(err);
      registryLogger.warn('Failed to search registry', {
        source: source.name,
        error: getErrorMessage(err),
      });
      registries.push({
        name: source.name,
        url: source.url,
        ok: false,
        themeCount: null,
        error: reason,
      });
    }
  }

  registries.push(...unusableReachRows(sources.unusable));

  registryLogger.debug('Theme search complete', { query, resultCount: results.length, registries: registries.length });
  return { themes: results, registries };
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
): Promise<{ success: boolean; error?: string; refused?: RefusedTheme; fault?: true; busy?: true; themeId?: string; version?: string }> {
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
    const result = await fetchRegistryIndex(source, { maxAgeMs: CACHE_TTL_MS });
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

    // Install via bundle-loader with registry provenance in one index write
    const installResult = await installThemeBundle(tempFile, {
      kind: 'registry',
      name: source.name,
      url: null,
      signatureVerified: verified,
    });
    if (!installResult.success) {
      return {
        success: false,
        error: installResult.error,
        refused: installResult.refused,
        fault: installResult.fault,
        ...(installResult.busy ? { busy: true as const } : {}),
      };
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

  const bundleIndex = await themeIndexStore(getThemesDir()).read();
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
      const { index } = await fetchRegistryIndex(source, { maxAgeMs: CACHE_TTL_MS });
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
