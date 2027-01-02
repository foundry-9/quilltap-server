/**
 * Import orchestrator: drive every entity importer in dependency order,
 * thread the shared id maps and warnings through them, write each chat's
 * attached rows (`import-chat-sidecars.ts`), and finish with a reconciliation pass.
 *
 * @module import/quilltap-import/execute
 */

import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import type { ExportedChat, QuilltapExport, QuilltapExportCounts } from '@/lib/export/types';
import {
  type ImportOptions,
  type ImportResult,
  type IdMappingState,
  createIdMappingState,
  tagArrivals,
  getExportData,
} from './types';
import {
  importConnectionProfiles,
  importImageProfiles,
  importEmbeddingProfiles,
} from './import-profiles';
import { importCharacters } from './import-characters';
import {
  importTags,
  importRoleplayTemplates,
  importProjects,
  importGroups,
  importChats,
  splitReplacedChats,
  importMemories,
} from './import-entities';
import { importDocumentStores } from './import-document-stores';
import { writingThrough } from '@/lib/mount-index/write-through';
import { buildImportedWardrobeItemIdMap, importWardrobeWear } from './import-wardrobe-wear';
import {
  CHAT_SIDECAR_KINDS,
  TRANSCRIPT_SIDECARS,
  addSidecarCounts,
  replacedChatSidecarWriter,
  transcriptMessageIds,
  unfinishedChatWarnings,
  unattributableRowWarnings,
  writeChatSidecars,
  type ChatSidecarKind,
  type ChatSidecarScope,
} from './import-chat-sidecars';
import { importHeldMail } from './import-held-mail';
import { importWardrobeItemImages, mapWardrobePictureLinks } from './import-wardrobe-images';
import { repointImportedItemPictures } from './import-item-pictures';
import { importFiles } from './import-files';
import {
  importPromptTemplates,
  importProviderModels,
  importPluginConfigs,
  importInstanceSettings,
} from './import-configuration';
import { omittedWarning, readOmitted } from '@/lib/export/left-out';
import { assertExportManifest } from './manifest';
import { reconcileRelationships } from './reconcile';
import { queueImportedChatRenders } from '../queue-chat-renders';
import { repairFileRows } from '@/lib/backup/row-repairs';
import { withoutUnreadTags } from './unread-tags';
import { applyImportSelection } from './selection';
import { enqueueEmbeddingGenerate } from '@/lib/background-jobs/queue-service';
import { getDefaultEmbeddingProfile } from '@/lib/embedding/embedding-service';
import { scheduleRefit } from '@/lib/embedding/embedding-job-scheduler';
import {
  withStrictRepositoryFailures,
  withRepositoryFallbacks,
} from '@/lib/database/repositories/strict-failures';
import { firstTen } from '@/lib/mount-index/file-op-error';
import { readEach } from '@/lib/database/repositories/read-each';
import { publishRealtime } from '@/lib/realtime/bus';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

const moduleLogger = logger.child({ module: 'import:quilltap-import-service' });

export class PreserveIdsCollisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreserveIdsCollisionError';
  }
}

/** A file of another store that has the link id of one in the archive of a character who is woken. The message is for the person. */
class FileInTheWayError extends PreserveIdsCollisionError {}

/**
 * Pre-scan every id the bundle would claim and check it against the live
 * instance, before a single write happens.
 *
 * Two modes (spec §3 / §6, F4):
 * - `refuse-on-collision` (default): any hit throws — no partial application.
 * - `skip-if-present` (rehydrate only): a hit *inside the rehydrate target* —
 *   the target character itself, its vault mount, rows inside that vault, its
 *   own memories — is recorded in `idMaps.preserveIdsSkips` for the importers
 *   to skip. So is the link of a vault file that is in another store by now, when it
 *   is the one that the bundle was made from ({@link isTheBundledLink}): a
 *   person moved it out while the character was archived, and it stays there; a
 *   warning says which file and where ({@link movedOutWarnings}). A hit anywhere
 *   else still throws, atomically.
 */
