/**
 * The one door that turns an id into a stored file.
 *
 * A stored file is a document-store link (`doc_mount_file_links` row): one
 * visible location of some bytes. Every stored reference holds a link id:
 * writers have bound link ids since refactor 4.17 Phase 3, Phase 4 rewrote
 * the references written before then, and from Phase 5 a stored reference
 * that is a retired `files.id` no longer resolves.
 *
 * Resolution order:
 *
 *   1. `link` — a link with that id.
 *   2. `alias` — only for an id from text (`fromText`): a retired `files.id`
 *      that refactor 4.17 Phase 4 re-addressed, through its alias
 *      (`doc_mount_link_aliases`), while that link exists.
 *
 * Anything else names nothing: a deleted link, a `files.id` read from a stored
 * reference (restore and import translate those through their own maps before
 * they land: `idMaps.storedFiles` and `lib/backup/restore/stored-file-map.ts`), a
 * row whose bytes are gone.
 *
 * `fromText` marks an id that came from text Quilltap cannot rewrite (a
 * `/api/v1/files/<id>` URL in message prose, a uuid a model quotes from old
 * chat history). Only the byte-serving routes, the image tools' `uuid`
 * argument and the chat gallery's prose pass pass it; nothing else reads an
 * alias.
 *
 * Server-only.
 *
 * @module files/stored-file-ref
 */

import { logger } from '@/lib/logger';
import { findLinkForLegacyFileRow, type LegacyFileRowRef } from '@/lib/file-storage/legacy-row-link';
import type { MountFileBytes } from '@/lib/mount-index/read-file';
import { getErrorMessage } from '@/lib/error-utils';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import type { FileEntry } from '@/lib/schemas/file.types';

const LOG_CONTEXT = 'files.stored-file-ref';

/** How an id reached its link. */
export type StoredFileVia = 'link' | 'alias';

/** A resolved stored file: the link that holds it, and how the id got there. */
export interface ResolvedStoredFile {
  /** The link's id: what a reference to this file holds. */
  linkId: string;
  link: DocMountFileLinkWithContent;
  via: StoredFileVia;
}

export interface ResolveStoredFileOptions {
  /** The id came from text Quilltap cannot rewrite (see the module note). */
  fromText?: boolean;
}

/** The slice of the repositories resolution reads. */
export type StoredFileRepos = Pick<RepositoryContainer, 'docMountFileLinks' | 'docMountLinkAliases'>;

/** A reference write was handed an id that is not a link's. */
export class StoredFileRefError extends Error {
  constructor(readonly code: 'NOT_A_LINK', readonly id: string, readonly field?: string) {
    super(
      field
        ? `${field} must be a stored file's link id; ${id} is not one`
        : `${id} is not a stored file's link id`,
    );
    this.name = 'StoredFileRefError';
  }
}

/**
 * Resolve an id to the stored file it names, or null when it names nothing
 * (a deleted link, a retired `files.id` outside text, an id from elsewhere).
 */
export async function resolveStoredFile(
  id: string | null | undefined,
  repos: StoredFileRepos,
  opts: ResolveStoredFileOptions = {},
): Promise<ResolvedStoredFile | null> {
  if (!id) return null;

  const link = await repos.docMountFileLinks.findByIdWithContent(id);
  if (link) {
    return { linkId: link.id, link, via: 'link' };
  }

  if (opts.fromText) {
    const aliased = await findLinkByAlias(id, repos);
    if (aliased) return { linkId: aliased.id, link: aliased, via: 'alias' };
  }

  logger.debug('Stored file reference names nothing', {
    context: LOG_CONTEXT,
    id,
    fromText: opts.fromText === true,
  });
  return null;
}

/**
 * The link a retired `files.id` was re-addressed to, through its alias
 * (`doc_mount_link_aliases`), while that link exists; else null. The alias
 * step of {@link resolveStoredFile}, for ids from text only.
 */
async function findLinkByAlias(
  id: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks' | 'docMountLinkAliases'>,
): Promise<DocMountFileLinkWithContent | null> {
  const linkId = await repos.docMountLinkAliases.findLinkIdByLegacyFileId(id);
  if (!linkId) return null;
  const link = await repos.docMountFileLinks.findByIdWithContent(linkId);
  logger.debug('Stored file reference from text resolved through its alias', {
    context: LOG_CONTEXT,
    id,
    linkId,
    linkExists: !!link,
  });
  return link;
}

/**
 * The link a `files` row's picture is referenced by: its recorded link while
 * that still holds the row's bytes, else its alias's link while that does
 * (the link its references were rewritten to), else the link that holds the
 * bytes (`findLinkForLegacyFileRow`). Null when no link holds them. For a
 * writer that has a row in hand (a deduplicated upload, a reused roll) and
 * must hand out or bind the link id.
 */
export async function linkIdForFileRow(
  row: LegacyFileRowRef,
  repos: Pick<RepositoryContainer, 'docMountBlobs' | 'docMountFileLinks' | 'docMountLinkAliases'>,
): Promise<string | null> {
  return (await findLinkForLegacyFileRow(row, repos))?.id ?? null;
}

