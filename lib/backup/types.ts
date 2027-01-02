/**
 * Backup and Restore System Types
 *
 * Defines TypeScript interfaces and types for the backup/restore system,
 * supporting full user data exports and imports with version management.
 */

import type { BundleCursorFields } from '@/lib/memory/extraction/cursor-bundle.types';
import type { LegacyChatSettingsRow } from '@/lib/instance-settings/legacy-row';
import type {
  Character,
  ChatMetadata,
  Tag,
  ConnectionProfile,
  ImageProfile,
  EmbeddingProfile,
  Memory,
  ChatEvent,
  PromptTemplate,
  RoleplayTemplate,
  ProviderModel,
  Project,
  Group,
  LLMLog,
  PluginConfig,
  CharacterPluginData,
  ConversationAnnotation,
  ConversationChunk,
  TfidfVocabulary,
  EmbeddingStatus,
} from '@/lib/schemas/types';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import type { ChatDocument } from '@/lib/schemas/chat-document.types';
import type { ChatInform } from '@/lib/schemas/chat-inform.types';
import type { History, HistorySweepCursor, HistoryFiling, ChatSceneClose } from '@/lib/schemas/history.types';
import type { TextReplacementRule } from '@/lib/schemas/text-replacement.types';
import type { WardrobeWearStatsRow } from '@/lib/schemas/wardrobe-wear.types';
import type { ChatWardrobeHistoryRow } from '@/lib/schemas/chat-wardrobe-history.types';
import type { ChatAvatarTimelineRow } from '@/lib/schemas/chat-avatar-timeline.types';
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types';
import type { HeldMailRow } from '@/lib/schemas/held-mail.types';
import type { LogEntry } from '@/lib/schemas/log-entry.types';
import type {
  DocMountPoint,
  DocMountFolder,
  DocMountFile,
  DocMountFileLink,
  DocMountChunk,
  DocMountDocument,
  DocMountBlobMetadata,
  ProjectDocMountLink,
  GroupDocMountLink,
  GroupCharacterMember,
  DocMountLinkAlias,
  DocMountLinkMeta,
  DocMountLinkSubject,
} from '@/lib/schemas/mount-index.types';
import type { LegacyFileRow } from '@/lib/files/legacy-file-row';
import type { ArchiveBundleSidecar } from '@/lib/characters/archive-bundles';

/**
 * One file of a project's legacy directory, `files/<projectId>/`, that a
 * backup carries (4.19 on). A project that names no official document store
 * keeps its files there, and the doc tools read and write that directory as
 * the project's files (`resolveProjectPath`, `lib/doc-edit/path-resolver.ts`).
 * Before 4.19 the `files` rows the filesystem watcher made for them carried
 * them into backups; since the table's retirement (refactor 4.17 Phase 11)
 * the backup stages each one at its own path, `files/<projectId>/<relativePath>`,
 * and lists it in `data/legacy-project-files.json`
 * (`lib/backup/legacy-project-files.ts`).
 */
export interface BackupLegacyProjectFile {
  /** The project (remapped in a new-account restore). */
  projectId: string;
  /** Path below the project's directory, `/`-separated. */
  relativePath: string;
  /** Size in bytes when backed up. */
  size: number;
  /**
   * Where the bytes sit, relative to the backup's `files/` directory: the
   * backup's own path, never remapped.
   */
  bytesKey: string;
}

/**
 * One character archive bundle a backup carries: its sidecar and where its
 * encrypted bytes sit inside the backup's `files/` directory.
 *
 * A backup made from 4.19 on stages each bundle at
 * `files/<archiveFileId>/character-archive.qtap` beside its sidecar
 * `files/<archiveFileId>/bundle.json` (refactor 4.17 file identity §5.7 and
 * §5.9, Phase 11). An older backup described a bundle by an `ARCHIVE` row of
 * `data/files.json`; restore reads that row as the sidecar
 * (`archiveSidecarFromLegacyRow`) and the bytes from the row's key.
 */
export interface BackupArchiveBundle {
  /** The sidecar (its `id` remapped in a new-account restore). */
  sidecar: ArchiveBundleSidecar;
  /**
   * Paths relative to the backup's `files/` directory where the bytes may
   * be, tried in order. The backup's own paths: never remapped.
   */
  bytesKeys: string[];
}