async function preflightPreserveIds(
  data: ReturnType<typeof getExportData>,
  bundledAt: string,
  options: ImportOptions,
  repos: RepositoryContainer,
  globalRepos: ReturnType<typeof getRepositories>,
  warnings: string[],
  idMaps: IdMappingState
): Promise<void> {
  if (!options.preserveIds) return;

  const mode = options.preserveIdsMode ?? { mode: 'refuse-on-collision' as const };
  const skipTarget = mode.mode === 'skip-if-present' ? mode : null;

  moduleLogger.debug('Running preserveIds preflight', {
    mode: mode.mode,
    targetCharacterId: skipTarget?.targetCharacterId,
    targetVaultMountPointId: skipTarget?.targetVaultMountPointId,
  });

  /** Is this mount the rehydrate target's own vault? */
  const isTargetVault = (mountPointId: string | null | undefined): boolean =>
    skipTarget !== null &&
    skipTarget.targetVaultMountPointId !== null &&
    mountPointId === skipTarget.targetVaultMountPointId;

  /** Does this content row have a link inside the target vault? */
  const fileLinkedInTargetVault = async (fileId: string): Promise<boolean> => {
    if (!skipTarget?.targetVaultMountPointId) return false;
    const links = await globalRepos.docMountFileLinks.findByFileId(fileId);
    return links.some((link) => link.mountPointId === skipTarget.targetVaultMountPointId);
  };

  const documents = data.documents ?? [];
  const blobs = data.blobs ?? [];
  /** Of the vault's files in the bundle, those that a person has moved out since: where each link is now. */
  const movedOut = new Map<string, { mountPointId: string; relativePath: string }>();
  const contentOfLink = new Map([...documents, ...blobs].map(({ linkId, fileId }) => [linkId, fileId]));
  const isNonEmpty = (id: string | null | undefined): id is string => Boolean(id);
  // Hard-link groups share one content row, so the same fileId legitimately
  // appears on several document/blob records — dedupe rather than treating
  // the repeat as a duplicate claim.
  const carriedFileIds = Array.from(
    new Set([...documents.map((d) => d.fileId), ...blobs.map((b) => b.fileId)].filter(isNonEmpty))
  );
  const carriedLinkIds = [...documents.map((d) => d.linkId), ...blobs.map((b) => b.linkId)].filter(isNonEmpty);
  // The blob leg of the export emits one record per LINK (`listByMountPoint`
  // joins from `doc_mount_file_links`), so a content-addressed blob linked at
  // two paths appears twice under one blobId — identical claims over a single
  // row, not a duplicate claim. Dedupe, as with `carriedFileIds` above; the
  // sha-match skip below still refuses a genuine same-id/different-bytes clash.
  const carriedBlobIds = Array.from(new Set(blobs.map((b) => b.blobId).filter(isNonEmpty)));
  const carriedFolderIds = (data.folders ?? [])
    .map((folder: { id?: string | null }) => folder.id)
    .filter(isNonEmpty);

  // Content hashes the bundle claims for each carried content id. The two
  // content-addressed tables are found-or-created **by sha256**
  // (`linkDocumentContent` / `linkBlobContent`), so when a row for these exact
  // bytes already exists the writer reuses it and never honors the carried id
  // — dedup, not a claim. See the skip classifiers below.
  const carriedContentSha = new Map<string, string>();
  for (const doc of documents) {
    if (doc.fileId && doc.contentSha256) carriedContentSha.set(doc.fileId, doc.contentSha256);
  }
  for (const blob of blobs) {
    if (blob.fileId && blob.sha256) carriedContentSha.set(blob.fileId, blob.sha256);
  }
  const carriedBlobSha = new Map<string, string>();
  for (const blob of blobs) {
    if (blob.blobId && blob.sha256) carriedBlobSha.set(blob.blobId, blob.sha256);
  }

  const seenIds = new Map<string, string>();
  const checks: Array<{
    kind: string;
    ids: string[];
    exists: (id: string) => Promise<boolean>;
    /**
     * Skip-if-present classifier: given that `id` exists, does it live inside
     * the rehydrate target? Only consulted in skip-if-present mode; kinds
     * without one always refuse on collision.
     */
    skippable?: (id: string) => Promise<boolean>;
    /** The refusal of a wake, where a person can do something about it; null where nothing can be named. */
    inTheWay?: (id: string) => Promise<string | null>;
  }> = [
    {
      kind: 'character',
      ids: (data.characters ?? []).map((character) => character.id),
      exists: async (id) => Boolean(await repos.characters.findByIdRaw(id)),
      skippable: async (id) => id === skipTarget?.targetCharacterId,
    },
    {
      kind: 'tag',
      ids: (data.tags ?? []).map((tag) => tag.id),
      exists: async (id) => Boolean(await repos.tags.findById(id)),
    },
    {
      kind: 'connection profile',
      ids: (data.connectionProfiles ?? []).map((profile) => profile.id),
      exists: async (id) => Boolean(await repos.connections.findById(id)),
    },
    {
      kind: 'image profile',
      ids: (data.imageProfiles ?? []).map((profile) => profile.id),
      exists: async (id) => Boolean(await repos.imageProfiles.findById(id)),
    },
    {
      kind: 'embedding profile',
      ids: (data.embeddingProfiles ?? []).map((profile) => profile.id),
      exists: async (id) => Boolean(await repos.embeddingProfiles.findById(id)),
    },
    {
      kind: 'roleplay template',
      ids: (data.roleplayTemplates ?? []).map((template) => template.id),
      exists: async (id) => Boolean(await globalRepos.roleplayTemplates.findById(id)),
    },
    {
      kind: 'project',
      ids: (data.projects ?? []).map((project) => project.id),
      exists: async (id) => Boolean(await repos.projects.findByIdRaw(id)),
    },
    {
      kind: 'group',
      ids: (data.groups ?? []).map((group) => group.id),
      exists: async (id) => Boolean(await repos.groups.findByIdRaw(id)),
    },
    {
      kind: 'chat',
      ids: (data.chats ?? []).map((chat) => chat.id),
      exists: async (id) => Boolean(await repos.chats.findById(id)),
    },
    {
      kind: 'memory',
      ids: (data.memories ?? []).map((memory) => memory.id),
      exists: async (id) => Boolean(await repos.memories.findById(id)),
      // The rehydrate target's own memories may already be back (a partial
      // restore that is being re-run); another character's memory refuses.
      skippable: async (id) => {
        const memory = await repos.memories.findById(id);
        return memory?.characterId === skipTarget?.targetCharacterId;
      },
    },
    {
      kind: 'document store',
      ids: (data.mountPoints ?? []).map((mountPoint) => mountPoint.id),
      exists: async (id) => Boolean(await globalRepos.docMountPoints.findById(id)),
      skippable: async (id) => isTargetVault(id),
    },
    // No `file` entry: an older bundle's `file` record names a retired
    // `files` row, which this instance no longer has (refactor 4.17 Phase
    // 11); its id maps to the link the import writes (`idMaps.storedFiles`).
    {
      kind: 'document store folder',
      ids: carriedFolderIds,
      exists: async (id) => Boolean(await globalRepos.docMountFolders.findById(id)),
      skippable: async (id) => {
        const folder = await globalRepos.docMountFolders.findById(id);
        return isTargetVault(folder?.mountPointId);
      },
    },
    {
      kind: 'document store file',
      ids: carriedFileIds,
      exists: async (id) => Boolean(await globalRepos.docMountFiles.findById(id)),
      // Content rows are content-addressed and shared across every vault
      // holding the same bytes — a conversation summary from a group chat
      // lives on one row with one link per participant. Archiving deletes the
      // target's link but leaves the row standing on its co-owners' links, so
      // "is it linked in the target vault?" answers no for content the target
      // legitimately owned. Matching bytes settle it instead: the writer
      // find-or-creates by sha256 and discards the carried id, so an id whose
      // content is already present is dedup rather than a collision. A
      // same-id/different-bytes row is a real clash and still refuses.
      skippable: async (id) => {
        const existing = await globalRepos.docMountFiles.findById(id);
        const carriedSha = carriedContentSha.get(id);
        if (existing && carriedSha && existing.sha256 === carriedSha) return true;
        return fileLinkedInTargetVault(id);
      },
    },
    {
      kind: 'document store link',
      ids: carriedLinkIds,
      exists: async (id) => Boolean(await globalRepos.docMountFileLinks.findById(id)),
      skippable: async (id) => {
        const link = await globalRepos.docMountFileLinks.findById(id);
        if (!link) return false;
        if (isTargetVault(link.mountPointId)) return true;
        if (!isTheBundledLink(link, contentOfLink.get(id), bundledAt)) return false;
        movedOut.set(id, link);
        return true;
      },
      inTheWay: async (id) => {
        const link = await globalRepos.docMountFileLinks.findById(id);
        const bundled = [...documents, ...blobs].find((record) => record.linkId === id);
        if (!link || !bundled) return null;
        const store = await globalRepos.docMountPoints.findById(link.mountPointId);
        return `This character cannot be rehydrated yet: "${link.relativePath}" in ${store ? `the document store "${store.name}"` : 'another document store'} `
          + `has the place of "${bundled.relativePath}" in this archive. If you want to keep it, copy it under another name. `
          + `Then delete "${link.relativePath}" there and rehydrate the character again.`;
      },
    },
    {
      kind: 'document store blob',
      ids: carriedBlobIds,
      exists: async (id) => Boolean(await globalRepos.docMountBlobs.findById(id)),
      // Same reasoning as the content row above: a blob row is 1:1 with its
      // content row, which `linkBlobContent` resolves by sha256 before reusing
      // whatever blob row already hangs off it.
      skippable: async (id) => {
        const blob = await globalRepos.docMountBlobs.findById(id);
        if (!blob) return false;
        const carriedSha = carriedBlobSha.get(id);
        if (carriedSha && blob.sha256 === carriedSha) return true;
        return fileLinkedInTargetVault(blob.fileId);
      },
    },
  ];

  for (const check of checks) {
    for (const id of check.ids) {
      if (!id) continue;
      if (seenIds.has(id)) {
        const existingKind = seenIds.get(id);
        const message = `Preserve IDs collision for ${check.kind} ${id} (also seen as ${existingKind})`;
        warnings.push(message);
        throw new PreserveIdsCollisionError(message);
      }
      const exists = await check.exists(id);
      if (exists) {
        if (skipTarget && check.skippable && (await check.skippable(id))) {
          idMaps.preserveIdsSkips.add(id);
          seenIds.set(id, check.kind);
          continue;
        }
        const inTheWay = skipTarget ? await check.inTheWay?.(id) : null;
        if (inTheWay) {
          moduleLogger.info('A wake is refused: a file in another store has the id of one in the archive', { linkId: id });
          throw new FileInTheWayError(inTheWay);
        }
        const message = `Preserve IDs collision for ${check.kind} ${id}`;
        warnings.push(message);
        throw new PreserveIdsCollisionError(message);
      }
      seenIds.set(id, check.kind);
    }
  }

  if (movedOut.size > 0) {
    idMaps.movedOutLinks = new Set(movedOut.keys());
    warnings.push(...(await movedOutWarnings([...documents, ...blobs], movedOut, globalRepos)));
  }

  if (idMaps.preserveIdsSkips.size > 0) {
    moduleLogger.debug('Preserve IDs preflight sanctioned skip-if-present ids', {
      skipCount: idMaps.preserveIdsSkips.size,
    });
  }
}

