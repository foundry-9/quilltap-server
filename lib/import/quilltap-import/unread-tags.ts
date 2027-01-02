/**
 * A `.qtap` import when the tags that are here cannot be read.
 *
 * Nobody knows then which tag ids of the file name a tag here. An id that
 * names nothing must not be written, so the file's rows come in without their
 * tags. They are taken out of the file before the first write, in one place,
 * and not in each importer.
 *
 * @module import/quilltap-import/unread-tags
 */

import { logger } from '@/lib/logger';
import type { AnyExportData } from './types';

const moduleLogger = logger.child({ module: 'import:unread-tags' });

/** The rows whose `tags` name tags and nothing else. */
const TAGGED_FIELDS = [
  'characters', 'chats', 'connectionProfiles', 'imageProfiles', 'embeddingProfiles', 'roleplayTemplates', 'promptTemplates', 'memories',
] as const satisfies ReadonlyArray<keyof AnyExportData>;

const idsOf = (tags: unknown): string[] => (Array.isArray(tags) ? tags.filter((id): id is string => typeof id === 'string') : []);

/** A list of the file, which may be anything: what is none has no tags, and its importer says what is wrong with it. */
const rowsOf = <T>(list: T[] | undefined): T[] => (Array.isArray(list) ? list.filter((row) => row !== null && typeof row === 'object') : []);

/** Every id the file shows to be a tag's. */
function tagIdsIn(data: AnyExportData): Set<string> {
  return new Set([
    ...idsOf(rowsOf(data.tags).map((tag) => tag.id)),
    ...TAGGED_FIELDS.flatMap((field) => rowsOf<{ tags?: unknown }>(data[field]).flatMap((row) => idsOf(row.tags))),
  ]);
}

/**
 * `data` as it is when the tags here can be read, or when it names none. Else a
 * copy whose rows say nothing of tags: a new one arrives with none, and one that
 * is overwritten keeps what it has here. The `tags` of a file's details also
 * hold the ids of other things, so only the ids known for tags go from there.
 */
export async function withoutUnreadTags(data: AnyExportData, areReadable: () => Promise<boolean>): Promise<AnyExportData> {
  const tagIds = tagIdsIn(data);
  if (tagIds.size === 0 || (await areReadable())) return data;

  const out: AnyExportData = { ...data };
  for (const field of TAGGED_FIELDS) {
    const rows = data[field] as Array<Record<string, unknown> | null> | undefined;
    if (!Array.isArray(rows)) continue;
    (out as Record<string, unknown>)[field] = rows.map((row) => {
      if (row === null || typeof row !== 'object') return row;
      const { tags: _tags, _tags: _named, _tagNames, ...rest } = row;
      return rest;
    });
  }
  const others = (tags: unknown) => idsOf(tags).filter((id) => !tagIds.has(id));
  if (Array.isArray(data.linkMeta)) out.linkMeta = rowsOf(data.linkMeta).map((record) => ({ ...record, meta: { ...record.meta, tags: others(record.meta?.tags) } }));
  if (Array.isArray(data.libraryFiles)) out.libraryFiles = rowsOf(data.libraryFiles).map((file) => ({ ...file, meta: { ...file.meta, tags: others(file.meta?.tags) } }));
  if (Array.isArray(data.files)) out.files = rowsOf(data.files).map((file) => ({ ...file, tags: others(file.tags) }));
  moduleLogger.debug('Took the tags out of a file, because those here could not be read', { tags: tagIds.size });
  return out;
}
