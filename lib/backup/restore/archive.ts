/**
 * Backup archive I/O: extract the ZIP to a temp dir with shell `unzip`, parse
 * every data file off disk (streaming the large arrays), and read individual
 * files/plugin dirs back out of the extracted tree. No in-memory zip handling,
 * so memory-constrained VMs don't OOM on a big archive.
 *
 * @module backup/restore/archive
 */

import { execFile } from 'child_process';
import { childProcessEnv } from '@/lib/process/child-env';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { logger } from '@/lib/logger';
import type {
  BackupManifest,
  BackupArchiveBundle,
  BackupData,
  ChatWithMessages,
  InstanceSettingRow,
  SerializedVectorEntry,
  SerializedConversationChunk,
  SerializedMemory,
  SerializedDocMountChunk,
} from '../types';
import type {
  Character,
  Tag,
  ConnectionProfile,
  ImageProfile,
  EmbeddingProfile,
  PromptTemplate,
  RoleplayTemplate,
  ProviderModel,
  Project,
  Group,
  LLMLog,
  PluginConfig,
  CharacterPluginData,
  ConversationAnnotation,
  TfidfVocabulary,
  EmbeddingStatus,
} from '@/lib/schemas/types';
import type { LegacyChatSettingsRow } from '@/lib/instance-settings/legacy-row';
import type { WardrobeItem, EquippedSlots } from '@/lib/schemas/wardrobe.types';
import type { ChatDocument } from '@/lib/schemas/chat-document.types';
import type { ChatInform } from '@/lib/schemas/chat-inform.types';
import type { History, HistorySweepCursor, HistoryFiling, ChatSceneClose } from '@/lib/schemas/history.types';
import type { WardrobeWearStatsRow } from '@/lib/schemas/wardrobe-wear.types';
import type { ChatWardrobeHistoryRow } from '@/lib/schemas/chat-wardrobe-history.types';
import type { ChatAvatarTimelineRow } from '@/lib/schemas/chat-avatar-timeline.types';
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types';
import type { HeldMailRow } from '@/lib/schemas/held-mail.types';
import type { LogEntry } from '@/lib/schemas/log-entry.types';
import type { TextReplacementRule } from '@/lib/schemas/text-replacement.types';
import type {
  DocMountPoint,
  DocMountFolder,
  DocMountFile,
  DocMountFileLink,
  DocMountDocument,
  DocMountBlobMetadata,
  ProjectDocMountLink,
  GroupDocMountLink,
  GroupCharacterMember,
  DocMountLinkAlias,
  DocMountLinkMeta,
  DocMountLinkSubject,
} from '@/lib/schemas/mount-index.types';
import {
  inspectBackupArchive,
  verifyExtractedTree,
  readArchiveFile,
} from './archive-guard';
import { isPathOutsideBaseError } from '@/lib/paths/resolve-inside';
import {
  readJsonFile,
  readJsonArrayFile,
  readJsonArrayFileOptional,
} from './json-stream';
import {
  type LegacyOutfitPreset,
  type LegacyEquippedSlots,
  dedupeAndOrderSlotTypes,
  orderedComponentIds,
  upgradeLegacyEquippedSlots,
} from './legacy-migrations';
import { getErrorMessage } from '@/lib/error-utils';
import { coerceDocMountLinkMetaRow } from './mount-index-coercion';
import { LEGACY_PROJECT_FILES_JSON, parseLegacyProjectFileEntry } from '../legacy-project-files';
import type { LegacyFileRow } from '@/lib/files/legacy-file-row';
import {
  ARCHIVE_BUNDLE_FILENAME,
  ARCHIVE_SIDECAR_FILENAME,
  archiveBundleKey,
  archiveSidecarFromLegacyRow,
  isArchiveBundleId,
  parseArchiveSidecar,
} from '@/lib/characters/archive-bundles';

const execFileAsync = promisify(execFile);

const moduleLogger = logger.child({ module: 'backup:restore-service' });

/**
 * Recursively removes a directory and all its contents
 */
