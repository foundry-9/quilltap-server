/**
 * Stored files as their readers see them: a link, its content and its meta.
 *
 * Refactor 4.17 file identity spec §5.5, Phase 8: what a `files` row told a
 * reader about a stored file (its name, type, size, hash, provenance, what it
 * is "for") is read from the link (`doc_mount_file_links` joined to its
 * content), the link's meta (`doc_mount_link_meta`) and its subjects
 * (`doc_mount_link_subjects`, what was `files.linkedTo`). A reader that asked
 * `files.findByLinkedTo(id)` asks {@link findStoredFilesBySubject}; one that
 * holds link ids asks {@link findStoredFilesByLinkIds}. Every record is
 * addressed by its link id, the stored file's only identity.
 *
 * Server-only. Reads only; never throws on a missing meta table (the
 * repository answers none, logged).
 *
 * @module files/stored-file-records
 */

import { logger } from '@/lib/logger';
import { mimeForExtension } from '@/lib/mount-index/path-utils';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent, DocMountLinkMeta } from '@/lib/schemas/mount-index.types';

const LOG_CONTEXT = 'files.stored-file-records';

/** One stored file: its link (with its content's hash, size and type) and its meta, when it has some. */
export interface StoredFileRecord {
  /** The link id: the stored file's identity. */
  linkId: string;
  link: DocMountFileLinkWithContent;
  /** What only a `files` row used to know; null for a link Quilltap wrote no meta for (a document, a kept copy made before 4.18). */
  meta: DocMountLinkMeta | null;
}

/** The slice of the repositories these reads need. */
export type StoredFileRecordRepos = Pick<RepositoryContainer, 'docMountFileLinks' | 'docMountLinkMeta'>;

/**
 * The MIME type of the bytes a link holds as stored. A bitmap is kept as WebP
 * under a `.webp` name (the store pipeline's transcode), while the link's
 * `originalMimeType` records what it was handed; a `files` row recorded the
 * stored type, so an image's type comes from its stored name. Anything else is
 * the type the writer gave, else the one its name implies.
 */
export function storedMimeTypeOf(link: Pick<DocMountFileLinkWithContent, 'fileName' | 'relativePath' | 'originalMimeType'>): string {
  const byName = mimeForExtension(link.fileName || link.relativePath);
  if (byName.startsWith('image/')) return byName;
  return link.originalMimeType || byName;
}

/** The name a stored file was given by whoever stored it (its original name), else its name in the store. */
export function storedFileNameOf(link: Pick<DocMountFileLinkWithContent, 'fileName' | 'originalFileName'>): string {
  return link.originalFileName || link.fileName;
}

/**
 * The stored files with these link ids, each with its meta, in the order the
 * ids were given (ids that name no link are left out). Two batched reads.
 */
export async function findStoredFilesByLinkIds(
  linkIds: readonly string[],
  repos: StoredFileRecordRepos,
): Promise<StoredFileRecord[]> {
  const unique = Array.from(new Set(linkIds.filter(Boolean)));
  if (unique.length === 0) return [];
  const [links, metas] = await Promise.all([
    repos.docMountFileLinks.findByIdsWithContent(unique),
    repos.docMountLinkMeta.findByLinkIds(unique),
  ]);
  const byId = new Map(links.map(link => [link.id, link]));
  const out: StoredFileRecord[] = [];
  for (const linkId of unique) {
    const link = byId.get(linkId);
    if (link) out.push({ linkId, link, meta: metas.get(linkId) ?? null });
  }
  logger.debug('Stored files read by link id', { context: LOG_CONTEXT, requested: unique.length, found: out.length });
  return out;
}

/**
 * The stored files filed for each of many subjects (chats, messages,
 * characters, items: what `files.linkedTo` named), oldest subject row first.
 * Subjects with none are absent. A file filed for two of the subjects appears
 * under each.
 */
export async function findStoredFilesBySubjects(
  subjectIds: readonly string[],
  repos: StoredFileRecordRepos,
): Promise<Map<string, StoredFileRecord[]>> {
  const out = new Map<string, StoredFileRecord[]>();
  const bySubject = await repos.docMountLinkMeta.findLinksBySubjects(subjectIds);
  if (bySubject.size === 0) return out;
  const records = await findStoredFilesByLinkIds(Array.from(bySubject.values()).flat(), repos);
  const byLink = new Map(records.map(record => [record.linkId, record]));
  for (const [subjectId, linkIds] of bySubject) {
    const files = linkIds.map(id => byLink.get(id)).filter((r): r is StoredFileRecord => !!r);
    if (files.length > 0) out.set(subjectId, files);
  }
  logger.debug('Stored files read by subject', {
    context: LOG_CONTEXT,
    subjects: subjectIds.length,
    withFiles: out.size,
    files: records.length,
  });
  return out;
}

/** {@link findStoredFilesBySubjects} for one subject. */
export async function findStoredFilesBySubject(
  subjectId: string,
  repos: StoredFileRecordRepos,
): Promise<StoredFileRecord[]> {
  return (await findStoredFilesBySubjects([subjectId], repos)).get(subjectId) ?? [];
}

/**
 * The stored files filed for any of `subjectIds`, each once (a file filed for
 * two of them is listed once), in first-seen order.
 */
export async function findStoredFilesBySubjectsAny(
  subjectIds: readonly string[],
  repos: StoredFileRecordRepos,
): Promise<StoredFileRecord[]> {
  const seen = new Map<string, StoredFileRecord>();
  for (const records of (await findStoredFilesBySubjects(subjectIds, repos)).values()) {
    for (const record of records) if (!seen.has(record.linkId)) seen.set(record.linkId, record);
  }
  return Array.from(seen.values());
}

/**
 * The stored files whose content has this SHA-256 hash: every live link to
 * those bytes, in any store, oldest first, each with its store and path (on
 * the link) and its meta or null. The one content lookup (#659); a writer
 * narrows it to what counts as "already there" for it (a store, links with
 * meta). Two reads.
 */
export async function findStoredFilesBySha256(
  sha256: string,
  repos: StoredFileRecordRepos,
): Promise<StoredFileRecord[]> {
  if (!sha256) return [];
  const links = await repos.docMountFileLinks.findBySha256(sha256);
  if (links.length === 0) {
    logger.debug('No stored file holds this content', { context: LOG_CONTEXT, sha256 });
    return [];
  }
  const metas = await repos.docMountLinkMeta.findByLinkIds(links.map(link => link.id));
  const out = links.map((link): StoredFileRecord => ({ linkId: link.id, link, meta: metas.get(link.id) ?? null }));
  logger.debug('Stored files read by content hash', {
    context: LOG_CONTEXT,
    sha256,
    links: out.length,
    withMeta: out.filter(record => record.meta).length,
  });
  return out;
}