/**
 * One instance_settings row, captured as a key/value pair. Backup serialisation
 * normalises the table contents into this shape — the underlying table has no
 * other columns worth preserving.
 */
export interface InstanceSettingRow {
  key: string;
  value: string;
}

/**
 * A row of the retired `vector_entries` mirror, as archives written before
 * Phase B of the memory refactor carry it in `data/vector-entries.json`. New
 * backups write no such file: a memory's vector rides on its own row. A
 * restore reads this only to give a memory that arrived without an embedding
 * the one its archive kept beside it.
 */
export interface SerializedVectorEntry {
  id: string;
  characterId: string;
  embedding: number[];
  createdAt: string;
}

/**
 * A memory whose embedding has been encoded as a plain number array so it
 * survives JSON serialisation (bug 181: a raw Float32Array becomes an
 * index-keyed object MemorySchema refuses). Other fields match Memory.
 */
export type SerializedMemory = Omit<Memory, 'embedding'> & { embedding: number[] | null };

/**
 * A conversation chunk whose embedding has been encoded as a plain number
 * array so it can survive JSON serialisation. Other fields match
 * ConversationChunk verbatim.
 */
export interface SerializedConversationChunk {
  id: string;
  chatId: string;
  interchangeIndex: number;
  content: string;
  participantNames: string[];
  messageIds: string[];
  embedding: number[] | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * A doc-mount chunk whose embedding has been encoded as a plain number array.
 * Mirrors DocMountChunk with the embedding field swapped to number[] | null.
 */
export interface SerializedDocMountChunk {
  id: string;
  linkId: string;
  mountPointId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number;
  headingContext?: string | null;
  embedding: number[] | null;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// BACKUP MANIFEST
// ============================================================================

/** What kind of thing a backup could not read. */
export type BackupUnreadKind =
  /** The whole document-store database. */
  | 'mount-index'
  /** The whole database of the LLM logs and The Log. */
  | 'llm-logs'
  /** One table. */
  | 'table'
  /** The document stores of some characters, projects or groups. */
  | 'owner-store'
  /** Rows of a table that no longer validate, that could not be read, or that nothing in the backup can hold. */
  | 'rows'
  /** Archived-character bundles. */
  | 'archive-bundles'
  /** Files in a project's own folder. */
  | 'project-files'
  /** Bytes of stored pictures and other files. */
  | 'stored-files'
  /** Installed themes and plugins. A restore leaves those that are here alone, so they do not stop a replace. */
  | 'files-on-disk';

/** One part of the instance a backup could not read, and so does not hold. */
export interface BackupUnreadPart {
  kind: BackupUnreadKind;
  /** The table, or the kind of owner or row. */
  name?: string;
  /** How many, when they can be counted. */
  count?: number;
  /** What is missing, as a phrase that stands in a list or a sentence. */
  contents: string;
}

/**
 * Metadata about a backup
 *
 * Contains version information, timestamps, and counts of all backed-up entities.
 * This manifest is included in every backup to support version-aware restoration
 * and to provide summary information for display to users.
 */
export interface BackupManifest {
  /** Backup format version (currently '1.0') */
  version: '1.0';

  /**
   * Backup format generation:
   * - 1 = legacy (files by category in `files/{CATEGORY}/...`)
   * - 2 = files keyed by storageKey
   * - 3 = adds doc-mount tables, chat_documents, instance_settings,
   *       conversation_chunks, vector indices, embedding_status, tfidf
   *       vocabularies, and `mount-blobs/` for binary doc-store assets
   * - 4 = adds groups and their join tables (group_character_members,
   *       group_doc_mount_links). Older restorers simply skip the new files.
   * - 5 = settings folded into `instance_settings`: the instance-wide
   *       preferences are keys in `instance-settings.json`, and
   *       `chat-settings.json` is no longer written (4.17). Restore still
   *       reads that file from formats 1–4 and folds the row into keys.
   */
  backupFormat?: number;

  /** ISO 8601 timestamp of when the backup was created */
  createdAt: string;

  /** UUID of the user who created this backup */
  userId: string;

  /** Application version at the time of backup creation (e.g., '2.0.0') */
  appVersion: string;

