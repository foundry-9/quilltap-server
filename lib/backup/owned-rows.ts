/**
 * Every row a user owns, for an operation that must not miss one, such as a
 * backup (#202). Data deletion reads no rows: it clears tables
 * (`lib/backup/restore/wipe.ts`).
 *
 * The hydrated `findAll()` of a store-backed repository drops a character,
 * project or group whose document store cannot be read, so enumerating with it
 * silently left such a row out of a backup (with all its memories). Here the bare rows are read
 * and the hydrated ones laid over them: a row that hydrates comes back whole,
 * one that does not comes back as its bare row and is reported, and one that
 * does not validate is named in `skipped`. A table that cannot be read throws.
 *
 * LLM logs are read in batches to the last one, rather than capped at the newest
 * 10,000.
 *
 * @module backup/owned-rows
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { skippedIds, type EveryRow } from '@/lib/database/repositories/every-row';
import { isReadFailure } from '@/lib/database/repository-errors';
import { getErrorMessage } from '@/lib/error-utils';
import type { Character, Project, Group, LLMLog } from '@/lib/schemas/types';

const moduleLogger = logger.child({ module: 'backup:owned-rows' });

const LLM_LOG_BATCH = 1000;

/** Every owned row: hydrated where its store reads, bare where it does not. `skipped`: those that do not validate. */
export interface OwnedRows<T> extends EveryRow<T> {
  /** Ids of the rows whose store could not be read (carried bare). */
  unreadable: string[];
}

/**
 * Lay the hydrated rows over the bare ones, keeping the order of the bare ones.
 * When no store can be read at all, every row is carried bare.
 *
 * @throws RepositoryReadError when the table itself cannot be read
 */
async function layOver<T extends { id: string }>(
  kind: string,
  readBare: () => Promise<EveryRow<{ id: string }>>,
  readWhole: () => Promise<EveryRow<T>>,
): Promise<OwnedRows<T>> {
  const bare = await readBare();
  let whole: EveryRow<T> | null = null;
  try {
    whole = await readWhole();
  } catch (error) {
    if (!isReadFailure(error)) throw error;
    moduleLogger.warn('No store of the owned rows could be read', { kind, error: getErrorMessage(error) });
  }
  const hydrated = new Map(whole?.rows.map((row) => [row.id, row]));
  const withoutStore = whole && new Set(skippedIds(whole.skipped));
  const unreadable: string[] = [];
  const rows = bare.rows.flatMap((row): T[] => {
    const found = hydrated.get(row.id);
    hydrated.delete(row.id);
    if (found) return [found];
    // Neither read nor reported: deleted between the two reads.
    if (withoutStore && !withoutStore.has(row.id)) return [];
    unreadable.push(row.id);
    return [row as T];
  });
  // Made between the two reads.
  rows.push(...hydrated.values());
  if (unreadable.length > 0) {
    moduleLogger.warn('Owned rows whose store could not be read; carried as bare rows', { kind, ids: unreadable });
  }
  return { rows, skipped: bare.skipped, unreadable };
}

export async function readOwnedCharacters(): Promise<OwnedRows<Character>> {
  const repos = getRepositories();
  return layOver<Character>('character', () => repos.characters.readEveryRaw(), () => repos.characters.readEvery());
}

/** Projects are global (no owner column): every project is the user's. */
export async function readOwnedProjects(): Promise<OwnedRows<Project>> {
  const repos = getRepositories();
  return layOver<Project>('project', () => repos.projects.readEveryRaw(), () => repos.projects.readEvery());
}

/** Groups are global (no owner column): every group is the user's. */
export async function readOwnedGroups(): Promise<OwnedRows<Group>> {
  const repos = getRepositories();
  return layOver<Group>('group', () => repos.groups.readEveryRaw(), () => repos.groups.readEvery());
}

/**
 * Every LLM log, newest first, and the ones left out because they no longer
 * validate. Throws when the logs cannot be read to the end.
 */
export async function readAllLlmLogs(): Promise<EveryRow<LLMLog>> {
  const every: EveryRow<LLMLog> = { rows: [], skipped: [] };
  for await (const batch of getRepositories().llmLogs.readEveryInBatches(LLM_LOG_BATCH)) {
    every.rows.push(...batch.rows);
    every.skipped.push(...batch.skipped);
  }
  moduleLogger.debug('Read every LLM log', { count: every.rows.length, skipped: every.skipped.length });
  return every;
}

/** A manifest warning naming rows carried without their store. */
export function unreadableStoreWarning(kind: string, unreadable: string[]): string | null {
  if (unreadable.length === 0) return null;
  return `${unreadable.length} ${kind}${unreadable.length === 1 ? '' : 's'} could not be read from ${unreadable.length === 1 ? 'its' : 'their'} document store and ${unreadable.length === 1 ? 'was' : 'were'} backed up as the bare row: ${unreadable.join(', ')}`;
}
