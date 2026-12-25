/**
 * Import orchestrator: drive every entity importer in dependency order,
 * thread the shared id maps and warnings through them, run the inline
 * chat-sidecar imports (conversation annotations + Document Mode pane state),
 * and finish with a reconciliation pass.
 *
 * @module import/quilltap-import/execute
 */

import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import type { QuilltapExport, QuilltapExportCounts } from '@/lib/export/types';
import {
  type ImportOptions,
  type ImportResult,
  type IdMappingState,
  createIdMappingState,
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
  importMemories,
} from './import-entities';
import { importDocumentStores } from './import-document-stores';
import { buildImportedWardrobeItemIdMap, importWardrobeWear } from './import-wardrobe-wear';
import { importWardrobeHistory } from './import-wardrobe-history';
import { importAvatarTimeline } from './import-avatar-timeline';
import { importDisguiseTimeline } from './import-disguise-timeline';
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
import { reconcileCourierDeliveries, reconcileRelationships, remapChatInform } from './reconcile';
import { remapImportedMessageId } from './message-id-remap';
import type { ChatSceneClose, SceneScope } from '@/lib/schemas/history.types';
import { applyImportSelection } from './selection';
import { enqueueEmbeddingGenerate } from '@/lib/background-jobs/queue-service';
import { getDefaultEmbeddingProfile } from '@/lib/embedding/embedding-service';
import { scheduleRefit } from '@/lib/embedding/embedding-job-scheduler';
import {
  withStrictRepositoryFailures,
  withRepositoryFallbacks,
} from '@/lib/database/repositories/strict-failures';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

const moduleLogger = logger.child({ module: 'import:quilltap-import-service' });

export class PreserveIdsCollisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreserveIdsCollisionError';
  }
}

/**
 * Pre-scan every id the bundle would claim and check it against the live
 * instance, before a single write happens.
 *
 * Two modes (spec §3 / §6, F4):
 * - `refuse-on-collision` (default): any hit throws — no partial application.
 * - `skip-if-present` (rehydrate only): a hit *inside the rehydrate target* —
 *   the target character itself, its vault mount, rows inside that vault, its
 *   own memories — is recorded in `idMaps.preserveIdsSkips` for the importers
 *   to skip. A hit anywhere else still throws, atomically.
 */
async function preflightPreserveIds(
  data: ReturnType<typeof getExportData>,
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
  }> = [
    {
      kind: 'character',
      ids: (data.characters ?? []).map((character) => character.id),
      exists: async (id) => Boolean(await repos.characters.findById(id)),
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
      exists: async (id) => Boolean(await repos.projects.findById(id)),
    },
    {
      kind: 'group',
      ids: (data.groups ?? []).map((group) => group.id),
      exists: async (id) => Boolean(await repos.groups.findById(id)),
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
        return isTargetVault(link?.mountPointId);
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
        const message = `Preserve IDs collision for ${check.kind} ${id}`;
        warnings.push(message);
        throw new PreserveIdsCollisionError(message);
      }
      seenIds.set(id, check.kind);
    }
  }

  if (idMaps.preserveIdsSkips.size > 0) {
    moduleLogger.debug('Preserve IDs preflight sanctioned skip-if-present ids', {
      skipCount: idMaps.preserveIdsSkips.size,
    });
  }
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
 */
export async function executeImport(
  userId: string,
  exportData: QuilltapExport,
  options: ImportOptions
): Promise<ImportResult> {
  return withStrictRepositoryFailures(() => executeImportStrict(userId, exportData, options));
}

