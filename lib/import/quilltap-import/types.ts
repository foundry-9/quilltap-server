/**
 * Shared types for the Quilltap import pipeline: the loosened "any export
 * shape" accessor, the public preview/options/result interfaces, and the
 * internal id-mapping and per-entity count structures threaded through the
 * entity importers.
 *
 * @module import/quilltap-import/types
 */

import type { Tag, Memory } from '@/lib/schemas/types';
import { TimestampSchema } from '@/lib/schemas/common.types';
import { TagArrivals, type TagNaming } from '@/lib/backup/arrival/tags';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type {
  QuilltapExportManifest,
  QuilltapExport,
  QuilltapExportCounts,
  ImportOptions as ExportImportOptions,
  ExportedCharacter,
  ExportedChat,
  ExportedRoleplayTemplate,
  ExportedProject,
  ExportedGroup,
  SanitizedConnectionProfile,
  SanitizedImageProfile,
  SanitizedEmbeddingProfile,
  ExportedDocumentStore,
  ExportedDocumentStoreDocument,
  ExportedDocumentStoreBlob,
  ExportedProjectDocMountLink,
  ExportedFileWithBytes,
  ExportedLibraryFileWithBytes,
  ExportedDocumentStoreLinkMeta,
  ExportedPluginConfig,
  ExportedInstanceSetting,
} from '@/lib/export/types';

/**
 * Combined export data type for easier access
 * Allows accessing any possible property from the union
 */
export interface AnyExportData {
  characters?: ExportedCharacter[];
  chats?: ExportedChat[];
  tags?: Tag[];
  connectionProfiles?: SanitizedConnectionProfile[];
  imageProfiles?: SanitizedImageProfile[];
  embeddingProfiles?: SanitizedEmbeddingProfile[];
  roleplayTemplates?: ExportedRoleplayTemplate[];
  projects?: ExportedProject[];
  groups?: ExportedGroup[];
  memories?: Memory[];
  // Document store export payload (Scriptorium)
  mountPoints?: ExportedDocumentStore[];
  /**
   * Folder rows. A `document-stores` (or `characters`) archive puts
   * `ExportedDocumentStoreFolder` here. A `files` archive written before 4.17
   * put `ExportedFolder` here (rows of the legacy folders table); the files
   * importer ignores them, and the store importer is gated on `mountPoints`,
   * so the two never meet.
   */
  folders?: any[];
  documents?: ExportedDocumentStoreDocument[];
  blobs?: ExportedDocumentStoreBlob[];
  projectLinks?: ExportedProjectDocMountLink[];
  /** The link meta beside `documents` and `blobs` (4.18 on). */
  linkMeta?: ExportedDocumentStoreLinkMeta[];
  // Chat sidecars (per-chat annotations + Document Mode pane state + Informs)
  conversationAnnotations?: import('@/lib/schemas/types').ConversationAnnotation[];
  chatDocuments?: import('@/lib/schemas/chat-document.types').ChatDocument[];
  chatInforms?: import('@/lib/schemas/chat-inform.types').ChatInform[];
  chatSceneCloses?: import('@/lib/schemas/history.types').ChatSceneClose[];
  // Outfit-history rows for the bundle's chats
  wardrobeHistory?: import('@/lib/schemas/chat-wardrobe-history.types').ChatWardrobeHistoryRow[];
  // Avatar-timeline rows for the bundle's chats
  avatarTimeline?: import('@/lib/schemas/chat-avatar-timeline.types').ChatAvatarTimelineRow[];
  // Disguise-ledger rows for the bundle's chats
  disguiseTimeline?: import('@/lib/schemas/chat-disguise-timeline.types').ChatDisguiseTimelineRow[];
  // Held mail for the bundle's disguises (characters and document-stores exports)
  heldMail?: import('@/lib/schemas/held-mail.types').HeldMailRow[];
  // Wear-ledger rows for the bundle's wardrobe items (characters and
  // document-stores exports)
  wardrobeWear?: import('@/lib/schemas/wardrobe-wear.types').WardrobeWearStatsRow[];
  // General file library: `libraryFiles` (stored files, 4.18 on) and `files`
  // (`files` rows, before 4.18). The importer reads both through one path.
  libraryFiles?: ExportedLibraryFileWithBytes[];
  files?: ExportedFileWithBytes[];
  // Configuration / catalogue export types
  promptTemplates?: import('@/lib/schemas/types').PromptTemplate[];
  providerModels?: import('@/lib/schemas/types').ProviderModel[];
  pluginConfigs?: ExportedPluginConfig[];
  instanceSettings?: ExportedInstanceSetting[];
}

/**
 * Helper to get export data as the combined type for easier access
 */
export function getExportData(exportData: QuilltapExport): AnyExportData {
  return exportData.data as AnyExportData;
}

