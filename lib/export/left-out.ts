/**
 * What an export left out, and how it is said.
 *
 * An export has nobody to warn while it streams, so a read that fails, fails it.
 * A row that is there and damaged is another matter: a chat with one bad line
 * could never leave. Such a row is left out and counted here, the counts travel
 * in the file's footer (`omitted`), the import shows a warning for each, and an
 * archive of a character refuses a bundle that has any.
 *
 * `__tests__/unit/lib/export/export-reads-chokepoint.test.ts` holds the export to
 * it.
 *
 * @module export/left-out
 */

import { logger as baseLogger } from '@/lib/logger';
import { loggedUnreadable } from '@/lib/database/log-unreadable';
import type { EveryRow, SkippedRow } from '@/lib/database/repositories/every-row';
import { InvalidRowError, isInvalidRowError, isReadFailure, isUnreadableError } from '@/lib/database/repository-errors';
import { getErrorMessage } from '@/lib/error-utils';

const logger = baseLogger.child({ module: 'export:left-out' });

/** What can be left out, and what a person calls one and several. The record's kind, where it has one. */
const OMITTED_WORDS = {
  character: ['character', 'characters'],
  character_plugin_data: ['entry of plugin data', 'entries of plugin data'],
  chat: ['chat', 'chats'],
  chat_message: ['message', 'messages'],
  chat_inform: ['inform', 'informs'],
  chat_scene_close: ['closed scene', 'closed scenes'],
  chat_document: ['open document', 'open documents'],
  conversation_annotation: ['annotation', 'annotations'],
  disguise_timeline: ['change of disguise', 'changes of disguise'],
  held_mail: ['held letter', 'held letters'],
  memory: ['memory', 'memories'],
  roleplay_template: ['roleplay template', 'roleplay templates'],
  prompt_template: ['prompt template', 'prompt templates'],
  connection_profile: ['connection profile', 'connection profiles'],
  image_profile: ['image profile', 'image profiles'],
  embedding_profile: ['embedding profile', 'embedding profiles'],
  provider_model: ['provider model', 'provider models'],
  plugin_config: ['plugin configuration', 'plugin configurations'],
  tag: ['tag', 'tags'],
  project: ['project', 'projects'],
  group: ['group', 'groups'],
  group_member: ['member', 'members'],
  group_store_link: ['link to a document store', 'links to document stores'],
  doc_mount_point: ['document store', 'document stores'],
  doc_mount_folder: ['folder', 'folders'],
  doc_mount_link_meta: ['set of file details', 'sets of file details'],
  project_doc_mount_link: ['link to a project', 'links to projects'],
  library_file: ['file', 'files'],
} as const satisfies Record<string, readonly [one: string, many: string]>;

export type OmittedKind = keyof typeof OMITTED_WORDS;

/** Records of one kind that an export left out because they were damaged. */
export interface OmittedRecords {
  /** The record's kind, or `group_member` / `group_store_link` for a part of a group's record. */
  kind: string;
  count: number;
  /** The title or name of the chat, character, store or group they belong to. */
  of?: string;
}

/** The tally of one export. */
export class LeftOut {
  private readonly entries = new Map<string, OmittedRecords>();

  constructor(private readonly scope: 'all' | 'selected') {}

  /** Count `count` rows of a kind, `of` the chat, character, store or group they belong to. */
  add(kind: OmittedKind, count: number, of?: string): void {
    if (count === 0) return;
    const key = JSON.stringify([kind, of]);
    const entry = this.entries.get(key);
    if (entry) entry.count += count;
    else this.entries.set(key, { kind, count, ...(of !== undefined && { of }) });
    logger.warn('Damaged rows were left out of an export', { kind, count, of });
  }

  /** The sound rows of a list, with the damaged ones counted. */
  rows<T>(kind: OmittedKind, every: EveryRow<T>, of?: string): T[] {
    this.add(kind, every.skipped.length, of);
    return every.rows;
  }

  /**
   * One thing the export was asked for, by itself or as one of all. One of all
   * that is damaged, or whose document store cannot be used, is counted and
   * answers null, as one that has gone does. Anything else that fails is thrown:
   * nothing is known when the database did not answer, and a person who asked
   * for this one must not get a file without it.
   */
  async one<T>(kind: OmittedKind, read: () => Promise<T | null>): Promise<T | null> {
    try {
      return await read();
    } catch (error) {
      if (this.scope !== 'all' || !isUnreadableError(error) || isReadFailure(error)) throw error;
      logger.debug('One of all could not be exported', { kind, error: getErrorMessage(error) });
      this.add(kind, 1);
      return null;
    }
  }

  /** For the footer; undefined when nothing was left out. */
  list(): OmittedRecords[] | undefined {
    return this.entries.size > 0 ? Array.from(this.entries.values()) : undefined;
  }
}

/**
 * A row that only decorates another (the name beside an id that travels anyway):
 * null when there is none, or when it is damaged. A read that fails throws.
 */
export async function unlessDamaged<T>(read: () => Promise<T | null>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (!isInvalidRowError(error)) throw error;
    logger.debug('Exporting without a name whose row is damaged', { error: getErrorMessage(error) });
    return null;
  }
}

/** Fail the export for damaged rows that it was asked for by id. */
export function refuseDamaged(table: string, damaged: readonly SkippedRow[]): void {
  if (damaged.length === 0) return;
  throw loggedUnreadable(
    new InvalidRowError(table, damaged[0].id, damaged[0].issues),
    'A row chosen for an export is damaged; failing the export',
    { table, damaged: damaged.length, ids: damaged.slice(0, 20).map(({ id }) => id) },
  );
}

/**
 * The rows of a table with these ids. One of them that is damaged fails the
 * export; when all are exported the ids are those of the sound rows.
 */
export function chosenOf<T extends { id: string }>(table: string, { rows, skipped }: EveryRow<T>, ids: readonly string[]): T[] {
  const wanted = new Set(ids);
  refuseDamaged(table, skipped.filter(({ id }) => id !== null && wanted.has(id)));
  return rows.filter(({ id }) => wanted.has(id));
}

/** `2 memories`; a kind that a newer version wrote is a record. */
function counted({ kind, count }: OmittedRecords): string {
  const [one, many] = Object.hasOwn(OMITTED_WORDS, kind) ? OMITTED_WORDS[kind as OmittedKind] : ['record', 'records'];
  return `${count} ${count === 1 ? one : many}`;
}

/** The entries of a file's `omitted`, whatever is there: it came from outside. */
export function readOmitted(value: unknown): OmittedRecords[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: Partial<OmittedRecords> | null) => {
    if (typeof entry?.kind !== 'string' || !Number.isInteger(entry.count) || entry.count! < 1) return [];
    return [{ kind: entry.kind, count: entry.count!, ...(typeof entry.of === 'string' && { of: entry.of }) }];
  });
}

/** What was left out, in a few words: `2 memories of "Harbour Lights"`. */
export function describeOmitted(entry: OmittedRecords): string {
  return `${counted(entry)}${entry.of ? ` of "${entry.of}"` : ''}`;
}

/** The warning an import shows for one entry. */
export function omittedWarning(entry: OmittedRecords): string {
  const [was, is] = entry.count === 1 ? ['was', 'is'] : ['were', 'are'];
  return `${entry.of ? `"${entry.of}": ` : ''}${counted(entry)} ${was} too damaged to export, and ${is} not in this file.`;
}
