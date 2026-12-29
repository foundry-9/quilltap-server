/**
 * Backup Service
 *
 * Creates complete user data backups by collecting all user data from the database
 * and file storage, then packaging it into a ZIP archive on disk using shell `zip`.
 * No in-memory zip operations — files are staged in a temp directory and compressed
 * by the `zip` binary to avoid OOM in memory-constrained VMs.
 */

import { readOwnedCharacters, readOwnedProjects, readOwnedGroups, readAllLlmLogs, unreadableStoreWarning, unreadableRowsWarning } from './owned-rows';
import { cleanupDir } from './restore/archive';
import { loadBundleCursors, withBundleCursorFields } from '@/lib/memory/extraction/cursor-bundle';
import { execFile } from 'child_process';
import { childProcessEnv } from '@/lib/process/child-env';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { logger } from '@/lib/logger';
import { redactPluginConfigSecrets } from '@/lib/plugins/config-secrets';
import { blobToFloat32 } from '@/lib/embedding/float32-conversion';
import { getRepositories } from '@/lib/repositories/factory';
import { listArchiveBundles, readArchiveBundleBytes, serializeArchiveSidecar, archiveBundleKey, archiveSidecarKey, type ArchiveBundleSidecar } from '@/lib/characters/archive-bundles';
import { getFilesDir, getNpmPluginsDir, getThemesDir } from '@/lib/paths';
import { listLegacyProjectFiles, LEGACY_PROJECT_FILES_JSON } from './legacy-project-files';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { dumpInstanceSettingRowsSync } from '@/lib/instance-settings/raw-sync';
import { runBackupCheckpoint } from '@/lib/database/backends/sqlite/protection';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { runLLMLogsBackupCheckpoint } from '@/lib/database/backends/sqlite/llm-logs-protection';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import { runMountIndexBackupCheckpoint } from '@/lib/database/backends/sqlite/mount-index-protection';
import { DatabaseUnavailableError, isUnreadableError } from '@/lib/database/repository-errors';
import type {
  BackupManifest,
  BackupData,
  ChatWithMessages,
  InstanceSettingRow,
  SerializedConversationChunk,
  SerializedDocMountChunk,
} from './types';
import type { DocMountBlobMetadata } from '@/lib/schemas/mount-index.types';
import type { LLMLog } from '@/lib/schemas/llm-log.types';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { readUnprovenLegacyWardrobe } from '@/migrations/lib/legacy-wardrobe-rows';
import { getErrorMessage } from '@/lib/error-utils';
import packageJson from '@/package.json';
import { BackupGaps } from './unread-parts';
import { countChatMessages } from './chat-rows';
import { recordedRowRepairs } from './row-repairs';

const execFileAsync = promisify(execFile);

// Read from package.json itself: npm sets `npm_package_version` only in a
// process it started, and `node server.js` is not one.
const APP_VERSION = packageJson.version;

const moduleLogger = logger.child({ module: 'backup:backup-service' });

/**
 * Encode a Float32Array embedding as a plain number array so it survives
 * JSON serialisation. The schemas accept number[] on the way back in and
 * rehydrate as Float32Array.
 */
function encodeEmbedding(
  embedding: Float32Array | number[] | Buffer | null | undefined
): number[] | null {
  if (embedding == null) return null;
  if (embedding instanceof Float32Array) return Array.from(embedding);
  if (Array.isArray(embedding)) return [...embedding];
  if (embedding instanceof Buffer) {
    // Header-aware decode: handles both legacy raw Float32 blobs and the
    // self-describing quantized format.
    return Array.from(blobToFloat32(embedding));
  }
  return null;
}

/** What a table holds, as a warning names it. */
const TABLE_CONTENTS: Record<string, string> = {
  llm_logs: 'the LLM logs',
  instance_settings: 'the instance-wide settings',
  wardrobe_items: 'the wardrobe items of an older version of Quilltap that may be in no vault yet',
  doc_mount_points: 'the list of document stores',
  doc_mount_folders: 'the folders of the document stores',
  doc_mount_files: 'the list of stored files',
  doc_mount_file_links: 'the places of the stored files',
  doc_mount_documents: 'the text of the stored documents',
  doc_mount_blobs: 'the stored pictures, PDFs and other files',
  doc_mount_chunks: 'the search data of the document stores',
};

/**
 * Turn a failed read into what the backup says of it. A table that was never
 * made holds nothing (an instance without a document store); any other failure
 * leaves the backup short, and `gaps` says so: the manifest carries it, and
 * so does the answer to whoever asked for the backup.
 */
function noteUnreadTable(table: string, error: unknown, gaps: BackupGaps): void {
  const message = getErrorMessage(error);
  if (/no such table/i.test(message)) {
    moduleLogger.debug('Table not provisioned; nothing to back up from it', { table });
    return;
  }
  moduleLogger.error('Could not read a table for the backup', { table, error: message });
  const contents = TABLE_CONTENTS[table] ?? `the table "${table}"`;
  gaps.unreadPart(
    `Not in this backup, because it could not be read: ${contents}. Restoring the backup in replace mode would remove that for good`,
    { kind: 'table', name: table, contents },
  );
}

/**
 * Dump every row of a mount-index-database table. Returns [] when the table
 * was never made: backups remain useful even on instances that never
 * provisioned a document store. A table that could not be read is [] too, and
 * an entry in `gaps`.
 */
function dumpMountIndexTable<T = Record<string, unknown>>(table: string, gaps: BackupGaps): T[] {
  if (isMountIndexDegraded()) return []; // said once, by collectUserData
  const db = getRawMountIndexDatabase();
  if (!db) return [];
  try {
    return db.prepare(`SELECT * FROM "${table}"`).all() as T[];
  } catch (error) {
    noteUnreadTable(table, error, gaps);
    return [];
  }
}

/**
 * Snapshot every instance_settings row from the main quilltap database.
 * Returns [] if the table is missing (very old databases pre-dating the
 * instance_settings provisioning migration).
 */
function dumpInstanceSettings(gaps: BackupGaps): InstanceSettingRow[] {
  try {
    return dumpInstanceSettingRowsSync() ?? [];
  } catch (error) {
    noteUnreadTable('instance_settings', error, gaps);
    return [];
  }
}