export async function cleanupDir(dirPath: string): Promise<void> {
  try {
    await fs.promises.rm(dirPath, { recursive: true, force: true });
  } catch (error) {
    moduleLogger.warn('Failed to clean up temp directory', {
      dirPath,
      error: getErrorMessage(error),
    });
  }
}

/**
 * Extracts a backup ZIP to a temp directory using shell `unzip`
 * and finds the root folder name inside.
 *
 * @returns The extract directory path and the root folder name
 */
async function extractZipToTemp(zipPath: string): Promise<{ extractDir: string; rootFolder: string }> {
  const extractDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'quilltap-restore-'));

  // The archive is listed first: entry count, expanded size, entry names and
  // symlink entries are checked before anything touches the disk.
  try {
    await inspectBackupArchive(zipPath);
  } catch (error) {
    await cleanupDir(extractDir);
    throw error;
  }

  moduleLogger.debug('Extracting backup zip', { zipPath, extractDir });

  try {
    await execFileAsync('unzip', ['-o', '-q', zipPath, '-d', extractDir], {
      env: childProcessEnv(),
      maxBuffer: 10 * 1024 * 1024,
    });
    // The listing's sizes are the archive's own claim; the extracted tree is
    // measured for real and must hold no symbolic links.
    await verifyExtractedTree(extractDir);
  } catch (error) {
    await cleanupDir(extractDir);
    throw error;
  }

  // Find the root folder (quilltap-backup-{timestamp})
  const entries = await fs.promises.readdir(extractDir, { withFileTypes: true });
  const rootEntry = entries.find(
    (e) => e.isDirectory() && e.name.startsWith('quilltap-backup-')
  );

  if (!rootEntry) {
    // Check if manifest.json is directly in the extract dir (flat zip)
    try {
      await fs.promises.access(path.join(extractDir, 'manifest.json'));
      // Flat structure — the extractDir itself is the root
      return { extractDir, rootFolder: '' };
    } catch {
      await cleanupDir(extractDir);
      throw new Error('Invalid backup: no quilltap-backup-* folder or manifest.json found');
    }
  }

  return { extractDir, rootFolder: rootEntry.name };
}

/**
 * Parses a backup ZIP file by extracting to disk and reading JSON data files.
 *
 * @param zipPath - Path to the backup ZIP file on disk
 * @returns The parsed backup data and the extraction directory (caller must clean up)
 */
