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
 * argument, the chat gallery's prose pass and the research kit's
 * `lookup_pictures` (`picture`) pass it; nothing else reads an alias.
 *
 * Server-only.
 *
 * @module files/stored-file-ref
 */

import { logger } from '@/lib/logger';
import type { MountFileBytes, OwnView } from '@/lib/mount-index/read-file';
import { getErrorMessage } from '@/lib/error-utils';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { buildMountBlobUrl } from '@/lib/files/mount-file-url';
import type { FileOpErrorCode } from '@/lib/mount-index/file-op-error';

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
    url: buildMountBlobUrl(link.mountPointId, link.relativePath),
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

/** The refusals of a store's reader that say a file is not there. */
const NOT_THERE: readonly FileOpErrorCode[] = ['SOURCE_NOT_FOUND', 'MOUNT_NOT_FOUND'];
const saysNotThere = (error: unknown): boolean => (NOT_THERE as readonly unknown[]).includes((error as { code?: unknown } | null)?.code);

/**
 * The bytes a stored file's link holds, as stored, wherever the store keeps
 * them (a database store's blob or document, a folder store's file). Null
 * when they cannot be read; the reason is logged. With `unreadable: 'throw'`
 * null means only that they are not there, and a read that fails throws. Of a store
 * that is out of sight nothing is read, unless a person looks (`ownView`).
 */
export async function readStoredFileBytes(
  link: DocMountFileLinkWithContent,
  { unreadable = 'null', ownView }: { unreadable?: 'null' | 'throw' } & OwnView = {},
): Promise<MountFileBytes | null> {
  try {
    // Loaded on use: the reader drags in the store's converters, which most
    // callers of this module (reference resolution only) never need.
    const { readMountFileBytes } = await import('@/lib/mount-index/read-file');
    return await readMountFileBytes(link.mountPointId, link.relativePath, ...(ownView ? [{ ownView }] : []));
  } catch (error) {
    if (unreadable === 'throw' && !saysNotThere(error)) throw error;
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