/**
 * Every LLM log. One that no longer validates cannot be carried, and `gaps`
 * says how many there are. When the logs cannot be read to the end, or their
 * database is not open, the backup is made without them and `gaps` says so.
 */
async function collectLlmLogs(gaps: BackupGaps): Promise<LLMLog[]> {
  try {
    const { rows, skipped } = await readAllLlmLogs();
    gaps.unreadPart(unreadableRowsWarning('LLM log', skipped), {
      kind: 'rows',
      name: 'llm_logs',
      count: skipped,
      contents: `${skipped} LLM log${skipped === 1 ? '' : 's'}`,
    });
    return rows;
  } catch (error) {
    if (!isUnreadableError(error)) throw error;
    noteUnreadTable('llm_logs', error, gaps);
    return [];
  }
}

/** Titles named in the manifest before the rest is only counted. */
const WARDROBE_TITLES_NAMED = 20;

/**
 * Wardrobe items live in document stores (`Wardrobe/*.md`), which the backup
 * carries as documents. An upgrade that has not finished can still hold some
 * only in the retired `wardrobe_items` table, which a replace restore empties:
 * those a restore can put into a vault are carried as rows, and the others are
 * named in `gaps`. Usually empty.
 */
function collectUnprovenWardrobe(gaps: BackupGaps): WardrobeItem[] {
  try {
    const { restorable, homeless } = readUnprovenLegacyWardrobe(isMountIndexDegraded() ? null : getRawMountIndexDatabase());
    moduleLogger.debug('Checked the retired wardrobe table for the backup', { carried: restorable.length, homeless: homeless.length });
    if (homeless.length > 0) {
      const more = homeless.length - WARDROBE_TITLES_NAMED;
      const titles = homeless.slice(0, WARDROBE_TITLES_NAMED).map((title) => `"${title}"`).join(', ') + (more > 0 ? ` and ${more} more` : '');
      const items = `${homeless.length} wardrobe item${homeless.length === 1 ? '' : 's'}`;
      const [are, them] = homeless.length === 1 ? ['is', 'it'] : ['are', 'them'];
      gaps.unreadPart(
        `${items} from an older version of Quilltap ${are} in no character's vault and ${are} not in this backup: ${titles}. Restoring it in replace mode will remove ${them} for good`,
        { kind: 'rows', name: 'wardrobe_items', count: homeless.length, contents: `${items} from an older version that ${are} in no character's vault (${titles})` },
      );
    }
    return restorable;
  } catch (error) {
    noteUnreadTable('wardrobe_items', error, gaps);
    return [];
  }
}

/**
 * Every doc-mount blob row without its bytes. The bytes are read one blob at a
 * time while they are staged ({@link readDocMountBlobBytes}).
 */
function listDocMountBlobs(gaps: BackupGaps): DocMountBlobMetadata[] {
  if (isMountIndexDegraded()) return [];
  const db = getRawMountIndexDatabase();
  if (!db) return [];
  try {
    return db.prepare(
      `SELECT id, fileId, sha256, sizeBytes, storedMimeType, createdAt, updatedAt FROM "doc_mount_blobs"`
    ).all() as DocMountBlobMetadata[];
  } catch (error) {
    noteUnreadTable('doc_mount_blobs', error, gaps);
    return [];
  }
}

/** One blob's bytes, or null when the row has gone since it was listed. Throws when it cannot be read. */
function readDocMountBlobBytes(id: string): Buffer | null {
  const db = getRawMountIndexDatabase();
  if (!db) throw new DatabaseUnavailableError('Mount index database not initialized');
  const row = db.prepare(`SELECT data FROM "doc_mount_blobs" WHERE id = ?`).get(id) as { data: Buffer | Uint8Array } | undefined;
  if (!row) return null;
  return row.data instanceof Buffer ? row.data : Buffer.from(row.data);
}

/**
 * Collects all user data from database repositories.
 *
 * @param options.compact Do not read the derived search tables a compact
 *   backup leaves out (see {@link compactBackupData}). A table that is not
 *   read cannot be recorded as unread, so damage to one neither marks the
 *   backup incomplete nor stops it (#1013).
 */
