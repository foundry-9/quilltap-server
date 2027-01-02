/**
 * Export/Import System Types
 *
 * Defines TypeScript interfaces and types for the Quilltap export/import system,
 * supporting selective entity exports with optional memory inclusion.
 */

import type { BundleCursorFields } from '@/lib/memory/extraction/cursor-bundle.types';
import type { OmittedRecords } from './left-out';
import type {
  Character,
  ChatMetadata,
  Tag,
  ConnectionProfile,
  ImageProfile,
  EmbeddingProfile,
  Memory,
  ChatEvent,
  RoleplayTemplate,
  Project,
  Group,
} from '@/lib/schemas/types';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import type { InstanceSettingIdKind } from '@/lib/instance-settings/keys';

// ============================================================================
// EXPORT ENTITY TYPES
// ============================================================================

/**
 * Types of entities that can be exported
 * Each export contains a single entity type (no mixed exports)
 */
/**
 * Adding a member here is a cross-cutting change, not a one-liner. Every one
 * of these layers must gain a matching case or the records are written and
 * then silently evaporate on the way back in:
 *
 *   - `QuilltapExportCounts` key + `Qtap*Record` interface + `QtapRecord` union (this file)
 *   - `lib/export/ndjson-writer.ts`: `stream*` generator, `resolveExportIds`, `streamExportRecords`
 *   - `lib/export/quilltap-export-service.ts`: `previewExport` (its `default` throws)
 *   - `lib/import/quilltap-import-stream.ts`: record `switch`, `CollectedArrays`,
 *     `buildExportDataForType` (its `default` throws)
 *   - `lib/import/quilltap-import/types.ts`: `AnyExportData` field
 *   - `lib/import/quilltap-import/`: importer module, wired into `execute.ts`
 *   - `lib/ui/import-export/types.ts`: `ENTITY_TYPE_LABELS` and `EXPORTABLE_TYPES`
 *   - `server/routes/v1/system/tools/route.ts`: `handleExportEntities`
 *   - `public/schemas/qtap-export.schema.json` + `qtap-export-ndjson.schema.json`
 *
 * Format compatibility: the NDJSON envelope stays `version: 1`. An older build
 * warns-and-skips record kinds it doesn't know, but *throws* on an unknown
 * `manifest.exportType` (`buildExportDataForType`), so it cannot consume an
 * archive of a newly-added type. That's deliberate — the thrown message names
 * the type plainly — but it means new types are forward-only.
 */
export type ExportEntityType =
  | 'characters'
  | 'chats'
  | 'roleplay-templates'
  | 'prompt-templates'
  | 'connection-profiles'
  | 'image-profiles'
  | 'embedding-profiles'
  | 'tags'
  | 'projects'
  | 'groups'
  | 'document-stores'
  | 'files'
  | 'provider-models'
  | 'plugin-configs'
  | 'instance-settings';

// ============================================================================
// EXPORT MANIFEST
// ============================================================================

/**
 * Settings for an export operation
 */
export interface QuilltapExportSettings {
  /** Whether to include memories associated with exported entities */
  includeMemories: boolean;
  /** Scope of export: 'all' for all entities of type, 'selected' for specific IDs */
  scope: 'all' | 'selected';
  /** List of entity IDs to export (only used when scope is 'selected') */
  selectedIds: string[];
  /** Whether to restore the archive at its original IDs (refuse on collision) */
  preserveIds?: boolean;
}

/**
 * Entity counts included in the export
 */
export interface QuilltapExportCounts {
  characters?: number;
  chats?: number;
  messages?: number;
  roleplayTemplates?: number;
  connectionProfiles?: number;
  imageProfiles?: number;
  embeddingProfiles?: number;
  tags?: number;
  memories?: number;
  projects?: number;
  groups?: number;
  documentStores?: number;
  documentStoreFolders?: number;
  documentStoreDocuments?: number;
  documentStoreBlobs?: number;
  documentStoreProjectLinks?: number;
  conversationAnnotations?: number;
  chatDocuments?: number;
  chatInforms?: number;
  /** Scene closes (`chat_scene_closes`) for exported chats. */
  chatSceneCloses?: number;
  /** Outfit-history rows (`chat_wardrobe_history`) for exported chats. */
  wardrobeHistory?: number;
  /** Avatar-timeline rows (`chat_avatar_timeline`) for exported chats. */
  avatarTimeline?: number;
  /** Disguise-ledger rows (`chat_disguise_timeline`) for exported chats. */
  disguiseTimeline?: number;
  /** Wear-ledger rows (`wardrobe_wear_stats`) for exported wardrobe items. */
  wardrobeWear?: number;
  /** Held-mail rows (`held_mail`) for the disguises the export carries. */
  heldMail?: number;
  /**
   * Stored files in a `files` export: `library_file` records from 4.18, `file`
   * records before then.
   */
  files?: number;
  /**
   * Link meta records (`doc_mount_link_meta`) beside the document-store links
   * a `document-stores` or `characters` export carries (4.18 on).
   */
  documentStoreLinkMeta?: number;
  promptTemplates?: number;
  providerModels?: number;
  pluginConfigs?: number;
  instanceSettings?: number;
}

/**
 * Metadata about an export
 *
 * Included in every export to support version-aware imports and provide
 * summary information for display to users.
 */
export interface QuilltapExportManifest {
  /** Export format identifier */
  format: 'quilltap-export';
  /** Format version (currently '1.0') */
  version: '1.0';
  /** Type of entity being exported */
  exportType: ExportEntityType;
  /** ISO 8601 timestamp of when the export was created */
  createdAt: string;
  /** Application version at export time */
  appVersion: string;
  /**
   * The ids of the repairs of older rows this instance has recorded (5.1 on;
   * `lib/backup/row-repairs.ts`). An import runs the ones that are not here.
   * Absent from an older file, and when they could not be read: it
   * then goes by `appVersion`.
   */
  rowRepairs?: string[];
  /** Export configuration settings */
  settings: QuilltapExportSettings;
  /**
   * Set from 5.1 on: each character plugin data value is the value the plugin
   * saved. Without it a value may be a string of JSON (`archivedPluginData`).
   */
  characterPluginDataDecoded?: true;
  /** Counts of exported entities for validation and progress tracking */
  counts: QuilltapExportCounts;
  /**
   * What the export had to leave out because it was damaged (5.1 on), from the
   * footer. Absent from an older file, which says nothing of it, and when
   * nothing was left out.
   */
  omitted?: OmittedRecords[];
}