export interface ImportPreviewEntity {
  id: string;
  name: string;
  exists: boolean;
  /** When a cross-instance name match is found, this holds the existing entity's ID */
  matchedExistingId?: string;
  /**
   * Short human-readable note shown beside the entity — used to warn that a
   * plugin config arrived with its secret keys redacted and they must be
   * re-entered by hand.
   */
  detail?: string;
  /**
   * For a document store that reads a folder on this machine (filesystem or
   * Obsidian): the folder the archive names. Such a store is imported
   * disabled, and an existing store's folder is never replaced.
   */
  basePath?: string;
}

export interface ImportPreview {
  manifest: QuilltapExportManifest;
  entities: {
    characters?: ImportPreviewEntity[];
    chats?: ImportPreviewEntity[];
    roleplayTemplates?: ImportPreviewEntity[];
    connectionProfiles?: ImportPreviewEntity[];
    imageProfiles?: ImportPreviewEntity[];
    embeddingProfiles?: ImportPreviewEntity[];
    tags?: ImportPreviewEntity[];
    projects?: ImportPreviewEntity[];
    groups?: ImportPreviewEntity[];
    documentStores?: ImportPreviewEntity[];
    files?: ImportPreviewEntity[];
    promptTemplates?: ImportPreviewEntity[];
    providerModels?: ImportPreviewEntity[];
    pluginConfigs?: ImportPreviewEntity[];
    instanceSettings?: ImportPreviewEntity[];
    memories?: { count: number };
  };
  conflictCounts: Record<string, number>;
}

/**
 * How a `preserveIds` import treats a claimed id that already exists.
 *
 * - `refuse-on-collision` (the default, WP B1): any collision refuses the
 *   whole import before a single write — no partial application, no silent
 *   remint. Right for importing a stranger's bundle into supposedly-empty
 *   space.
 * - `skip-if-present` (spec §6 / F4, **rehydrate only**): rehydration
 *   restores a bundle into a mount that still exists, so it collides by
 *   construction on the mount point, every surviving folder, the managed
 *   documents, the avatar blob and its link. An id already present inside
 *   the *target character's own vault* (or the target character itself, or
 *   its own memories) is skipped — the surviving row wins and the record is
 *   not imported. So is the link of a file that a person moved out of the vault
 *   while the character was archived: the file stays in the store it was moved
 *   to, and a warning says so. An id that exists anywhere else — a different mount, a
 *   different character, another character's memory — still refuses the
 *   whole import, atomically, exactly as `refuse-on-collision` would.
 *
 * The ordinary import wizard must never pass `skip-if-present`: silently
 * skipping a colliding id there is precisely the partial application the
 * refuse rule exists to prevent.
 */
export type PreserveIdsMode =
  | { mode: 'refuse-on-collision' }
  | {
      mode: 'skip-if-present';
      /** The archived character being rehydrated. */
      targetCharacterId: string;
      /** Its surviving vault mount point (null when it never had one). */
      targetVaultMountPointId: string | null;
    };

export interface ImportOptions extends ExportImportOptions {
  /**
   * The preview's selection, keyed by preview entity kind. A kind listed is
   * cut to its ids (an empty list keeps none); a kind absent is imported
   * whole. Applied by `applyImportSelection` (`selection.ts`).
   */
  selectedIds?: Record<string, string[]>;
  /** Whether to preserve source IDs and fail on collisions */
  preserveIds?: boolean;
  /**
   * Collision handling for `preserveIds` imports. Defaults to
   * `refuse-on-collision`; only the rehydrate path passes `skip-if-present`.
   * Ignored when `preserveIds` is not set.
   */
  preserveIdsMode?: PreserveIdsMode;
  /**
   * Whose dates the arriving rows bear: `kept`, the file's, for what a person
   * exported or archived; `now`, this import's, for sample material we ship,
   * which should not be as old as the release that packed it. Left out it is
   * `kept`, so a caller that forgets loses nothing. Read through
   * {@link arrivalDates}.
   */
  dates?: 'kept' | 'now';
  /**
   * Ids of memories here that the caller retires once the import is in. They do
   * not count as already here, so the file's memories arrive beside them, each
   * under an id that is free. Read only where the import looks for memories
   * that are here: not under `preserveIds` or `duplicate`.
   */
  retiring?: ReadonlySet<string>;
}

/**
 * The `createdAt` / `updatedAt` an arriving row is created with, for the
 * repository's `CreateOptions`. A date the file lacks, or holds in a form the
 * schema would refuse, is left out and the repository stamps the row now: a
 * bad date never costs the row.
 */