  /**
   * Set from 5.1 on: each character plugin data value is the value the plugin
   * saved. Without it a value may be a string of JSON (`archivedPluginData`).
   */
  characterPluginDataDecoded?: true;

  /**
   * The ids of the repairs of older rows this instance has recorded (5.1 on;
   * `lib/backup/row-repairs.ts`). A restore runs the ones that are not here.
   * Absent from an older file, and when they could not be read: it
   * then goes by `appVersion`.
   */
  rowRepairs?: string[];

  /**
   * Set when the backup was made in compact mode: memory embeddings are NULL
   * and the derived embedding collections (conversation chunks, vector
   * entries/metas, TF-IDF vocabularies, embedding status, doc-mount chunks)
   * were omitted entirely.
   *
   * Restore keys off this to queue a full re-index — the ordinary embedding
   * reconcile deliberately ignores absent chunk rows, so without the flag a
   * compact restore would come back with search quietly cold.
   */
  compact?: boolean;
  /**
   * What the backup could not carry whole — a character, project or group
   * whose document store could not be read, backed up as its bare row with
   * its memories (#202). Absent when there is nothing to say.
   */
  warnings?: string[];
  /**
   * The parts of the instance the backup could not read, in a form restore
   * can act on (5.0.1 on): a replace-mode restore would delete each of them
   * with nothing to put in its place, so it is refused until the operator
   * accepts the loss (`partsLostByReplace` in `lib/backup/unread-parts.ts`,
   * which leaves out the kind `files-on-disk`). `warnings` says the same
   * in words, and may say more. Absent when everything was read, and from
   * older backups. Read it with `unreadPartsOf`, never directly.
   */
  unread?: BackupUnreadPart[];