/**
 * Whether a link that is in another store is the one the bundle was made from, and so
 * was moved there. A move keeps the link's id, its content and the time it was made. An
 * edit since gives it another content, but the row is still older than the bundle; a
 * row that something else made with that id is not, unless it holds the same file.
 */
const isTheBundledLink = (link: { fileId: string; createdAt: string }, bundledFileId: string | null | undefined, bundledAt: string): boolean =>
  link.fileId === bundledFileId || link.createdAt < bundledAt;

/** One warning for each store that files of the vault were moved to while the character was archived. */
async function movedOutWarnings(
  records: ReadonlyArray<{ linkId?: string | null; relativePath: string }>,
  movedOut: ReadonlyMap<string, { mountPointId: string; relativePath: string }>,
  globalRepos: ReturnType<typeof getRepositories>,
): Promise<string[]> {
  const byStore = new Map<string, string[]>();
  for (const { linkId, relativePath } of records) {
    const now = linkId ? movedOut.get(linkId) : undefined;
    if (!now) continue;
    const said = now.relativePath === relativePath ? `"${relativePath}"` : `"${relativePath}" (now "${now.relativePath}")`;
    byStore.set(now.mountPointId, [...(byStore.get(now.mountPointId) ?? []), said]);
  }
  const { rows: stores } = await readEach(byStore.keys(), (id) => globalRepos.docMountPoints.findById(id));
  moduleLogger.info('Files moved out of an archived vault stay where they are', { files: movedOut.size, stores: byStore.size });
  return [...byStore].map(([mountPointId, files]) => {
    const store = stores.get(mountPointId);
    return `Moved out while the character was archived, and not brought back: ${firstTen(files)}. ${files.length > 1 ? 'They are' : 'It is'} in ${store ? `the document store "${store.name}"` : 'another document store'}, and ${files.length > 1 ? 'stay' : 'stays'} there.`;
  });
}

