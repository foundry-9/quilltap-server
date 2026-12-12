/**
 * The stored files a `files` export carries, and the record each becomes
 * (refactor 4.17 file identity spec §5.9, Phase 10).
 *
 * Since refactor 4.17 a stored file is a document-store link, and what a
 * `files` row knew about it (category, source, dimensions, the generation
 * record, moderation, tags; `linkedTo` as subjects) is the link's meta. So
 * the files a `files` export offers are the live links with meta, wherever
 * they sit (Quilltap Uploads, a project's store, Lantern Backgrounds, a
 * vault): the same set the `files` rows named, read without them. Each
 * becomes one `library_file` record, keyed by its link id.
 *
 * One list serves the export wizard's picker (`lib/system-tools/export.ts`),
 * the export preview and the writer, so all three offer the same files under
 * the same ids, and the one exclusion rule (`isFileExcludedFromExport`)
 * applies to each.
 *
 * Server-only.
 *
 * @module export/library-files
 */

import { logger as baseLogger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent, DocMountLinkMeta } from '@/lib/schemas/mount-index.types';
import {
  getGeneralMountPointId,
  getLanternBackgroundsMountPointId,
  getUserUploadsMountPointId,
} from '@/lib/instance-settings';
import { findFileRowsForIds } from '@/lib/files/stored-file-ref';
import { projectOwnStoreId } from '@/lib/projects/project-file-stats';
import { isFileExcludedFromExport } from './excluded-files';
import type { ExportedLibraryFile, ExportedLinkMeta, LibraryFileStoreKind } from './types';

const logger = baseLogger.child({ module: 'export:library-files' });

/** One stored file a `files` export may carry: its link (with content) and its meta. */
export interface LibraryFileEntry {
  link: DocMountFileLinkWithContent;
  meta: DocMountLinkMeta;
}

/** What the record builder learns once for a whole export. */
export interface LibraryFileContext {
  /** Each link's subjects (absent: none). */
  subjects: Map<string, string[]>;
  /** A caption from the `files` row behind a link whose own caption is empty. */
  rowDescriptions: Map<string, string>;
  /** Store id → its kind (absent: a plain store). */
  storeKinds: Map<string, LibraryFileStoreKind>;
  /** Store id → the project whose own store it is. */
  projectByStore: Map<string, string>;
}

type Repos = Pick<
  RepositoryContainer,
  | 'docMountPoints'
  | 'docMountLinkMeta'
  | 'docMountFileLinks'
  | 'docMountLinkAliases'
  | 'files'
  | 'projects'
  | 'characters'
  | 'groups'
>;

/** A link's folder inside its store: `''` at the root. */
export function linkFolder(relativePath: string): string {
  const slash = relativePath.lastIndexOf('/');
  return slash > 0 ? relativePath.slice(0, slash) : '';
}