export type { OmittedRecords };

// ============================================================================
// EXPORTED ENTITY TYPES WITH METADATA
// ============================================================================

/**
 * One wardrobe picture's `files` row, as an item's record carried it before
 * 4.18. Import-only: a 4.18 export no longer writes `_imageFiles`, because the
 * vault's links carry their own meta (`doc_mount_link_meta` records). The
 * bytes were never here: they travel with the character's vault as a blob at
 * `Wardrobe/images/<itemId>/<originalFilename>`, and the importer gives the
 * imported vault link this row's meta.
 */
export interface ExportedWardrobeImageFile {
  id: string;
  originalFilename: string;
  mimeType: string;
  size: number;
  width?: number | null;
  height?: number | null;
  source: 'UPLOADED' | 'GENERATED' | 'IMPORTED' | 'SYSTEM';
  generationPrompt?: string | null;
  generationModel?: string | null;
  generationRevisedPrompt?: string | null;
  description?: string | null;
  createdAt: string;
}

/**
 * A wardrobe item as exported. `_imageFiles` is pre-4.18 and import-only (see
 * {@link ExportedWardrobeImageFile}).
 */
export type ExportedWardrobeItem = WardrobeItem & {
  _imageFiles?: ExportedWardrobeImageFile[];
};

/**
 * What a tag of an exported row is called. An instance that does not have the id
 * finds the tag by this name, or makes it. Files from before 5.1 have
 * `_tagNames` alone.
 */
export interface ExportedTagName {
  id: string;
  name: string;
}

/**
 * Character with resolved relationships
 */
export interface ExportedCharacter extends Character {
  _linkedPersonaNames?: string[];
  _tagNames?: string[];
  _tags?: ExportedTagName[];
  /** Wardrobe items belonging to this character, exported alongside the character */
  wardrobeItems?: ExportedWardrobeItem[];
  /** Per-plugin metadata for this character, keyed by plugin name */
  pluginData?: Record<string, unknown>;
}

/**
 * Chat with messages and resolved participant information
 */
export interface ExportedChat extends ChatMetadata, BundleCursorFields {
  /** The chat's whole transcript: its messages, and its system events. */
  messages: ChatEvent[];
  _participantInfo?: Array<{
    participantId: string;
    characterName?: string;
    type: 'CHARACTER';
  }>;
  _tagNames?: string[];
  _tags?: ExportedTagName[];
}

/**
 * Roleplay template (user-created only, excludes built-in)
 */
export interface ExportedRoleplayTemplate extends RoleplayTemplate {
  _tagNames?: string[];
  _tags?: ExportedTagName[];
}

/**
 * Connection profile with sanitized API key reference
 * Actual API key is never exported for security
 */
export interface SanitizedConnectionProfile extends Omit<ConnectionProfile, 'apiKeyId'> {
  _apiKeyLabel?: string;
}

/**
 * Image profile with sanitized API key reference
 */
export interface SanitizedImageProfile extends Omit<ImageProfile, 'apiKeyId'> {
  _apiKeyLabel?: string;
}

/**
 * Embedding profile with sanitized API key reference
 */
export interface SanitizedEmbeddingProfile extends Omit<EmbeddingProfile, 'apiKeyId'> {
  _apiKeyLabel?: string;
}

// ============================================================================
// EXPORT DATA STRUCTURE
// ============================================================================

/**
 * Character export data
 */
export interface CharactersExportData {
  characters: ExportedCharacter[];
  memories?: Memory[];
  /**
   * Wear-ledger rows for the exported characters' wardrobe items. Optional —
   * bundles written before the ledger existed carry none.
   */
  wardrobeWear?: import('@/lib/schemas/wardrobe-wear.types').WardrobeWearStatsRow[];
  /**
   * Held mail (`held_mail`) addressed to the disguises riding in the exported
   * characters' vaults. Optional — older bundles carry none.
   */
  heldMail?: import('@/lib/schemas/held-mail.types').HeldMailRow[];
  /**
   * The example chat Summon From Lore writes for the character it made. No
   * other characters export carries chats.
   */
  chats?: ExportedChat[];
}

/**
 * Chat export data
 */
export interface ChatsExportData {
  chats: ExportedChat[];
  memories?: Memory[];
  /**
   * Conversation annotations attached to any exported chat. Optional —
   * older .qtap files predate this field and importers should default to [].
   */
  conversationAnnotations?: import('@/lib/schemas/types').ConversationAnnotation[];
  /**
   * Document Mode pane state attached to any exported chat. Optional for the
   * same back-compat reason as conversationAnnotations.
   */
  chatDocuments?: import('@/lib/schemas/chat-document.types').ChatDocument[];
  /**
   * Inform rows (`chat_informs`) attached to any exported chat — consumed rows
   * included, because a consumed row is what makes a swipe of the turn that
   * consumed it honest after a round-trip. Optional for the same back-compat
   * reason as conversationAnnotations.
   */
  chatInforms?: import('@/lib/schemas/chat-inform.types').ChatInform[];
  /**
   * Scene closes (`chat_scene_closes`) of any exported chat: the ledger with
   * each close's record. Histories, sweep cursors and filings do not travel.
   */
  chatSceneCloses?: import('@/lib/schemas/history.types').ChatSceneClose[];
  /**
   * Outfit-history rows (`chat_wardrobe_history`) for any exported chat: each
   * character's numbered timeline and its cursor. Optional — bundles written
   * before the history existed carry none, and those chats seed their entry 0
   * on the first change of clothes.
   */
  wardrobeHistory?: import('@/lib/schemas/chat-wardrobe-history.types').ChatWardrobeHistoryRow[];
  /**
   * Avatar-timeline rows (`chat_avatar_timeline`) for any exported chat: the
   * dated avatars each character wore in it. Optional — older bundles carry
   * none, and those chats take a baseline on the first avatar change.
   */
  avatarTimeline?: import('@/lib/schemas/chat-avatar-timeline.types').ChatAvatarTimelineRow[];
  /**
   * Disguise-ledger rows (`chat_disguise_timeline`) for any exported chat:
   * every disguise each seat put on, took off, refreshed or let others in on.
   * Optional — older bundles carry none, and those chats have no disguises.
   */
  disguiseTimeline?: import('@/lib/schemas/chat-disguise-timeline.types').ChatDisguiseTimelineRow[];
}

