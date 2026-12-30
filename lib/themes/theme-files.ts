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
import { defineJsonStore, JsonStoreError, type JsonStore } from '@/lib/files/json-store';
import { logger } from '@/lib/logger';
import { RegistryIndexSchema, RegistrySourceSchema, type RegistryIndex, type RegistrySource } from './types';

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
  const hash = createHash('sha256').update(source.url).digest('hex').slice(0, 8);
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
        filesLogger.debug('Could not read registry cache directory for sweep', { error: (err as Error).message });
        return [];
      }
      const removed: string[] = [];
      for (const file of entries) {
        if (keep.has(file)) continue;
        await fs.rm(path.join(cacheDir, file), { recursive: true, force: true }).catch(() => undefined);
        removed.push(file);
      }
      if (removed.length > 0) {
        filesLogger.debug('Swept stale registry cache files', { removed });
      }
      return removed;
    },
  };
}
