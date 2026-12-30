/**
 * The JSON files of an instance's themes folder, for the server and the CLI.
 *
 * `sources.json`, the list of theme registries, is read and written here and
 * nowhere else. `lib/themes/registry-client.ts` uses it in the server, and
 * `npx quilltap themes registry` runs this same module out of its generated
 * bundle (`lib/themes/cli/index.ts`), so the two cannot disagree about the
 * file's form.
 *
 * Every function works on a store made for one themes folder. This module
 * reads no settings and no environment: the caller says which folder, and what
 * a new list starts with.
 *
 * @module themes/theme-files
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { getErrorMessage } from '@/lib/error-utils';
import { defineJsonStore, JsonStoreError, type JsonStore } from '@/lib/files/json-store';
import { createStagedSwap, StagedSwapBusyError, type Swap } from '@/lib/files/staged-swap';
import { logger } from '@/lib/logger';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { compareVersions, parseVersion } from '@/lib/utils/semver';
import { extractThemeBundle, validateThemeBundle, type ValidationResult } from './bundle-archive';
import { CURRENT_THEME_FORMAT_VERSION } from './refused';
import {
  RegistryIndexSchema,
  RegistrySourceSchema,
  ThemeBundleIndexSchema,
  type QtapThemeManifest,
  type RegistryIndex,
  type RegistrySource,
  type ThemeBundleIndex,
  type ThemeBundleIndexEntry,
} from './types';

const filesLogger = logger.child({ module: 'theme-files' });

/** The list of theme registries. */
export interface ThemeSources {
  sources: RegistrySource[];
  /**
   * Rows that do not fit, as they stand in the file. They are written back
   * unchanged, and hide no other row.
   */
  unusable: unknown[];
}

export type ThemeSourcesStore = JsonStore<ThemeSources>;

/** A row as it is stored. A field this version does not know is kept. */
const StoredSourceSchema = z.looseObject(RegistrySourceSchema.shape);

const SourcesFileSchema: z.ZodType<ThemeSources> = z
  .object({ version: z.literal(1), sources: z.array(z.unknown()) })
  .transform(({ sources: rows }) => {
    const list: ThemeSources = { sources: [], unusable: [] };
    for (const row of rows) {
      const parsed = StoredSourceSchema.safeParse(row);
      if (parsed.success) list.sources.push(parsed.data);
      else list.unusable.push(row);
    }
    return list;
  });

/**
 * The list of registries in the themes folder `themesDir`. `starting` is what
 * the list holds while there is no file. A file that is not such a list is an
 * error, and nothing is saved over it.
 */
export function themeSourcesStore(themesDir: string, starting: readonly RegistrySource[] = []): ThemeSourcesStore {
  return defineJsonStore<ThemeSources>('list of theme registries', {
    path: () => path.join(themesDir, 'sources.json'),
    schema: SourcesFileSchema,
    initial: () => ({ sources: [...starting], unusable: [] }),
    whenInvalid: 'throw',
    serialize: ({ sources, unusable }) => {
      const now = new Date().toISOString();
      return { version: 1, sources: [...sources.map((s) => ({ ...s, addedAt: s.addedAt ?? now })), ...unusable] };
    },
  });
}

const OFFICIAL_REGISTRY_URL = 'https://themes.quilltap.ai/registry.json';

/**
 * What a new list starts with: the official registry, trusted, when its public
 * key is configured, else nothing. The server and the CLI both pass it to
 * {@link themeSourcesStore} as `starting`, because whichever makes the file
 * first decides: the row is not added to a list that is there, so one a person
 * removed stays away.
 */
export function startingThemeSources(officialPublicKey: string | undefined): RegistrySource[] {
  const publicKey = officialPublicKey?.trim();
  if (!publicKey) return [];
  return [{
    name: 'Quilltap Official',
    url: OFFICIAL_REGISTRY_URL,
    enabled: true,
    publicKey,
    trusted: true,
    addedAt: new Date().toISOString(),
    lastFetched: null,
  }];
}

/** The name an unusable row gives itself, or null when it has none. */
export function unusableSourceName(row: unknown): string | null {
  const name = (row as { name?: unknown } | null | undefined)?.name;
  return typeof name === 'string' && name !== '' ? name : null;
}