async function executeImportStrict(
  userId: string,
  exportData: QuilltapExport,
  options: ImportOptions
): Promise<ImportResult> {
  moduleLogger.info('Starting import execution', {
    userId,
    conflictStrategy: options.conflictStrategy,
    includeMemories: options.includeMemories,
    selectedKinds: options.selectedIds ? Object.keys(options.selectedIds) : [],
  });

  const repos = getRepositories();
  const globalRepos = getRepositories();
  const warnings: string[] = [];

  // Initialize ID mapping state
  const idMaps: IdMappingState = createIdMappingState();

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

  // Only what the preview's selection chose goes any further (#267).
  const data = applyImportSelection(getExportData(exportData), options.selectedIds);

  try {
    await preflightPreserveIds(data, options, repos, globalRepos, warnings, idMaps);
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
      importedCharacterIds: Array.from(idMaps.characters.values()),
    };
  }

  /**
   * Memories created by this import, collected so we can enqueue targeted
   * re-embedding once the whole import has settled. Imported memories always
   * arrive with a NULL embedding (see importMemories).
   */
  let importedMemoryRefs: Array<{ id: string; characterId: string }> = [];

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
        warnings
      );
      imported.characters = counts.imported;
      skipped.characters = counts.skipped;
    }

    // 7. Chats
    if (data.chats && data.chats.length > 0) {
      const counts = await importChats(
        data.chats,
        options,
        idMaps,
        repos,
        warnings
      );
      imported.chats = counts.imported;
      imported.messages = counts.messages;
      skipped.chats = counts.skipped;
    }

    // 7a–7b-ii. Chat sidecars. Each is inserted only for a chat whose row
    // this import wrote: a skipped chat keeps the sidecars it already has,
    // and inserting the bundle's again duplicated them on every re-import
    // (#193). An overwritten chat was removed with its sidecars, so it takes
    // the bundle's.
    const sidecarsOfWrittenChats = <S extends { chatId: string }>(rows: S[], noun: string): S[] => {
      const kept = rows.filter((row) => idMaps.writtenChats.has(row.chatId));
      if (kept.length < rows.length) {
        moduleLogger.debug('Left chat sidecars of chats this import did not write', {
          kind: noun,
          total: rows.length,
          kept: kept.length,
        });
      }
      return kept;
    };

    // 7a. Conversation annotations attached to imported chats. Remap chatId
    // through idMaps.chats, and sourceMessageId through idMaps.messages for a
    // chat whose message ids were reminted (bug 228).
    if (data.conversationAnnotations && data.conversationAnnotations.length > 0) {
      const globalRepos = getRepositories();
      let annotationsImported = 0;
      for (const annotation of sidecarsOfWrittenChats(data.conversationAnnotations, 'conversation annotation')) {
        const remappedChatId = idMaps.chats.get(annotation.chatId) ?? annotation.chatId;
        try {
          const { id, createdAt, updatedAt, ...annotationData } = annotation;
          await globalRepos.conversationAnnotations.create({
            ...annotationData,
            chatId: remappedChatId,
            ...(annotation.sourceMessageId && {
              sourceMessageId: remapImportedMessageId(idMaps, annotation.chatId, annotation.sourceMessageId),
            }),
          });
          annotationsImported++;
        } catch (error) {
          moduleLogger.warn('Failed to import conversation annotation', { error: getErrorMessage(error) });
          warnings.push(
            `Failed to import conversation annotation: ${
              publicErrorMessage(error)
            }`
          );
        }
      }
      imported.conversationAnnotations = annotationsImported;
    }

    // 7b-ii. Inform rows (`chat_informs`), consumed ones included — a consumed
    //    row is what lets a swipe of the turn that consumed it re-apply the
    //    same passage in this instance.
    //
    //    Must follow both the chat *and* its messages: the row points at a
    //    chat participant, at the Host record message documenting the post,
    //    and (when consumed) at the assistant message that carried it. Every
    //    one of those is verified before a row is written — an inform aimed at
    //    a seat that is not here would sit pending forever, and a record
    //    pointer into empty space is a transcript lie. `remapChatInform` owns
    //    that judgement; here we only gather the sets it checks against.
    /** Source inform id → the id it was created under here. */
    const informIds = new Map<string, string>();
    if (data.chatInforms && data.chatInforms.length > 0) {
      const globalRepos = getRepositories();
      /** Per destination chat: the seats and the message ids it actually has. */
      const knownByChatId = new Map<
        string,
        { participantIds: Set<string>; messageIds: Set<string> }
      >();

      const knownFor = async (chatId: string) => {
        const cached = knownByChatId.get(chatId);
        if (cached) return cached;
        const participantIds = new Set<string>();
        const messageIds = new Set<string>();
        try {
          const chat = await repos.chats.findById(chatId);
          for (const participant of chat?.participants ?? []) {
            if (participant.id) participantIds.add(participant.id);
          }
          const events = await repos.chats.getMessages(chatId);
          for (const event of events) {
            const id = (event as { id?: string }).id;
            if (id) messageIds.add(id);
          }
        } catch (error) {
          moduleLogger.warn('Failed to read chat while importing informs', {
            chatId,
            error: getErrorMessage(error),
          });
        }
        const known = { participantIds, messageIds };
        knownByChatId.set(chatId, known);
        return known;
      };

      let informsImported = 0;
      let informsDropped = 0;
      for (const inform of sidecarsOfWrittenChats(data.chatInforms, 'inform')) {
        const remappedChatId = idMaps.chats.get(inform.chatId) ?? inform.chatId;
        const result = remapChatInform(inform, idMaps, await knownFor(remappedChatId));

        if (!result.ok) {
          informsDropped++;
          warnings.push(`Dropped an imported inform: ${result.reason}`);
          moduleLogger.warn('Dropped imported inform with an unresolvable reference', {
            informId: inform.id,
            chatId: remappedChatId,
            reason: result.reason,
          });
          continue;
        }

        if (result.consumedByMessageIdCleared) {
          moduleLogger.warn('Imported inform lost its consumedByMessageId', {
            informId: inform.id,
            chatId: remappedChatId,
            consumedByMessageId: inform.consumedByMessageId,
          });
        }

        try {
          const created = await globalRepos.chatInforms.create(result.data);
          informIds.set(inform.id, created.id);
          informsImported++;
        } catch (error) {
          informsDropped++;
          moduleLogger.warn('Failed to import an inform', { error: getErrorMessage(error) });
          warnings.push(
            `Failed to import inform: ${
              publicErrorMessage(error)
            }`
          );
        }
      }

      imported.chatInforms = informsImported;
      moduleLogger.debug('Imported chat informs', {
        total: data.chatInforms.length,
        imported: informsImported,
        dropped: informsDropped,
      });
    }

    // A waiting Courier message names the informs its bundle carried, by their
    // source ids. Run even with no informs in the bundle, so that an id naming
    // nothing here is dropped.
    await reconcileCourierDeliveries(data.chats ?? [], idMaps, informIds, repos, warnings);

    // 7b-iii. Scene closes (`chat_scene_closes`). After the chat and its
    //    messages: a close points at the message it closed through and each
    //    item at its range. A pointer that did not land is kept (the close's
    //    `throughAt` places it); a witness or a scope whose character, group
    //    or project is not here is dropped from the item. The close keeps its
    //    id when it is free; a taken id gets a new one, recorded in
    //    `idMaps.sceneCloses`, which the memory import (step 8) remaps
    //    `sceneCloseId` through.
    if (data.chatSceneCloses && data.chatSceneCloses.length > 0) {
      const globalRepos = getRepositories();
      let closesImported = 0;
      const remapMessage = (chatId: string, messageId: string | null | undefined) =>
        messageId ? remapImportedMessageId(idMaps, chatId, messageId) ?? messageId : messageId ?? null;
      for (const close of sidecarsOfWrittenChats(data.chatSceneCloses, 'scene close')) {
        const chatId = idMaps.chats.get(close.chatId) ?? close.chatId;
        const record = (close.record ?? []).map((item) => ({
          ...item,
          firstMessageId: remapMessage(close.chatId, item.firstMessageId),
          lastMessageId: remapMessage(close.chatId, item.lastMessageId),
          witnessCharacterIds: (item.witnessCharacterIds ?? [])
            .map((id) => idMaps.characters.get(id) ?? id),
          scopes: (item.scopes ?? []).flatMap((scope): SceneScope[] => {
            if (scope.kind === 'general') return [scope];
            const mapped = scope.kind === 'group' ? idMaps.groups.get(scope.id) : idMaps.projects.get(scope.id);
            return mapped ? [{ kind: scope.kind, id: mapped }] : [];
          }),
        }));
        const row: Omit<ChatSceneClose, 'id' | 'createdAt' | 'updatedAt'> = {
          chatId,
          seq: close.seq,
          kind: close.kind,
          throughMessageId: remapMessage(close.chatId, close.throughMessageId) ?? close.throughMessageId,
          throughAt: close.throughAt,
          title: close.title ?? '',
          record,
        };
        try {
          const taken = await globalRepos.chatSceneCloses.findById(close.id);
          const created = await globalRepos.chatSceneCloses.create(row, taken ? undefined : { id: close.id });
          idMaps.sceneCloses.set(close.id, created.id);
          if (created.id !== close.id) {
            moduleLogger.debug('Scene close id was taken; imported under a new id', { sourceId: close.id, id: created.id });
          }
          closesImported++;
        } catch (error) {
          moduleLogger.warn('Failed to import a scene close', { error: getErrorMessage(error) });
          warnings.push(`Failed to import a scene close: ${publicErrorMessage(error)}`);
        }
      }
      imported.chatSceneCloses = closesImported;
      moduleLogger.debug('Imported scene closes', { total: data.chatSceneCloses.length, imported: closesImported });
    }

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
    }

    // 7c-ii. Chat documents (Document Mode pane state). After the document
    //    stores, because a row names its store by id and that id is remapped
    //    through idMaps.mountPoints, which only the store import fills. A store
    //    this archive does not carry keeps its id (it may be this instance's
    //    own). A row from an older archive names its store by name; it is kept
    //    as written and pointed at the store's id by the reconcile that follows
    //    the import. Path and scope survive without remapping.
    if (data.chatDocuments && data.chatDocuments.length > 0) {
      const globalRepos = getRepositories();
      let chatDocsImported = 0;
      for (const cd of sidecarsOfWrittenChats(data.chatDocuments, 'chat document')) {
        const remappedChatId = idMaps.chats.get(cd.chatId) ?? cd.chatId;
        try {
          const { id, createdAt, updatedAt, ...cdData } = cd;
          await globalRepos.chatDocuments.create({
            ...cdData,
            chatId: remappedChatId,
            mountPoint: cd.mountPoint ? idMaps.mountPoints.get(cd.mountPoint) ?? cd.mountPoint : cd.mountPoint,
          });
          chatDocsImported++;
        } catch (error) {
          moduleLogger.warn('Failed to import a chat document', { error: getErrorMessage(error) });
          warnings.push(
            `Failed to import chat document: ${
              publicErrorMessage(error)
            }`
          );
        }
      }
      imported.chatDocuments = chatDocsImported;
    }

    // 7d. Group character membership and linked document stores. A member or
    // store resolves to the row this import gave it, else to the instance's
    // own row of that id — a groups-only bundle carries neither characters nor
    // stores (#200). Anything still unresolved is named, never dropped quietly.
    if (data.groups && data.groups.length > 0) {
      const groupsData = data.groups as Array<{
        id: string;
        name?: string;
        officialMountPointId?: string | null;
        _memberCharacterIds?: string[];
        _linkedStoreMountPointIds?: string[];
      }>;
      const localCharacter = async (id: string) => ((await repos.characters.findById(id)) ? id : undefined);
      const localStore = async (id: string) => ((await globalRepos.docMountPoints.findById(id)) ? id : undefined);

      for (const groupExport of groupsData) {
        const remappedGroupId = idMaps.groups.get(groupExport.id) ?? groupExport.id;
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

    // 7f. Outfit history. After the chats and characters (whose id maps it
    //    reads) and the wardrobe phases (whose item-id map remaps the slots).
    //    A timeline already live on this instance is never merged into.
    if (data.wardrobeHistory && data.wardrobeHistory.length > 0) {
      try {
        imported.wardrobeHistory = await importWardrobeHistory(
          sidecarsOfWrittenChats(data.wardrobeHistory, 'outfit history'),
          data.documents ?? [],
          idMaps,
          warnings
        );
      } catch (error) {
        const msg = getErrorMessage(error);
        warnings.push(`Failed to import the outfit history: ${publicErrorMessage(error)}`);
        moduleLogger.warn('Failed to import outfit history', {
          rowCount: data.wardrobeHistory.length,
          error: msg,
        });
      }
    }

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
        data.libraryFiles ?? []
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

    // 7g. Avatar timeline. After the chats, characters and document stores
    //    (whose id maps it reads). A timeline already live is never merged into.
    if (data.avatarTimeline && data.avatarTimeline.length > 0) {
      try {
        imported.avatarTimeline = await importAvatarTimeline(
          sidecarsOfWrittenChats(data.avatarTimeline, 'avatar timeline'),
          idMaps,
          warnings
        );
      } catch (error) {
        const msg = getErrorMessage(error);
        warnings.push(`Failed to import the avatar timeline: ${publicErrorMessage(error)}`);
        moduleLogger.warn('Failed to import avatar timeline', {
          rowCount: data.avatarTimeline.length,
          error: msg,
        });
      }
    }

    // 7h. Disguise ledger. After the chats (with their seats and messages),
    //    characters and document stores, whose id maps it reads. A seat that
    //    already has a ledger here is never merged into.
    if (data.disguiseTimeline && data.disguiseTimeline.length > 0) {
      try {
        imported.disguiseTimeline = await importDisguiseTimeline(
          sidecarsOfWrittenChats(data.disguiseTimeline, 'disguise ledger'),
          idMaps,
          repos,
          warnings
        );
      } catch (error) {
        const msg = getErrorMessage(error);
        warnings.push(`Failed to import the disguise ledger: ${publicErrorMessage(error)}`);
        moduleLogger.warn('Failed to import disguise ledger', {
          rowCount: data.disguiseTimeline.length,
          error: msg,
        });
      }
    }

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

    // Destination character IDs — for the `duplicate` strategy every value is a
    // freshly created character (see import-characters). The Salon "Summon from
    // Lore" flow reads these to select the character it just summoned.
    const importedCharacterIds = Array.from(idMaps.characters.values());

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

    return {
      success: false,
      imported,
      skipped,
      warnings: [
        ...warnings,
        `Import failed: ${publicErrorMessage(error)}`,
      ],
      importedCharacterIds: Array.from(idMaps.characters.values()),
    };
  }
}