export function arrivalDates(
  row: { createdAt?: unknown; updatedAt?: unknown },
  options: Pick<ImportOptions, 'dates'>
): { createdAt?: string; updatedAt?: string } {
  if (options.dates === 'now') return {};
  const createdAt = TimestampSchema.safeParse(row.createdAt);
  const updatedAt = TimestampSchema.safeParse(row.updatedAt);
  return {
    ...(createdAt.success ? { createdAt: createdAt.data } : {}),
    ...(updatedAt.success ? { updatedAt: updatedAt.data } : {}),
  };
}

/**
 * Repository `create` options for a `preserveIds` import: carry the source id
 * through to the insert, or nothing at all when ids are being reminted.
 */
export function getPreserveIdsCreateOptions(sourceId: string | undefined, options: ImportOptions) {
  if (!sourceId || !options.preserveIds) return undefined;
  return { id: sourceId };
}

export interface ImportResult {
  success: boolean;
  imported: QuilltapExportCounts;
  skipped: QuilltapExportCounts;
  warnings: string[];
  /** Why a wake's import was refused, in a sentence for the person, when they can clear the way themselves. */
  refusal?: string;
  /**
   * Destination character IDs touched by the import (the values of the
   * character id-map). For the `duplicate` conflict strategy these are the
   * newly created characters; consumers such as the Salon "Summon from Lore"
   * flow read this to find the character that was just brought into being.
   */
  importedCharacterIds: string[];
}

export interface IdMappingState {
  tags: Map<string, string>;
  /** How this import brings tags in; through {@link tagArrivals}. */
  tagArrivals?: TagArrivals;
  characters: Map<string, string>;
  chats: Map<string, string>;
  connectionProfiles: Map<string, string>;
  imageProfiles: Map<string, string>;
  embeddingProfiles: Map<string, string>;
  roleplayTemplates: Map<string, string>;
  projects: Map<string, string>;
  groups: Map<string, string>;
  mountPoints: Map<string, string>;
  /**
   * `idMaps.storedFiles` (refactor 4.17 file identity spec §5.9): a stored
   * file's id in the bundle → the link id this import gave it. Keys are the
   * bundle's link ids (a document-store link the store phase wrote) and, for
   * a bundle from before 4.17, its `files.id`s (a `file` record the file
   * library phase wrote, a wardrobe picture's `_imageFiles` entry). Every
   * stored-file reference the import writes is translated through it, so a
   * reference lands as a link id; an id it does not hold is kept only when it
   * is a link here already.
   */
  storedFiles: Map<string, string>;
  /**
   * New character id → the vault mount-point id the bundle claimed in the
   * *source* instance. Populated only for characters the importer actually
   * created, because `characters.create()` drops the incoming pointer and
   * provisions a scaffold vault of its own — so the character row can no
   * longer tell reconciliation which store the bundle meant. Reconciliation
   * uses it to repoint the character at its imported vault and cascade-delete
   * the scaffold (bundle wins, whole-store).
   */
  characterVaultMounts: Map<string, string>;
  /**
   * Source vault mount-point ids belonging to characters the importer
   * *skipped*. Their store records are dropped before the document-store
   * phase: importing them would strand an orphan store no character points at.
   */
  skippedCharacterVaults: Set<string>;
  /**
   * Ids the `skip-if-present` preflight sanctioned as already-present inside
   * the rehydrate target (see {@link PreserveIdsMode}). Importers skip these
   * records — the surviving row wins — instead of re-creating them. Always
   * empty under `refuse-on-collision`, where the preflight guarantees no
   * claimed id exists at all.
   */
  preserveIdsSkips: Set<string>;
  /**
   * Of those, the links that a person moved out of the vault of an archived
   * character. What names one still means it, but nothing of the bundle is
   * written beside it.
   */
  movedOutLinks?: Set<string>;
  /**
   * The file's ids of links that a store had already when Skip added to it;
   * what names one means the one here, but nothing of the file is written
   * beside it.
   */
  linksLeftAlone?: Set<string>;
  /**
   * Source wardrobe item id → the id `importCharacterWardrobeItems` minted for
   * it. Read by the wear-ledger import; a `Wardrobe/*.md` document carried in
   * an imported store (the character's own vault included) overrides it,
   * because the bundle's vault wins over the scaffold those items landed in.
   */
  wardrobeItems: Map<string, string>;
  /**
   * Source chat id → (source message id → the id the chat import minted for
   * it). Present only for chats created under a fresh id (the `duplicate`
   * strategy, or any import without `preserveIds`), whose messages are
   * reminted because `chat_messages.id` is global (bug 228). Keyed per chat
   * because two chats in one bundle can share source message ids, and an
   * entry is recorded only once its message has actually been inserted.
   * Read through `remapImportedMessageId` by every sidecar that names a
   * message: informs, conversation annotations, memories, file `linkedTo`.
   */
  messages: Map<string, Map<string, string>>;
  /**
   * Source ids of the chats whose row (and transcript) this import wrote —
   * created, duplicated or overwritten. A chat sidecar (annotations, Document
   * Mode state, informs, outfit history, avatar timeline, disguise ledger) is
   * inserted only for a chat in this set: a skipped chat keeps the sidecars it
   * already has, and inserting the bundle's again duplicated them on every
   * re-import (#193).
   */
  writtenChats: Set<string>;
  /**
   * Source chat id → the title its row was created under, for each chat in
   * `writtenChats`. A duplicate's is not the bundle's title: that one is still
   * the original's here, so a warning about the copy must not use it (#1099).
   */
  writtenChatTitles?: Map<string, string>;
  /**
   * Source scene-close id → the id its imported row got. A close keeps its
   * id when it is free; when it is taken (a re-import beside the original
   * chat) it gets a new one, and the imported memories' `sceneCloseId`
   * follows it here, so removing the close and its recall handle find them.
   */
  sceneCloses: Map<string, string>;
  /**
   * Destination ids of every row this import wrote (created, duplicated or
   * overwritten), of any kind. Reconciliation rewrites only these: a row the
   * import skipped is the instance's own, and its references are not the
   * bundle's to remap.
   */
  writtenRows: Set<string>;
  /**
   * The document stores here that the import was to overwrite and left as they
   * were: one that was in use, or whose new contents could not be written. What
   * the file says of such a store leads to it, and nothing of the file is
   * written into it, its items included.
   */
  storesLeftAlone?: Set<string>;
}

