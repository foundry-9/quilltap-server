/**
 * The one door that turns an id into a stored file.
 *
 * A stored file is a document-store link (`doc_mount_file_links` row): one
 * visible location of some bytes. Every reference Quilltap writes from 4.17
 * on holds a link id. References written before then may hold a `files.id`
 * instead (an upload, a generated picture, an avatar the job bound). Refactor
 * 4.17 Phase 4 rewrites those to link ids; until Phase 5 a `files.id` still
 * resolves, through the link that holds its row's bytes.
 *
 * Resolution order:
 *
 *   1. `link` — a link with that id.
 *   2. `alias` — only for an id from text (`fromText`): a retired `files.id`
 *      that refactor 4.17 Phase 4 re-addressed, through its alias
 *      (`doc_mount_link_aliases`), while that link exists.
 *   3. `legacy-row` — a `files` row with that id whose bytes a link holds
 *      (`findLinkForLegacyFileRow`: the recorded `mountLinkId`, else the
 *      key's store's links to that content by name and time). A row whose
 *      bytes are in no store (an archive bundle, a disk-keyed row, bytes
 *      since deleted) resolves to nothing here. Phase 5 removes this step.
 *
 * `fromText` marks an id that came from text Quilltap cannot rewrite (a
 * `/api/v1/files/<id>` URL in message prose, a uuid a model quotes from old
 * chat history). Only the byte-serving routes, the image tools' `uuid`
 * argument and the chat gallery's prose pass pass it; nothing else reads an
 * alias. Stored references were rewritten to link ids by the Phase 4
 * migration and boot step, and importers and restore translate through their
 * own maps, never through aliases.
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
export type StoredFileVia = 'link' | 'alias' | 'legacy-row';

/** A resolved stored file: the link that holds it, and how the id got there. */
export interface ResolvedStoredFile {
  /** The link's id: what a reference to this file holds from now on. */
  linkId: string;
  link: DocMountFileLinkWithContent;
  via: StoredFileVia;
}

export interface ResolveStoredFileOptions {
  /** The id came from text Quilltap cannot rewrite (see the module note). */
  fromText?: boolean;
}

/** The slice of the repositories resolution reads. */
export type StoredFileRepos = Pick<RepositoryContainer, 'docMountFileLinks' | 'docMountBlobs' | 'docMountLinkAliases' | 'files'>;

/** A reference write was handed an id that is not a link's. */
export class StoredFileRefError extends Error {
  constructor(readonly code: 'NOT_A_LINK', readonly id: string) {
    super(`${id} is not a stored file's link id`);
    this.name = 'StoredFileRefError';
  }
}

/**
 * Resolve an id to the stored file it names, or null when it names nothing
 * (a deleted link, a row whose bytes are gone, an id from elsewhere).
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

  const row = await repos.files.findById(id);
  if (row) {
    const held = await findLinkForLegacyFileRow(row, repos);
    if (held) {
      logger.debug('Stored file reference resolved through its legacy files row', {
        context: LOG_CONTEXT,
        id,
        linkId: held.id,
        fromText: opts.fromText === true,
      });
      return { linkId: held.id, link: held, via: 'legacy-row' };
    }
  }

  logger.debug('Stored file reference names nothing', {
    context: LOG_CONTEXT,
    id,
    hadRow: !!row,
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
 * that still holds the row's bytes, else the link that does
 * (`findLinkForLegacyFileRow`). Null when no link holds the bytes. For a
 * writer that has a row in hand (a deduplicated upload, a reused roll) and
 * must hand out or bind the link id.
 */
export async function linkIdForFileRow(
  row: LegacyFileRowRef,
  repos: Pick<RepositoryContainer, 'docMountBlobs' | 'docMountFileLinks'>,
): Promise<string | null> {
  return (await findLinkForLegacyFileRow(row, repos))?.id ?? null;
}

/**
 * {@link resolveStoredFile} for many ids at once (a chat list's avatars and
 * backdrops): one read for the links, one for the rows left over. Ids that
 * name nothing are absent from the map.
 */
export async function resolveStoredFiles(
  ids: readonly string[],
  repos: StoredFileRepos,
): Promise<Map<string, ResolvedStoredFile>> {
  const out = new Map<string, ResolvedStoredFile>();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return out;

  for (const link of await repos.docMountFileLinks.findByIdsWithContent(unique)) {
    out.set(link.id, { linkId: link.id, link, via: 'link' });
  }
  const rest = unique.filter(id => !out.has(id));
  if (rest.length > 0) {
    for (const row of await repos.files.findByIds(rest)) {
      const held = await findLinkForLegacyFileRow(row, repos);
      if (held) out.set(row.id, { linkId: held.id, link: held, via: 'legacy-row' });
    }
  }
  logger.debug('Stored file references resolved in a batch', {
    context: LOG_CONTEXT,
    requested: unique.length,
    resolved: out.size,
    viaLegacyRow: rest.filter(id => out.has(id)).length,
  });
  return out;
}

/**
 * Refuse an id that is not a link's, for a write that stores a reference.
 * Throws {@link StoredFileRefError} with `NOT_A_LINK`.
 */