async function collectUserData(
  options?: { compact?: boolean }
): Promise<{ data: Omit<BackupData, 'manifest'>; gaps: BackupGaps }> {
  const repos = getRepositories();
  const globalRepos = getRepositories();
  const compact = options?.compact ?? false;
  if (compact) {
    moduleLogger.debug('Compact backup: derived search tables not read', {
      skipped: ['conversation_chunks', 'tfidf_vocabularies', 'embedding_status', 'doc_mount_chunks'],
    });
  }

  const gaps = new BackupGaps();

  // Collect all entities in parallel
  const [
    ownedCharacters,
    chatMetadatas,
    tags,
    connectionProfiles,
    imageProfiles,
    embeddingProfiles,
    archiveBundleSidecars,
    promptTemplates,
    roleplayTemplates,
    providerModels,
    ownedProjects,
    ownedGroups,
    llmLogs,
    pluginConfigs,
  ] = await Promise.all([
    // Raw rows laid under the hydrated ones: a character, project or group
    // whose store cannot be read is still backed up, as its bare row, with
    // its memories (#202).
    readOwnedCharacters(),
    repos.chats.findAll(),
    repos.tags.findAll(),
    repos.connections.findAll(),
    repos.imageProfiles.findAll(),
    repos.embeddingProfiles.findAll(),
    // Character archive bundles, by their sidecars (refactor 4.17 Phase 11:
    // no `files` rows; the backup writes no files.json).
    listArchiveBundles(),
    // Get user-created templates (excludes built-in templates)
    globalRepos.promptTemplates.findUserCreated(),
    globalRepos.roleplayTemplates.findUserCreated(),
    // Get provider models
    globalRepos.providerModels.findAll(),
    // Get projects
    readOwnedProjects(),
    // Groups (hydrated from each group's official document store, like projects)
    readOwnedGroups(),
    // Every LLM log, not the newest 10,000 (#202)
    collectLlmLogs(gaps),
    // Get plugin configurations
    globalRepos.pluginConfigs.findAll(),
  ]);
  const characters = ownedCharacters.rows;
  const projects = ownedProjects.rows;
  const groups = ownedGroups.rows;
  for (const [name, { unreadable }] of [
    ['character', ownedCharacters],
    ['project', ownedProjects],
    ['group', ownedGroups],
  ] as const) {
    gaps.unreadPart(unreadableStoreWarning(name, unreadable), {
      kind: 'owner-store',
      name,
      count: unreadable.length,
      contents: `the document stores of ${unreadable.length} ${name}${unreadable.length === 1 ? '' : 's'}`,
    });
  }

  // Each bundle travels at its own key under files/, beside its sidecar.
  const archiveBundles = archiveBundleSidecars.map((sidecar: ArchiveBundleSidecar) => ({
    sidecar,
    bytesKeys: [archiveBundleKey(sidecar.id)],
  }));
  // The legacy files/<projectId>/ directory of each project that names no
  // official store: live for the doc tools, and described by no row since
  // the files table's retirement (4.19), so listed from disk.
  const legacyProjectFiles = await listLegacyProjectFiles(projects.map((project) => project.id));
  // Collect the transcript of each chat: its messages, and its system events
  // (what each background task spent), which the restore replays beside them.
  // The fold passes' cursors for every chat, in one read.
  const bundleCursors = await loadBundleCursors();
  const chats: ChatWithMessages[] = await Promise.all(
    chatMetadatas.map(async (chat) => {
      const messages = await repos.chats.getMessages(chat.id);
      // The fold passes' cursors ride on the chat under their legacy field names.
      return {
        ...(await withBundleCursorFields(chat, bundleCursors)),
        messages,
      } as ChatWithMessages;
    })
  );
  moduleLogger.debug('Collected chat transcripts for backup', {
    chats: chats.length,
    systemEvents: chats.reduce((sum, chat) => sum + chat.messages.filter((event) => event.type === 'system').length, 0),
  });

  // Collect memories for all characters
  const memoriesArrays = await Promise.all(
    characters.map((char) => repos.memories.findByCharacterId(char.id))
  );
  // A repository-read memory carries its embedding as a Float32Array, which
  // JSON.stringify writes as an index-keyed object that MemorySchema refuses
  // on restore (bug 181). Encode it as number[] like the chunk embeddings.
  const memories = memoriesArrays.flat().map((memory) => ({
    ...memory,
    embedding: encodeEmbedding(memory.embedding ?? null),
  }));

  // Collect character plugin data for all characters
  const characterPluginDataArrays = await Promise.all(
    characters.map((char) => globalRepos.characterPluginData.findByCharacterId(char.id))
  );
  const characterPluginData = characterPluginDataArrays.flat();

  // Collect conversation annotations for all user's chats
  const conversationAnnotationsArrays = await Promise.all(
    chatMetadatas.map((chat) => globalRepos.conversationAnnotations.findByChatId(chat.id))
  );
  const conversationAnnotations = conversationAnnotationsArrays.flat();

  // Collect chat documents (Document Mode state) for every user chat.
  const chatDocumentsArrays = await Promise.all(
    chatMetadatas.map((chat) => globalRepos.chatDocuments.findByChatId(chat.id))
  );
  const chatDocuments = chatDocumentsArrays.flat();

  // Collect Inform rows for every user chat, consumed ones included — a
  // consumed row is what lets a swipe of the turn that consumed it re-apply
  // the same passage once the instance is restored.
  const chatInformsArrays = await Promise.all(
    chatMetadatas.map((chat) => globalRepos.chatInforms.findByChatId(chat.id))
  );
  const chatInforms = chatInformsArrays.flat();

  // Running histories, their sweep cursors and filings, and the scene-close
  // ledger. The cursors must travel, or a restored instance would sweep the
  // same messages again.
  const [histories, historySweepCursors, historyFilings, chatSceneCloses] = await Promise.all([
    globalRepos.histories.findAllOrThrow(),
    globalRepos.historySweepCursors.findAllOrThrow(),
    globalRepos.historyFilings.findAllOrThrow(),
    globalRepos.chatSceneCloses.findAllOrThrow(),
  ]);

  // Collect conversation chunks for every user chat, encoding embeddings as
  // number arrays so they survive JSON. Chunks include the embedding so the
  // restored instance does not have to re-embed an entire chat history.
  const conversationChunksArrays = compact ? [] : await Promise.all(
    chatMetadatas.map((chat) => globalRepos.conversationChunks.findByChatId(chat.id))
  );
  const conversationChunks: SerializedConversationChunk[] = conversationChunksArrays.flat().map((chunk) => ({
    id: chunk.id,
    chatId: chunk.chatId,
    interchangeIndex: chunk.interchangeIndex,
    content: chunk.content,
    participantNames: chunk.participantNames ?? [],
    messageIds: chunk.messageIds ?? [],
    embedding: encodeEmbedding(chunk.embedding ?? null),
    createdAt: chunk.createdAt,
    updatedAt: chunk.updatedAt,
  }));

  // No vector index to dump: a memory's vector rides on its own row
  // (`memories.embedding`, written above as number[]), and the in-process
  // index is rebuilt from the rows on first use.

  // TF-IDF vocabularies for BUILTIN embedding profiles. Cheap to dump and
  // means BUILTIN search keeps working after restore without a refit.
  const tfidfVocabularies = compact ? [] : await globalRepos.tfidfVocabularies.findAll();

  // Per-entity embedding sync flags. These are status records; restoring them
  // tells the background queue not to redo work that was already complete.
  const embeddingStatus = compact ? [] : await globalRepos.embeddingStatus.findAll();

  // Global text replacement rules (no userId). Ordinary user content — the
  // master switch (chat_settings.textReplacementsEnabled) is already backed
  // up, so the rules must come along too or a restore re-enables the feature
  // with zero rules.
  const textReplacementRules = await globalRepos.textReplacementRules.list();

  // The wardrobe wear ledger. Global (single-user per instance, no userId),
  // so the whole table is the user's. Keyed by item id with no FK — items are
  // vault files, which travel with the document-store tables below.
  const wardrobeWear = await globalRepos.wardrobeWear.findAll();
  moduleLogger.debug('Collected wardrobe wear ledger for backup', { rowCount: wardrobeWear.length });

  // The outfit history: every timeline in every chat, cursor included.
  const wardrobeHistory = await globalRepos.wardrobeHistory.findAll();
  moduleLogger.debug('Collected outfit history for backup', { rowCount: wardrobeHistory.length });

  // The Salon avatar timeline: every chat's dated avatars per character.
  const avatarTimeline = await globalRepos.avatarTimeline.findAll();
  moduleLogger.debug('Collected avatar timeline for backup', { rowCount: avatarTimeline.length });

  // The disguise ledger: every seat's wearings in every chat.
  // A row that no longer validates cannot be carried; the manifest says so,
  // since a replace-mode restore clears the table and the row is gone for good.
  const everyDisguiseRow = await globalRepos.disguiseTimeline.readEvery();
  const disguiseTimeline = everyDisguiseRow.rows;
  const ledgerSkipped = everyDisguiseRow.skipped.length;
  moduleLogger.debug('Collected disguise ledger for backup', { rowCount: disguiseTimeline.length, skipped: ledgerSkipped });
  gaps.unreadPart(unreadableRowsWarning('disguise ledger row', ledgerSkipped), {
    kind: 'rows',
    name: 'chat_disguise_timeline',
    count: ledgerSkipped,
    contents: `${ledgerSkipped} disguise ledger row${ledgerSkipped === 1 ? '' : 's'}`,
  });

  // Held mail: instance-wide letters waiting for a disguise to be worn.
  const everyLetter = await globalRepos.heldMail.readEvery();
  const heldMail = everyLetter.rows;
  const heldMailSkipped = everyLetter.skipped.length;
  moduleLogger.debug('Collected held mail for backup', { rowCount: heldMail.length, skipped: heldMailSkipped });
  gaps.unreadPart(unreadableRowsWarning('held letter', heldMailSkipped), {
    kind: 'rows',
    name: 'held_mail',
    count: heldMailSkipped,
    contents: `${heldMailSkipped} held letter${heldMailSkipped === 1 ? '' : 's'}`,
  });

  // The Log: instance-wide lines in the LLM logs database (no userId), so the
  // whole table is the user's. Empty while the logs DB is degraded.
  const logEntries = await globalRepos.logEntries.findAllEntries();
  moduleLogger.debug('Collected Log entries for backup', { rowCount: logEntries.length });

  if (isMountIndexDegraded()) {
    gaps.unreadPart(
      'The document stores could not be opened, so no store, document or stored picture is in this backup; restoring it in replace mode would remove them for good',
      { kind: 'mount-index', contents: 'the document stores, with every document and stored picture in them' },
    );
  }
  // Read in one stretch with the stores below, so an item is in one of the two.
  const wardrobeItems = collectUnprovenWardrobe(gaps);

  // Scriptorium / document store tables live in a separate mount-index
  // database. We dump them with raw SELECTs because most repositories don't
  // expose a "give me everything" helper, and bulk export wants the latter.
  const docMountPoints = dumpMountIndexTable<import('@/lib/schemas/mount-index.types').DocMountPoint>('doc_mount_points', gaps);
  const docMountFolders = dumpMountIndexTable<import('@/lib/schemas/mount-index.types').DocMountFolder>('doc_mount_folders', gaps);
  const docMountFiles = dumpMountIndexTable<import('@/lib/schemas/mount-index.types').DocMountFile>('doc_mount_files', gaps);
  const docMountFileLinks = dumpMountIndexTable<import('@/lib/schemas/mount-index.types').DocMountFileLink>('doc_mount_file_links', gaps);
  const docMountDocuments = dumpMountIndexTable<import('@/lib/schemas/mount-index.types').DocMountDocument>('doc_mount_documents', gaps);
  const projectDocMountLinks = dumpMountIndexTable<import('@/lib/schemas/mount-index.types').ProjectDocMountLink>('project_doc_mount_links', gaps);
  // Group join tables live alongside the project link table in the mount-index
  // DB. group_doc_mount_links holds a group's *additional* linked stores (the
  // official store is recorded on the group row as officialMountPointId);
  // group_character_members is the group↔character membership.
  const groupDocMountLinks = dumpMountIndexTable<import('@/lib/schemas/mount-index.types').GroupDocMountLink>('group_doc_mount_links', gaps);
  const groupCharacterMembers = dumpMountIndexTable<import('@/lib/schemas/mount-index.types').GroupCharacterMember>('group_character_members', gaps);
  // Retired files.id → link (refactor 4.17 Phase 4). Permanent, so it travels
  // with the store's links; restore puts it back as it was.
  const docMountLinkAliases = dumpMountIndexTable<import('@/lib/schemas/mount-index.types').DocMountLinkAlias>('doc_mount_link_aliases', gaps);
  // What a files row knew, beside its link (refactor 4.17 Phase 7): meta and
  // subjects travel with the links; restore puts them back as they were.
  // `tags` stays the JSON text SQLite holds; the reader parses it.
  const docMountLinkMeta = dumpMountIndexTable<import('@/lib/schemas/mount-index.types').DocMountLinkMeta>('doc_mount_link_meta', gaps);
  const docMountLinkSubjects = dumpMountIndexTable<import('@/lib/schemas/mount-index.types').DocMountLinkSubject>('doc_mount_link_subjects', gaps);
  // Chunk embeddings are BLOBs in SQLite; the raw rows come back with Buffer
  // values for the embedding column. Normalise into number[] so JSON can hold
  // them without base64 plumbing.
  const docMountChunkRows = compact ? [] : dumpMountIndexTable<Record<string, unknown> & {
    id: string;
    linkId: string;
    mountPointId: string;
    chunkIndex: number;
    content: string;
    tokenCount: number;
    headingContext: string | null;
    embedding: Buffer | null;
    createdAt: string;
    updatedAt: string;
  }>('doc_mount_chunks', gaps);
  const docMountChunks: SerializedDocMountChunk[] = docMountChunkRows.map((row) => ({
    id: row.id,
    linkId: row.linkId,
    mountPointId: row.mountPointId,
    chunkIndex: row.chunkIndex,
    content: row.content,
    tokenCount: row.tokenCount,
    headingContext: row.headingContext ?? null,
    embedding: encodeEmbedding(row.embedding ?? null),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));

  // Blob metadata is collected here; the bytes are staged to disk below in
  // createBackup() so we don't carry every PDF/image in memory.
  const docMountBlobs = listDocMountBlobs(gaps);

  // Snapshot instance_settings: the instance-wide preferences (folded from
  // the chat_settings row in 4.17, so no chat-settings.json is written), the
  // settings, and the mount-point routing keys (Lantern backgrounds, Quilltap
  // Uploads, General) without which the restored instance would re-provision
  // new mount points and break every reference held by chats/projects.
  const instanceSettings = dumpInstanceSettings(gaps);

  // Strip encrypted API key data from connection profiles for security
  // API keys are encrypted with user-specific keys and can't be restored to another account
  const sanitizedConnectionProfiles = connectionProfiles.map((profile) => ({
    ...profile,
    // Keep apiKeyId reference but note that actual keys aren't backed up
  }));

  // Plugin config secrets (password-typed or `secret` fields) are left out of
  // backups, as API keys are; `_redactedKeys` tells the restore what to ask
  // the operator to re-enter.
  const sanitizedPluginConfigs = pluginConfigs.map((config) => {
    const { config: safeConfig, redactedKeys } = redactPluginConfigSecrets(config.pluginName, config.config);
    return {
      ...config,
      config: safeConfig,
      ...(redactedKeys.length > 0 && { _redactedKeys: redactedKeys }),
    };
  });

  const data = {
    characters,
    chats,
    tags,
    connectionProfiles: sanitizedConnectionProfiles,
    imageProfiles,
    embeddingProfiles,
    memories,
    archiveBundles,
    legacyProjectFiles,
    promptTemplates,
    roleplayTemplates,
    providerModels,
    projects,
    groups,
    llmLogs,
    pluginConfigs: sanitizedPluginConfigs,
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
  return { data, gaps };
}

/**
 * Counts npm-installed plugins in the plugins/npm directory
 */
function countNpmPlugins(): number {
  try {
    const npmPluginsDir = getNpmPluginsDir();
    if (!fs.existsSync(npmPluginsDir)) {
      return 0;
    }
    // Count directories in plugins/npm (each directory is a plugin)
    const entries = fs.readdirSync(npmPluginsDir, { withFileTypes: true });
    return entries.filter(entry => entry.isDirectory()).length;
  } catch (error) {
    moduleLogger.warn('Failed to count npm plugins', {
      error: getErrorMessage(error),
    });
    return 0;
  }
}

/**
 * Counts user-installed theme bundles in the themes directory
 */
function countUserInstalledThemes(): number {
  try {
    const themesDir = getThemesDir();
    if (!fs.existsSync(themesDir)) {
      return 0;
    }
    // Count subdirectories (each is a theme bundle), excluding .cache
    const entries = fs.readdirSync(themesDir, { withFileTypes: true });
    return entries.filter(entry => entry.isDirectory() && entry.name !== '.cache').length;
  } catch (error) {
    moduleLogger.warn('Failed to count user-installed themes', {
      error: getErrorMessage(error),
    });
    return 0;
  }
}

/**
 * Creates a backup manifest with entity counts
 */
function createManifest(
  userId: string,
  data: Omit<BackupData, 'manifest'>,
  options?: { compact?: boolean }
): BackupManifest {
  const rowRepairs = recordedRowRepairs();
  const totalMessages = data.chats.reduce((sum, chat) => sum + countChatMessages(chat.messages), 0);

  return {
    version: '1.0',
    backupFormat: 5,
    createdAt: new Date().toISOString(),
    userId,
    appVersion: APP_VERSION,
    characterPluginDataDecoded: true,
    ...(rowRepairs && { rowRepairs }),
    ...(options?.compact && { compact: true }),
    counts: {
      characters: data.characters.length,
      chats: data.chats.length,
      messages: totalMessages,
      tags: data.tags.length,
      connectionProfiles: data.connectionProfiles.length,
      imageProfiles: data.imageProfiles.length,
      embeddingProfiles: data.embeddingProfiles.length,
      memories: data.memories.length,
      archiveBundles: data.archiveBundles?.length || 0,
      legacyProjectFiles: data.legacyProjectFiles?.length || 0,
      promptTemplates: data.promptTemplates.length,
      roleplayTemplates: data.roleplayTemplates.length,
      providerModels: data.providerModels.length,
      projects: data.projects.length,
      groups: data.groups?.length || 0,
      llmLogs: data.llmLogs.length,
      pluginConfigs: data.pluginConfigs?.length || 0,
      wardrobeItems: data.wardrobeItems?.length || 0,
      npmPlugins: countNpmPlugins(),
      characterPluginData: data.characterPluginData?.length || 0,
      conversationAnnotations: data.conversationAnnotations?.length || 0,
      userInstalledThemes: countUserInstalledThemes(),
      chatDocuments: data.chatDocuments?.length || 0,
      chatInforms: data.chatInforms?.length || 0,
      histories: data.histories?.length || 0,
      historySweepCursors: data.historySweepCursors?.length || 0,
      historyFilings: data.historyFilings?.length || 0,
      chatSceneCloses: data.chatSceneCloses?.length || 0,
      instanceSettings: data.instanceSettings?.length || 0,
      embeddingStatus: data.embeddingStatus?.length || 0,
      conversationChunks: data.conversationChunks?.length || 0,
      tfidfVocabularies: data.tfidfVocabularies?.length || 0,
      docMountPoints: data.docMountPoints?.length || 0,
      docMountFolders: data.docMountFolders?.length || 0,
      docMountFiles: data.docMountFiles?.length || 0,
      docMountFileLinks: data.docMountFileLinks?.length || 0,
      docMountChunks: data.docMountChunks?.length || 0,
      docMountDocuments: data.docMountDocuments?.length || 0,
      docMountBlobs: data.docMountBlobs?.length || 0,
      projectDocMountLinks: data.projectDocMountLinks?.length || 0,
      groupDocMountLinks: data.groupDocMountLinks?.length || 0,
      groupCharacterMembers: data.groupCharacterMembers?.length || 0,
      docMountLinkAliases: data.docMountLinkAliases?.length || 0,
      docMountLinkMeta: data.docMountLinkMeta?.length || 0,
      docMountLinkSubjects: data.docMountLinkSubjects?.length || 0,
      textReplacementRules: data.textReplacementRules?.length || 0,
      wardrobeWear: data.wardrobeWear?.length || 0,
      wardrobeHistory: data.wardrobeHistory?.length || 0,
      avatarTimeline: data.avatarTimeline?.length || 0,
      disguiseTimeline: data.disguiseTimeline?.length || 0,
      heldMail: data.heldMail?.length || 0,
      logEntries: data.logEntries?.length || 0,
    },
  };
}

/**
 * Writes a JSON file to the staging directory.
 * Use only for small objects (e.g. the manifest); use writeJsonArrayFile for
 * potentially large arrays so the encoded string never exceeds V8's max-string limit.
 */
async function writeJsonFile(filePath: string, data: unknown): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  await fs.promises.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
}

/**
 * Streams an array to disk as pretty-printed JSON, encoding one element at a time.
 *
 * Why: JSON.stringify returns a single string, and V8 caps strings at ~512 MB. With
 * full-history llm_logs and chat_messages, the combined backup payload can exceed
 * that limit and throw `RangeError: Invalid string length`. Streaming keeps each
 * stringify call bounded to one row.
 */
async function writeJsonArrayFile<T>(filePath: string, items: readonly T[]): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const out = fs.createWriteStream(filePath, { encoding: 'utf8' });

  async function* chunks(): AsyncGenerator<string> {
    if (items.length === 0) {
      yield '[]\n';
      return;
    }
    yield '[\n';
    for (let i = 0; i < items.length; i++) {
      const json = JSON.stringify(items[i], null, 2);
      const indented = json.split('\n').map((line) => '  ' + line).join('\n');
      yield i === items.length - 1 ? indented + '\n' : indented + ',\n';
    }
    yield ']\n';
  }

  await pipeline(Readable.from(chunks()), out);
}