  /** Counts of all backed-up entities for validation and progress tracking */
  counts: {
    /** Number of Character entities */
    characters: number;
    /** Number of Chat entities */
    chats: number;
    /** Total number of messages across all chats */
    messages: number;
    /** Number of Tag entities */
    tags: number;
    /** Number of ConnectionProfile entities (includes API keys) */
    connectionProfiles: number;
    /** Number of ImageProfile entities */
    imageProfiles: number;
    /** Number of EmbeddingProfile entities */
    embeddingProfiles: number;
    /** Number of Memory entities */
    memories: number;
    /**
     * Rows of `data/files.json`. Written by backups made before 4.19 only:
     * from 4.19 a stored file is its document-store link (the doc-mount
     * counts below), and the backup carries no `files.json`.
     */
    files?: number;
    /** Character archive bundles staged under `files/<id>/` with their sidecars (4.19 on) */
    archiveBundles?: number;
    /**
     * Files of store-less projects' legacy directories staged under
     * `files/<projectId>/` (4.19 on; {@link BackupLegacyProjectFile})
     */
    legacyProjectFiles?: number;
    /** Number of PromptTemplate entities (user-created only) */
    promptTemplates: number;
    /** Number of RoleplayTemplate entities (user-created only) */
    roleplayTemplates: number;
    /** Number of ProviderModel entities */
    providerModels: number;
    /** Number of Project entities */
    projects: number;
    /** Number of Group entities */
    groups?: number;
    /** Number of LLMLog entities */
    llmLogs: number;
    /** Number of PluginConfig entities (user plugin configurations) */
    pluginConfigs?: number;
    /** Rows of `chat-settings.json` (formats 1–4 only; format 5 carries the preferences in instanceSettings) */
    chatSettings?: number;
    /** Number of WardrobeItem entities (character wardrobe items) */
    wardrobeItems?: number;
    /** Number of npm-installed plugins backed up */
    npmPlugins?: number;
    /** Number of CharacterPluginData entities (per-character plugin metadata) */
    characterPluginData?: number;
    /** Number of ConversationAnnotation entities (per-chat message annotations) */
    conversationAnnotations?: number;
    /** Number of user-installed theme bundles backed up */
    userInstalledThemes?: number;
    /** Number of ChatDocument entities (Document Mode pane state) */
    chatDocuments?: number;
    /** Number of ChatInform rows (out-of-character passages handed to seats) */
    chatInforms?: number;
    /** Number of running-history rows, sweep cursors, filings and scene closes */
    histories?: number;
    historySweepCursors?: number;
    historyFilings?: number;
    chatSceneCloses?: number;
    /** Number of instance_settings key/value rows */
    instanceSettings?: number;
    /** Number of EmbeddingStatus entities */
    embeddingStatus?: number;
    /** Number of ConversationChunk entities (with embeddings) */
    conversationChunks?: number;
    /** Number of TfidfVocabulary entities */
    tfidfVocabularies?: number;
    /** Number of DocMountPoint entities (document stores) */
    docMountPoints?: number;
    /** Number of DocMountFolder entities */
    docMountFolders?: number;
    /** Number of DocMountFile entities */
    docMountFiles?: number;
    /** Number of DocMountFileLink entities */
    docMountFileLinks?: number;
    /** Number of DocMountChunk entities (with embeddings) */
    docMountChunks?: number;
    /** Number of DocMountDocument entities (database-backed text content) */
    docMountDocuments?: number;
    /** Number of DocMountBlobMetadata entities (with bytes staged on disk) */
    docMountBlobs?: number;
    /** Number of ProjectDocMountLink entities */
    projectDocMountLinks?: number;
    /** Number of GroupDocMountLink entities (group → additional doc stores) */
    groupDocMountLinks?: number;
    /** Number of GroupCharacterMember entities (group ↔ character membership) */
    groupCharacterMembers?: number;
    /** Number of link aliases (`doc_mount_link_aliases`: retired files.id → link) */
    docMountLinkAliases?: number;
    /** Number of link meta rows (`doc_mount_link_meta`: what a `files` row knew, beside its link) */
    docMountLinkMeta?: number;
    /** Number of link subject rows (`doc_mount_link_subjects`: the ids a link is filed for) */
    docMountLinkSubjects?: number;
    /** Number of TextReplacementRule entities (global find→replace rules) */
    textReplacementRules?: number;
    /** Number of wardrobe wear-ledger rows (`wardrobe_wear_stats`) */
    wardrobeWear?: number;
    /** Number of outfit-history rows (`chat_wardrobe_history`) */
    wardrobeHistory?: number;
    /** Number of avatar-timeline rows (`chat_avatar_timeline`) */
    avatarTimeline?: number;
    /** Number of disguise-ledger rows (`chat_disguise_timeline`) */
    disguiseTimeline?: number;
    /** Number of held letters (`held_mail`) */
    heldMail?: number;
    /** Number of Log lines (`log_entries`, in the LLM logs database) */
    logEntries?: number;
  };
}

// ============================================================================
// BACKUP DATA
// ============================================================================

/**
 * Complete backup data structure
 *
 * Contains all user data in a structured format suitable for JSON serialization
 * and S3 storage. The manifest provides version information for restoration logic.
 * All arrays are present but may be empty if no entities of that type exist.
 */
export interface BackupData {
  /** Backup manifest with version and metadata */
  manifest: BackupManifest;

  /** Array of Character entities */
  characters: Character[];

  /** Array of Chat entities with all messages included */
  chats: ChatWithMessages[];

  /** Array of Tag entities */
  tags: Tag[];

  /** Array of ConnectionProfile entities */
  connectionProfiles: ConnectionProfile[];

  /** Array of ImageProfile entities */
  imageProfiles: ImageProfile[];

  /** Array of EmbeddingProfile entities */
  embeddingProfiles: EmbeddingProfile[];

  /** Array of Memory entities, embeddings encoded as number[] */
  memories: SerializedMemory[];

  /**
   * The rows of a pre-4.19 backup's `data/files.json` (the retired `files`
   * table), less its `ARCHIVE` rows (read into {@link archiveBundles}) and
   * `BACKUP` rows (ignored). Restore folds them into links, meta and aliases
   * and writes no row. Absent from a backup made from 4.19 on, which writes
   * no `files.json`.
   */
  files?: LegacyFileRow[];

  /**
   * Character archive bundles (4.19 on: staged under `files/<id>/` with their
   * sidecars; read back from an older backup's `ARCHIVE` rows too).
   */
  archiveBundles?: BackupArchiveBundle[];

  /**
   * Files of the legacy `files/<projectId>/` directories of projects that
   * name no official store (4.19 on; {@link BackupLegacyProjectFile}).
   * Absent from an older backup, whose `files.json` rows carried them.
   */
  legacyProjectFiles?: BackupLegacyProjectFile[];