export async function parseBackupZip(zipPath: string): Promise<{ data: BackupData; extractDir: string; rootFolder: string }> {
  const { extractDir, rootFolder } = await extractZipToTemp(zipPath);
  const rootPath = rootFolder ? path.join(extractDir, rootFolder) : extractDir;

  try {
    // Read all data files from disk. Arrays go through readJsonArrayFile so a
    // multi-hundred-MB llm-logs.json doesn't blow past V8's max-string limit.
    const manifest = await readJsonFile<BackupManifest>(rootPath, 'manifest.json');
    const characters = await readJsonArrayFile<Character>(rootPath, 'data/characters.json');
    const chats = await readJsonArrayFile<ChatWithMessages>(rootPath, 'data/chats.json');
    // Back-compat: pre-rework backups stored each character's equippedOutfit slot
    // values as a single UUID-or-null. Upgrade them to the new array shape so the
    // standard restore path consumes a uniform structure.
    let chatsEquippedOutfitUpgraded = 0;
    for (const chat of chats) {
      const equipped = (chat as unknown as { equippedOutfit?: Record<string, LegacyEquippedSlots | EquippedSlots> | null })
        .equippedOutfit;
      if (equipped && typeof equipped === 'object') {
        let mutated = false;
        for (const [characterId, slots] of Object.entries(equipped)) {
          // If any slot is a string (rather than an array), it's the legacy shape.
          const looksLegacy =
            slots !== null &&
            typeof slots === 'object' &&
            (typeof (slots as Record<string, unknown>).top === 'string' ||
              typeof (slots as Record<string, unknown>).bottom === 'string' ||
              typeof (slots as Record<string, unknown>).footwear === 'string' ||
              typeof (slots as Record<string, unknown>).accessories === 'string' ||
              // Or null in any slot — old shape uses null where new shape uses [].
              (slots as Record<string, unknown>).top === null ||
              (slots as Record<string, unknown>).bottom === null ||
              (slots as Record<string, unknown>).footwear === null ||
              (slots as Record<string, unknown>).accessories === null);
          if (looksLegacy) {
            const upgraded = upgradeLegacyEquippedSlots(slots as LegacyEquippedSlots);
            if (upgraded) {
              equipped[characterId] = upgraded;
              mutated = true;
            }
          }
        }
        if (mutated) chatsEquippedOutfitUpgraded++;
      }
    }
    if (chatsEquippedOutfitUpgraded > 0) {
      moduleLogger.info('Upgraded legacy per-character equippedOutfit slot shape', {
        chatsTouched: chatsEquippedOutfitUpgraded,
      });
    }
    const tags = await readJsonArrayFile<Tag>(rootPath, 'data/tags.json');
    const connectionProfiles = await readJsonArrayFile<ConnectionProfile>(rootPath, 'data/connection-profiles.json');
    const imageProfiles = await readJsonArrayFile<ImageProfile>(rootPath, 'data/image-profiles.json');
    const embeddingProfiles = await readJsonArrayFile<EmbeddingProfile>(rootPath, 'data/embedding-profiles.json');
    const memories = await readJsonArrayFile<SerializedMemory>(rootPath, 'data/memories.json');
    // files.json: the rows of the retired `files` table, written by backups
    // made before 4.19 only (refactor 4.17 Phase 11). Read permanently; its
    // ARCHIVE rows become archive bundles and its BACKUP rows are ignored.
    const legacyFileRows = await readJsonArrayFileOptional<LegacyFileRow>(rootPath, 'data/files.json', []);
    const { files, archiveBundles } = await readFilesAndArchiveBundles(rootPath, legacyFileRows, manifest.backupFormat);
    // The legacy files/<projectId>/ directories of store-less projects (4.19
    // on); an older backup carried them as files.json rows. Entries that do
    // not describe a file under a project's directory are dropped.
    const legacyProjectFileEntries = await readJsonArrayFileOptional<unknown>(rootPath, `data/${LEGACY_PROJECT_FILES_JSON}`, []);
    const legacyProjectFiles = legacyProjectFileEntries
      .map(parseLegacyProjectFileEntry)
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    if (legacyProjectFiles.length < legacyProjectFileEntries.length) {
      moduleLogger.warn('Ignoring malformed legacy project file entries in the backup', {
        entries: legacyProjectFileEntries.length,
        kept: legacyProjectFiles.length,
      });
    }
    // Templates are optional for backwards compatibility with older backups
    const promptTemplates = await readJsonArrayFileOptional<PromptTemplate>(rootPath, 'data/prompt-templates.json', []);
    const roleplayTemplates = await readJsonArrayFileOptional<RoleplayTemplate>(rootPath, 'data/roleplay-templates.json', []);
    // Provider models are optional for backwards compatibility with older backups
    const providerModels = await readJsonArrayFileOptional<ProviderModel>(rootPath, 'data/provider-models.json', []);
    // Projects are optional for backwards compatibility with older backups
    const projects = await readJsonArrayFileOptional<Project>(rootPath, 'data/projects.json', []);
    // Groups (format-4) are optional so older backups still load.
    const groups = await readJsonArrayFileOptional<Group>(rootPath, 'data/groups.json', []);
    // LLM logs are optional for backwards compatibility with older backups
    const llmLogs = await readJsonArrayFileOptional<LLMLog>(rootPath, 'data/llm-logs.json', []);
    // Plugin configs are optional for backwards compatibility with older backups
    const pluginConfigs = await readJsonArrayFileOptional<PluginConfig>(rootPath, 'data/plugin-configs.json', []);
    // Chat settings are optional for backwards compatibility with older backups
    const chatSettings = await readJsonArrayFileOptional<LegacyChatSettingsRow>(rootPath, 'data/chat-settings.json', []);
    // Backups before 4.17 carry data/folders.json, the rows of the legacy
    // folders table, which has since been dropped. Accepted and ignored.
    if (fs.existsSync(path.join(rootPath, 'data', 'folders.json'))) {
      moduleLogger.debug('Ignoring the legacy folders.json in this backup', { rootFolder });
    }
    // Wardrobe items are optional for backwards compatibility
    let wardrobeItems = await readJsonArrayFileOptional<WardrobeItem>(rootPath, 'data/wardrobe-items.json', []);
    // Back-compat: pre-rework backups stored outfit presets as a separate entity in
    // data/outfit-presets.json. New backups never write that file, but we still
    // read it from older archives and fold each preset into a composite WardrobeItem
    // so the standard wardrobe-restore path picks them up. We preserve the
    // original preset id as the new composite's id; any pre-rework reference
    // (chats, exports) stays valid.
    const legacyOutfitPresets = await readJsonArrayFileOptional<LegacyOutfitPreset>(
      rootPath,
      'data/outfit-presets.json',
      []
    );
    if (legacyOutfitPresets.length > 0) {
      const foldedComposites: WardrobeItem[] = legacyOutfitPresets.map((preset) => ({
        id: preset.id,
        characterId: preset.characterId,
        title: preset.name,
        description: preset.description,
        types: dedupeAndOrderSlotTypes(preset.slots),
        componentItemIds: orderedComponentIds(preset.slots),
        appropriateness: null,
        isDefault: false,
        // Legacy presets were worn as a whole outfit, so preserve replace semantics.
        replace: true,
        migratedFromClothingRecordId: null,
        archivedAt: null,
        folder: '',
        createdAt: preset.createdAt,
        updatedAt: preset.updatedAt,
      }));
      moduleLogger.info('Folded legacy outfit presets into composite wardrobe items', {
        legacyPresetCount: legacyOutfitPresets.length,
        existingWardrobeItemCount: wardrobeItems.length,
      });
      wardrobeItems = [...wardrobeItems, ...foldedComposites];
    }
    // Character plugin data and conversation annotations are optional for backwards compatibility
    const characterPluginData = await readJsonArrayFileOptional<CharacterPluginData>(rootPath, 'data/character-plugin-data.json', []);
    const conversationAnnotations = await readJsonArrayFileOptional<ConversationAnnotation>(rootPath, 'data/conversation-annotations.json', []);

    // Format-3 additions (optional so older backups still load).
    const chatDocuments = await readJsonArrayFileOptional<ChatDocument>(rootPath, 'data/chat-documents.json', []);
    // Inform rows (4.10) — optional, so a pre-4.10 archive just has none.
    const chatInforms = await readJsonArrayFileOptional<ChatInform>(rootPath, 'data/chat-informs.json', []);
    // Running histories and scene closes (4.19) — optional, so an older archive just has none.
    const histories = await readJsonArrayFileOptional<History>(rootPath, 'data/histories.json', []);
    const historySweepCursors = await readJsonArrayFileOptional<HistorySweepCursor>(rootPath, 'data/history-sweep-cursors.json', []);
    const historyFilings = await readJsonArrayFileOptional<HistoryFiling>(rootPath, 'data/history-filings.json', []);
    const chatSceneCloses = await readJsonArrayFileOptional<ChatSceneClose>(rootPath, 'data/chat-scene-closes.json', []);
    const instanceSettings = await readJsonArrayFileOptional<InstanceSettingRow>(rootPath, 'data/instance-settings.json', []);
    const embeddingStatus = await readJsonArrayFileOptional<EmbeddingStatus>(rootPath, 'data/embedding-status.json', []);
    const conversationChunks = await readJsonArrayFileOptional<SerializedConversationChunk>(rootPath, 'data/conversation-chunks.json', []);
    const tfidfVocabularies = await readJsonArrayFileOptional<TfidfVocabulary>(rootPath, 'data/tfidf-vocabularies.json', []);
    // Legacy (pre-Phase-B archives): the retired vector mirror, read only to
    // backfill a memory that arrived without an embedding. Its per-character
    // metas file is ignored.
    const vectorEntries = await readJsonArrayFileOptional<SerializedVectorEntry>(rootPath, 'data/vector-entries.json', []);
    const docMountPoints = await readJsonArrayFileOptional<DocMountPoint>(rootPath, 'data/doc-mount-points.json', []);
    const docMountFolders = await readJsonArrayFileOptional<DocMountFolder>(rootPath, 'data/doc-mount-folders.json', []);
    const docMountFiles = await readJsonArrayFileOptional<DocMountFile>(rootPath, 'data/doc-mount-files.json', []);
    const docMountFileLinks = await readJsonArrayFileOptional<DocMountFileLink>(rootPath, 'data/doc-mount-file-links.json', []);
    const docMountChunks = await readJsonArrayFileOptional<SerializedDocMountChunk>(rootPath, 'data/doc-mount-chunks.json', []);
    const docMountDocuments = await readJsonArrayFileOptional<DocMountDocument>(rootPath, 'data/doc-mount-documents.json', []);
    const docMountBlobs = await readJsonArrayFileOptional<DocMountBlobMetadata>(rootPath, 'data/doc-mount-blobs.json', []);
    const projectDocMountLinks = await readJsonArrayFileOptional<ProjectDocMountLink>(rootPath, 'data/project-doc-mount-links.json', []);
    const groupDocMountLinks = await readJsonArrayFileOptional<GroupDocMountLink>(rootPath, 'data/group-doc-mount-links.json', []);
    const groupCharacterMembers = await readJsonArrayFileOptional<GroupCharacterMember>(rootPath, 'data/group-character-members.json', []);
    // Link aliases (4.17) — optional, so an older archive just has none.
    const docMountLinkAliases = await readJsonArrayFileOptional<DocMountLinkAlias>(rootPath, 'data/doc-mount-link-aliases.json', []);
    // Link meta and subjects (4.18) — optional, so an older archive has none.
    // The meta's `tags` arrive as the JSON text SQLite held; parsed here, so a
    // new-account restore remaps them as an array.
    const docMountLinkMeta = (await readJsonArrayFileOptional<DocMountLinkMeta>(rootPath, 'data/doc-mount-link-meta.json', []))
      .map(coerceDocMountLinkMetaRow);
    const docMountLinkSubjects = await readJsonArrayFileOptional<DocMountLinkSubject>(rootPath, 'data/doc-mount-link-subjects.json', []);
    const textReplacementRules = await readJsonArrayFileOptional<TextReplacementRule>(rootPath, 'data/text-replacement-rules.json', []);
    // Wear ledger (4.11) — optional, so an older archive just has none.
    const wardrobeWear = await readJsonArrayFileOptional<WardrobeWearStatsRow>(rootPath, 'data/wardrobe-wear.json', []);
    // Outfit history (4.11) — optional, so an older archive just has none.
    const wardrobeHistory = await readJsonArrayFileOptional<ChatWardrobeHistoryRow>(rootPath, 'data/wardrobe-history.json', []);
    // Salon avatar timeline — optional, so an older archive just has none.
    const avatarTimeline = await readJsonArrayFileOptional<ChatAvatarTimelineRow>(rootPath, 'data/avatar-timeline.json', []);
    // Disguise ledger and held mail — optional, so an older archive just has none.
    const disguiseTimeline = await readJsonArrayFileOptional<ChatDisguiseTimelineRow>(rootPath, 'data/disguise-timeline.json', []);
    const heldMail = await readJsonArrayFileOptional<HeldMailRow>(rootPath, 'data/held-mail.json', []);
    const logEntries = await readJsonArrayFileOptional<LogEntry>(rootPath, 'data/log-entries.json', []);

    moduleLogger.info('Parsed backup ZIP', {
      version: manifest.version,
      createdAt: manifest.createdAt,
      counts: manifest.counts,
    });

    const data: BackupData = {
      manifest,
      characters,
      chats,
      tags,
      connectionProfiles,
      imageProfiles,
      embeddingProfiles,
      memories,
      ...(files.length > 0 ? { files } : {}),
      archiveBundles,
      ...(legacyProjectFiles.length > 0 ? { legacyProjectFiles } : {}),
      promptTemplates,
      roleplayTemplates,
      providerModels,
      projects,
      groups,
      llmLogs,
      pluginConfigs,
      chatSettings,
      wardrobeItems,
      characterPluginData,
      conversationAnnotations,
      chatDocuments,
      chatInforms,
      histories,
      historySweepCursors,
      historyFilings,
      chatSceneCloses,
      instanceSettings,
      embeddingStatus,
      conversationChunks,
      tfidfVocabularies,
      vectorEntries,
      docMountPoints,
      docMountFolders,
      docMountFiles,
      docMountFileLinks,
      docMountChunks,
      docMountDocuments,
      docMountBlobs,
      projectDocMountLinks,
      groupDocMountLinks,
      groupCharacterMembers,
      docMountLinkAliases,
      docMountLinkMeta,
      docMountLinkSubjects,
      textReplacementRules,
      wardrobeWear,
      wardrobeHistory,
      avatarTimeline,
      disguiseTimeline,
      heldMail,
      logEntries,
    };

    return { data, extractDir, rootFolder };
  } catch (error) {
    // Clean up on parse failure
    await cleanupDir(extractDir);
    throw error;
  }
}

