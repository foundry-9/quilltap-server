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

import path from 'node:path';
import { z } from 'zod';
import { defineJsonStore, type JsonStore } from '@/lib/files/json-store';
import { logger } from '@/lib/logger';
import { RegistrySourceSchema, type RegistrySource } from './types';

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