  /** Array of user-created PromptTemplate entities (excludes built-in templates) */
  promptTemplates: PromptTemplate[];

  /** Array of user-created RoleplayTemplate entities (excludes built-in templates) */
  roleplayTemplates: RoleplayTemplate[];

  /** Array of ProviderModel entities */
  providerModels: ProviderModel[];

  /** Array of Project entities */
  projects: Project[];

  /**
   * Array of Group entities (hydrated from each group's official document
   * store, mirroring projects). The group's store *content* rides along in the
   * doc-mount tables; these slim rows + the join tables below carry the group
   * identity, membership, and additional-store links that would otherwise be
   * lost on restore.
   */
  groups?: Group[];

  /** Array of LLMLog entities */
  llmLogs: LLMLog[];

  /** Array of PluginConfig entities (user plugin configurations) */
  /**
   * Plugin configs with secret keys removed; `_redactedKeys` names what was
   * withheld (`['*']` when the plugin's manifest was unavailable).
   */
  pluginConfigs?: Array<PluginConfig & { _redactedKeys?: string[] }>;

  /**
   * The retired `chat_settings` rows (`data/chat-settings.json`), carried by
   * formats 1–4 only. Restore folds the instance's row into preference keys
   * (`backup/restore/archived-settings.ts`); format 5 writes none.
   */
  chatSettings?: LegacyChatSettingsRow[];

  /** Array of WardrobeItem entities (character wardrobe items) */
  wardrobeItems?: WardrobeItem[];

  /** Array of CharacterPluginData entities (per-character plugin metadata) */
  characterPluginData?: CharacterPluginData[];

  /** Array of ConversationAnnotation entities (per-chat message annotations) */
  conversationAnnotations?: ConversationAnnotation[];

  /** Array of ChatDocument entities (Document Mode pane state per chat) */
  chatDocuments?: ChatDocument[];
  /**
   * Array of ChatInform rows per chat — consumed rows included, because a
   * consumed row is what makes a swipe of the turn that consumed it honest
   * after a restore.
   */
  chatInforms?: ChatInform[];
  /** Running histories (one per owner), with their sweep settings. */
  histories?: History[];
  /**
   * Where each history's sweep has read each chat to. Carried so a restored
   * instance does not sweep the same messages again.
   */
  historySweepCursors?: HistorySweepCursor[];
  /** What each history filed (entries and standing-facts proposals) and their review state. */
  historyFilings?: HistoryFiling[];
  /** The ledger of scene closes, with each close's all-seeing record. */
  chatSceneCloses?: ChatSceneClose[];

  /**
   * Array of instance_settings key/value pairs. Includes references to
   * mount-point UUIDs (Lantern / Quilltap Uploads / General) that drive
   * runtime routing decisions; must be remapped alongside doc_mount_points
   * in new-account mode.
   */
  instanceSettings?: InstanceSettingRow[];

  /**
   * Per-entity embedding sync flags. Regenerable but losing them forces a
   * full re-embed of every memory/file/etc., which is expensive on a fresh
   * restore.
   */
  embeddingStatus?: EmbeddingStatus[];

  /**
   * Semantically-chunked conversation segments with embeddings encoded as
   * number[] for JSON survival. Used by the Scriptorium renderer / context
   * compression. Regenerable, but storing them avoids re-embedding cost.
   */
  conversationChunks?: SerializedConversationChunk[];

  /** TF-IDF vocabularies for BUILTIN embedding profiles. */
  tfidfVocabularies?: TfidfVocabulary[];

  /**
   * Legacy only: the retired `vector_entries` mirror from an archive written
   * before Phase B. Read on restore to backfill a memory row that arrived with
   * no embedding; never written.
   */
  vectorEntries?: SerializedVectorEntry[];

  /** Document store definitions (mount points). */
  docMountPoints?: DocMountPoint[];

  /** Folder hierarchy inside database-backed document stores. */
  docMountFolders?: DocMountFolder[];

  /** Content rows for files in document stores (content-addressed by sha256). */
  docMountFiles?: DocMountFile[];

  /** Hard links from a (mount, path) to a content row in doc_mount_files. */
  docMountFileLinks?: DocMountFileLink[];