/**
 * Split an older backup's `files.json` rows into the stored files restore
 * folds into links (every row but `ARCHIVE` and `BACKUP`) and the character
 * archive bundles; and add the bundles a 4.19 backup stages under
 * `files/<id>/` with their `bundle.json` sidecars. A sidecar wins over an
 * `ARCHIVE` row for the same id. `BACKUP` rows (a backup inside a backup)
 * are dropped with a debug count, as the backup service always left them out.
 */
async function readFilesAndArchiveBundles(
  rootPath: string,
  rows: LegacyFileRow[],
  backupFormat: number | undefined,
): Promise<{ files: LegacyFileRow[]; archiveBundles: BackupArchiveBundle[] }> {
  const bundles = new Map<string, BackupArchiveBundle>();
  const filesRoot = path.join(rootPath, 'files');

  // A 4.19 backup's bundles: files/<uuid>/bundle.json beside the bundle.
  let entries: fs.Dirent[] = [];
  try {
    entries = await fs.promises.readdir(filesRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  let unreadableSidecars = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !isArchiveBundleId(entry.name)) continue;
    let text: string;
    try {
      text = (await readArchiveFile(filesRoot, path.join(entry.name, ARCHIVE_SIDECAR_FILENAME))).toString('utf8');
    } catch {
      continue; // No sidecar: a directory of an older backup's ARCHIVE row, read below.
    }
    const sidecar = parseArchiveSidecar(text, `backup files/${entry.name}/${ARCHIVE_SIDECAR_FILENAME}`);
    if (!sidecar || sidecar.id !== entry.name) {
      unreadableSidecars++;
      continue;
    }
    bundles.set(sidecar.id, { sidecar, bytesKeys: [archiveBundleKey(sidecar.id)] });
  }

  const files: LegacyFileRow[] = [];
  let archiveRows = 0;
  let backupRows = 0;
  let malformedArchiveRows = 0;
  for (const row of rows) {
    if (row.category === 'BACKUP') {
      backupRows++;
      continue;
    }
    if (row.category !== 'ARCHIVE') {
      files.push(row);
      continue;
    }
    archiveRows++;
    if (bundles.has(row.id)) continue;
    try {
      const sidecar = archiveSidecarFromLegacyRow(row);
      // Where getFileFromExtractedBackup would look: the row's key (format 2
      // on), else the format-1 layout; then the bundle's own key.
      const bytesKeys = [
        ...((backupFormat ?? 1) >= 2 && row.storageKey ? [row.storageKey] : []),
        path.join(row.category, `${row.id}_${row.originalFilename}`),
        `${row.id}/${ARCHIVE_BUNDLE_FILENAME}`,
      ];
      bundles.set(row.id, { sidecar, bytesKeys: Array.from(new Set(bytesKeys)) });
    } catch (error) {
      malformedArchiveRows++;
      moduleLogger.warn('An ARCHIVE row in the backup does not describe a bundle; ignoring it', {
        fileId: row.id,
        error: getErrorMessage(error),
      });
    }
  }

  moduleLogger.debug('Read the backup\'s stored-file rows and archive bundles', {
    fileRows: rows.length,
    storedFileRows: files.length,
    archiveRows,
    malformedArchiveRows,
    backupRowsIgnored: backupRows,
    archiveBundles: bundles.size,
    unreadableSidecars,
  });
  return { files, archiveBundles: Array.from(bundles.values()) };
}