/**
 * Strip every embedding-derived payload out of a collected backup.
 *
 * Full fidelity remains the default for a reason: a backup restores the
 * *same* instance, so its vectors are valid on arrival, and re-embedding a
 * whole corpus costs real money and time at exactly the moment the user is
 * recovering from something. Compact is for users whose constraint is archive
 * size instead — search is rebuilt after restore rather than carried.
 *
 * `llmLogs` are untouched: compact is about embeddings, not logs (the
 * existing 10k cap already bounds them).
 */
function compactBackupData(
  data: Omit<BackupData, 'manifest'>
): Omit<BackupData, 'manifest'> {
  return {
    ...data,
    // Memories keep every word; only the vector goes.
    memories: data.memories.map((memory) => ({ ...memory, embedding: null })),
    // Wholly derived collections — regenerable from the content above. For a
    // compact backup collectUserData does not read them in the first place, so
    // they are empty already; this is the statement of what compact drops.
    conversationChunks: [],
    tfidfVocabularies: [],
    embeddingStatus: [],
    docMountChunks: [],
  };
}

/**
 * Creates a complete backup as a ZIP file on disk.
 *
 * Stages all data in a temp directory and shells out to `zip -r` to create
 * the archive. At no point is more than one user file buffer in memory.
 *
 * @param options.compact Drop embeddings and every derived embedding table
 *   (see {@link compactBackupData}). Off by default — full fidelity is the
 *   documented behaviour and the safer one.
 * @returns The path to the zip file on disk and the backup manifest
 */