  /** Embedded text chunks for document-store files (with embeddings). */
  docMountChunks?: SerializedDocMountChunk[];

  /** Database-backed document text content (matches doc_mount_documents). */
  docMountDocuments?: DocMountDocument[];

  /**
   * Metadata for binary blobs stored in the mount-index database. The actual
   * bytes are staged on disk in the backup under `mount-blobs/<blobId>` so
   * large images/PDFs don't get base64-bloated into JSON.
   */
  docMountBlobs?: DocMountBlobMetadata[];

  /** Project ↔ document store associations. */
  projectDocMountLinks?: ProjectDocMountLink[];

  /** Group ↔ additional document store associations (mount-index join table). */
  groupDocMountLinks?: GroupDocMountLink[];

  /** Group ↔ character membership (mount-index join table). */
  groupCharacterMembers?: GroupCharacterMember[];

  /**
   * Link aliases (`doc_mount_link_aliases`): each retired `files.id` that
   * refactor 4.17 Phase 4 re-addressed, and the link it became. Optional in
   * an archive (none before 4.17). Restore puts them back as they were; it
   * never translates ids through them.
   */
  docMountLinkAliases?: DocMountLinkAlias[];

  /**
   * Link meta (`doc_mount_link_meta`): what a `files` row knew about a stored
   * file (category, source, dimensions, generation record, cache key,
   * moderation, tags), kept beside its link from refactor 4.17 Phase 7.
   * Optional in an archive (none before 4.18). Restore puts the rows back as
   * they were (`INSERT OR IGNORE`), for links it restored.
   */
  docMountLinkMeta?: DocMountLinkMeta[];

  /**
   * Link subjects (`doc_mount_link_subjects`): the ids each link is filed
   * for (was `files.linkedTo`). Optional in an archive, like the meta.
   */
  docMountLinkSubjects?: DocMountLinkSubject[];

  /**
   * Global find→replace rules (no userId). Ordinary user content, not a
   * secret. Backed up so a restore doesn't bring the feature back enabled
   * with zero rules — the master switch (chat_settings.textReplacementsEnabled)
   * is already backed up.
   */
  textReplacementRules?: TextReplacementRule[];

  /**
   * The wardrobe wear ledger (`wardrobe_wear_stats`): one row per item ×
   * wearer. Global (no userId — single-user per instance), keyed by item id
   * with no FK, since items are vault files rather than rows.
   */
  wardrobeWear?: WardrobeWearStatsRow[];

  /**
   * The outfit history (`chat_wardrobe_history`): every character's numbered
   * outfit timeline in every chat, cursor included. Restored after the chats
   * it cascades from; optional, so an older archive simply has none.
   */
  wardrobeHistory?: ChatWardrobeHistoryRow[];

  /**
   * The Salon avatar timeline (`chat_avatar_timeline`): the dated avatars each
   * chat bound for each character. Restored after the chats it cascades from;
   * optional, so an older archive simply has none.
   */
  avatarTimeline?: ChatAvatarTimelineRow[];

  /**
   * The disguise ledger (`chat_disguise_timeline`): every disguise each seat
   * put on, took off, refreshed or let others in on. Restored after the chats
   * it cascades from; optional, so an older archive simply has none.
   */
  disguiseTimeline?: ChatDisguiseTimelineRow[];

  /**
   * Held mail (`held_mail`): letters addressed to a disguise nobody is
   * wearing. Instance-wide; optional, so an older archive simply has none.
   */
  heldMail?: HeldMailRow[];

  /**
   * The Log (`log_entries`, in the LLM logs database): lines written by
   * `log_create_entry` and custom tools' `log` effects. Restored after the
   * chats they name; optional, so an older archive simply has none.
   */
  logEntries?: LogEntry[];
}

// ============================================================================
// CHAT WITH MESSAGES
// ============================================================================

/**
 * Chat metadata extended with message history
 *
 * This combines the ChatMetadata with every row of the chat's transcript: its
 * messages, and its system events (what each background task spent). Used
 * primarily during backup/restore operations. A count of messages counts the
 * rows of type `message` only (`countChatMessages`, `lib/backup/chat-rows.ts`).
 */
export interface ChatWithMessages extends ChatMetadata, BundleCursorFields {
  /** Every event of this chat, messages and system events, in chronological order */
  messages: ChatEvent[];
}

// ============================================================================
// RESTORE OPTIONS
// ============================================================================

/**
 * Configuration options for restore operations
 *
 * Specifies how the backup data should be imported into the system.
 * Different modes support different use cases (complete replacement vs. new account).
 */
export interface RestoreOptions {
  /**
   * Restore mode:
   * - 'replace': Clear existing user data and replace with backup (destructive)
   * - 'new-account': Create a new account and import backup data into it
   */
  mode: 'replace' | 'new-account';