/** Plain-language explanation of an unusable registry row (shared by server and CLI). */
export function unusableSourceSentence(name: string | null): string {
  return name
    ? `The registry "${name}" has a mistake in its entry and is not used.`
    : 'An entry in the list of registries has a mistake in it and no name, and is not used.';
}

/** A registry that may not be added: its name is taken, or the list could not read it back. */
export class ThemeSourceError extends Error {
  constructor(
    readonly code: 'NAME_TAKEN' | 'INVALID',
    message: string,
  ) {
    super(message);
    this.name = 'ThemeSourceError';
  }
}

/** Add a registry. An unusable row keeps its name taken, so the two never clash once it is repaired. */
export async function addThemeSource(
  store: ThemeSourcesStore,
  input: { name: string; url: string; publicKey?: string },
): Promise<RegistrySource> {
  const parsed = RegistrySourceSchema.safeParse({
    name: input.name,
    url: input.url,
    publicKey: input.publicKey || undefined,
    addedAt: new Date().toISOString(),
  });
  if (!parsed.success) {
    const { path: field, message } = parsed.error.issues[0];
    filesLogger.debug('Refused a theme registry', { name: input.name, field: field.join('.'), reason: message });
    throw new ThemeSourceError('INVALID', `This registry cannot be added. Its ${field.join('.')} is not valid: ${message}`);
  }
  const source = parsed.data;
  await store.update((list) => {
    if (list.sources.some((s) => s.name === source.name) || list.unusable.some((row) => unusableSourceName(row) === source.name)) {
      throw new ThemeSourceError('NAME_TAKEN', `A registry source named "${source.name}" already exists`);
    }
    return { next: { ...list, sources: [...list.sources, source] }, result: undefined };
  });
  filesLogger.debug('Added a theme registry to the list', { name: source.name, url: source.url });
  return source;
}

/** Remove a registry by name, an unusable row included. Answers the row that was removed, or null when there is none. */
export async function removeThemeSource(
  store: ThemeSourcesStore,
  name: string,
): Promise<Partial<Record<keyof RegistrySource, unknown>> | null> {
  const removed = await store.update((list) => {
    const isNamed = (row: unknown): boolean => unusableSourceName(row) === name;
    const found = list.sources.find(isNamed) ?? (list.unusable.find(isNamed) as object | undefined) ?? null;
    const next = {
      sources: list.sources.filter((row) => !isNamed(row)),
      unusable: list.unusable.filter((row) => !isNamed(row)),
    };
    return { next: found ? next : null, result: found };
  });
  filesLogger.debug('Removed a theme registry from the list', { name, found: removed !== null });
  return removed;
}

/**
 * Record when registries were fetched. A registry that was removed or given
 * another address while it was being fetched is left as it is.
 */
export async function markThemeSourcesFetched(
  store: ThemeSourcesStore,
  fetched: ReadonlyArray<{ name: string; url: string; at: string }>,
): Promise<void> {
  await store.update((list) => {
    let changed = false;
    const sources = list.sources.map((source) => {
      const fetch = fetched.find((f) => f.name === source.name && f.url === source.url);
      if (!fetch) return source;
      changed = true;
      return { ...source, lastFetched: fetch.at };
    });
    return { next: changed ? { ...list, sources } : null, result: undefined };
  });
  filesLogger.debug('Recorded fetched theme registries', { names: fetched.map((f) => f.name) });
}

/**
 * Merge incoming theme registries into `store` in one update.
 *
 * A row whose name the store already holds (usable or unusable) stands.
 * Every other usable incoming row is added. An incoming unusable row is added
 * only when it carries a name that is not yet taken; nameless ones are skipped
 * so a repeated merge never duplicates them.
 *
 * @returns how many rows were added (writes nothing when 0)
 */
