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
 * the same ids. Nothing is excluded: a link's meta category is never `BACKUP`
 * or `ARCHIVE`, and archive bundles are not links (`excluded-files.ts`).
 *
 * Server-only.
 *
 * @module export/library-files
 */

import { idsOfThingsGone, withoutGone } from '@/lib/file-storage/removals-owed';
import { logger as baseLogger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent, DocMountLinkMeta } from '@/lib/schemas/mount-index.types';
import {
  getGeneralMountPointId,
  getLanternBackgroundsMountPointId,
  getUserUploadsMountPointId,
} from '@/lib/instance-settings';
import { readProjectOwnStoreId } from '@/lib/projects/project-file-stats';
import { skippedIds, type SkippedRow } from '@/lib/database/repositories/every-row';
import { exportedClosedFlags } from './closed-flags';
import { unlessDamaged } from './left-out';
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
    ...(meta.refiledFromFolder ? { refiledFromFolder: meta.refiledFromFolder } : {}),
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
}

/**
 * Every stored file a `files` export may carry, oldest first: each live link
 * with meta in any store. A link's folder is the user's own (a project's
 * `archives/` is an ordinary folder), so nothing is left home by folder; the
 * system's backups and archives were `files` rows, never links with meta.
 * With `ids`, only those link ids.
 *
 * Reads strictly: a store, meta or link read that fails throws, so an export
 * fails rather than finishing with files missing. A file whose meta is damaged
 * is not listed; {@link readExportableLibraryFiles} says which those are.
 */
export async function listExportableLibraryFiles(
  repos: Repos,
  ids?: readonly string[],
): Promise<LibraryFileEntry[]> {
  return (await readExportableLibraryFiles(repos, ids)).entries;
}

/**
 * {@link listExportableLibraryFiles}, with the meta rows (of `ids`, when given)
 * that are there and damaged, by link id.
 */
export async function readExportableLibraryFiles(
  repos: Repos,
  ids?: readonly string[],
): Promise<{ entries: LibraryFileEntry[]; damaged: SkippedRow[] }> {
  const every = await repos.docMountPoints.readEvery();
  // A store whose own row is damaged still has its files, and they are not left out unseen.
  const stores = [...every.rows.map((store) => store.id), ...skippedIds(every.skipped)];
  const { rows: withMeta, skipped } = await repos.docMountLinkMeta.readEveryInMountPoints(stores);
  const wanted = ids ? new Set(ids) : null;
  // A tag that is gone is not passed on, though a frozen store's file still carries it.
  const gone = await idsOfThingsGone();
  const metaByLink = new Map<string, DocMountLinkMeta>();
  for (const meta of withMeta) {
    if (!wanted || wanted.has(meta.linkId)) metaByLink.set(meta.linkId, gone.size > 0 ? { ...meta, tags: withoutGone(meta.tags, gone) } : meta);
  }
  const links = metaByLink.size > 0
    ? await repos.docMountFileLinks.findByIdsWithContentOrThrow(Array.from(metaByLink.keys()))
    : [];
  const entries: LibraryFileEntry[] = [];
  for (const link of links) {
    const meta = metaByLink.get(link.id);
    if (meta) entries.push({ link, meta });
  }
  entries.sort((a, b) =>
    String(a.meta.createdAt).localeCompare(String(b.meta.createdAt)) || a.link.id.localeCompare(b.link.id),
  );
  const damaged = skipped.filter(({ id }) => !wanted || (id !== null && wanted.has(id)));
  logger.debug('Listed the stored files a files export may carry', {
    stores: stores.length,
    withMeta: withMeta.length,
    requested: ids?.length ?? null,
    listed: entries.length,
    damaged: damaged.length,
  });
  return { entries, damaged };
}

/** The name a person knows a stored file by. */
export function libraryFileName(link: Pick<DocMountFileLinkWithContent, 'originalFileName' | 'fileName'>): string {
  return link.originalFileName || link.fileName;
}

/**
 * What every record of one export needs to know beyond its own link, read
 * once: subjects, which kind of store each is, and which project each store
 * belongs to. A link's caption is its own description (refactor 4.17 Phase
 * 11 moved older rows' captions onto their links).
 */
export async function loadLibraryFileContext(
  entries: readonly LibraryFileEntry[],
  repos: Repos,
): Promise<LibraryFileContext> {
  const linkIds = entries.map((entry) => entry.link.id);
  const gone = await idsOfThingsGone();
  const subjects = new Map([...await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow(linkIds)]
    .map(([linkId, filedFor]) => [linkId, withoutGone(filedFor, gone)]));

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
    const store = await unlessDamaged(() => repos.docMountPoints.findById(storeId));
    if (store?.storeType === 'character') storeKinds.set(storeId, 'character-vault');
  }

  // Which project each store is the own store of: a failed read throws, as a
  // file exported without its project would land in Quilltap Uploads.
  const projectByStore = new Map<string, string>();
  // The bare rows: a project whose store cannot be used still says which it is.
  const projects = (await repos.projects.readEveryRaw()).rows;
  const owned = await Promise.all(projects.map((project) => unlessDamaged(() => readProjectOwnStoreId(project.id, repos))));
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
    stores: storeIds.size,
    projectStores: projectByStore.size,
  });
  return { subjects, storeKinds, projectByStore };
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
  const description = link.description ?? '';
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
    ...exportedClosedFlags(link),
    ...(storedMimeType === null && { _bytesMissing: true }),
  };
}