  /**
   * Replace mode only: when true (the default), archived-character `.qtap`
   * bundles (`files` rows of category `ARCHIVE` and their on-disk bytes)
   * survive the pre-restore wipe as loose bundles — importable, not
   * rehydratable, since the tombstone character rows are replaced like any
   * others. Pass `false` to wipe them with everything else.
   */
  keepArchivedCharacterBundles?: boolean;

  /**
   * Replace mode only: go ahead although the backup says it could not read
   * part of the instance it came from, which this one then loses for good.
   * Without it such a restore is refused before anything is deleted
   * (`IncompleteBackupError`, `lib/backup/unread-parts.ts`).
   */
  acceptMissingData?: boolean;
}

// ============================================================================
// RESTORE SUMMARY
// ============================================================================

/**
 * Summary of a completed restore operation
 *
 * Provides detailed information about what was restored, including counts
 * of each entity type and any warnings that occurred during the process.
 * Used to inform the user about the restore result.
 */
export interface RestoreSummary {
  /** Number of Character entities restored */
  characters: number;

  /** Number of Chat entities restored */
  chats: number;

  /** Total number of messages restored across all chats */
  messages: number;

  /** Number of Tag entities restored */
  tags: number;

  /**
   * Stored files restored: links that came back with meta (the backup's own
   * meta, or meta planned from an older backup's `files.json` rows), plus the
   * older rows whose bytes the restore re-wrote under `restored/`, plus the
   * files of store-less projects' legacy directories written into their
   * projects' stores. In a preview: the meta rows the backup carries (or,
   * for a backup made before 4.18, which has no meta, its `files.json`
   * rows), plus the legacy project files it carries.
   */
  files: number;

  /** Character archive bundles restored (a preview: the bundles the backup carries) */
  archiveBundles?: number;

  /** Number of Memory entities restored */
  memories: number;

  /** Counts for different types of profiles */
  profiles: {
    /** Number of ConnectionProfile entities restored */
    connection: number;
    /** Number of ImageProfile entities restored */
    image: number;
    /** Number of EmbeddingProfile entities restored */
    embedding: number;
  };

  /** Counts for template types */
  templates: {
    /** Number of PromptTemplate entities restored */
    prompt: number;
    /** Number of RoleplayTemplate entities restored */
    roleplay: number;
  };

  /** Number of ProviderModel entities restored */
  providerModels: number;

  /** Number of Project entities restored */
  projects: number;

  /** Number of Group entities restored */
  groups?: number;

  /** Number of LLMLog entities restored */
  llmLogs: number;

  /** Number of PluginConfig entities restored */
  pluginConfigs?: number;

  /**
   * Rows of `chat-settings.json` in the archive (a preview's count; a format
   * 1–4 archive's row is restored as instance-settings keys, counted in
   * {@link instanceSettings}).
   */
  chatSettings?: number;

  /** Number of WardrobeItem entities restored */
  wardrobeItems?: number;

  /**
   * Number of npm plugins restored. Restore never installs plugin code, so a
   * completed restore reports 0; a preview reports how many the backup holds.
   */
  npmPlugins?: number;

  /**
   * Names of the npm plugins the backup holds. They are not installed by a
   * restore; the operator reinstalls the ones they want.
   */
  npmPluginNames?: string[];

  /** Number of CharacterPluginData entities restored */
  characterPluginData?: number;

  /** Number of ConversationAnnotation entities restored */
  conversationAnnotations?: number;

  /** Number of user-installed theme bundles restored */
  userInstalledThemes?: number;

  /** Number of ChatDocument entities restored */
  chatDocuments?: number;
  /** Number of ChatInform rows restored */
  chatInforms?: number;
  /** Running-history rows, sweep cursors, filings and scene closes restored */
  histories?: number;
  historySweepCursors?: number;
  historyFilings?: number;
  chatSceneCloses?: number;