export async function mergeThemeSources(store: ThemeSourcesStore, incoming: ThemeSources): Promise<number> {
  const added = await store.update((current) => {
    const taken = new Set<string>();
    for (const source of current.sources) taken.add(source.name);
    for (const row of current.unusable) {
      const name = unusableSourceName(row);
      if (name !== null) taken.add(name);
    }

    const addedSources: RegistrySource[] = [];
    for (const source of incoming.sources) {
      if (taken.has(source.name)) continue;
      taken.add(source.name);
      addedSources.push(source);
    }

    const addedUnusable: unknown[] = [];
    for (const row of incoming.unusable) {
      const name = unusableSourceName(row);
      if (name === null || taken.has(name)) continue;
      taken.add(name);
      addedUnusable.push(row);
    }

    const totalAdded = addedSources.length + addedUnusable.length;
    if (totalAdded === 0) return { next: null, result: 0 };
    return {
      next: {
        sources: [...current.sources, ...addedSources],
        unusable: [...current.unusable, ...addedUnusable],
      },
      result: totalAdded,
    };
  });
  filesLogger.debug('Merged theme registries into the list', { added });
  return added;
}

// ============================================================================
// REGISTRY INDEX CACHE
// ============================================================================

const CACHE_DIR_NAME = '.cache';

export interface CacheSourceRef {
  name: string;
  url: string;
}

/** One cached registry index file under `<themesDir>/.cache/`. No `verified` flag is stored. */
export const CachedRegistryEntrySchema = z.object({
  name: z.string(),
  url: z.string(),
  fetchedAt: z.string(),
  index: RegistryIndexSchema,
});

export type CachedRegistryEntry = z.infer<typeof CachedRegistryEntrySchema>;

export interface RegistryCache {
  read(source: CacheSourceRef): Promise<CachedRegistryEntry | null>;
  write(source: CacheSourceRef, index: RegistryIndex, at?: string): Promise<void>;
  remove(source: CacheSourceRef): Promise<void>;
  sweep(owners: ReadonlyArray<CacheSourceRef>): Promise<string[]>;
}

/** Age of a cached entry in milliseconds. An unreadable or future `fetchedAt` counts as infinitely old. */
export function cacheEntryAgeMs(entry: CachedRegistryEntry, now = Date.now()): number {
  const fetchedAtMs = Date.parse(entry.fetchedAt);
  if (!Number.isFinite(fetchedAtMs) || fetchedAtMs > now) {
    return Number.POSITIVE_INFINITY;
  }
  return now - fetchedAtMs;
}

function cacheFileName(source: CacheSourceRef): string {
  const safeName = source.name.replace(/[^a-zA-Z0-9_-]/g, '_');
  const hash = createHash('sha256').update(`${source.name}\n${source.url}`).digest('hex').slice(0, 8);
  return `${safeName}-${hash}.json`;
}

/**
 * Shared cache of fetched theme registry indexes under `<themesDir>/.cache/`.
 * Used by both the server (`lib/themes/registry-client.ts`) and the CLI.
 */