export async function createBackup(
  userId: string,
  options?: { compact?: boolean }
): Promise<{
  zipPath: string;
  manifest: BackupManifest;
}> {
  moduleLogger.info('Starting backup creation', { userId, compact: options?.compact ?? false });

  // Flush WAL to ensure logical backup reads consistent data
  const rawDb = getRawDatabase();
  if (rawDb) {
    runBackupCheckpoint(rawDb);
  }

  // Also checkpoint the LLM logs database
  const rawLLMLogsDb = getRawLLMLogsDatabase();
  if (rawLLMLogsDb) {
    runLLMLogsBackupCheckpoint(rawLLMLogsDb);
  }

  // And the mount-index database, which now flows into the backup.
  const rawMountIndexDb = getRawMountIndexDatabase();
  if (rawMountIndexDb) {
    runMountIndexBackupCheckpoint(rawMountIndexDb);
  }

  // Collect all user data
  const { data: collected, gaps } = await collectUserData(options);
  const data = options?.compact ? compactBackupData(collected) : collected;
  const manifest = createManifest(userId, data, options);
  if (options?.compact) {
    moduleLogger.debug('Compact backup — embeddings and derived tables omitted', {
      userId,
      memories: data.memories.length,
    });
  }

  // Create temp directory for staging
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'quilltap-backup-'));
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const folderName = `quilltap-backup-${timestamp}`;
  const stagingDir = path.join(tempDir, folderName);

  moduleLogger.debug('Created staging directory', { tempDir, folderName });

  try {
    // Create staging directory structure
    await fs.promises.mkdir(path.join(stagingDir, 'data'), { recursive: true });

    // Write data files sequentially, streaming each array element to disk so the
    // encoded payload (especially llm_logs and chat_messages) never exceeds V8's
    // ~512 MB max-string limit.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'characters.json'), data.characters);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'chats.json'), data.chats);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'tags.json'), data.tags);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'connection-profiles.json'), data.connectionProfiles);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'image-profiles.json'), data.imageProfiles);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'embedding-profiles.json'), data.embeddingProfiles);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'memories.json'), data.memories);
    // files.json is no longer written (4.19): a stored file is its
    // document-store link, carried by the doc-mount tables below, and an
    // archived character's bundle travels under files/<id>/ with its sidecar.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'prompt-templates.json'), data.promptTemplates);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'roleplay-templates.json'), data.roleplayTemplates);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'provider-models.json'), data.providerModels);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'projects.json'), data.projects);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'groups.json'), data.groups || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'llm-logs.json'), data.llmLogs);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'plugin-configs.json'), data.pluginConfigs || []);
    // folders.json is no longer written: the legacy folders table was dropped
    // in 4.17. Restore ignores the file in older backups.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'wardrobe-items.json'), data.wardrobeItems || []);
    // outfit-presets.json is no longer written; pre-rework presets are folded into composite
    // wardrobe items at restore time for back-compat with older backups.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'character-plugin-data.json'), data.characterPluginData || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'conversation-annotations.json'), data.conversationAnnotations || []);

    // Format-3 additions (older restorers will simply skip these missing files).
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'chat-documents.json'), data.chatDocuments || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'instance-settings.json'), data.instanceSettings || []);

    // Inform rows (4.10). Optional on the way back in, like every file above,
    // so an older restorer simply does not see it.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'chat-informs.json'), data.chatInforms || []);
    // Running histories and scene closes (4.19). Optional on the way back in.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'histories.json'), data.histories || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'history-sweep-cursors.json'), data.historySweepCursors || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'history-filings.json'), data.historyFilings || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'chat-scene-closes.json'), data.chatSceneCloses || []);
    // Derived embedding collections. A compact backup omits the files
    // outright rather than writing empty arrays — the restore reader treats
    // all of these as optional (`readJsonArrayFileOptional`), so an absent
    // file and an empty one behave identically on the way back in, and the
    // absent one is what makes the archive small.
    if (!options?.compact) {
      await writeJsonArrayFile(path.join(stagingDir, 'data', 'embedding-status.json'), data.embeddingStatus || []);
      await writeJsonArrayFile(path.join(stagingDir, 'data', 'conversation-chunks.json'), data.conversationChunks || []);
      await writeJsonArrayFile(path.join(stagingDir, 'data', 'tfidf-vocabularies.json'), data.tfidfVocabularies || []);
    }
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'doc-mount-points.json'), data.docMountPoints || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'doc-mount-folders.json'), data.docMountFolders || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'doc-mount-files.json'), data.docMountFiles || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'doc-mount-file-links.json'), data.docMountFileLinks || []);
    if (!options?.compact) {
      await writeJsonArrayFile(path.join(stagingDir, 'data', 'doc-mount-chunks.json'), data.docMountChunks || []);
    }
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'doc-mount-documents.json'), data.docMountDocuments || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'doc-mount-blobs.json'), data.docMountBlobs || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'project-doc-mount-links.json'), data.projectDocMountLinks || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'group-doc-mount-links.json'), data.groupDocMountLinks || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'group-character-members.json'), data.groupCharacterMembers || []);
    // Link aliases (4.17). Optional on the way back in, so an older restorer
    // simply does not see it.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'doc-mount-link-aliases.json'), data.docMountLinkAliases || []);
    // Link meta and subjects (4.18). Optional on the way back in, so an older
    // restorer simply does not see them.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'doc-mount-link-meta.json'), data.docMountLinkMeta || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'doc-mount-link-subjects.json'), data.docMountLinkSubjects || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'text-replacement-rules.json'), data.textReplacementRules || []);
    // Wear ledger (4.11). Optional on the way back in, so an older restorer
    // simply does not see it.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'wardrobe-wear.json'), data.wardrobeWear || []);
    // Outfit history (4.11). Optional on the way back in, like the wear ledger.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'wardrobe-history.json'), data.wardrobeHistory || []);
    // Salon avatar timeline. Optional on the way back in, like the outfit history.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'avatar-timeline.json'), data.avatarTimeline || []);
    // Disguise ledger and held mail. Optional on the way back in, like the avatar timeline.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'disguise-timeline.json'), data.disguiseTimeline || []);
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'held-mail.json'), data.heldMail || []);
    // The Log (4.11). Optional on the way back in, like the wear ledger.
    await writeJsonArrayFile(path.join(stagingDir, 'data', 'log-entries.json'), data.logEntries || []);

    moduleLogger.debug('Wrote all JSON data files to staging directory');

    // Stage each character archive bundle and its sidecar, one at a time to
    // limit memory: files/<id>/character-archive.qtap and files/<id>/bundle.json.
    let archiveBundlesStaged = 0;
    for (const { sidecar } of data.archiveBundles ?? []) {
      try {
        const bytes = await readArchiveBundleBytes(sidecar.id);
        if (!bytes) {
          moduleLogger.warn('Archive bundle bytes are gone; leaving the bundle out of the backup', { archiveFileId: sidecar.id });
          continue;
        }
        const bundleDest = path.join(stagingDir, 'files', archiveBundleKey(sidecar.id));
        await fs.promises.mkdir(path.dirname(bundleDest), { recursive: true });
        await fs.promises.writeFile(bundleDest, bytes);
        await fs.promises.writeFile(path.join(stagingDir, 'files', archiveSidecarKey(sidecar.id)), serializeArchiveSidecar(sidecar), 'utf8');
        archiveBundlesStaged++;
      } catch (error) {
        moduleLogger.warn('Failed to stage an archive bundle for backup, skipping', {
          archiveFileId: sidecar.id,
          error: getErrorMessage(error),
        });
        // Continue with backup even if a bundle fails
      }
    }

    const bundlesLeftOut = (data.archiveBundles?.length ?? 0) - archiveBundlesStaged;
    if (bundlesLeftOut > 0) {
      const bundles = `${bundlesLeftOut} archived character bundle${bundlesLeftOut === 1 ? '' : 's'}`;
      gaps.unreadPart(
        `${bundles} could not be read and ${bundlesLeftOut === 1 ? 'is' : 'are'} not in this backup`,
        { kind: 'archive-bundles', count: bundlesLeftOut, contents: bundles },
      );
    }
    moduleLogger.debug('Staged archive bundles', { archiveBundlesStaged, totalBundles: data.archiveBundles?.length ?? 0 });

    // Stage the files of store-less projects' legacy directories at their own
    // paths, files/<projectId>/<relativePath>, copied one at a time, and list
    // the ones staged (a file that vanished or could not be read is left out
    // of the listing too, so the manifest counts what the archive holds).
    const legacyProjectFilesStaged: NonNullable<typeof data.legacyProjectFiles> = [];
    const filesDir = getFilesDir();
    for (const file of data.legacyProjectFiles ?? []) {
      try {
        const dest = path.join(stagingDir, 'files', file.bytesKey);
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        await fs.promises.copyFile(path.join(filesDir, file.bytesKey), dest);
        legacyProjectFilesStaged.push(file);
      } catch (error) {
        moduleLogger.warn('Failed to stage a legacy project file for backup, skipping', {
          projectId: file.projectId,
          relativePath: file.relativePath,
          error: getErrorMessage(error),
        });
      }
    }
    await writeJsonArrayFile(
      path.join(stagingDir, 'data', LEGACY_PROJECT_FILES_JSON),
      legacyProjectFilesStaged.map(({ projectId, relativePath, size }) => ({ projectId, relativePath, size })),
    );
    manifest.counts.legacyProjectFiles = legacyProjectFilesStaged.length;
    const legacyLeftOut = (data.legacyProjectFiles?.length ?? 0) - legacyProjectFilesStaged.length;
    if (legacyLeftOut > 0) {
      const files = `${legacyLeftOut} file${legacyLeftOut === 1 ? '' : 's'} in a project's own folder`;
      gaps.unreadPart(
        `${files} could not be read and ${legacyLeftOut === 1 ? 'is' : 'are'} not in this backup`,
        { kind: 'project-files', count: legacyLeftOut, contents: files },
      );
    }
    moduleLogger.debug('Staged legacy project files', {
      staged: legacyProjectFilesStaged.length,
      listed: data.legacyProjectFiles?.length ?? 0,
    });

    // Stage document-store blob bytes to disk, keyed by blob id. The
    // doc-mount-blobs.json metadata above is the index; the bytes are paired
    // with each metadata row at restore time by blob id. Streaming the rows
    // means we never hold more than one blob in memory.
    const listedBlobs = data.docMountBlobs ?? [];
    let blobsStaged = 0;
    if (listedBlobs.length > 0) {
      const blobsDir = path.join(stagingDir, 'mount-blobs');
      await fs.promises.mkdir(blobsDir, { recursive: true });
      let unread = 0;
      let gone = 0;
      for (const meta of listedBlobs) {
        let bytes: Buffer | null;
        try {
          bytes = readDocMountBlobBytes(meta.id);
        } catch (error) {
          moduleLogger.error('Could not read a stored file for the backup', {
            blobId: meta.id,
            sizeBytes: meta.sizeBytes,
            error: getErrorMessage(error),
          });
          unread++;
          continue;
        }
        if (!bytes) {
          moduleLogger.debug('A stored file was deleted while the backup was being made', { blobId: meta.id });
          gone++;
          continue;
        }
        // A file that cannot be written (a full disk) fails the backup.
        await fs.promises.writeFile(path.join(blobsDir, meta.id), bytes);
        blobsStaged++;
      }
      if (unread > 0) {
        const files = `${unread} stored picture${unread === 1 ? '' : 's'} or other file${unread === 1 ? '' : 's'}`;
        gaps.unreadPart(
          `${files} could not be read and ${unread === 1 ? 'is' : 'are'} not in this backup; restoring it in replace mode would remove ${unread === 1 ? 'it' : 'them'} for good`,
          { kind: 'stored-files', count: unread, contents: files },
        );
      }
      if (gone > 0) {
        gaps.note(`${gone} stored file${gone === 1 ? ' was' : 's were'} deleted while the backup was being made and ${gone === 1 ? 'is' : 'are'} not in it`);
      }
      manifest.counts.docMountBlobs = blobsStaged;
      moduleLogger.debug('Staged doc-mount blob bytes', { blobsStaged, totalBlobs: listedBlobs.length });
    }

    // Copy npm-installed plugins
    const npmPluginsDir = getNpmPluginsDir();
    if (fs.existsSync(npmPluginsDir)) {
      try {
        const pluginDirs = fs.readdirSync(npmPluginsDir, { withFileTypes: true });
        for (const entry of pluginDirs) {
          if (entry.isDirectory()) {
            const srcPath = path.join(npmPluginsDir, entry.name);
            const destPath = path.join(stagingDir, 'plugins', 'npm', entry.name);
            await fs.promises.cp(srcPath, destPath, { recursive: true });
            moduleLogger.debug('Added npm plugin to backup', { pluginName: entry.name });
          }
        }
      } catch (error) {
        moduleLogger.warn('Failed to add npm plugins to backup', {
          error: getErrorMessage(error),
        });
        // Continue with backup even if npm plugins fail
      }
    }

    // Copy user-installed theme bundles (excluding .cache directory)
    const themesDir = getThemesDir();
    if (fs.existsSync(themesDir)) {
      try {
        const themeEntries = fs.readdirSync(themesDir, { withFileTypes: true });
        for (const entry of themeEntries) {
          if (entry.isDirectory() && entry.name !== '.cache') {
            const srcPath = path.join(themesDir, entry.name);
            const destPath = path.join(stagingDir, 'themes', entry.name);
            await fs.promises.cp(srcPath, destPath, { recursive: true });
            moduleLogger.debug('Added theme bundle to backup', { themeId: entry.name });
          }
        }
        // Also copy the themes-index.json if it exists
        const indexPath = path.join(themesDir, 'themes-index.json');
        if (fs.existsSync(indexPath)) {
          await fs.promises.cp(indexPath, path.join(stagingDir, 'themes', 'themes-index.json'));
        }
      } catch (error) {
        moduleLogger.warn('Failed to add theme bundles to backup', {
          error: getErrorMessage(error),
        });
        // Continue with backup even if themes fail
      }
    }

    // Write manifest last (after all data is staged): only now is it known
    // everything the archive turned out not to hold.
    Object.assign(manifest, gaps.manifestFields());
    await writeJsonFile(path.join(stagingDir, 'manifest.json'), manifest);

    // Create the zip using shell `zip -r`
    const zipFilePath = path.join(tempDir, `${folderName}.zip`);

    moduleLogger.debug('Running shell zip command', { cwd: tempDir, folderName });

    await execFileAsync('zip', ['-r', zipFilePath, folderName], {
      cwd: tempDir,
      env: childProcessEnv(),
      maxBuffer: 10 * 1024 * 1024, // 10MB for zip stdout (progress output)
    });

    // The folder is its owner's alone (mkdtemp); so is the file, should it be moved.
    await fs.promises.chmod(zipFilePath, 0o600);

    // Clean up the staging folder (keep only the zip)
    await cleanupDir(stagingDir);

    // Get final zip size for logging
    const zipStat = await fs.promises.stat(zipFilePath);

    moduleLogger.info('Backup creation completed', {
      userId,
      zipPath: zipFilePath,
      zipSize: zipStat.size,
      manifest,
    });

    return { zipPath: zipFilePath, manifest };
  } catch (error) {
    // Clean up the entire temp dir on failure
    await cleanupDir(tempDir);
    throw error;
  }
}