export async function assertLinkId(id: string, repos: Pick<RepositoryContainer, 'docMountFileLinks'>): Promise<void> {
  const link = await repos.docMountFileLinks.findByIdWithContent(id);
  if (!link) {
    logger.debug('Refused a reference write that names no link', { context: LOG_CONTEXT, id });
    throw new StoredFileRefError('NOT_A_LINK', id);
  }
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

/**
 * How a picture reference was shown: through a link ({@link StoredFileVia}),
 * or `unstored-row` — a legacy `files` row no store holds (see
 * {@link findUnstoredLegacyRow}), shown from the row as it always was.
 */
export type StoredFileImageVia = StoredFileVia | 'unstored-row';

/** What a page needs to show a stored file as a picture. */
export interface StoredFileImage {
  /** The id the reference holds, unchanged (a link id, or a `files.id` not yet rewritten). */
  id: string;
  /** The link it resolved to; null for an `unstored-row` picture, which no link holds. */
  linkId: string | null;
  via: StoredFileImageVia;
  /** Where the bytes are served for an `<img>`: the link's location, or the row's byte route. */
  url: string;
  /** The stable byte URL: `/api/v1/files/<linkId>`, or the row's for an `unstored-row` picture. */
  fileUrl: string;
  mimeType: string | null;
  sha256: string | null;
  /** The link's store and path; null for an `unstored-row` picture. */
  mountPointId: string | null;
  relativePath: string | null;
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

/** Describe an unstored legacy row for display, served from the row as before 4.17. */
function unstoredRowImage(id: string, row: FileEntry): StoredFileImage {
  const url = legacyRowUrl(row.id);
  return {
    id,
    linkId: null,
    via: 'unstored-row',
    url,
    fileUrl: url,
    mimeType: row.mimeType ? row.mimeType : null,
    sha256: row.sha256 ? row.sha256 : null,
    mountPointId: null,
    relativePath: null,
  };
}

/**
 * {@link resolveStoredFile} then {@link storedFileImage}; else, for a legacy
 * row no store holds, that row ({@link findUnstoredLegacyRow}). Null when the
 * id names nothing.
 */
export async function resolveStoredFileImage(
  id: string | null | undefined,
  repos: StoredFileRepos,
  opts: ResolveStoredFileOptions = {},
): Promise<StoredFileImage | null> {
  if (!id) return null;
  const resolved = await resolveStoredFile(id, repos, opts);
  if (resolved) return storedFileImage(id, resolved);
  const row = await findUnstoredLegacyRow(id, repos);
  return row ? unstoredRowImage(id, row) : null;
}

/**
 * {@link resolveStoredFileImage} for many ids at once (a chat list's avatars
 * and backdrops). Ids that name nothing are absent from the map.
 */
export async function resolveStoredFileImages(
  ids: readonly string[],
  repos: StoredFileRepos,
): Promise<Map<string, StoredFileImage>> {
  const out = new Map<string, StoredFileImage>();
  const resolved = await resolveStoredFiles(ids, repos);
  for (const [id, r] of resolved) out.set(id, storedFileImage(id, r));
  for (const id of new Set(ids.filter(Boolean))) {
    if (out.has(id)) continue;
    const row = await findUnstoredLegacyRow(id, repos);
    if (row) out.set(id, unstoredRowImage(id, row));
  }
  return out;
}

/*
 * Legacy rows no store holds.
 *
 * A `files` row written before every writer went through a document store
 * may keep its bytes on disk (a `files/` storage key), or under a mount-blob
 * key whose link has since gone. No link holds such a row, so
 * {@link resolveStoredFile} answers nothing for it; but before 4.17 its id
 * was served straight from the row, and references to it must keep working.
 * These helpers serve it the old way. Phase 4's boot step
 * (`settleLegacyFileReferences`) files every disk-keyed row that is not a
 * stray into a store and rewrites its references to the new link (a
 * mount-blob row whose link has gone names nothing and is left), and Phase 5
 * deletes this fallback with the `legacy-row` branch. `ARCHIVE` rows (a character's archive bundle)
 * are not stored files a reference may name, and are never returned.
 */

/**
 * The legacy `files` row an id names when no link holds its bytes: a row
 * that exists, has a storage key, and is not an `ARCHIVE` bundle. Callers
 * reach for it only after {@link resolveStoredFile} found nothing.
 */
export async function findUnstoredLegacyRow(
  id: string,
  repos: Pick<RepositoryContainer, 'files'>,
): Promise<FileEntry | null> {
  const row = await repos.files.findById(id);
  if (!row || !row.storageKey || row.category === 'ARCHIVE') {
    logger.debug('No unstored legacy row answers to this id', {
      context: LOG_CONTEXT,
      id,
      hadRow: !!row,
      category: row?.category ?? null,
    });
    return null;
  }
  logger.debug('Reference answered by a legacy row no store holds; served from the row until the Phase 4 boot step files it', {
    context: LOG_CONTEXT,
    id,
    storageKey: row.storageKey,
  });
  return row;
}

/** The byte route URL of an unstored legacy row (the route serves the row). */
export function legacyRowUrl(rowId: string): string {
  return `/api/v1/files/${rowId}`;
}

/**
 * The bytes of an unstored legacy row, through the file storage manager as
 * before 4.17. Null when they cannot be read; the reason is logged.
 */
export async function readUnstoredLegacyRowBytes(row: FileEntry): Promise<Buffer | null> {
  try {
    // Loaded on use, like the store reader below: the manager pulls in the
    // storage backends, which reference resolution never needs.
    const { fileStorageManager } = await import('@/lib/file-storage/manager');
    const bytes = await fileStorageManager.downloadFile(row);
    logger.debug('Read an unstored legacy row\'s bytes', {
      context: LOG_CONTEXT,
      fileId: row.id,
      size: bytes.length,
    });
    return bytes;
  } catch (error) {
    logger.warn('Unstored legacy row bytes could not be read', {
      context: LOG_CONTEXT,
      fileId: row.id,
      storageKey: row.storageKey,
      error: getErrorMessage(error),
    });
    return null;
  }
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