export function registryCache(themesDir: string): RegistryCache {
  const cacheDir = path.join(themesDir, CACHE_DIR_NAME);

  const entryStore = (filePath: string) =>
    defineJsonStore<CachedRegistryEntry | null>('cached theme registry index', {
      path: () => filePath,
      schema: CachedRegistryEntrySchema.nullable(),
      initial: () => null,
      whenInvalid: 'discard',
    });

  return {
    async read(source: CacheSourceRef): Promise<CachedRegistryEntry | null> {
      const filePath = path.join(cacheDir, cacheFileName(source));
      let entry: CachedRegistryEntry | null;
      try {
        entry = await entryStore(filePath).read();
      } catch (err) {
        if (err instanceof JsonStoreError) {
          filesLogger.debug('Registry cache file could not be read; treating as miss', {
            name: source.name,
            code: err.code,
          });
          return null;
        }
        throw err;
      }
      if (!entry || entry.name !== source.name || entry.url !== source.url) {
        return null;
      }
      return entry;
    },

    async write(source: CacheSourceRef, index: RegistryIndex, at: string = new Date().toISOString()): Promise<void> {
      const filePath = path.join(cacheDir, cacheFileName(source));
      await entryStore(filePath).update(() => ({
        next: {
          name: source.name,
          url: source.url,
          fetchedAt: at,
          index,
        },
        result: undefined,
      }));
      filesLogger.debug('Wrote registry cache entry', {
        name: source.name,
        url: source.url,
        themes: index.themes.length,
      });
    },

    async remove(source: CacheSourceRef): Promise<void> {
      const filePath = path.join(cacheDir, cacheFileName(source));
      try {
        await fs.unlink(filePath);
        filesLogger.debug('Removed registry cache entry', { name: source.name, url: source.url });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    },

    async sweep(owners: ReadonlyArray<CacheSourceRef>): Promise<string[]> {
      const keep = new Set(owners.map(cacheFileName));
      let entries: string[];
      try {
        entries = await fs.readdir(cacheDir);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
        filesLogger.warn('Could not read registry cache directory for sweep', { error: (err as Error).message });
        return [];
      }
      const removed: string[] = [];
      for (const file of entries) {
        if (keep.has(file)) continue;
        // Only cache files go, of this format or an older one. Anything else
        // is not the sweep's: above all another writer's temporary file in
        // the middle of an atomic write (a second window, the command line),
        // which it renames into place in a moment.
        if (!file.endsWith('.json')) continue;
        try {
          await fs.rm(path.join(cacheDir, file), { recursive: true, force: true });
          removed.push(file);
        } catch (err) {
          filesLogger.warn('Could not remove a stale registry cache file', { file, error: (err as Error).message });
        }
      }
      if (removed.length > 0) {
        filesLogger.debug('Swept stale registry cache files', { removed });
      }
      return removed;
    },
  };
}

// ============================================================================
// INSTALLED THEMES INDEX, STAGED INSTALL, UNINSTALL AND PLACING
// ============================================================================

const THEME_INDEX_FILENAME = 'themes-index.json';
const withThemesInstallLock = createKeyedLock('themes.install');

/** Where an installed theme bundle came from. */
export type ThemeInstallSource =
  | { kind: 'file' }
  | { kind: 'url'; url: string }
  | { kind: 'registry'; name: string; url: string | null; signatureVerified: boolean };

/** Outcome of the shared staged theme install. */
export type SharedThemeInstallResult =
  | { ok: true; manifest: QtapThemeManifest; validation: ValidationResult; installPath: string }
  | {
      ok: false;
      validation: ValidationResult;
      error?: string;
      /** The bundle was sound; the install itself could not be completed (the disk, the index). */
      fault?: true;
      /** Another process is currently installing or removing this theme. */
      busy?: true;
      storeError?: JsonStoreError;
    };

/** Outcome of the shared staged theme uninstall. */
export type SharedThemeUninstallResult =
  | { ok: true; themeId: string; path: string }
  | { ok: false; themeId: string; notFound?: boolean; error: string; busy?: true; storeError?: JsonStoreError };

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

/** Whether `available` is an update the app offers for this installed theme. */
export function isThemeUpdate(installed: ThemeBundleIndexEntry, availableVersion: string): boolean {
  return installed.source === 'registry' && isNewerVersion(installed.version, availableVersion);
}

/**
 * Whether a registry entry is a theme this Quilltap can wear. An entry that
 * states an earlier format version is not offered (for install or as an
 * update); one that states none is left to install, which refuses an earlier
 * bundle before writing anything. The app's update check and the CLI's both
 * take, for each theme id, the first offerable entry in registry order.
 */
export function isOfferableRegistryTheme(theme: { formatVersion?: number }): boolean {
  return theme.formatVersion === undefined || theme.formatVersion >= CURRENT_THEME_FORMAT_VERSION;
}

/** A fresh index entry for a bundle found on disk without one. */
export function themeEntryFromDisk(id: string, version: string): ThemeBundleIndexEntry {
  return {
    id,
    version,
    installedAt: new Date().toISOString(),
    source: 'file',
    sourceUrl: null,
    registrySource: null,
    signatureVerified: false,
  };
}

/**
 * Rebuild the index from the installed bundle directories under `themesDir`.
 * Skips dot folders (`.cache`, `.staging`, `.previous`, `.locks`). Never calls
 * the store.
 *
 * Every theme of a rebuilt index is recorded as installed from a file, because
 * where each came from is not known any more, so none is offered a registry
 * update until it is installed again.
 */
async function rebuildThemeIndexFromDisk(themesDir: string): Promise<ThemeBundleIndex> {
  const themes: ThemeBundleIndexEntry[] = [];
  let dirs: string[] = [];
  try {
    dirs = (await fs.readdir(themesDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
    // No themes directory: an empty index.
  }
  for (const dir of dirs) {
    try {
      const json = JSON.parse(await fs.readFile(path.join(themesDir, dir, 'theme.json'), 'utf-8')) as {
        id?: unknown;
        version?: unknown;
      };
      const id = typeof json.id === 'string' ? json.id : dir;
      const version = typeof json.version === 'string' ? json.version : 'unknown';
      themes.push(themeEntryFromDisk(id, version));
    } catch (err) {
      // "Could not read" is not "not a theme": a folder with no theme.json, or
      // one that is not JSON, is skipped; any other failure stops the rebuild,
      // which leaves the damaged index where it is.
      const code = (err as NodeJS.ErrnoException)?.code;
      if (!(err instanceof SyntaxError) && code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
      filesLogger.debug('Skipping a theme directory without a readable theme.json while rebuilding the index', { dir });
    }
  }
  return { version: 1, themes };
}

/**
 * The installed themes index (`<themesDir>/themes-index.json`).
 * Absent is an empty index; an unreadable file throws `JsonStoreError`; a file
 * that does not fit `ThemeBundleIndexSchema` is set aside under
 * `themes-index.json.damaged-<time>` and rebuilt from the theme folders.
 */
export function themeIndexStore(themesDir: string): JsonStore<ThemeBundleIndex> {
  return defineJsonStore<ThemeBundleIndex>('installed themes index', {
    path: () => path.join(themesDir, THEME_INDEX_FILENAME),
    schema: ThemeBundleIndexSchema,
    initial: () => ({ version: 1, themes: [] }),
    whenInvalid: {
      setAside: () => rebuildThemeIndexFromDisk(themesDir),
    },
  });
}

function isSafeThemeFolderName(dirName: string): boolean {
  if (!dirName || dirName.startsWith('.')) return false;
  if (dirName.includes('/') || dirName.includes('\\')) return false;
  return true;
}

function entryForSource(manifest: QtapThemeManifest, source: ThemeInstallSource): ThemeBundleIndexEntry {
  const installedAt = new Date().toISOString();
  switch (source.kind) {
    case 'file':
      return {
        id: manifest.id,
        version: manifest.version,
        installedAt,
        source: 'file',
        sourceUrl: null,
        registrySource: null,
        signatureVerified: false,
      };
    case 'url':
      return {
        id: manifest.id,
        version: manifest.version,
        installedAt,
        source: 'url',
        sourceUrl: source.url,
        registrySource: null,
        signatureVerified: false,
      };
    case 'registry':
      return {
        id: manifest.id,
        version: manifest.version,
        installedAt,
        source: 'registry',
        sourceUrl: source.url,
        registrySource: source.name,
        signatureVerified: source.signatureVerified,
      };
  }
}

/**
 * Validate a `.qtap-theme` bundle, unpack it into a staging folder, swap it
 * into `<themesDir>/<id>`, update `themes-index.json`, and commit. Any failure
 * after staging discards the staged copy or rolls back the swap so an existing
 * install stays intact.
 */
export async function installThemeBundleIntoDir(
  themesDir: string,
  zipPath: string,
  source: ThemeInstallSource = { kind: 'file' },
): Promise<SharedThemeInstallResult> {
  const validation = await validateThemeBundle(zipPath);
  if (!validation.valid || !validation.manifest) {
    return { ok: false, validation };
  }

  const manifest = validation.manifest;
  const themeId = manifest.id;
  if (!isSafeThemeFolderName(themeId)) {
    return { ok: false, validation, error: `Invalid theme id: ${themeId}` };
  }

  const resolvedThemesDir = path.resolve(themesDir);
  return withThemesInstallLock(resolvedThemesDir, async () => {
    const swapper = createStagedSwap('themes', () => themesDir);
    let staged: string | null = null;
    let swap: Swap | null = null;
    try {
      // Read the index before touching disk so a damaged index is set aside
      // and rebuilt from the pre-swap folders, and an unreadable index fails
      // before anything is staged or swapped (#1460).
      await themeIndexStore(themesDir).read();

      staged = await swapper.stage(themeId);
      await extractThemeBundle(zipPath, staged);
      swap = await swapper.swapIn(themeId, staged);
      staged = null;

      const entry = entryForSource(manifest, source);
      await themeIndexStore(themesDir).update((index) => ({
        next: {
          ...index,
          themes: [...index.themes.filter((t) => t.id !== themeId), entry],
        },
        result: undefined,
      }));

      await swap.commit();
      const installPath = path.join(themesDir, themeId);
      filesLogger.debug('Installed theme bundle via staged swap', {
        themeId,
        version: manifest.version,
        source: source.kind,
      });
      return { ok: true, manifest, validation, installPath };
    } catch (err) {
      if (swap) {
        await swap.rollBack().catch((rbErr) => {
          filesLogger.warn('Could not roll back theme install swap', {
            themeId,
            error: getErrorMessage(rbErr),
          });
        });
      } else if (staged) {
        await swapper.discard(staged);
      }
      if (err instanceof StagedSwapBusyError) {
        return {
          ok: false,
          validation,
          error: err.message,
          busy: true,
        };
      }
      return {
        ok: false,
        validation,
        error: getErrorMessage(err),
        fault: true,
        ...(err instanceof JsonStoreError ? { storeError: err } : {}),
      };
    }
  });
}

/**
 * Uninstall an installed theme folder via staged `moveOut`, updating
 * `themes-index.json` before committing. A failed index update rolls the
 * folder back into place.
 */
export async function uninstallThemeFromDir(
  themesDir: string,
  dirName: string,
): Promise<SharedThemeUninstallResult> {
  if (!isSafeThemeFolderName(dirName)) {
    return { ok: false, themeId: dirName, notFound: true, error: 'Theme not found' };
  }

  const resolvedThemesDir = path.resolve(themesDir);
  return withThemesInstallLock(resolvedThemesDir, async () => {
    const targetPath = path.join(themesDir, dirName);
    try {
      await fs.access(targetPath);
    } catch {
      return { ok: false, themeId: dirName, notFound: true, error: 'Theme not found' };
    }

    const swapper = createStagedSwap('themes', () => themesDir);
    let swap: Swap | null = null;
    try {
      // Read the index before moving the folder out so a damaged index is set
      // aside and rebuilt while the folder is still in place (#1460).
      await themeIndexStore(themesDir).read();

      swap = await swapper.moveOut(dirName);
      await themeIndexStore(themesDir).update((index) => ({
        next: {
          ...index,
          themes: index.themes.filter((t) => t.id !== dirName),
        },
        result: undefined,
      }));
      await swap.commit();
      filesLogger.debug('Uninstalled theme bundle via staged swap', { themeId: dirName });
      return { ok: true, themeId: dirName, path: targetPath };
    } catch (err) {
      if (swap) {
        await swap.rollBack().catch((rbErr) => {
          filesLogger.warn('Could not roll back theme uninstall swap', {
            themeId: dirName,
            error: getErrorMessage(rbErr),
          });
        });
      }
      if (err instanceof StagedSwapBusyError) {
        return {
          ok: false,
          themeId: dirName,
          error: err.message,
          busy: true,
        };
      }
      return {
        ok: false,
        themeId: dirName,
        error: getErrorMessage(err),
        ...(err instanceof JsonStoreError ? { storeError: err } : {}),
      };
    }
  });
}

/**
 * Place a theme folder from `sourceDir` into `<themesDir>/<dirName>` via
 * staged swap so files that only an earlier copy had are never left behind.
 */
export async function placeThemeFolderInDir(
  themesDir: string,
  sourceDir: string,
  dirName: string,
): Promise<void> {
  if (!isSafeThemeFolderName(dirName)) {
    throw new Error(`Invalid theme folder name: ${dirName}`);
  }

  const resolvedThemesDir = path.resolve(themesDir);
  await withThemesInstallLock(resolvedThemesDir, async () => {
    const swapper = createStagedSwap('themes', () => themesDir);
    let staged: string | null = null;
    let swap: Swap | null = null;
    try {
      staged = await swapper.stage(dirName);
      await fs.cp(sourceDir, staged, { recursive: true, force: true });
      swap = await swapper.swapIn(dirName, staged);
      staged = null;
      await swap.commit();
      filesLogger.debug('Placed theme folder via staged swap', { dirName });
    } catch (err) {
      if (swap) {
        await swap.rollBack().catch((rbErr) => {
          filesLogger.warn('Could not roll back placed theme folder swap', {
            dirName,
            error: getErrorMessage(rbErr),
          });
        });
      } else if (staged) {
        await swapper.discard(staged);
      }
      throw err;
    }
  });
}