/** Queue one render for each chat this import wrote, under the id it has here; a skipped chat gets none. */
async function queueRendersOfWrittenChats(idMaps: IdMappingState): Promise<void> {
  const chatIds = [...idMaps.writtenChats].flatMap((sourceId) => idMaps.chats.get(sourceId) ?? []);
  await withRepositoryFallbacks(() => queueImportedChatRenders(chatIds));
}

/**
 * Enqueue one targeted `EMBEDDING_GENERATE` per memory this import created.
 *
 * Imported memories arrive with a NULL embedding on purpose — a foreign
 * instance's vectors are meaningless here (see `importMemories`). Mirrors the
 * memory backfill sweeper (`/api/v1/memories?action=backfill-embeddings`)
 * exactly: the **system default profile**, whatever its provider, embeds
 * everything — memories, chunks, help docs — so imported rows use it too,
 * never a different or second-guessed one.
 *
 * For the BUILTIN TF-IDF default the corpus itself just grew, so a debounced
 * vocabulary refit (+ reindex) is also scheduled — the same follow-up manual
 * memory creation performs. The refit's reindex additionally heals any
 * per-row job that ran before the vocabulary was first fitted.
 *
 * Deliberately *not* one immediate `EMBEDDING_REINDEX_ALL`: that job walks
 * every character's entire memory table plus conversation chunks, help docs
 * and mount chunks — wildly disproportionate to an import of a handful of
 * rows under an API-backed profile.
 *
 * Never throws: a failure to schedule re-indexing must not fail an import
 * whose rows are already committed. The boot reconcile remains the backstop.
 */
async function enqueueImportedMemoryEmbeddings(
  userId: string,
  memoryRefs: Array<{ id: string; characterId: string }>,
  warnings: string[]
): Promise<void> {
  if (memoryRefs.length === 0) return;

  moduleLogger.debug('Resolving embedding profile for imported memories', {
    userId,
    memoryCount: memoryRefs.length,
  });

  let profile: { id: string; provider: string } | null = null;
  try {
    profile = await getDefaultEmbeddingProfile();
  } catch (error) {
    moduleLogger.warn('Failed to resolve default embedding profile after import', {
      userId,
      error: getErrorMessage(error),
    });
  }

  if (!profile) {
    moduleLogger.warn('Imported memories left unembedded', {
      userId,
      memoryCount: memoryRefs.length,
      reason: 'no default embedding profile is configured',
    });
    warnings.push(
      `${memoryRefs.length} memories were imported without embeddings because no default ` +
        'embedding profile is configured; they will be indexed once one is.'
    );
    return;
  }

  let enqueued = 0;
  for (const ref of memoryRefs) {
    try {
      const result = await enqueueEmbeddingGenerate({
        entityType: 'MEMORY',
        entityId: ref.id,
        characterId: ref.characterId,
        profileId: profile.id,
      }, { lane: 'backfill' });
      if (result.isNew) enqueued++;
    } catch (error) {
      moduleLogger.warn('Failed to enqueue embedding job for imported memory', {
        userId,
        memoryId: ref.id,
        error: getErrorMessage(error),
      });
    }
  }

  moduleLogger.debug('Enqueued embedding jobs for imported memories', {
    userId,
    profileId: profile.id,
    requested: memoryRefs.length,
    enqueued,
  });

  if (enqueued < memoryRefs.length) {
    warnings.push(
      `${memoryRefs.length - enqueued} of ${memoryRefs.length} imported memories could not be ` +
        'queued for embedding; the next startup sweep will pick them up.'
    );
  }

  // BUILTIN TF-IDF vocabularies are corpus-derived and the corpus just grew:
  // schedule the debounced refit-with-reindex. Forced, because imported rows
  // keep their original `createdAt`, so the drift count that gates a manual
  // edit's refit cannot see them. (No-op for API-backed providers.)
  if (profile.provider === 'BUILTIN') {
    try {
      await scheduleRefit(userId, profile.id, { force: true });
    } catch (error) {
      moduleLogger.warn('Failed to schedule vocabulary refit after import', {
        userId,
        profileId: profile.id,
        error: getErrorMessage(error),
      });
    }
  }
}

/**
 * Executes the import of QuilltapExport data.
 *
 * Runs under {@link withStrictRepositoryFailures}: every phase below decides
 * what to write from what it reads out of the destination, so a read that
 * *fails* must not arrive here wearing the same face as a row that is simply
 * absent. Inside the scope a failing repository call throws instead of
 * returning its fallback, and the per-item catch arms turn it into a named
 * warning rather than a silently wrong branch (Bug 79).
 *
 * Its last act, done or failed, is to tell the open windows to read everything
 * again: many of the rows it writes send no hint of their own.
 *
 * @throws ExportManifestError, with nothing written, when the document is not
 *   an export this build reads
 */
export async function executeImport(
  userId: string,
  exportData: QuilltapExport,
  options: ImportOptions
): Promise<ImportResult> {
  assertExportManifest(exportData);
  // Initialize ID mapping state
  const idMaps: IdMappingState = createIdMappingState();
  // A store that this import makes may be one that the file says is switched off.
  try {
    return await writingThrough(
      'import',
      () => withStrictRepositoryFailures(() => executeImportStrict(userId, exportData, options, idMaps)),
      (mountPointId) => idMaps.writtenRows.has(mountPointId),
    );
  } finally {
    moduleLogger.debug('Announcing that an import has ended', { conflictStrategy: options.conflictStrategy });
    publishRealtime('all');
  }
}