/**
 * Roleplay template export data
 */
export interface RoleplayTemplatesExportData {
  roleplayTemplates: ExportedRoleplayTemplate[];
}

/**
 * Connection profile export data
 */
export interface ConnectionProfilesExportData {
  connectionProfiles: SanitizedConnectionProfile[];
}

/**
 * Image profile export data
 */
export interface ImageProfilesExportData {
  imageProfiles: SanitizedImageProfile[];
}

/**
 * Embedding profile export data
 */
export interface EmbeddingProfilesExportData {
  embeddingProfiles: SanitizedEmbeddingProfile[];
}

/**
 * Tags export data
 */
export interface TagsExportData {
  tags: Tag[];
}

/**
 * Project with resolved relationships
 */
export interface ExportedProject extends Project {
  _characterRosterNames?: string[];
  _chatCount?: number;
  _fileCount?: number;
}

/**
 * Projects export data
 */
export interface ProjectsExportData {
  projects: ExportedProject[];
}

/**
 * Group with resolved relationships
 */
export interface ExportedGroup extends Group {
  _memberNames?: string[];
  _memberCharacterIds?: string[];
  _linkedStoreMountPointIds?: string[];
}

/**
 * Groups export data
 */
export interface GroupsExportData {
  groups: ExportedGroup[];
}

/**
 * Document store / Scriptorium export data
 *
 * Portable representation of a set of document stores. For database-backed
 * mount points the full content lives in `documents` (text) and `blobs`
 * (base64-encoded bytes). For filesystem/obsidian mounts only the
 * configuration round-trips — users keep the external files themselves.
 *
 * `basePath` is included as a courtesy but is instance-specific; importers
 * should prompt the user to rebind it or drop the mount if the path cannot
 * be located on the target machine.
 */
export interface ExportedDocumentStore {
  id: string;
  name: string;
  basePath: string;
  mountType: 'filesystem' | 'obsidian' | 'database';
  storeType?: 'documents' | 'character';
  includePatterns: string[];
  excludePatterns: string[];
  enabled: boolean;
  /**
   * Names the store used to carry, oldest first. Optional and additive: an
   * export of a store never renamed omits it, as do exports from before
   * stores kept them. On import a name another store on the instance holds,
   * or used to hold, is dropped.
   */
  formerNames?: string[];
}

export interface ExportedDocumentStoreFolder {
  /**
   * Optional source-row id, carried so a `preserveIds` import (archive /
   * rehydrate) can restore the folder at its original id. Optional for the
   * same back-compat reason as the document/blob id fields (§2.3): an
   * additive field on a known record kind, ignored by older builds.
   */
  id?: string | null;
  mountPointId: string;
  parentId?: string | null;
  name: string;
  path: string;
}

/**
 * The closed flags of a document, a blob or a library file, each present only when
 * it is closed and nothing else in the bundle says so (`closed-flags.ts`).
 */
export interface ExportedClosedFlags {
  allowEmbed?: false;
  allowCharacterRead?: false;
  allowCharacterWrite?: false;
}

export interface ExportedDocumentStoreDocument extends ExportedClosedFlags {
  mountPointId: string;
  relativePath: string;
  fileName: string;
  fileType: 'markdown' | 'txt' | 'json' | 'jsonl';
  content: string;
  contentSha256: string;
  plainTextLength: number;
  lastModified: string;
  folderId?: string | null;
  /** Optional source-row id carried for cross-instance link remapping. */
  fileId?: string | null;
  /** Optional source link id carried for cross-instance avatar remapping. */
  linkId?: string | null;
  /**
   * Deliberate hard-link group (see doc_mount_file_links.linkGroupId). Carried
   * through so a file linked into two stores comes back linked rather than as
   * two documents that silently drift apart on the next edit. Omitted for the
   * ordinary un-linked case; a group whose other members fall outside the
   * export's scope imports as an inert group of one.
   */
  linkGroupId?: string | null;
  /** The caption. Present only when set; before 5.1 only an SVG's was carried. Older builds ignore it. */
  description?: string;
  /**
   * The name and type an SVG was first stored under: what a blob's record
   * carries, for the one document that is also a picture (#768). Each is
   * present only when set. Omitted for every other document and by exports
   * from before 5.0; older builds ignore them.
   */
  originalFileName?: string;
  originalMimeType?: string;
}

export interface ExportedDocumentStoreBlob extends ExportedClosedFlags {
  mountPointId: string;
  relativePath: string;
  originalFileName: string;
  originalMimeType: string;
  storedMimeType: string;
  sizeBytes: number;
  sha256: string;
  description: string;
  descriptionUpdatedAt?: string | null;
  /** Optional source-row id carried for cross-instance link remapping. */
  fileId?: string | null;
  /** Optional source link id carried for cross-instance avatar remapping. */
  linkId?: string | null;
  /** Optional source blob id carried for cross-instance link remapping. */
  blobId?: string | null;
  /** Plain-text representation for pdf/docx uploads. Omitted for blobs with no converter. */
  extractedText?: string | null;
  extractedTextSha256?: string | null;
  extractionStatus?: 'none' | 'pending' | 'converted' | 'failed' | 'skipped';
  extractionError?: string | null;
  /** Raw bytes, base64-encoded for JSON safety. */
  dataBase64: string;
}