/**
 * The link id of each row in a list, for a listing that hands rows' ids to a
 * client (which sends them back as `linkId`): the row's recorded
 * `mountLinkId` while that link exists, else its alias's link while that
 * link exists, absent when neither. Two batched reads (the recorded links,
 * then the aliases of the rest). A recorded link that is gone is not trusted:
 * Phase 4 aliased such a row to the link that does hold its bytes and
 * rewrote its references there, as `linkIdForFileRow` answers for one row.
 * A row in hand, never an id from text.
 */
export async function linkIdsForFileRows(
  rows: ReadonlyArray<{ id: string; mountLinkId?: string | null }>,
  repos: Pick<RepositoryContainer, 'docMountLinkAliases' | 'docMountFileLinks'>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const recordedIds = rows.map((row) => row.mountLinkId).filter((id): id is string => !!id);
  const liveRecorded = recordedIds.length > 0
    ? new Set((await repos.docMountFileLinks.findByIdsWithContent(recordedIds)).map((link) => link.id))
    : new Set<string>();
  const unresolved: string[] = [];
  let recordedGone = 0;
  for (const row of rows) {
    if (row.mountLinkId && liveRecorded.has(row.mountLinkId)) {
      out.set(row.id, row.mountLinkId);
    } else {
      if (row.mountLinkId) recordedGone++;
      unresolved.push(row.id);
    }
  }
  if (unresolved.length > 0) {
    for (const [rowId, linkId] of await repos.docMountLinkAliases.findLinkIdsByLegacyFileIds(unresolved)) {
      out.set(rowId, linkId);
    }
  }
  logger.debug('Resolved the link ids of listed file rows', {
    context: LOG_CONTEXT,
    rows: rows.length,
    recordedGone,
    throughAlias: unresolved.length,
    resolved: out.size,
  });
  return out;
}

/**
 * The `files` row behind an id a door was handed (a link id, or a row's own
 * id): the row with that id or recording that link
 * (`files.findByIdOrMountLinkId`), else the row whose alias names that link
 * (most rows written before 4.17 record no link; their references were
 * rewritten to the alias's link). Null when none. For a door that needs the
 * row's provenance or bytes key, not for deciding whether an id is a link.
 */
export async function findFileRowForId(
  id: string,
  repos: Pick<RepositoryContainer, 'files' | 'docMountLinkAliases'>,
): Promise<FileEntry | null> {
  const direct = await repos.files.findByIdOrMountLinkId(id);
  if (direct) return direct;
  for (const legacyFileId of await repos.docMountLinkAliases.findLegacyFileIdsByLinkId(id)) {
    const row = await repos.files.findByIdOrMountLinkId(legacyFileId);
    if (row) {
      logger.debug('Found the file row behind a link through its alias', { context: LOG_CONTEXT, linkId: id, fileId: row.id });
      return row;
    }
  }
  logger.debug('No file row behind this id', { context: LOG_CONTEXT, id });
  return null;
}

/**
 * {@link findFileRowForId} for many ids at once (a cascade delete's
 * attachments): one read for the rows by id or recorded link, then the alias
 * of each id still unmatched. The map is keyed by the id asked for; ids that
 * name no row are absent. Two ids may map to one row.
 */
export async function findFileRowsForIds(
  ids: readonly string[],
  repos: Pick<RepositoryContainer, 'files' | 'docMountLinkAliases'>,
): Promise<Map<string, FileEntry>> {
  const out = new Map<string, FileEntry>();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return out;

  for (const row of await repos.files.findByIdsOrMountLinkIds(unique)) {
    if (unique.includes(row.id)) out.set(row.id, row);
    if (row.mountLinkId && unique.includes(row.mountLinkId)) out.set(row.mountLinkId, row);
  }

  const viaAlias = new Map<string, string>();
  for (const id of unique) {
    if (out.has(id)) continue;
    for (const legacyFileId of await repos.docMountLinkAliases.findLegacyFileIdsByLinkId(id)) {
      viaAlias.set(legacyFileId, id);
    }
  }
  if (viaAlias.size > 0) {
    for (const row of await repos.files.findByIdsOrMountLinkIds(Array.from(viaAlias.keys()))) {
      const askedFor = viaAlias.get(row.id) ?? (row.mountLinkId ? viaAlias.get(row.mountLinkId) : undefined);
      if (askedFor && !out.has(askedFor)) out.set(askedFor, row);
    }
  }
  logger.debug('File rows found for ids in a batch', {
    context: LOG_CONTEXT,
    requested: unique.length,
    found: out.size,
    throughAlias: viaAlias.size,
  });
  return out;
}

/**
 * {@link resolveStoredFile} for many ids at once (a chat list's avatars and
 * backdrops): one read for the links. Ids that name nothing are absent from
 * the map.
 */
export async function resolveStoredFiles(
  ids: readonly string[],
  repos: Pick<RepositoryContainer, 'docMountFileLinks'>,
): Promise<Map<string, ResolvedStoredFile>> {
  const out = new Map<string, ResolvedStoredFile>();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return out;

  for (const link of await repos.docMountFileLinks.findByIdsWithContent(unique)) {
    out.set(link.id, { linkId: link.id, link, via: 'link' });
  }
  logger.debug('Stored file references resolved in a batch', {
    context: LOG_CONTEXT,
    requested: unique.length,
    resolved: out.size,
  });
  return out;
}

