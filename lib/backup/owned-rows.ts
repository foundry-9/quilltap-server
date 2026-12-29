/**
 * Every row a user owns, for an operation that must not miss one, such as a
 * backup (#202). Data deletion reads no rows: it clears tables
 * (`lib/backup/restore/wipe.ts`).
 *
 * The hydrated `findAll()` of a store-backed repository drops a character,
 * project or group whose document store cannot be read, so enumerating with it
 * silently left such a row out of a backup (with all its memories). Here the slim rows are read
 * raw and the hydrated ones laid over them: a row that hydrates comes back
 * whole, one that does not comes back as its raw row and is reported.
 *
 * LLM logs are read in batches to the last one, rather than capped at the newest
 * 10,000.
 *
 * @module backup/owned-rows
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { Character, Project, Group, LLMLog } from '@/lib/schemas/types';

const moduleLogger = logger.child({ module: 'backup:owned-rows' });

const LLM_LOG_BATCH = 1000;

export interface OwnedRows<T> {
  /** Every owned row: hydrated where its store reads, raw where it does not. */
  rows: T[];
  /** Ids of the rows whose store could not be read (carried raw). */
  unreadable: string[];
}

/** Lay the hydrated rows over the raw ones, keeping raw order. */
function overlay<T extends { id: string }>(raw: T[], hydrated: T[], kind: string): OwnedRows<T> {
  const byId = new Map(hydrated.map((row) => [row.id, row]));
  const unreadable: string[] = [];
  const rows = raw.map((row) => {
    const whole = byId.get(row.id);
    if (whole) return whole;
    unreadable.push(row.id);
    return row;
  });
  // A hydrated row the raw read did not return (a test double, a race) is still owned.
  const rawIds = new Set(raw.map((row) => row.id));
  for (const row of hydrated) if (!rawIds.has(row.id)) rows.push(row);
  if (unreadable.length > 0) {
    moduleLogger.warn('Owned rows whose store could not be read; carried as raw rows', { kind, ids: unreadable });
  }
  return { rows, unreadable };
}

export async function readOwnedCharacters(): Promise<OwnedRows<Character>> {
  const [raw, hydrated] = await Promise.all([
    getRepositories().characters.findAllRaw(),
    getRepositories().characters.findAll(),
  ]);
  return overlay(raw as unknown as Character[], hydrated, 'character');
}

export interface OwnedRowsOptions {
  /**
   * Read the slim rows strictly: a failed read throws instead of answering
   * `[]`. Search & Replace asks for it, so a table it could not read lands in
   * its "could not be rewritten" note rather than reading as empty.
   */
  strict?: boolean;
}

/** Projects are global (no owner column): every project is the user's. */
export async function readOwnedProjects(options: OwnedRowsOptions = {}): Promise<OwnedRows<Project>> {
  const projects = getRepositories().projects;
  const [raw, hydrated] = await Promise.all([
    options.strict ? projects.findAllRawOrThrow() : projects.findAllRaw(),
    getRepositories().projects.findAll(),
  ]);
  return overlay(raw as unknown as Project[], hydrated, 'project');
}

/** Groups are global (no owner column): every group is the user's. */
export async function readOwnedGroups(options: OwnedRowsOptions = {}): Promise<OwnedRows<Group>> {
  const groups = getRepositories().groups;
  const [raw, hydrated] = await Promise.all([
    options.strict ? groups.findAllRawOrThrow() : groups.findAllRaw(),
    getRepositories().groups.findAll(),
  ]);
  return overlay(raw as unknown as Group[], hydrated, 'group');
}

/**
 * Every LLM log, newest first, and how many were left out because they no
 * longer validate. Throws when the logs cannot be read to the end.
 */
export async function readAllLlmLogs(): Promise<{ rows: LLMLog[]; skipped: number }> {
  const rows: LLMLog[] = [];
  let skipped = 0;
  for await (const batch of getRepositories().llmLogs.readEveryInBatches(LLM_LOG_BATCH)) {
    rows.push(...batch.rows);
    skipped += batch.skipped;
  }
  moduleLogger.debug('Read every LLM log', { count: rows.length, skipped });
  return { rows, skipped };
}

/** A manifest warning naming rows carried without their store. */
export function unreadableStoreWarning(kind: string, unreadable: string[]): string | null {
  if (unreadable.length === 0) return null;
  return `${unreadable.length} ${kind}${unreadable.length === 1 ? '' : 's'} could not be read from ${unreadable.length === 1 ? 'its' : 'their'} document store and ${unreadable.length === 1 ? 'was' : 'were'} backed up as the bare row: ${unreadable.join(', ')}`;
}

/**
 * The manifest warning for rows a backup could not carry because they no
 * longer validate (they are skipped, and a replace-mode restore would leave
 * them gone), or null when there were none. Pure.
 */
export function unreadableRowsWarning(kind: string, skipped: number): string | null {
  if (skipped <= 0) return null;
  return `${skipped} ${kind}${skipped === 1 ? '' : 's'} did not validate and ${skipped === 1 ? 'is' : 'are'} not in this backup; restoring it in replace mode will remove ${skipped === 1 ? 'it' : 'them'} for good`;
}