  /** Number of instance_settings rows restored */
  instanceSettings?: number;

  /** Number of EmbeddingStatus entities restored */
  embeddingStatus?: number;

  /** Number of ConversationChunk entities restored */
  conversationChunks?: number;

  /** Number of TfidfVocabulary entities restored */
  tfidfVocabularies?: number;

  /**
   * Memories that arrived without an embedding and took the one an older
   * archive kept in its `vector-entries.json`.
   */
  legacyVectorsAdopted?: number;

  /** Number of DocMountPoint entities restored */
  docMountPoints?: number;

  /** Number of DocMountFolder entities restored */
  docMountFolders?: number;

  /** Number of DocMountFile entities restored */
  docMountFiles?: number;

  /** Number of DocMountFileLink entities restored */
  docMountFileLinks?: number;

  /** Number of DocMountChunk entities restored */
  docMountChunks?: number;

  /** Number of DocMountDocument entities restored */
  docMountDocuments?: number;

  /** Number of DocMountBlobMetadata entities restored (with their bytes) */
  docMountBlobs?: number;

  /** Number of ProjectDocMountLink entities restored */
  projectDocMountLinks?: number;

  /** Number of GroupDocMountLink entities restored */
  groupDocMountLinks?: number;

  /** Number of GroupCharacterMember entities restored */
  groupCharacterMembers?: number;

  /** Number of link aliases restored (new ones; an alias already present is kept) */
  docMountLinkAliases?: number;

  /** Number of link meta rows restored (new ones; a row already present is kept) */
  docMountLinkMeta?: number;

  /** Number of link subject rows restored (new ones) */
  docMountLinkSubjects?: number;

  /** Number of TextReplacementRule entities restored */
  textReplacementRules?: number;

  /** Number of wardrobe wear-ledger rows restored */
  wardrobeWear?: number;

  /** Number of outfit-history rows restored */
  wardrobeHistory?: number;

  /** Number of avatar-timeline rows restored */
  avatarTimeline?: number;

  /** Number of disguise-ledger rows restored */
  disguiseTimeline?: number;

  /** Number of held letters restored */
  heldMail?: number;

  /** Number of Log lines restored */
  logEntries?: number;

  /**
   * Outcome of the post-restore embedding reconcile. A restore can land a
   * corpus whose vectors were produced by a different embedding standard than
   * the receiving instance's default profile (new-account mode, or a machine
   * configured differently), which nothing else would notice until the next
   * boot. `skippedReason` explains a no-op pass; `reindexEnqueued` says
   * whether a repair job was scheduled.
   */
  embeddingReconcile?: {
    targetDimensions: number | null;
    skippedReason: string | null;
    reindexEnqueued: boolean;
  };

  /**
   * Names of the embedding profiles that need an API key and have none once
   * the restore is done (#648). A backup leaves keys out, so a restore into
   * another instance brings its profiles back without them; their embedding
   * jobs wait, held, until a key is saved. Absent in a preview.
   */
  embeddingProfilesNeedingKey?: string[];

  /**
   * Array of warning messages for issues that occurred during restore
   * (e.g., skipped duplicate tags, missing referenced profiles)
   * Warnings do not prevent successful restoration
   */
  warnings: string[];

  /**
   * Preview only: the parts the backup lacks that a replace would delete. Not empty means a
   * replace-mode restore needs `acceptMissingData`.
   */
  unread?: BackupUnreadPart[];

  /**
   * Preview only: the version that made the backup, when it is newer than this one. A
   * replace-mode restore is then refused (`lib/backup/newer-version.ts`).
   */
  newerVersion?: string;
}

// ============================================================================
// BACKUP INFO
// ============================================================================

/**
 * Information about a backup stored in S3
 *
 * Used when listing available backups for display in the UI.
 * Provides essential metadata without downloading the full backup file.
 */
export interface BackupInfo {
  /** S3 object key (full path) for this backup file */
  key: string;

  /** User-friendly filename (e.g., 'backup-2025-12-07-14-30-00.json') */
  filename: string;

  /** Date when the backup was created */
  createdAt: Date;

  /** File size in bytes */
  size: number;
}