/** The meta as a record carries it: everything but the link id. */
export function exportedLinkMeta(meta: DocMountLinkMeta): ExportedLinkMeta {
  return {
    category: meta.category,
    source: meta.source,
    width: meta.width ?? null,
    height: meta.height ?? null,
    generationPrompt: meta.generationPrompt ?? null,
    generationModel: meta.generationModel ?? null,
    generationRevisedPrompt: meta.generationRevisedPrompt ?? null,
    generationKey: meta.generationKey ?? null,
    generationModeration: meta.generationModeration ?? null,
    tags: [...meta.tags],
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
}

/**
 * Every stored file a `files` export may carry, oldest first: each live link
 * with meta in any store, less what {@link isFileExcludedFromExport} keeps
 * home by the meta's category. A link's folder is the user's own (a project's
 * `archives/` is an ordinary folder), so it is never asked: the system's
 * backups and archives were `files` rows, never links with meta. With `ids`,
 * only those link ids.
 *
 * Reads strictly: a store, meta or link read that fails throws, so an export
 * fails rather than finishing with files missing.
 */
export async function listExportableLibraryFiles(
  repos: Repos,
  ids?: readonly string[],
): Promise<LibraryFileEntry[]> {
  const stores = await repos.docMountPoints.findAllOrThrow();
  const withMeta = await repos.docMountLinkMeta.findInMountPointsOrThrow(stores.map((store) => store.id));
  const wanted = ids ? new Set(ids) : null;
  const metaByLink = new Map<string, DocMountLinkMeta>();
  for (const { meta } of withMeta) {
    if (!wanted || wanted.has(meta.linkId)) metaByLink.set(meta.linkId, meta);
  }
  const links = metaByLink.size > 0
    ? await repos.docMountFileLinks.findByIdsWithContentOrThrow(Array.from(metaByLink.keys()))
    : [];
  const entries: LibraryFileEntry[] = [];
  let excluded = 0;
  for (const link of links) {
    const meta = metaByLink.get(link.id);
    if (!meta) continue;
    if (isFileExcludedFromExport({ category: meta.category, folderPath: null })) {
      excluded++;
      continue;
    }
    entries.push({ link, meta });
  }
  entries.sort((a, b) =>
    String(a.meta.createdAt).localeCompare(String(b.meta.createdAt)) || a.link.id.localeCompare(b.link.id),
  );
  logger.debug('Listed the stored files a files export may carry', {
    stores: stores.length,
    withMeta: withMeta.length,
    requested: ids?.length ?? null,
    listed: entries.length,
    excluded,
  });
  return entries;
}

/**
 * The caption of the `files` row behind each link whose own caption is empty
 * (while rows are still written; Phase 11 retires the read), keyed by link
 * id: an auto-description written to the row before the link carried one
 * travels with the file. A `files` export and a store or character export
 * both ask it, so a caption held only on a row reaches every bundle.
 */
export async function rowCaptionsForUncaptionedLinks(
  links: ReadonlyArray<{ id: string; description?: string | null }>,
  repos: Pick<RepositoryContainer, 'files' | 'docMountLinkAliases'>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const uncaptioned = links.filter((link) => !link.description?.trim()).map((link) => link.id);
  if (uncaptioned.length === 0) return out;
  for (const [linkId, row] of await findFileRowsForIds(uncaptioned, repos)) {
    if (row.description?.trim()) out.set(linkId, row.description);
  }
  logger.debug('Read the row captions of uncaptioned links', { links: uncaptioned.length, found: out.size });
  return out;
}

/** The name a person knows a stored file by. */
export function libraryFileName(link: Pick<DocMountFileLinkWithContent, 'originalFileName' | 'fileName'>): string {
  return link.originalFileName || link.fileName;
}

/**
 * What every record of one export needs to know beyond its own link, read
 * once: subjects, the captions of `files` rows behind links that have none
 * (while rows are still written; Phase 11 retires the read), which kind of
 * store each is, and which project each store belongs to.
 */
export async function loadLibraryFileContext(
  entries: readonly LibraryFileEntry[],
  repos: Repos,
): Promise<LibraryFileContext> {
  const linkIds = entries.map((entry) => entry.link.id);
  const subjects = await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow(linkIds);
  const rowDescriptions = await rowCaptionsForUncaptionedLinks(
    entries.map((entry) => entry.link),
    repos,
  );

  const storeKinds = new Map<string, LibraryFileStoreKind>();
  const [uploads, lantern, general] = await Promise.all([
    getUserUploadsMountPointId(),
    getLanternBackgroundsMountPointId(),
    getGeneralMountPointId(),
  ]);
  if (uploads) storeKinds.set(uploads, 'uploads');
  if (lantern) storeKinds.set(lantern, 'lantern-backgrounds');
  if (general) storeKinds.set(general, 'general');
  const storeIds = new Set(entries.map((entry) => entry.link.mountPointId));
  for (const storeId of storeIds) {
    if (storeKinds.has(storeId)) continue;
    const store = await repos.docMountPoints.findById(storeId);
    if (store?.storeType === 'character') storeKinds.set(storeId, 'character-vault');
  }

  // Which project each store is the own store of: a failed read throws, as a
  // file exported without its project would land in Quilltap Uploads.
  const projectByStore = new Map<string, string>();
  const projects = await repos.projects.findAll();
  const owned = await Promise.all(projects.map((project) => projectOwnStoreId(project.id, repos)));
  projects.forEach((project, i) => {
    const storeId = owned[i];
    if (storeId && storeIds.has(storeId) && !projectByStore.has(storeId)) {
      projectByStore.set(storeId, project.id);
      if (!storeKinds.has(storeId)) storeKinds.set(storeId, 'project');
    }
  });

  logger.debug('Loaded the files export context', {
    files: entries.length,
    withSubjects: subjects.size,
    rowCaptions: rowDescriptions.size,
    stores: storeIds.size,
    projectStores: projectByStore.size,
  });
  return { subjects, rowDescriptions, storeKinds, projectByStore };
}

/**
 * One stored file's `library_file` record. `storedMimeType` is the type of
 * the bytes as read (null when they could not be read; the record then says
 * so with `_bytesMissing`).
 */
export function libraryFileRecord(
  entry: LibraryFileEntry,
  context: LibraryFileContext,
  storedMimeType: string | null,
): ExportedLibraryFile {
  const { link, meta } = entry;
  const description = link.description?.trim() ? link.description : context.rowDescriptions.get(link.id) ?? '';
  return {
    id: link.id,
    fileName: link.fileName,
    originalFileName: link.originalFileName ?? null,
    mimeType: storedMimeType ?? link.originalMimeType ?? 'application/octet-stream',
    originalMimeType: link.originalMimeType ?? null,
    fileType: link.fileType,
    sha256: link.sha256,
    size: link.fileSizeBytes,
    description,
    folder: linkFolder(link.relativePath),
    storeKind: context.storeKinds.get(link.mountPointId) ?? 'store',
    projectId: context.projectByStore.get(link.mountPointId) ?? null,
    meta: exportedLinkMeta(meta),
    subjects: context.subjects.get(link.id) ?? [],
    createdAt: link.createdAt,
    updatedAt: link.updatedAt,
    ...(storedMimeType === null && { _bytesMissing: true }),
  };
}