export interface ExportedProjectDocMountLink {
  projectId: string;
  mountPointId: string;
}

/**
 * What a stored file's link knows beside its bytes (`doc_mount_link_meta`,
 * refactor 4.17 file identity §5.5): what a `files` row held before 4.18.
 * Tags are tag ids, as on the link; the timestamps are the meta row's own.
 */
export interface ExportedLinkMeta {
  category: import('@/lib/schemas/mount-index.types').LinkMetaCategory;
  source: import('@/lib/schemas/mount-index.types').FileSource;
  width?: number | null;
  height?: number | null;
  generationPrompt?: string | null;
  generationModel?: string | null;
  generationRevisedPrompt?: string | null;
  /** The avatar cache key (`lib/image-gen/avatar-cache.ts`). */
  generationKey?: string | null;
  generationModeration?: import('@/lib/schemas/mount-index.types').GenerationModeration | null;
  tags: string[];
  /**
   * For a file Quilltap re-filed under `recovered/`, `restored/` or
   * `imported/`: the folder it was filed under before (4.19 on). Absent from
   * older bundles.
   */
  refiledFromFolder?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * The meta of one link a store carries (4.18 on), emitted right after that
 * link's `doc_mount_document` record, or after its `doc_mount_blob` record
 * and chunks. `linkId` is the link id the document or blob record carries;
 * `subjects` are the ids the file is for (`doc_mount_link_subjects`, what
 * `files.linkedTo` held). A link with no meta has no record.
 */
export interface ExportedDocumentStoreLinkMeta {
  mountPointId: string;
  linkId: string;
  meta: ExportedLinkMeta;
  subjects: string[];
}

export interface DocumentStoresExportData {
  mountPoints: ExportedDocumentStore[];
  folders?: ExportedDocumentStoreFolder[];
  documents: ExportedDocumentStoreDocument[];
  blobs: ExportedDocumentStoreBlob[];
  /**
   * Project ↔ mount-point associations. Optional for backward
   * compatibility with older .qtap files that predated this field.
   */
  projectLinks?: ExportedProjectDocMountLink[];
  /**
   * Wear-ledger rows for the shared wardrobe items riding in these stores'
   * `Wardrobe/` folders. Optional — bundles written before the ledger
   * existed carry none.
   */
  wardrobeWear?: import('@/lib/schemas/wardrobe-wear.types').WardrobeWearStatsRow[];
  /**
   * Held mail (`held_mail`) addressed to the disguises riding in these
   * stores' `Disguises/` folders. Optional — older bundles carry none.
   */
  heldMail?: import('@/lib/schemas/held-mail.types').HeldMailRow[];
  /**
   * The link meta of the documents and blobs above (4.18 on). Optional —
   * older bundles carry none (a characters bundle's wardrobe pictures carried
   * theirs as the items' `_imageFiles`).
   */
  linkMeta?: ExportedDocumentStoreLinkMeta[];
}

// ============================================================================
// FILE LIBRARY (general files)
// ============================================================================

/**
 * A row of the legacy folders table, as `files` exports before 4.17 carried
 * it. Import-only: nothing writes it now, and the importer ignores it (the
 * table was dropped by `drop-legacy-folders-table-v1`).
 */
export interface ExportedFolder {
  id: string;
  path: string;
  name: string;
  parentFolderId?: string | null;
  projectId?: string | null;
}

/**
 * A `files` export's file before 4.18: a `files` row's metadata.
 * Import-only: 4.18 writes {@link ExportedLibraryFile} instead, and the
 * importer reads both through one path.
 *
 * `userId` is dropped (the receiving instance owns the row) and so is
 * `storageKey`: it is instance-specific — commonly
 * `mount-blob:<mountPointId>:<blobId>`, pointing into *this* instance's
 * mount-index database — and transferring it verbatim would produce a row
 * whose bytes live nowhere. It travels as `_sourceStorageKey` provenance
 * only, and the importer discards it in favour of the key its own upload
 * bridge returns. `mountLinkId` (the store link the row owns) is dropped for
 * the same reason; the importer records the link its own write created.
 */
export interface ExportedFile
  extends Omit<import('@/lib/files/legacy-file-row').LegacyFileRow, 'storageKey' | 'mountLinkId'> {
  /** Where the bytes lived on the exporting instance. Provenance only. */
  _sourceStorageKey?: string | null;
  /** Set when the bytes could not be read at export time; metadata still travels. */
  _bytesMissing?: boolean;
}

/** File metadata plus its bytes, as reassembled from the chunked stream. */
export interface ExportedFileWithBytes extends ExportedFile {
  /** Raw bytes, base64-encoded. Absent when `_bytesMissing` is set. */
  dataBase64?: string;
}

/**
 * Which kind of store a library file sat in on the exporting instance.
 * Provenance: the importer files a project's file into the mapped project's
 * store and everything else into Quilltap Uploads `imported/`.
 */
export type LibraryFileStoreKind =
  | 'uploads'
  | 'lantern-backgrounds'
  | 'general'
  | 'project'
  | 'character-vault'
  | 'store';

/**
 * A stored file in a `files` export (4.18 on): a document-store link with
 * meta, the identity a stored file has since refactor 4.17 (file identity
 * spec §5.9). Its bytes follow as `file_blob` / `file_blob_chunk` records
 * whose `fileId` is this record's `id`, the link id.
 */
export interface ExportedLibraryFile extends ExportedClosedFlags {
  /** The link id: what the bundle's references (attachments, avatars) name. */
  id: string;
  /** The file's name in its store (after any transcode rename). */
  fileName: string;
  /** The name it was uploaded or generated under, when recorded. */
  originalFileName: string | null;
  /** The MIME type of the stored bytes. */
  mimeType: string;
  /** The MIME type it arrived as, when recorded. */
  originalMimeType: string | null;
  /** The stored content's file type (`pdf`, `markdown`, `blob`, …). */
  fileType: string;
  sha256: string;
  size: number;
  /**
   * The caption: the link's description, or (while `files` rows are still
   * written) the description of the row behind the link when the link has
   * none.
   */
  description: string;
  /** The folder inside its store, `''` at the root, no leading or trailing `/`. */
  folder: string;
  storeKind: LibraryFileStoreKind;
  /** The project whose own store held the file; null otherwise. */
  projectId: string | null;
  meta: ExportedLinkMeta;
  /** The ids the file is for: chats, messages, characters, items, projects. */
  subjects: string[];
  /** The link's own timestamps. */
  createdAt: string;
  updatedAt: string;
  /** Set when the bytes could not be read at export time; the record still travels. */
  _bytesMissing?: boolean;
}

/** A library file plus its bytes, as reassembled from the chunked stream. */
export interface ExportedLibraryFileWithBytes extends ExportedLibraryFile {
  /** Raw bytes, base64-encoded. Absent when `_bytesMissing` is set. */
  dataBase64?: string;
}

export interface FilesExportData {
  /** Stored files, 4.18 on. */
  libraryFiles?: ExportedLibraryFileWithBytes[];
  /** `files` rows, as a `files` export carried them before 4.18. Import-only. */
  files?: ExportedFileWithBytes[];
  /** Carried by `files` exports before 4.17; ignored on import. */
  folders?: ExportedFolder[];
}

// ============================================================================
// PROMPT TEMPLATES
// ============================================================================

/**
 * User-created prompt templates. Built-ins are seeded from `prompts/` on every
 * instance and never travel — mirroring the roleplay-template rule.
 */
export interface PromptTemplatesExportData {
  promptTemplates: import('@/lib/schemas/types').PromptTemplate[];
}

// ============================================================================
// PROVIDER MODELS
// ============================================================================

/**
 * The provider model catalogue.
 *
 * This table is a **regenerable cache**: it is populated by live refetch from
 * each provider (`/api/v1/models`), and a refetch supersedes anything an
 * import wrote. Exportable purely as a convenience for offline / air-gapped
 * instances that cannot reach the providers to build it themselves.
 */
export interface ProviderModelsExportData {
  providerModels: import('@/lib/schemas/types').ProviderModel[];
}

// ============================================================================
// PLUGIN CONFIGS
// ============================================================================

/**
 * A plugin's per-user configuration, with secrets removed.
 *
 * `PluginConfig.config` is an untyped bag and plugin manifests may declare
 * `password`-typed fields, which are stored in plaintext. A local backup may
 * carry those; a portable `.qtap` must not. The exporter resolves the
 * plugin's manifest and drops every `password`-typed key, listing what it
 * removed in `_redactedKeys` so the receiving user knows what to re-enter.
 * When the manifest can't be resolved the whole `config` is dropped and
 * `_redactedKeys` is `['*']` — we never guess which keys are safe.
 *
 * Same philosophy as connection profiles, where `apiKeyId` is stripped and
 * replaced by an `_apiKeyLabel` breadcrumb.
 */
export interface ExportedPluginConfig
  extends Omit<import('@/lib/schemas/plugin-config.types').PluginConfig, 'userId'> {
  /** Config keys withheld from the export. `['*']` means the whole bag. */
  _redactedKeys?: string[];
}

export interface PluginConfigsExportData {
  pluginConfigs: ExportedPluginConfig[];
}

// ============================================================================
// INSTANCE SETTINGS
// ============================================================================

/**
 * The name of the row an id inside an exported setting named on the exporting
 * instance. The importer finds the receiving instance's row of that kind by
 * name and puts its id in place of the archived one.
 */
export interface InstanceSettingRef {
  /**
   * Where the id sits in the setting's value: a field path (`''` for a value
   * that is itself the id), or for a map keyed by id, the entry's path
   * (`<path>.<id>`, or `<id>` when the value is the map).
   */
  path: string;
  kind: InstanceSettingIdKind;
  name: string;
}

/** One row of the `instance_settings` key/value table. */
export interface ExportedInstanceSetting {
  key: string;
  /** The value as stored: JSON. */
  value: string;
  /**
   * The names behind the ids in `value` (refactor 4.17 spec 6, §5.5).
   * Optional and additive: absent when the value names nothing, and in
   * archives written before 4.17.
   */
  refs?: InstanceSettingRef[];
}

/**
 * The "move my setup" export: configuration rather than content. Only keys
 * the instance-settings registry declares portable (class `preference` or
 * `setting`) travel; this instance's own bookkeeping never does — see
 * `listPortableInstanceSettings` in `lib/instance-settings`.
 */
export interface InstanceSettingsExportData {
  instanceSettings: ExportedInstanceSetting[];
}

/**
 * Union of all possible export data structures
 */
export type QuilltapExportData =
  | CharactersExportData
  | ChatsExportData
  | RoleplayTemplatesExportData
  | ConnectionProfilesExportData
  | ImageProfilesExportData
  | EmbeddingProfilesExportData
  | TagsExportData
  | ProjectsExportData
  | GroupsExportData
  | DocumentStoresExportData
  | FilesExportData
  | PromptTemplatesExportData
  | ProviderModelsExportData
  | PluginConfigsExportData
  | InstanceSettingsExportData;

/**
 * Complete export structure with manifest and data
 *
 * This is the full structure that gets serialized to JSON and packaged
 * in the .qtap export file.
 */
export interface QuilltapExport {
  manifest: QuilltapExportManifest;
  data: QuilltapExportData;
}

// ============================================================================
// NDJSON STREAMING FORMAT (qtap-ndjson v1)
// ============================================================================

/**
 * NDJSON envelope — always the first line of a streaming .qtap file.
 *
 * Detection rule: a .qtap file whose first parseable JSON value is an object
 * with `format === 'qtap-ndjson'` is streaming NDJSON. Anything else is
 * legacy monolithic JSON and goes through the old parser.
 */
export interface QtapNdjsonEnvelope {
  kind: '__envelope__';
  format: 'qtap-ndjson';
  version: 1;
  manifest: QuilltapExportManifest;
}

/**
 * NDJSON footer — optional final line carrying actual record counts so an
 * importer can verify the stream wasn't truncated. `manifest.counts` on the
 * envelope are best-effort and may be omitted for streaming; the footer is
 * authoritative.
 */
export interface QtapNdjsonFooter {
  kind: '__footer__';
  counts: QuilltapExportCounts;
  /** What was too damaged to export. Absent when nothing was. */
  omitted?: OmittedRecords[];
}

// One tagged record per line. `data` carries the entity payload; parent refs
// use the exporting instance's (old) IDs and are remapped at import time.

export interface QtapTagRecord {
  kind: 'tag';
  data: import('@/lib/schemas/types').Tag;
}

export interface QtapConnectionProfileRecord {
  kind: 'connection_profile';
  data: SanitizedConnectionProfile;
}

export interface QtapImageProfileRecord {
  kind: 'image_profile';
  data: SanitizedImageProfile;
}

export interface QtapEmbeddingProfileRecord {
  kind: 'embedding_profile';
  data: SanitizedEmbeddingProfile;
}

export interface QtapRoleplayTemplateRecord {
  kind: 'roleplay_template';
  data: ExportedRoleplayTemplate;
}

export interface QtapProjectRecord {
  kind: 'project';
  data: ExportedProject;
}

export interface QtapGroupRecord {
  kind: 'group';
  data: ExportedGroup;
}

/**
 * Character record carries the character row and resolved tag/persona names
 * but NOT wardrobeItems or pluginData — those stream as separate records so
 * large wardrobes don't blow up a single line.
 */
export interface QtapCharacterRecord {
  kind: 'character';
  data: Omit<ExportedCharacter, 'wardrobeItems' | 'pluginData'>;
}

export interface QtapWardrobeItemRecord {
  kind: 'wardrobe_item';
  characterId: string;
  data: ExportedWardrobeItem;
}

/**
 * One wear-ledger row (`wardrobe_wear_stats`): one wearer's tally for one
 * exported wardrobe item — a character-owned item (`wardrobe_item` record) or
 * a shared item riding as a `doc_mount_document` under a `Wardrobe/` folder.
 * Emitted after every other entity record, so an importer has seen every item
 * (and every chat and character) the row can point at. `itemId`,
 * `wearerCharacterId` and `lastWornChatId` are source-instance ids; the
 * importer remaps them, folds an unresolvable wearer into the item's
 * unattributed row, and drops a row whose item did not come along.
 */
export interface QtapWardrobeWearRecord {
  kind: 'wardrobe_wear';
  data: import('@/lib/schemas/wardrobe-wear.types').WardrobeWearStatsRow;
}

export interface QtapCharacterPluginDataRecord {
  kind: 'character_plugin_data';
  characterId: string;
  pluginName: string;
  data: unknown;
}

/**
 * Chat record carries metadata + resolved participant info but NOT the
 * messages — those stream as separate `chat_message` records so a chat with
 * tens of thousands of messages doesn't hit the per-line ceiling.
 */
export interface QtapChatRecord {
  kind: 'chat';
  data: Omit<ExportedChat, 'messages'>;
}

/** One row of a chat's transcript: a message, or (from 5.0.1) a `system` event. */
export interface QtapChatMessageRecord {
  kind: 'chat_message';
  chatId: string;
  data: ChatEvent;
}

/**
 * Memory record — deliberately `Omit<Memory, 'embedding'>`.
 *
 * Embeddings are instance-local caches, not portable data: they are enormous
 * (a serialized Float32Array is ~29.6 KB per memory) and they are only valid
 * against the model that produced them, so importing a foreign vector
 * silently corrupts semantic search whenever the dimensionality matches. The
 * importer re-embeds every memory it inserts. Re-introducing the field here
 * is a type error on purpose.
 */
export interface QtapMemoryRecord {
  kind: 'memory';
  data: Omit<import('@/lib/schemas/types').Memory, 'embedding'>;
}

/**
 * Conversation annotation streamed alongside its parent chat. Emitted after
 * every `chat_message` so importers can resolve `sourceMessageId` against
 * remapped message IDs.
 */
export interface QtapConversationAnnotationRecord {
  kind: 'conversation_annotation';
  chatId: string;
  data: import('@/lib/schemas/types').ConversationAnnotation;
}

/**
 * Chat document (Document Mode pane state) streamed alongside its parent
 * chat. Captures which doc-store / project document was open in the split
 * panel so split-pane state survives a round-trip.
 */
export interface QtapChatDocumentRecord {
  kind: 'chat_document';
  chatId: string;
  data: import('@/lib/schemas/chat-document.types').ChatDocument;
}

/**
 * One Inform row streamed alongside its parent chat. Emitted after every
 * `chat_message` (and before the annotations) so an importer can resolve
 * `recordMessageId` / `consumedByMessageId` against message IDs it has already
 * seen in this same stream.
 *
 * Consumed rows travel too: the row a past turn consumed is what lets a swipe
 * of that turn re-apply the same inform in the destination instance.
 */
export interface QtapChatInformRecord {
  kind: 'chat_inform';
  chatId: string;
  data: import('@/lib/schemas/chat-inform.types').ChatInform;
}

/**
 * One scene close streamed after its chat's messages: the ledger row with its
 * all-seeing record. Its message ids point at messages already seen in this
 * stream.
 */
export interface QtapChatSceneCloseRecord {
  kind: 'chat_scene_close';
  chatId: string;
  data: import('@/lib/schemas/history.types').ChatSceneClose;
}

/**
 * One outfit-history row streamed alongside its parent chat: one entry of one
 * character's numbered timeline, `isCurrent` marking the cursor. Ids are
 * source-instance ids; the importer mints a fresh `id`, remaps `chatId`,
 * `characterId` and `actorCharacterId`, and copies `entryIndex`, `isCurrent`,
 * `slots`, `actorToolName` and `createdAt` as they are.
 */
export interface QtapWardrobeHistoryRecord {
  kind: 'wardrobe_history';
  chatId: string;
  data: import('@/lib/schemas/chat-wardrobe-history.types').ChatWardrobeHistoryRow;
}

/**
 * One avatar-timeline row streamed alongside its parent chat. Ids are
 * source-instance ids; the importer mints a fresh `id`, remaps `chatId` and
 * `characterId`, follows `imageId` through the imported vault links, and
 * copies `effectiveAt`, `source` and `createdAt` as they are.
 */
export interface QtapAvatarTimelineRecord {
  kind: 'avatar_timeline';
  chatId: string;
  data: import('@/lib/schemas/chat-avatar-timeline.types').ChatAvatarTimelineRow;
}

/**
 * One disguise-ledger row streamed alongside its parent chat. Ids are
 * source-instance ids; the importer mints a fresh `id`, remaps `chatId` and
 * `characterId`, checks `participantId` and every seat in `knownTo` against
 * the seats the chat landed with (`"everyone"` is kept as it is), follows
 * `hostMessageId` to the imported message (or clears it), and copies
 * `entryIndex`, `effectiveAt`, the snapshot and the rest as they are.
 */
export interface QtapDisguiseTimelineRecord {
  kind: 'disguise_timeline';
  chatId: string;
  data: import('@/lib/schemas/chat-disguise-timeline.types').ChatDisguiseTimelineRow;
}

/**
 * One held letter (`held_mail`): mail addressed to a disguise nobody is
 * wearing. Emitted after every entity record, for the disguises whose files
 * the export carried (in a character vault or an exported store), the way
 * the wear ledger follows its wardrobe items. `disguiseId` travels verbatim
 * (a disguise's id lives in its file); `fromPostalId` is a character id or a
 * disguise id, remapped when it names an imported character.
 */
export interface QtapHeldMailRecord {
  kind: 'held_mail';
  data: import('@/lib/schemas/held-mail.types').HeldMailRow;
}

export interface QtapDocMountPointRecord {
  kind: 'doc_mount_point';
  data: ExportedDocumentStore;
}

export interface QtapDocMountFolderRecord {
  kind: 'doc_mount_folder';
  data: ExportedDocumentStoreFolder;
}

export interface QtapDocMountDocumentRecord {
  kind: 'doc_mount_document';
  data: ExportedDocumentStoreDocument;
}

/**
 * Blob metadata record, emitted once per blob *before* any data chunks.
 * Carries the blob's identity and size so the importer can allocate /
 * validate; the actual bytes arrive in one or more `doc_mount_blob_chunk`
 * records keyed by the same (mountPointId, sha256) tuple.
 */
export interface QtapDocMountBlobRecord {
  kind: 'doc_mount_blob';
  data: Omit<ExportedDocumentStoreBlob, 'dataBase64'> & {
    /** Total number of `doc_mount_blob_chunk` records that follow. */
    chunkCount: number;
  };
}

/**
 * Blob byte chunk. Emitted in order right after its parent `doc_mount_blob`.
 * Base64-encoded bytes are capped around 4 MB per chunk so we stay well below
 * the per-line safety cap and V8 string limits on both sides.
 */
export interface QtapDocMountBlobChunkRecord {
  kind: 'doc_mount_blob_chunk';
  /** Parent blob identity (matches the preceding doc_mount_blob record). */
  mountPointId: string;
  sha256: string;
  /** 0-based chunk index. */
  index: number;
  /** Total chunks for this blob (mirrors the parent's chunkCount). */
  total: number;
  /** Base64-encoded slice of the blob bytes for this chunk. */
  dataBase64: string;
}

export interface QtapProjectDocMountLinkRecord {
  kind: 'project_doc_mount_link';
  data: ExportedProjectDocMountLink;
}

/** One link's meta, after that link's record (see {@link ExportedDocumentStoreLinkMeta}). */
export interface QtapDocMountLinkMetaRecord {
  kind: 'doc_mount_link_meta';
  data: ExportedDocumentStoreLinkMeta;
}

/**
 * A legacy-folders-table row. Written before 4.17 ahead of the `file`
 * records; import-only now, and the importer ignores it.
 */
export interface QtapFolderRecord {
  kind: 'folder';
  data: ExportedFolder;
}

/**
 * A `files` row, as a `files` export carried it before 4.18. Import-only. Its
 * bytes follow as `file_blob*` records keyed by the row's id.
 */
export interface QtapFileRecord {
  kind: 'file';
  data: ExportedFile;
}

/**
 * A stored file (4.18 on). Its bytes follow as `file_blob*` records keyed by
 * its link id.
 */
export interface QtapLibraryFileRecord {
  kind: 'library_file';
  data: ExportedLibraryFile;
}

/**
 * File byte header, emitted once per file *before* its chunks — the exact
 * shape of the `doc_mount_blob` / `doc_mount_blob_chunk` pair, keyed by
 * `fileId` instead of (mountPointId, sha256). `fileId` is the `library_file`
 * record's id (a link id) from 4.18, the `file` record's id (a `files.id`)
 * before. Omitted entirely when the bytes couldn't be read (the file record
 * then carries `_bytesMissing`).
 */
export interface QtapFileBlobRecord {
  kind: 'file_blob';
  fileId: string;
  sha256: string;
  sizeBytes: number;
  /** Total number of `file_blob_chunk` records that follow. */
  chunkCount: number;
}

/**
 * File byte chunk, in order, right after its parent `file_blob`. Raw slices
 * are a multiple of 3 bytes so the base64 pieces concatenate cleanly — see
 * `BLOB_CHUNK_BYTES` in the writer.
 */
export interface QtapFileBlobChunkRecord {
  kind: 'file_blob_chunk';
  fileId: string;
  /** 0-based chunk index. */
  index: number;
  /** Total chunks for this file (mirrors the parent's chunkCount). */
  total: number;
  dataBase64: string;
}

export interface QtapPromptTemplateRecord {
  kind: 'prompt_template';
  data: import('@/lib/schemas/types').PromptTemplate;
}

export interface QtapProviderModelRecord {
  kind: 'provider_model';
  data: import('@/lib/schemas/types').ProviderModel;
}

export interface QtapPluginConfigRecord {
  kind: 'plugin_config';
  data: ExportedPluginConfig;
}

export interface QtapInstanceSettingRecord {
  kind: 'instance_setting';
  data: ExportedInstanceSetting;
}

/**
 * Discriminated union of every line that can appear in a streaming .qtap
 * file. Consumers switch on `kind` to dispatch.
 */
export type QtapRecord =
  | QtapNdjsonEnvelope
  | QtapNdjsonFooter
  | QtapTagRecord
  | QtapConnectionProfileRecord
  | QtapImageProfileRecord
  | QtapEmbeddingProfileRecord
  | QtapRoleplayTemplateRecord
  | QtapProjectRecord
  | QtapGroupRecord
  | QtapCharacterRecord
  | QtapWardrobeItemRecord
  | QtapWardrobeWearRecord
  | QtapCharacterPluginDataRecord
  | QtapChatRecord
  | QtapChatMessageRecord
  | QtapChatInformRecord
  | QtapChatSceneCloseRecord
  | QtapWardrobeHistoryRecord
  | QtapAvatarTimelineRecord
  | QtapDisguiseTimelineRecord
  | QtapHeldMailRecord
  | QtapConversationAnnotationRecord
  | QtapChatDocumentRecord
  | QtapMemoryRecord
  | QtapDocMountPointRecord
  | QtapDocMountFolderRecord
  | QtapDocMountDocumentRecord
  | QtapDocMountBlobRecord
  | QtapDocMountBlobChunkRecord
  | QtapProjectDocMountLinkRecord
  | QtapDocMountLinkMetaRecord
  | QtapFolderRecord
  | QtapFileRecord
  | QtapLibraryFileRecord
  | QtapFileBlobRecord
  | QtapFileBlobChunkRecord
  | QtapPromptTemplateRecord
  | QtapProviderModelRecord
  | QtapPluginConfigRecord
  | QtapInstanceSettingRecord;

// ============================================================================
// EXPORT API TYPES
// ============================================================================

/**
 * Options for creating an export
 */
export interface ExportOptions {
  /** Type of entity to export */
  type: ExportEntityType;
  /** Scope of export */
  scope: 'all' | 'selected';
  /** Entity IDs to export (required if scope is 'selected') */
  selectedIds?: string[];
  /** Whether to include related memories */
  includeMemories?: boolean;
  /** Whether to preserve source IDs during import/re-hydration */
  preserveIds?: boolean;
}

/**
 * Preview information for an export operation
 * Used by the UI to show what will be exported before creation
 */
export interface ExportPreview {
  /** Type of entities to be exported */
  type: ExportEntityType;
  /** List of entities with basic info */
  entities: Array<{
    id: string;
    name: string;
  }>;
  /** Number of memories that will be included (if applicable) */
  memoryCount?: number;
  /**
   * Character vaults riding along in the bundle. Set only for the `characters`
   * type, where each character's document store now travels with it (WP A2).
   */
  vaults?: {
    /** Character vaults included (one per character that has one). */
    stores: number;
    /** Text documents across those vaults (properties, mail, notes). */
    documents: number;
    /** Binary files across those vaults (photos, attachments). */
    blobs: number;
    /**
     * Rough size of the finished `.qtap`, in bytes. Blob bytes dominate and
     * are counted base64-inflated (4/3); everything else is a small constant
     * beside them. An estimate, deliberately not a promise.
     */
    estimatedBytes: number;
  };
}

// ============================================================================
// IMPORT TYPES
// ============================================================================

/**
 * Conflict resolution strategy when importing
 */
export type ConflictStrategy = 'skip' | 'overwrite' | 'duplicate';

/**
 * Options for importing an export
 */
export interface ImportOptions {
  /** How to handle conflicting entities */
  conflictStrategy: ConflictStrategy;
  /** Whether to import memories */
  includeMemories: boolean;
  /** Whether to import related entities (profiles, templates, etc.) */
  includeRelatedEntities: boolean;
  /** Whether to preserve source IDs and fail on collisions */
  preserveIds?: boolean;
}

/**
 * Preview of an import operation
 * Shows what will be imported before confirmation
 */
export interface ImportPreview {
  /** Type of entities in the export */
  type: ExportEntityType;
  /** Number of primary entities to import */
  entityCount: number;
  /** Number of memories to import (if applicable) */
  memoryCount?: number;
  /** Number of related entities to import */
  relatedEntityCount?: number;
  /** Entities that would conflict with existing data */
  conflicts: Array<{
    id: string;
    name: string;
    existingId: string;
    existingName: string;
  }>;
}

/**
 * Result of an import operation
 */
export interface ImportResult {
  /** Whether the import was successful */
  success: boolean;
  /** Number of entities imported */
  importedCount: number;
  /** Number of memories imported */
  memoriesImported: number;
  /** Number of related entities imported */
  relatedEntitiesImported: number;
  /** Mapping of old IDs to new IDs (for ID remapping) */
  idMapping: Record<string, string>;
  /** Any warnings that occurred during import */
  warnings: string[];
  /** Error message if import failed */
  error?: string;
}

// ============================================================================
// EXPORT UTILITY TYPES
// ============================================================================
