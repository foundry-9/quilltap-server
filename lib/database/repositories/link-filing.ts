/**
 * What is kept with a link beside its content and its caption: its tags and the rest
 * of its meta, what it is filed for, its hard-link group and its dates. None of it
 * shows in the content's id or the caption's time, so whoever moves a file and may
 * have to move it back compares this as well (`isAsRead`,
 * `doc-mount-file-links.repository.ts`): a tag given in between is somebody's work.
 *
 * What is not here cannot differ while those agree, or is worked out again: the policy
 * flags come from the text and the path, the extracted text, its status and the chunks
 * from the bytes, and an album's record is written with the caption.
 *
 * @module database/repositories/link-filing
 */

import { parseJsonOr } from '@/lib/utils/safe-json';
import { tableExists } from '../backends/sqlite/introspection';

/** The part of a connection that a read needs. */
type ReadDb = { prepare(sql: string): { get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] } };

export interface LinkFiling {
  /** The link's meta row, every column but its key and its dates; null when it has none. */
  meta: Readonly<Record<string, unknown>> | null;
  /** The ids that the file is filed for: a project, a chat, a message, an item. */
  subjects: readonly string[];
  linkGroupId: string | null;
  lastModified: string | null;
  createdAt: string;
  originalFileName: string | null;
  originalMimeType: string | null;
}

/** What a file that the index does not know, or that has just been written from bytes, is filed with. */
export const NOTHING_FILED = { meta: null, subjects: [] } as const satisfies Partial<LinkFiling>;

/** The order of tags says nothing, and a tag taken off and given again is where it was. */
function metaOfRow(row: Record<string, unknown> | undefined): LinkFiling['meta'] {
  if (!row) return null;
  const { linkId: _linkId, createdAt: _createdAt, updatedAt: _updatedAt, tags, ...meta } = row;
  const list = typeof tags === 'string' ? parseJsonOr<unknown[] | null>(tags, null, Array.isArray) : null;
  // In the order of the names, since two of them are compared as text.
  return Object.fromEntries(Object.entries({ ...meta, tags: list ? [...list].sort() : tags }).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** What is filed with a link, or null when there is no such link. Inside the caller's transaction, if it has one. */
export function filingOfLink(db: ReadDb, linkId: string): LinkFiling | null {
  const link = db.prepare(
    'SELECT linkGroupId, lastModified, createdAt, originalFileName, originalMimeType FROM doc_mount_file_links WHERE id = ?',
  ).get(linkId) as Omit<LinkFiling, 'meta' | 'subjects'> | undefined;
  if (!link) return null;
  // Both tables are made on first use.
  const meta = tableExists(db, 'doc_mount_link_meta')
    ? db.prepare('SELECT * FROM doc_mount_link_meta WHERE linkId = ?').get(linkId) as Record<string, unknown> | undefined
    : undefined;
  const subjects = tableExists(db, 'doc_mount_link_subjects')
    ? db.prepare('SELECT subjectId FROM doc_mount_link_subjects WHERE linkId = ? ORDER BY subjectId').all(linkId) as Array<{ subjectId: string }>
    : [];
  return { ...link, meta: metaOfRow(meta), subjects: subjects.map(({ subjectId }) => subjectId) };
}

/** What `addLinkAt` files a copy with: the meta but for the avatar key, which is one link's alone, and no subject. */
export const filingOfCopy = ({ meta }: Partial<LinkFiling>): Partial<LinkFiling> =>
  ({ meta: meta ? { ...meta, generationKey: null } : null, subjects: [] });

/**
 * Whether a link is filed as it was; what `then` does not say is not asked. A hard-link
 * group that has gone took nothing along, and a new one ties the file to another place.
 */
export function isFiledAs(now: Partial<LinkFiling>, then: Partial<LinkFiling>): boolean {
  return (Object.keys(then) as Array<keyof LinkFiling>).every((key) =>
    (key === 'linkGroupId' && !now.linkGroupId) || JSON.stringify(now[key] ?? null) === JSON.stringify(then[key] ?? null));
}