async function executeImportStrict(
  userId: string,
  exportData: QuilltapExport,
  options: ImportOptions,
  idMaps: IdMappingState,
): Promise<ImportResult> {
  moduleLogger.info('Starting import execution', {
    userId,
    conflictStrategy: options.conflictStrategy,
    includeMemories: options.includeMemories,
    selectedKinds: options.selectedIds ? Object.keys(options.selectedIds) : [],
  });

  const repos = getRepositories();
  const globalRepos = getRepositories();
  const warnings: string[] = readOmitted(exportData.manifest.omitted).map(omittedWarning);
  if (warnings.length > 0) moduleLogger.info('The file says that damaged rows were left out of it', { entries: warnings.length });

  // Initialize counts
  const imported: QuilltapExportCounts = {
    characters: 0,
    chats: 0,
    messages: 0,
    roleplayTemplates: 0,
    connectionProfiles: 0,
    imageProfiles: 0,
    embeddingProfiles: 0,
    tags: 0,
    memories: 0,
    projects: 0,
    groups: 0,
  };

  /** Tags made because a character, chat or template of the file names them count as added. */
  const countTagsMadeByName = () => { imported.tags = (imported.tags ?? 0) + (idMaps.tagArrivals?.madeByName ?? 0); };

  const skipped: QuilltapExportCounts = {
    characters: 0,
    chats: 0,
    messages: 0,
    roleplayTemplates: 0,
    connectionProfiles: 0,
    imageProfiles: 0,
    embeddingProfiles: 0,
    tags: 0,
    memories: 0,
    projects: 0,
    groups: 0,
  };

  // An import runs no migrations: what an older version left wrong in the
  // file's rows is put right in a copy of them. The whole file is read for it,
  // since a row that was not chosen can still say what is right for one that was.
  const repaired = await repairFileRows(getExportData(exportData), exportData.manifest, { warnings });

  // Only what the preview's selection chose goes any further (#267).
  const selected = applyImportSelection(repaired, options.selectedIds);
  // Under `preserveIds` (a wake) the file's ids are this instance's own.
  const data = options.preserveIds
    ? selected
    : await withoutUnreadTags(selected, () => tagArrivals(idMaps, repos, warnings).areReadable());

  try {
    await preflightPreserveIds(data, exportData.manifest.createdAt, options, repos, globalRepos, warnings, idMaps);
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    moduleLogger.warn('Preserve IDs preflight failed', { userId, error: errorMessage });
    // `warnings` is the only channel the result carries to the user, and this
    // refusal aborts the whole import — saying nothing here is exactly the
    // silence Bug 79 is about, whether the preflight refused a real collision
    // or gave up because the destination would not answer a read.
    warnings.push(`Import refused before anything was written: ${publicErrorMessage(error)}`);
    return {
      success: false,
      imported,
      skipped,
      warnings,
      ...(error instanceof FileInTheWayError ? { refusal: error.message } : {}),
      importedCharacterIds: Array.from(idMaps.characters.values()),
    };
  }

  /**
   * Memories created by this import, collected so we can enqueue targeted
   * re-embedding once the whole import has settled. Imported memories always
   * arrive with a NULL embedding (see importMemories).
   */
  let importedMemoryRefs: Array<{ id: string; characterId: string }> = [];

  // Where the chats stand, for the warnings of an import that stops partway.
  let freshChats: ExportedChat[] = [];
  let awaitingReplacement: ExportedChat[] = [];
  /** The kinds of attached rows not yet written for the fresh chats. */
  const unattached = new Set<ChatSidecarKind>(CHAT_SIDECAR_KINDS);

  try {
    // Import in dependency order
    // 1. Tags (no dependencies)
    if (data.tags && data.tags.length > 0) {
      const tagCounts = await importTags(
        data.tags,
        options,
        idMaps,
        repos,
        warnings
      );
      imported.tags = tagCounts.imported;
      skipped.tags = tagCounts.skipped;
    }

    // 2. Connection Profiles
    if (data.connectionProfiles && data.connectionProfiles.length > 0) {
      const counts = await importConnectionProfiles(
        data.connectionProfiles,
        options,
        idMaps,
        repos,
        warnings
      );
      imported.connectionProfiles = counts.imported;
      skipped.connectionProfiles = counts.skipped;
    }

    // 3. Image Profiles
    if (data.imageProfiles && data.imageProfiles.length > 0) {
      const counts = await importImageProfiles(
        data.imageProfiles,
        options,
        idMaps,
        repos,
        warnings
      );
      imported.imageProfiles = counts.imported;
      skipped.imageProfiles = counts.skipped;
    }

    // 4. Embedding Profiles
    if (data.embeddingProfiles && data.embeddingProfiles.length > 0) {
      const counts = await importEmbeddingProfiles(
        data.embeddingProfiles,
        options,
        idMaps,
        repos,
        warnings
      );
      imported.embeddingProfiles = counts.imported;
      skipped.embeddingProfiles = counts.skipped;
    }

    // 5. Roleplay Templates
    if (data.roleplayTemplates && data.roleplayTemplates.length > 0) {
      const counts = await importRoleplayTemplates(
        data.roleplayTemplates,
        options,
        idMaps,
        globalRepos,
        warnings
      );
      imported.roleplayTemplates = counts.imported;
      skipped.roleplayTemplates = counts.skipped;
    }

    // 5.5. Projects (before characters since projects reference characters in roster)
    if (data.projects && data.projects.length > 0) {
      const counts = await importProjects(
        data.projects,
        options,
        idMaps,
        repos,
        warnings
      );
      imported.projects = counts.imported;
      skipped.projects = counts.skipped;
    }

    // 5.6. Groups (before characters since groups reference characters in membership)
    if (data.groups && data.groups.length > 0) {
      const counts = await importGroups(
        data.groups,
        options,
        idMaps,
        repos,
        warnings
      );
      imported.groups = counts.imported;
      skipped.groups = counts.skipped;
    }

    // 6. Characters
    if (data.characters && data.characters.length > 0) {
      const counts = await importCharacters(
        data.characters,
        options,
        idMaps,
        repos,
        warnings,
        exportData.manifest
      );
      imported.characters = counts.imported;
      skipped.characters = counts.skipped;
    }

    // 7. Chats, except those that replace one already here (7f-iv).
    warnings.push(...unattributableRowWarnings(data));
    const split = await splitReplacedChats(data.chats ?? [], options, idMaps, repos);
    freshChats = split.fresh;
    awaitingReplacement = split.replacements;
    const addChatCounts = (counts: Awaited<ReturnType<typeof importChats>>) => {
      imported.chats = (imported.chats ?? 0) + counts.imported;
      imported.messages = (imported.messages ?? 0) + (counts.messages ?? 0);
      skipped.chats = (skipped.chats ?? 0) + counts.skipped;
    };
    if (freshChats.length > 0) {
      addChatCounts(await importChats(freshChats, options, idMaps, repos, warnings));
    }

    // The rows attached to those chats (`import-chat-sidecars.ts`), each kind
    // as soon as the ids it names are settled. Only for a chat whose row this
    // import wrote: a skipped chat keeps the rows it already has, and
    // inserting the bundle's again duplicated them on every re-import (#193).
    const written = freshChats.filter((chat) => idMaps.writtenChats.has(chat.id));
    const freshScope: ChatSidecarScope = {
      data,
      chats: written,
      idMaps,
      repos,
      warnings,
      replacing: false,
    };
    const attach = async (kinds: readonly ChatSidecarKind[]) => {
      for (const kind of kinds) {
        addSidecarCounts(imported, await writeChatSidecars(freshScope, [kind]));
        unattached.delete(kind);
      }
    };
    await attach(TRANSCRIPT_SIDECARS);

    // 7c. Document stores (Scriptorium) — mount point configs plus, for
    //    database-backed mounts, folder structures, document bodies and blobs.
    //
    //    Must run *before* the group↔store link step below: those links
    //    resolve through idMaps.mountPoints, which only this importer
    //    populates. It ran last for a long time, so in a mixed archive every
    //    group's linked stores were silently dropped. It still has to follow
    //    importProjects — its project links remap through idMaps.projects.
    //
    //    A characters bundle carries each character's vault here too (WP A2).
    //    Vaults belonging to characters the conflict strategy skipped are
    //    dropped: the existing character keeps the vault it already has, so
    //    importing the bundle's copy would strand an orphan store. Dropping
    //    the mount point is enough — its folders, documents and blobs resolve
    //    through `idMaps.mountPoints` and are skipped with it.
    const importableMountPoints = (data.mountPoints ?? []).filter(
      (mp) => !idMaps.skippedCharacterVaults.has(mp.id)
    );
    if (importableMountPoints.length > 0) {
      const counts = await importDocumentStores(
        importableMountPoints,
        data.folders ?? [],
        data.documents ?? [],
        data.blobs ?? [],
        data.projectLinks ?? [],
        options,
        repos,
        idMaps,
        warnings,
        data.linkMeta ?? []
      );
      imported.documentStores = counts.mountPoints;
      imported.documentStoreFolders = counts.folders;
      imported.documentStoreDocuments = counts.documents;
      imported.documentStoreBlobs = counts.blobs;
      imported.documentStoreProjectLinks = counts.projectLinks;
      imported.documentStoreLinkMeta = counts.linkMeta;
      skipped.documentStores = counts.skippedStores;
      skipped.documentStoreFolders = counts.skippedFolders;
      skipped.documentStoreDocuments = counts.skippedDocuments;
      skipped.documentStoreBlobs = counts.skippedBlobs;
    }

    // 7c-ii. Open documents. After the document stores: a row names its store.
    await attach(['chatDocuments']);

    // 7d. Group character membership and linked document stores. Only for a
    // group this import wrote: one that was skipped keeps the members and
    // stores it has, and one that failed gets none. A member or store resolves
    // to the row this import gave it, else to the instance's own row of that
    // id — a groups-only bundle carries neither characters nor stores (#200).
    // Anything still unresolved is named, never dropped quietly.
    if (data.groups && data.groups.length > 0) {
      const groupsData = data.groups as Array<{
        id: string;
        name?: string;
        officialMountPointId?: string | null;
        _memberCharacterIds?: string[];
        _linkedStoreMountPointIds?: string[];
      }>;
      // The raw row: a character whose vault cannot be read is here all the same.
      const localCharacter = async (id: string) => ((await repos.characters.findByIdRaw(id)) ? id : undefined);
      const localStore = async (id: string) => ((await globalRepos.docMountPoints.findById(id)) ? id : undefined);
      let leftAlone = 0;

      for (const groupExport of groupsData) {
        const remappedGroupId = idMaps.groups.get(groupExport.id);
        if (!remappedGroupId || !idMaps.writtenRows.has(remappedGroupId)) {
          leftAlone++;
          continue;
        }
        let unresolvedMembers = 0;
        let unresolvedStores = 0;

        for (const characterId of groupExport._memberCharacterIds ?? []) {
          const remappedCharacterId = idMaps.characters.get(characterId) ?? (await localCharacter(characterId));
          if (!remappedCharacterId) {
            unresolvedMembers++;
            moduleLogger.debug('Group member is neither in the import nor on this instance', { groupId: groupExport.id, characterId });
            continue;
          }
          try {
            await repos.groupCharacterMembers.addMember(remappedGroupId, remappedCharacterId);
          } catch (error) {
            moduleLogger.warn('Failed to add group member', {
              groupId: remappedGroupId,
              characterId: remappedCharacterId,
              error: getErrorMessage(error),
            });
          }
        }

        // Additional document stores (beyond the official mount point)
        for (const mountPointId of groupExport._linkedStoreMountPointIds ?? []) {
          // The group's own official store is not an "additional" link: the
          // imported group has its own (a fresh one on create, its existing one
          // on overwrite). Linking the source's would let a Duplicate copy read
          // and write the original group's documents (#218).
          if (groupExport.officialMountPointId && mountPointId === groupExport.officialMountPointId) {
            moduleLogger.debug('Skipping the source group\'s own official store link', { groupId: groupExport.id, mountPointId });
            continue;
          }
          const remappedMountPointId = idMaps.mountPoints.get(mountPointId) ?? (await localStore(mountPointId));
          if (!remappedMountPointId) {
            unresolvedStores++;
            moduleLogger.debug('Group linked store is neither in the import nor on this instance', { groupId: groupExport.id, mountPointId });
            continue;
          }
          try {
            await repos.groupDocMountLinks.link(remappedGroupId, remappedMountPointId);
          } catch (error) {
            moduleLogger.warn('Failed to link document store to group', {
              groupId: remappedGroupId,
              mountPointId: remappedMountPointId,
              error: getErrorMessage(error),
            });
          }
        }

        const label = groupExport.name ?? groupExport.id;
        if (unresolvedMembers > 0) {
          warnings.push(`Group "${label}": ${unresolvedMembers} member${unresolvedMembers === 1 ? '' : 's'} could not be found and ${unresolvedMembers === 1 ? 'was' : 'were'} left out.`);
        }
        if (unresolvedStores > 0) {
          warnings.push(`Group "${label}": ${unresolvedStores} linked store${unresolvedStores === 1 ? '' : 's'} could not be found and ${unresolvedStores === 1 ? 'was' : 'were'} left out.`);
        }
      }

      moduleLogger.debug('Group memberships and linked stores processed', {
        groups: groupsData.length,
        leftAlone,
      });
    }

    // 7e. Wardrobe wear ledger. Last of the wardrobe-bearing phases: every
    //    item (character-owned via importCharacters, shared and vault-borne
    //    via the document-store phase), every character and every chat the
    //    rows can point at has landed and its id map is final. A row whose
    //    item did not come along is dropped; an unresolvable wearer folds into
    //    the item's unattributed row.
    if (data.wardrobeWear && data.wardrobeWear.length > 0) {
      try {
        imported.wardrobeWear = await importWardrobeWear(
          data.wardrobeWear,
          data.documents ?? [],
          idMaps,
          warnings
        );
      } catch (error) {
        const msg = getErrorMessage(error);
        warnings.push(`Failed to import the wardrobe wear ledger: ${publicErrorMessage(error)}`);
        moduleLogger.warn('Failed to import wardrobe wear ledger', {
          rowCount: data.wardrobeWear.length,
          error: msg,
        });
      }
    }

    // 7f. Outfit history. After the wardrobe phases, whose item-id map remaps
    //    the slots.
    await attach(['wardrobeHistory']);

    // 7f-ii. General file library. Runs after projects (files remap
    //    projectId) and after characters/chats (linkedTo resolution), and
    //    before the avatar and disguise timelines and the reference remap,
    //    which translate an older bundle's `files.id`s through the
    //    `idMaps.storedFiles` entries this step adds (refactor 4.17 Phase 5). A `files` bundle
    //    written before 4.17 also carries `folders`, rows of the legacy
    //    folders table (since dropped): ignored.
    if ((data.files && data.files.length > 0) || (data.libraryFiles && data.libraryFiles.length > 0)) {
      if (!data.mountPoints && data.folders && data.folders.length > 0) {
        moduleLogger.debug('Ignoring legacy file-library folders in this bundle', {
          count: data.folders.length,
        });
      }
      // A 4.18 bundle's `library_file` records and an older bundle's `file`
      // records, through one path (refactor 4.17 Phase 10).
      const counts = await importFiles(
        data.files ?? [],
        options,
        repos,
        idMaps,
        warnings,
        data.libraryFiles ?? [],
        transcriptMessageIds(awaitingReplacement)
      );
      imported.files = counts.files;
      skipped.files = counts.skipped;
    }

    // 7f-iii. Wardrobe pictures' exported `files.id`s, mapped to their
    //    imported vault links before anything remaps a reference that names
    //    one. The rows themselves are written after reconciliation, below.
    if (data.characters && data.characters.length > 0) {
      await mapWardrobePictureLinks(data.characters, idMaps);
    }

    // 7f-iv. The chats that replace one already here. This late because every
    //    id their attached rows can name is settled now, so the chat, its
    //    messages and those rows go in as one transaction: a failed write or a
    //    stopped server leaves the old chat whole or the new one, never a chat
    //    whose rows were deleted with the old copy (#1099). A phase that
    //    throws before this point has replaced nothing.
    if (awaitingReplacement.length > 0) {
      const replacements = awaitingReplacement;
      const writer = await replacedChatSidecarWriter(replacements, data, idMaps, repos, imported);
      awaitingReplacement = [];
      addChatCounts(await importChats(replacements, options, idMaps, repos, warnings, writer));
    }

    // 7g–7h. Avatar timeline and disguise ledger of the other chats. After the
    //    file library, whose ids their pictures follow.
    await attach(['avatarTimeline', 'disguiseTimeline']);

    // 7i. Held mail. After the characters (a sender id follows its character)
    //    and the document stores (the disguises the letters wait for).
    if (data.heldMail && data.heldMail.length > 0) {
      try {
        imported.heldMail = await importHeldMail(data.heldMail, idMaps, warnings);
      } catch (error) {
        const msg = getErrorMessage(error);
        warnings.push(`Failed to import held mail: ${publicErrorMessage(error)}`);
        moduleLogger.warn('Failed to import held mail', {
          rowCount: data.heldMail.length,
          error: msg,
        });
      }
    }

    // 8. Memories (if includeMemories option is enabled)
    if (options.includeMemories && data.memories && data.memories.length > 0) {
      const counts = await importMemories(
        data.memories,
        options,
        idMaps,
        repos,
        warnings
      );
      imported.memories = counts.imported;
      skipped.memories = counts.skipped;
      importedMemoryRefs = counts.createdIds;
    }

    // 10. Configuration-shaped types. None of these are referenced by id, so
    //     they have no ordering constraint against the entity importers.
    if (data.promptTemplates && data.promptTemplates.length > 0) {
      const counts = await importPromptTemplates(data.promptTemplates, options, warnings);
      imported.promptTemplates = counts.imported;
      skipped.promptTemplates = counts.skipped;
    }

    if (data.providerModels && data.providerModels.length > 0) {
      const counts = await importProviderModels(data.providerModels, warnings);
      imported.providerModels = counts.imported;
      skipped.providerModels = counts.skipped;
    }

    if (data.pluginConfigs && data.pluginConfigs.length > 0) {
      const counts = await importPluginConfigs(data.pluginConfigs, warnings);
      imported.pluginConfigs = counts.imported;
      skipped.pluginConfigs = counts.skipped;
    }

    if (data.instanceSettings && data.instanceSettings.length > 0) {
      const counts = await importInstanceSettings(data.instanceSettings, warnings);
      imported.instanceSettings = counts.imported;
      skipped.instanceSettings = counts.skipped;
    }

    // Post-import reconciliation
    await reconcileRelationships(repos, idMaps, warnings, {
      wardrobeItemIds: buildImportedWardrobeItemIdMap(data.documents ?? [], idMaps),
    });

    // Wardrobe pictures. After reconciliation: the character must already
    // point at the vault the bundle carried, whose blobs hold the bytes and
    // whose Wardrobe/*.md the item update writes back to.
    if (data.characters && data.characters.length > 0) {
      await importWardrobeItemImages(data.characters, idMaps, warnings);
    }

    // Item pictures (Inventory, Atlas, Disguises, Wardrobe) filed in the
    // stores this import wrote: each `imageFileId` follows its picture to the
    // link it landed at (`idMaps.storedFiles`).
    await repointImportedItemPictures(idMaps, warnings);

    // Store names: an imported vault arrives as "… (2)" when its name was
    // taken; name each live vault after its character and retire any vault
    // the import left unlinked (bug 186).
    try {
      const { reconcileStoreNames } = await import('@/lib/mount-index/reconcile-store-names');
      await reconcileStoreNames('qtap-import');
    } catch (error) {
      moduleLogger.warn('Failed to tidy document-store names after import', { error: getErrorMessage(error) });
      warnings.push(`Failed to tidy document-store names after import: ${publicErrorMessage(error)}`);
    }

    // Open-document rows from an older archive name their store by name;
    // point them at the store's id now that the names are settled.
    try {
      const { reconcileChatDocumentStores } = await import('@/lib/chat-documents/store-ref');
      await reconcileChatDocumentStores('qtap-import');
    } catch (error) {
      moduleLogger.warn('Failed to point imported open documents at their stores', { error: getErrorMessage(error) });
      warnings.push(`Failed to point imported open documents at their stores: ${publicErrorMessage(error)}`);
    }

    // Re-embed what we just inserted. Imported memories carry no vector, and
    // without this their semantic search stays broken until the next boot's
    // reconcile sweep runs.
    // Follow-up job scheduling, not an import decision: it neither reads the
    // destination to choose a branch nor writes user data, and it already
    // guards every call. Restore the ordinary degrade-and-log behaviour so the
    // import's strictness does not ride out into the job queue.
    await withRepositoryFallbacks(() =>
      enqueueImportedMemoryEmbeddings(userId, importedMemoryRefs, warnings)
    );
    // The same for the chats' own index, now that their seats name the
    // characters that are here.
    await queueRendersOfWrittenChats(idMaps);

    // Destination character IDs — for the `duplicate` strategy every value is a
    // freshly created character (see import-characters). The Salon "Summon from
    // Lore" flow reads these to select the character it just summoned.
    const importedCharacterIds = Array.from(idMaps.characters.values());
    countTagsMadeByName();

    moduleLogger.info('Import execution completed successfully', {
      userId,
      imported,
      skipped,
      warningCount: warnings.length,
      importedCharacterIdCount: importedCharacterIds.length,
    });

    return {
      success: true,
      imported,
      skipped,
      warnings,
      importedCharacterIds,
    };
  } catch (error) {
    const errorMessage =
      getErrorMessage(error);
    moduleLogger.error('Import execution failed', {
      userId,
      error: errorMessage,
    });

    countTagsMadeByName();
    // What landed before the failure stays, so it is made searchable too.
    await queueRendersOfWrittenChats(idMaps);

    return {
      success: false,
      imported,
      skipped,
      warnings: [
        ...warnings,
        ...unfinishedChatWarnings(
          data,
          freshChats.filter((chat) => idMaps.writtenChats.has(chat.id)),
          idMaps.writtenChatTitles,
          unattached,
          awaitingReplacement
        ),
        `Import failed: ${publicErrorMessage(error)}`,
      ],
      importedCharacterIds: Array.from(idMaps.characters.values()),
    };
  }
}