/**
 * Refuse an id that is not a link's, for a write that stores a reference.
 * Throws {@link StoredFileRefError} with `NOT_A_LINK`, naming `field` when
 * given (a request body's field, for the 400 the route answers).
 */
export async function assertLinkId(
  id: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'>,
  field?: string,
): Promise<DocMountFileLinkWithContent> {
  const link = id ? await repos.docMountFileLinks.findByIdWithContent(id) : null;
  if (!link) {
    logger.debug('Refused a reference write that names no link', { context: LOG_CONTEXT, id, field: field ?? null });
    throw new StoredFileRefError('NOT_A_LINK', id, field);
  }
  return link;
}

/** The stable URL of a stored file's bytes. */
export function storedFileUrl(linkId: string): string {
  return `/api/v1/files/${linkId}`;
}

/**
 * The URL the store's blob route serves a link's bytes at, by its location.
 * What an avatar or album picture's `<img src>` has always been.
 */
export function buildMountFileUrl(mountPointId: string, relativePath: string): string {
  return `/api/v1/mount-points/${mountPointId}/blobs/${encodeURI(relativePath)}`;
}

/** What a page needs to show a stored file as a picture. */
export interface StoredFileImage {
  /** The id the reference holds, unchanged. */
  id: string;
  /** The link it resolved to. */
  linkId: string;
  via: StoredFileVia;
  /** Where the bytes are served for an `<img>`: the link's location. */
  url: string;
  /** The stable byte URL: `/api/v1/files/<linkId>`. */
  fileUrl: string;
  mimeType: string | null;
  sha256: string | null;
  /** The link's store and path. */
  mountPointId: string;
  relativePath: string;
}

/** Describe a resolved stored file for display, keeping the id the reference held. */
export function storedFileImage(id: string, resolved: ResolvedStoredFile): StoredFileImage {
  const { link } = resolved;
  return {
    id,
    linkId: resolved.linkId,
    via: resolved.via,
    url: buildMountFileUrl(link.mountPointId, link.relativePath),
    fileUrl: storedFileUrl(resolved.linkId),
    mimeType: link.originalMimeType ? link.originalMimeType : null,
    sha256: link.sha256 ? link.sha256 : null,
    mountPointId: link.mountPointId,
    relativePath: link.relativePath,
  };
}

/** {@link resolveStoredFile} then {@link storedFileImage}. Null when the id names nothing. */
export async function resolveStoredFileImage(
  id: string | null | undefined,
  repos: StoredFileRepos,
  opts: ResolveStoredFileOptions = {},
): Promise<StoredFileImage | null> {
  if (!id) return null;
  const resolved = await resolveStoredFile(id, repos, opts);
  return resolved ? storedFileImage(id, resolved) : null;
}

/**
 * {@link resolveStoredFileImage} for many ids at once (a chat list's avatars
 * and backdrops). Ids that name nothing are absent from the map.
 */
export async function resolveStoredFileImages(
  ids: readonly string[],
  repos: Pick<RepositoryContainer, 'docMountFileLinks'>,
): Promise<Map<string, StoredFileImage>> {
  const out = new Map<string, StoredFileImage>();
  for (const [id, r] of await resolveStoredFiles(ids, repos)) out.set(id, storedFileImage(id, r));
  return out;
}

/**
 * The bytes a stored file's link holds, as stored, wherever the store keeps
 * them (a database store's blob or document, a folder store's file). Null
 * when they cannot be read; the reason is logged.
 */
export async function readStoredFileBytes(link: DocMountFileLinkWithContent): Promise<MountFileBytes | null> {
  try {
    // Loaded on use: the reader drags in the store's converters, which most
    // callers of this module (reference resolution only) never need.
    const { readMountFileBytes } = await import('@/lib/mount-index/read-file');
    return await readMountFileBytes(link.mountPointId, link.relativePath);
  } catch (error) {
    logger.warn('Stored file bytes could not be read', {
      context: LOG_CONTEXT,
      linkId: link.id,
      mountPointId: link.mountPointId,
      relativePath: link.relativePath,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * The link a chat attachment written before link ids names by its content id
 * (`doc_mount_files.id`), which some older chats hold: the content's oldest
 * link. Null when the id is not a content id. Readers of `attachments` call
 * it only after {@link resolveStoredFile} found nothing.
 */
export async function findLinkByContentId(
  contentId: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'>,
): Promise<DocMountFileLinkWithContent | null> {
  const links = await repos.docMountFileLinks.findByFileId(contentId);
  if (links.length === 0) return null;
  const oldest = [...links].sort((a, b) =>
    String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id),
  )[0];
  logger.debug('Attachment content id resolved to its oldest link', {
    context: LOG_CONTEXT,
    contentId,
    linkId: oldest.id,
    links: links.length,
  });
  return oldest;
}