/**
 * The bytes of one archive bundle a backup carries: the first of its
 * `bytesKeys` that is a regular file inside the backup's `files/`. Null when
 * none is (or a key would leave the archive).
 */
export async function getArchiveBundleFromExtractedBackup(
  rootPath: string,
  bundle: BackupArchiveBundle,
): Promise<Buffer | null> {
  const filesRoot = path.join(rootPath, 'files');
  for (const key of bundle.bytesKeys) {
    try {
      return await readArchiveFile(filesRoot, key);
    } catch (error) {
      if (isPathOutsideBaseError(error)) {
        moduleLogger.warn('Refusing backup archive bundle path outside the archive', { archiveFileId: bundle.sidecar.id });
        return null;
      }
    }
  }
  moduleLogger.debug('Archive bundle bytes not found in the backup', { archiveFileId: bundle.sidecar.id, tried: bundle.bytesKeys });
  return null;
}

/**
 * Gets a file from the extracted backup directory by its metadata.
 * Returns the file contents as a Buffer, or null if not found.
 * Only one file is in memory at a time.
 */
export async function getFileFromExtractedBackup(
  rootPath: string,
  file: Pick<LegacyFileRow, 'id' | 'category' | 'originalFilename' | 'storageKey'>,
  backupFormat?: number
): Promise<Buffer | null> {
  // New format (backupFormat 2 and up): files stored by storageKey path.
  // The test is a floor, not an equality — the format number has been bumped
  // several times since this layout landed, and an `=== 2` check quietly
  // excluded every archive newer than the one it was written for, sending each
  // lookup down the pre-format-2 fallback that modern archives don't use.
  const usesStorageKeyLayout = (backupFormat ?? 1) >= 2 && Boolean(file.storageKey);
  const oldFormatRelPath = path.join('files', file.category, `${file.id}_${file.originalFilename}`);

  // Both layouts are built from files.json, so each read is resolved inside
  // the archive's files/ directory and must be a regular file.
  const filesRoot = path.join(rootPath, 'files');

  if (usesStorageKeyLayout) {
    try {
      return await readArchiveFile(filesRoot, file.storageKey!);
    } catch (error) {
      if (isPathOutsideBaseError(error)) {
        moduleLogger.warn('Refusing backup file path outside the archive', { fileId: file.id });
        return null;
      }
      // Fall through to old format as fallback
    }
  }

  // Old format (backupFormat: 1 or unset): files/{CATEGORY}/{fileId}_{originalFilename}
  try {
    return await readArchiveFile(filesRoot, path.join(file.category, `${file.id}_${file.originalFilename}`));
  } catch (error) {
    if (isPathOutsideBaseError(error)) {
      moduleLogger.warn('Refusing backup file path outside the archive', { fileId: file.id });
      return null;
    }
    moduleLogger.warn('File not found in extracted backup', {
      fileId: file.id,
      triedPaths: usesStorageKeyLayout
        ? [path.join('files', file.storageKey!), oldFormatRelPath]
        : [oldFormatRelPath],
    });
    return null;
  }
}