/** Record a row the import wrote, so reconciliation visits it. */
export function noteWritten(idMaps: IdMappingState, outcome: { status: string; id?: string }): void {
  if ((outcome.status === 'created' || outcome.status === 'updated') && outcome.id) {
    idMaps.writtenRows.add(outcome.id);
  }
}

/** The one {@link TagArrivals} of an import run, which reads the tags here once. */
export function tagArrivals(idMaps: IdMappingState, repos: Pick<RepositoryContainer, 'tags'>, warnings: string[]): TagArrivals {
  return (idMaps.tagArrivals ??= new TagArrivals(repos.tags, warnings));
}

/**
 * Bring in the tags that an exported row names, when this import wrote the row.
 * Reconciliation then points the row at them through `idMaps.tags`.
 */
export async function arriveTagsOfWritten(
  outcome: { status: string },
  row: TagNaming,
  options: ImportOptions,
  idMaps: IdMappingState,
  repos: Pick<RepositoryContainer, 'tags'>,
  warnings: string[],
): Promise<void> {
  if (outcome.status !== 'created' && outcome.status !== 'updated') return;
  await tagArrivals(idMaps, repos, warnings).arriveNamedBy(row, { preserveIds: options.preserveIds, idMap: idMaps.tags });
}

/** A fresh, empty id-mapping state for one import run. */
export function createIdMappingState(): IdMappingState {
  return {
    tags: new Map(),
    characters: new Map(),
    chats: new Map(),
    connectionProfiles: new Map(),
    imageProfiles: new Map(),
    embeddingProfiles: new Map(),
    roleplayTemplates: new Map(),
    projects: new Map(),
    groups: new Map(),
    mountPoints: new Map(),
    storedFiles: new Map(),
    characterVaultMounts: new Map(),
    skippedCharacterVaults: new Set(),
    preserveIdsSkips: new Set(),
    wardrobeItems: new Map(),
    messages: new Map(),
    writtenChats: new Set(),
    writtenChatTitles: new Map(),
    sceneCloses: new Map(),
    writtenRows: new Set(),
  };
}

/** How a timeline importer answers a failure, and what its caller already knows. */
export interface TimelineImportOptions {
  /**
   * True for an error that must stop the import of these rows instead of
   * costing one of them: a failed write inside a replaced chat's transaction.
   */
  abortOn?: (error: unknown) => boolean;
}

export interface ImportCounts {
  imported: number;
  skipped: number;
  messages?: number;
}

/**
 * An importer's counts, read off its outcome tally: imported is every row the
 * import wrote (created or overwritten), skipped every row it left alone.
 * Failures are neither; they are named in the warnings.
 */
export function countsFrom(tally: { written: number; skipped: number }): ImportCounts {
  return { imported: tally.written, skipped: tally.skipped };
}

export interface DocumentStoreImportCounts {
  mountPoints: number;
  folders: number;
  documents: number;
  blobs: number;
  projectLinks: number;
  /** Links given the meta the bundle carried for them (4.18 bundles). */
  linkMeta: number;
  skippedStores: number;
  skippedFolders: number;
  skippedDocuments: number;
  skippedBlobs: number;
}
