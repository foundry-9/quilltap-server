/**
 * NDJSON export writer (qtap-ndjson v1).
 *
 * Streams `.qtap` exports one record per line so the pipeline never holds
 * the whole payload in a single V8 string. Each entity is emitted as soon
 * as it's loaded from its repository, and large blob bytes are split into
 * 3 MB chunks (~4 MB once base64-encoded) so even a multi-gigabyte document
 * store exports without hitting string-length ceilings.
 *
 * An export is whole or it fails: a read that fails ends the stream with its
 * error, and a row that is there and damaged is left out and counted in the
 * footer (`left-out.ts`). So no `catch` here goes on, and a list whose finder
 * leaves damaged rows out is read with its `readEvery…`.
 */

import { withBundleCursorFields } from '@/lib/memory/extraction/cursor-bundle';
import { idsOfThingsGone, withoutGone } from '@/lib/file-storage/removals-owed';
import { logger as baseLogger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import packageJson from '@/package.json';
import type {
  ExportOptions,
  QuilltapExportManifest,
  QuilltapExportCounts,
  QtapRecord,
  ExportedCharacter,
  ExportedChat,
  ExportedRoleplayTemplate,
  ExportedTagName,
  ExportedProject,
  ExportedGroup,
  SanitizedConnectionProfile,
  SanitizedImageProfile,
  SanitizedEmbeddingProfile,
  ExportedWardrobeItem,
} from './types';
import type { Character, Memory } from '@/lib/schemas/types';
import { isTextDocumentFileType, type DocMountLinkMeta } from '@/lib/schemas/mount-index.types';
import { readStoredFileBytes } from '@/lib/files/stored-file-ref';
import { findProjectFileStats } from '@/lib/projects/project-file-stats';
import { docStoreExportExclusion } from './excluded-files';
import { exportedClosedFlags } from './closed-flags';
import {
  exportedLinkMeta,
  libraryFileRecord,
  loadLibraryFileContext,
  readExportableLibraryFiles,
} from './library-files';
import { chosenOf, LeftOut, refuseDamaged, unlessDamaged } from './left-out';
import { redactPluginConfigSecrets } from '@/lib/plugins/config-secrets';
import { listPortableInstanceSettings } from '@/lib/instance-settings';
import { createInstanceSettingNameIndex, instanceSettingRefs } from './instance-setting-names';
import { isWardrobeItemDocumentPath, wardrobeItemIdForDocument } from '@/lib/wardrobe/vault-parsers';
import { isDisguiseDocumentPath, parseDisguiseFile } from '@/lib/disguises/vault-readers';
import { readOr } from '@/lib/database/repositories/read-or';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { recordedRowRepairs } from '@/lib/backup/row-repairs';
import { isSvgFilePath } from '@/lib/mount-index/text-file-types';
import { detectNativeText } from '@/lib/mount-index/path-utils';
import { openStoppable, RunStoppedError, type OpenRun } from '@/lib/process/stoppable-runs';

const logger = baseLogger.child({ module: 'export:ndjson-writer' });
const APP_VERSION = packageJson.version;

/**
 * Raw bytes per blob chunk. 3 MB raw → ~4 MB base64 per line, comfortably
 * below the 128 MB per-line safety cap on the reader side and well clear of
 * V8's ~512 MB string ceiling.
 *
 * Must stay a multiple of 3: each chunk is base64-encoded *separately* and the
 * reader rejoins the encoded strings, so only the final chunk may carry
 * padding. Any other size would splice `=` characters into the middle of the
 * joined payload and corrupt every multi-chunk blob.
 */
const BLOB_CHUNK_BYTES = 3 * 1024 * 1024;

/**
 * How many chunk records `bytes` splits into. Never zero: an empty blob still
 * travels as one (empty) chunk, so the reader's "all chunks received" gate
 * closes for it like any other.
 */
function chunkCountFor(bytes: Uint8Array): number {
  return Math.max(1, Math.ceil(bytes.length / BLOB_CHUNK_BYTES));
}

/**
 * Slice `bytes` into the `{ index, total, dataBase64 }` triples every blob
 * chunk record carries. `BLOB_CHUNK_BYTES` is a multiple of 3, so only the last
 * slice's base64 can carry padding and the reader concatenates the pieces
 * verbatim.
 */
function* chunkBase64(
  bytes: Buffer
): Generator<{ index: number; total: number; dataBase64: string }> {
  const total = chunkCountFor(bytes);
  for (let index = 0; index < total; index++) {
    const start = index * BLOB_CHUNK_BYTES;
    const end = Math.min(start + BLOB_CHUNK_BYTES, bytes.length);
    yield { index, total, dataBase64: bytes.subarray(start, end).toString('base64') };
  }
}

// ============================================================================
// HELPERS (profile sanitization + tag/API-key label resolution for export)
// ============================================================================

/**
 * What the tags of a row are called, for another instance to know them by. A tag
 * that is gone or damaged has no name and is left out, so `_tagNames` (written
 * for older versions) can be shorter than the row's `tags`; `_tags` pairs each
 * name with its id.
 */
async function resolveTagNames(
  repos: RepositoryContainer,
  tagIds: string[] | undefined
): Promise<{ _tagNames?: string[]; _tags?: ExportedTagName[] }> {
  const named: ExportedTagName[] = [];
  for (const tagId of tagIds ?? []) {
    const tag = await unlessDamaged(() => repos.tags.findById(tagId));
    if (tag) named.push({ id: tag.id, name: tag.name });
  }
  return named.length > 0 ? { _tagNames: named.map(({ name }) => name), _tags: named } : {};
}

async function resolveApiKeyLabel(
  repos: RepositoryContainer,
  apiKeyId?: string | null
): Promise<string | undefined> {
  if (!apiKeyId) return undefined;
  return readOr<string | undefined>(
    undefined,
    async () => (await repos.connections.findApiKeyById(apiKeyId))?.label,
    'the profile travels without the name of its API key',
  );
}

function sanitizeProfile<T extends { apiKeyId?: string | null }>(
  profile: T,
  apiKeyLabel?: string
): Omit<T, 'apiKeyId'> & { _apiKeyLabel?: string } {
  const { apiKeyId: _omit, ...rest } = profile;
  return {
    ...rest,
    ...(apiKeyLabel && { _apiKeyLabel: apiKeyLabel }),
  } as Omit<T, 'apiKeyId'> & { _apiKeyLabel?: string };
}

/**
 * Drop the hydrated vector off a memory before it leaves the instance.
 *
 * Two reasons, both load-bearing:
 *
 *  1. **Size.** `Memory.embedding` is a `Float32Array`, and `JSON.stringify`
 *     turns a typed array into an index-keyed object — ~29.6 KB per memory.
 *     A real corpus made embeddings 99.7% of the export (791 MB → ~2.5 MB
 *     once stripped).
 *  2. **Correctness.** A vector is only meaningful against the model that
 *     produced it. Shipping one into an instance governed by a different
 *     embedding standard silently poisons the corpus whenever the
 *     dimensionality happens to match, and nothing downstream can detect it.
 *
 * The importer re-embeds what it inserts (see `executeImport`), so no
 * information is lost — only a cache that must be rebuilt locally anyway.
 */
function stripEmbedding(memory: Memory): Omit<Memory, 'embedding'> {
  const { embedding: _embedding, ...rest } = memory;
  return rest;
}

function buildManifest(
  options: ExportOptions,
  counts: QuilltapExportCounts
): QuilltapExportManifest {
  const rowRepairs = recordedRowRepairs();
  return {
    format: 'quilltap-export',
    version: '1.0',
    exportType: options.type,
    createdAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    ...(rowRepairs && { rowRepairs }),
    settings: {
      includeMemories: options.includeMemories ?? false,
      scope: options.scope,
      selectedIds: options.selectedIds ?? [],
      preserveIds: options.preserveIds ?? false,
    },
    characterPluginDataDecoded: true,
    counts,
  };
}

/** Yield and bump the matching counter in one place. */
function bump(counts: QuilltapExportCounts, key: keyof QuilltapExportCounts, delta = 1): void {
  counts[key] = (counts[key] ?? 0) + delta;
}

/** What every part of one export shares. */
interface ExportRun {
  counts: QuilltapExportCounts;
  /** What was too damaged to export. */
  leftOut: LeftOut;
  /** Ids of every wardrobe item the export carries, for the wear-ledger tail. */
  wardrobeItemIds: Set<string>;
  /** Ids of every disguise the export carries, for the held-mail tail. */
  disguiseIds: Set<string>;
}

// ============================================================================
// PER-ENTITY ASYNC GENERATORS
// ============================================================================

/** A character with its vault laid over it. The vault's own row is asked for too, while the character can still be left out whole. */
async function readCharacterForExport(repos: RepositoryContainer, id: string): Promise<Character | null> {
  const character = await repos.characters.findById(id);
  if (character?.characterDocumentMountPointId) await repos.docMountPoints.findById(character.characterDocumentMountPointId);
  return character;
}

async function* streamCharacters(
  ids: string[],
  includeMemories: boolean,
  run: ExportRun
): AsyncGenerator<QtapRecord> {
  const { counts, leftOut, wardrobeItemIds } = run;
  const repos = getRepositories();
  const globalRepos = getRepositories();

  for (const id of ids) {
    // Use the vault-aware lookup so managed fields (identity, description,
    // manifesto, personality, etc.) land in the export. The raw lookup would
    // skip the overlay and emit the empty DB columns left behind by the 4.6
    // cutover, producing a hollow record.
    const character = await leftOut.one('character', () => readCharacterForExport(repos, id));
    if (!character) continue;

    const tagNames = await resolveTagNames(repos, character.tags);
    const record: ExportedCharacter = {
      ...character,
      ...tagNames,
    };

    // Emit the character row first (without wardrobe/pluginData nested).
    const { wardrobeItems: _w, pluginData: _p, ...charOnly } = record;
    yield { kind: 'character', data: charOnly };
    bump(counts, 'characters');

    // Wardrobe items — one record each. Read through the overlay: post-cutover
    // the character vault is the authoritative store, not the wardrobe_items table.
    // Archived garments too: the vault carries their documents and picture
    // blobs regardless, and an archived item's record is what lets the
    // importer re-mint its pictures and keep its ledger rows.
    const wardrobeItems = await globalRepos.wardrobe.findByCharacterId(id, true);
    for (const item of wardrobeItems) {
      // `origin` is a read-time annotation the list endpoints attach; the
      // repository never sets it, and it must never ride into a bundle.
      const { origin: _origin, ...rest } = item as typeof item & { origin?: unknown };
      // The item's pictures ride in the vault below (Wardrobe/images/<itemId>/),
      // each blob followed by its link's meta: `_imageFiles` is no longer
      // written (refactor 4.17 Phase 10), and `imageFileId` names a vault link.
      const data: ExportedWardrobeItem = rest;
      yield { kind: 'wardrobe_item', characterId: id, data };
      // Character-owned items only: a shared item the overlay might surface
      // here is not this bundle's to carry, nor is its wear ledger.
      if (data.characterId) wardrobeItemIds.add(data.id);
    }

    // Plugin data — one record per plugin.
    const pluginData = await globalRepos.characterPluginData.readEveryOfCharacter(id);
    for (const { pluginName, data } of leftOut.rows('character_plugin_data', pluginData, character.name)) {
      yield { kind: 'character_plugin_data', characterId: id, pluginName, data };
    }

    // The character's vault travels with the character (WP A2). Without it a
    // cross-instance import lands a faceless, mail-less, photo-less character:
    // `defaultImageId` and every `avatarOverrides[].imageId` are
    // `doc_mount_file_links.id` values in *this* instance's vault, so with no
    // store records to remap through they dangle (Bug 52).
    //
    // Doc-store records are parented by `mountPointId`, not `characterId`, so
    // their position relative to the `character` line is free; they sit here
    // for readability. `skipProjectLinks` because a character vault never has
    // any — the flag just keeps the bundle clean.
    if (character.characterDocumentMountPointId) {
      yield* streamOneStore(globalRepos, character.characterDocumentMountPointId, run, { skipProjectLinks: true });
    }

    // Memories for this character — emitted right after, so the importer
    // can remap characterId from idMap without buffering.
    if (includeMemories) {
      const memories = await repos.memories.readEveryOfCharacter(id);
      for (const memory of leftOut.rows('memory', memories, character.name)) {
        // Embeddings never travel (see stripEmbedding).
        yield { kind: 'memory', data: stripEmbedding(memory) };
        bump(counts, 'memories');
      }
    }
  }
}

async function* streamChats(
  ids: string[],
  includeMemories: boolean,
  { counts, leftOut }: ExportRun
): AsyncGenerator<QtapRecord> {
  const repos = getRepositories();

  // The fold passes' cursors for every exported chat, in one read.
  const cursors = ids.length === 1
    ? new Map([[ids[0], await repos.memoryExtractionCursors.findByChatId(ids[0])]])
    : await repos.memoryExtractionCursors.findAllByChat();

  for (const id of ids) {
    const chat = await leftOut.one('chat', () => repos.chats.findById(id));
    if (!chat) continue;
    const of = chat.title;

    const tagNames = await resolveTagNames(repos, chat.tags);
    const participantInfo = await Promise.all(
      chat.participants.map(async (p) => {
        let characterName: string | undefined;
        if (p.type === 'CHARACTER' && p.characterId) {
          // The bare row: a name needs no vault, so one that cannot be read
          // does not stop the chat.
          const characterId = p.characterId;
          const char = await unlessDamaged(() => repos.characters.findByIdRaw(characterId));
          characterName = char?.name;
        }
        return { participantId: p.id, characterName, type: p.type };
      })
    );

    // Ephemeral per-chat UX state that must not ride the portable .qtap file
    // into another instance:
    //   - commonplaceRecallHistory: the Commonplace Book recall anti-repetition
    //     ring buffer (its ChatMetadataSchema contract declares it out of scope).
    //   - commonplaceSceneCache: the per-target scene-state emission cache used
    //     to collapse unchanged wardrobe prose; instance-local and regenerable.
    // Both are dropped here so only durable chat data leaves the instance.
    const {
      commonplaceRecallHistory: _ephemeralRecallHistory,
      commonplaceSceneCache: _ephemeralSceneCache,
      ...chatForExport
    } = chat;
    // The fold passes' cursors ride on the chat under their legacy field names.
    const chatRecord: Omit<ExportedChat, 'messages'> = {
      ...(await withBundleCursorFields(chatForExport, cursors)),
      ...tagNames,
      ...(participantInfo.length > 0 && { _participantInfo: participantInfo }),
    };
    yield { kind: 'chat', data: chatRecord };
    bump(counts, 'chats');

    // Stream the transcript one row at a time: messages, and the system events
    // among them (what each background task spent), which are not counted.
    const events = leftOut.rows('chat_message', await repos.chats.readEveryEvent(id), of);
    let systemEvents = 0;
    for (const event of events) {
      yield { kind: 'chat_message', chatId: id, data: event };
      if (event.type === 'message') bump(counts, 'messages');
      else systemEvents++;
    }
    logger.debug('Exported chat transcript', { chatId: id, rows: events.length, systemEvents });

    // Inform rows come straight after the messages — before the annotations —
    // because `recordMessageId` and `consumedByMessageId` point at message IDs
    // the reader has only just seen. Consumed rows ride along on purpose: the
    // row a past turn consumed is what makes a swipe of that turn honest once
    // the chat lands in another instance.
    const informs = leftOut.rows('chat_inform', await repos.chatInforms.readEveryOfChat(id), of);
    for (const row of informs) {
      yield { kind: 'chat_inform', chatId: id, data: row };
      bump(counts, 'chatInforms');
    }
    logger.debug('Exported chat informs', { chatId: id, count: informs.length });

    // Scene closes, after the messages their ranges point at. The histories,
    // sweep cursors and filings stay behind: they belong to this instance.
    const closes = leftOut.rows('chat_scene_close', await repos.chatSceneCloses.readEveryOfChat(id), of);
    for (const row of closes) {
      yield { kind: 'chat_scene_close', chatId: id, data: row };
      bump(counts, 'chatSceneCloses');
    }
    logger.debug('Exported scene closes', { chatId: id, count: closes.length });

    // Every character's outfit timeline in this chat, cursor included.
    const historyRows = await repos.wardrobeHistory.findByChatId(id);
    for (const row of historyRows) {
      yield { kind: 'wardrobe_history', chatId: id, data: row };
      bump(counts, 'wardrobeHistory');
    }
    logger.debug('Exported outfit history', { chatId: id, count: historyRows.length });

    // Every character's dated avatars in this chat.
    const timelineRows = await repos.avatarTimeline.findByChatId(id);
    for (const row of timelineRows) {
      yield { kind: 'avatar_timeline', chatId: id, data: row };
      bump(counts, 'avatarTimeline');
    }
    logger.debug('Exported avatar timeline', { chatId: id, count: timelineRows.length });

    // Every seat's disguise ledger in this chat. After the messages: a row's
    // `hostMessageId` names the Host post the change made.
    const ledgerRows = leftOut.rows('disguise_timeline', await repos.disguiseTimeline.readEveryOfChat(id), of);
    for (const row of ledgerRows) {
      yield { kind: 'disguise_timeline', chatId: id, data: row };
      bump(counts, 'disguiseTimeline');
    }
    logger.debug('Exported disguise ledger', { chatId: id, count: ledgerRows.length });

    // Conversation annotations and chat documents come after the messages so
    // importers can resolve sourceMessageId / chatId against IDs they have
    // already seen in this same stream.
    const annotations = leftOut.rows('conversation_annotation', await repos.conversationAnnotations.readEveryOfChat(id), of);
    for (const row of annotations) {
      yield { kind: 'conversation_annotation', chatId: id, data: row };
      bump(counts, 'conversationAnnotations');
    }
    logger.debug('Exported conversation annotations', { chatId: id, count: annotations.length });

    const chatDocs = leftOut.rows('chat_document', await repos.chatDocuments.readEveryOfChat(id), of);
    for (const row of chatDocs) {
      yield { kind: 'chat_document', chatId: id, data: row };
      bump(counts, 'chatDocuments');
    }
    logger.debug('Exported chat documents', { chatId: id, count: chatDocs.length });

    // Memories scoped to this chat, asked for by the chat and not through the
    // characters: a holder that is gone, or whose vault cannot be read, does not
    // hide them, and the preview and the picker count them the same way.
    if (includeMemories) {
      const memories = leftOut.rows('memory', await repos.memories.readEveryOfChat(id), of);
      for (const memory of memories) {
        // Embeddings never travel (see stripEmbedding).
        yield { kind: 'memory', data: stripEmbedding(memory) };
        bump(counts, 'memories');
      }
      logger.debug('Exported chat memories', { chatId: id, count: memories.length });
    }
  }
}

async function* streamRoleplayTemplates(
  ids: string[],
  { counts, leftOut }: ExportRun
): AsyncGenerator<QtapRecord> {
  const repos = getRepositories();
  const globalRepos = getRepositories();

  for (const id of ids) {
    const template = await leftOut.one('roleplay_template', () => globalRepos.roleplayTemplates.findById(id));
    if (!template || template.isBuiltIn) continue;
    const tagNames = await resolveTagNames(repos, template.tags);
    const data: ExportedRoleplayTemplate = {
      ...template,
      ...tagNames,
    };
    yield { kind: 'roleplay_template', data };
    bump(counts, 'roleplayTemplates');
  }
}

async function* streamConnectionProfiles(
  ids: string[],
  { counts, leftOut }: ExportRun
): AsyncGenerator<QtapRecord> {
  const repos = getRepositories();
  for (const id of ids) {
    const profile = await leftOut.one('connection_profile', () => repos.connections.findById(id));
    if (!profile) continue;
    const label = await resolveApiKeyLabel(repos, profile.apiKeyId);
    yield {
      kind: 'connection_profile',
      data: sanitizeProfile(profile, label) as SanitizedConnectionProfile,
    };
    bump(counts, 'connectionProfiles');
  }
}

async function* streamImageProfiles(
  ids: string[],
  { counts, leftOut }: ExportRun
): AsyncGenerator<QtapRecord> {
  const repos = getRepositories();
  for (const id of ids) {
    const profile = await leftOut.one('image_profile', () => repos.imageProfiles.findById(id));
    if (!profile) continue;
    const label = await resolveApiKeyLabel(repos, profile.apiKeyId);
    yield {
      kind: 'image_profile',
      data: sanitizeProfile(profile, label) as SanitizedImageProfile,
    };
    bump(counts, 'imageProfiles');
  }
}

async function* streamEmbeddingProfiles(
  ids: string[],
  { counts, leftOut }: ExportRun
): AsyncGenerator<QtapRecord> {
  const repos = getRepositories();
  for (const id of ids) {
    const profile = await leftOut.one('embedding_profile', () => repos.embeddingProfiles.findById(id));
    if (!profile) continue;
    const label = await resolveApiKeyLabel(repos, profile.apiKeyId);
    yield {
      kind: 'embedding_profile',
      data: sanitizeProfile(profile, label) as SanitizedEmbeddingProfile,
    };
    bump(counts, 'embeddingProfiles');
  }
}

async function* streamTags(
  ids: string[],
  { counts, leftOut }: ExportRun
): AsyncGenerator<QtapRecord> {
  const repos = getRepositories();
  for (const id of ids) {
    const tag = await leftOut.one('tag', () => repos.tags.findById(id));
    if (!tag) continue;
    yield { kind: 'tag', data: tag };
    bump(counts, 'tags');
  }
}

async function* streamProjects(
  ids: string[],
  { counts, leftOut }: ExportRun
): AsyncGenerator<QtapRecord> {
  const repos = getRepositories();
  for (const id of ids) {
    const project = await leftOut.one('project', () => repos.projects.findById(id));
    if (!project) continue;

    const characterRosterNames: string[] = [];
    for (const characterId of project.characterRoster ?? []) {
      const character = await unlessDamaged(() => repos.characters.findByIdRaw(characterId));
      if (character) characterRosterNames.push(character.name);
    }

    const chatCount = await getRepositories().chats.count({ projectId: id });
    logger.debug('Counted project chats for export', { projectId: id, chatCount });

    // The files filed for the project, as its info card counts them
    // (informational; never a reason to fail the export).
    const fileCount = await readOr(
      0,
      async () => (await findProjectFileStats([id], repos)).get(id)?.count ?? 0,
      'the project travels without the number of its files',
    );

    const data: ExportedProject = {
      ...project,
      ...(characterRosterNames.length > 0 && { _characterRosterNames: characterRosterNames }),
      _chatCount: chatCount,
      _fileCount: fileCount,
    };
    yield { kind: 'project', data };
    bump(counts, 'projects');
  }
}

async function* streamGroups(
  ids: string[],
  { counts, leftOut }: ExportRun
): AsyncGenerator<QtapRecord> {
  const repos = getRepositories();
  for (const id of ids) {
    const group = await leftOut.one('group', () => repos.groups.findById(id));
    if (!group) continue;

    const memberCharacterIds: string[] = [];
    const memberNames: string[] = [];
    for (const member of leftOut.rows('group_member', await repos.groupCharacterMembers.readEveryOfGroup(id), group.name)) {
      memberCharacterIds.push(member.characterId);
      const character = await unlessDamaged(() => repos.characters.findByIdRaw(member.characterId));
      if (character) memberNames.push(character.name);
    }

    const linkedStoreMountPointIds = leftOut
      .rows('group_store_link', await repos.groupDocMountLinks.readEveryOfOwner(id), group.name)
      .map((link) => link.mountPointId);

    const data: ExportedGroup = {
      ...group,
      ...(memberNames.length > 0 && { _memberNames: memberNames }),
      ...(memberCharacterIds.length > 0 && { _memberCharacterIds: memberCharacterIds }),
      ...(linkedStoreMountPointIds.length > 0 && { _linkedStoreMountPointIds: linkedStoreMountPointIds }),
    };
    yield { kind: 'group', data };
    bump(counts, 'groups');
  }
}

/**
 * The meta and subjects of a store's links, read once per store, so each link
 * record can be followed by its `doc_mount_link_meta` record. A link's caption
 * is its own description.
 */
async function loadStoreLinkMeta(
  repos: RepositoryContainer,
  store: { id: string; name: string },
  linkIds: readonly string[],
  leftOut: LeftOut,
): Promise<{ meta: Map<string, DocMountLinkMeta>; subjects: Map<string, string[]> }> {
  const rows = leftOut.rows('doc_mount_link_meta', await repos.docMountLinkMeta.readEveryOfLinks(linkIds), store.name);
  // The id of a tag or project that is gone is not passed on, though a frozen store's file still carries it.
  const gone = await idsOfThingsGone();
  const meta = new Map(rows.map((row) => [row.linkId, { ...row, tags: withoutGone(row.tags, gone) }]));
  const subjects = new Map([...await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow(linkIds)]
    .map(([linkId, ids]) => [linkId, withoutGone(ids, gone)]));
  logger.debug('Read the link meta of a store for export', {
    mountPointId: store.id,
    links: linkIds.length,
    withMeta: meta.size,
  });
  return { meta, subjects };
}

/**
 * Emit one document store in full: the mount-point row, then — for
 * database-backed mounts — parent-first folders and text documents, then every
 * blob header with its ordered chunks, and finally the store's project links.
 * A link with meta (refactor 4.17 file identity §5.5) is followed by its
 * `doc_mount_link_meta` record: right after its `doc_mount_document`, or
 * after its `doc_mount_blob` and that blob's chunks.
 *
 * Extracted from `streamDocumentStores` so a character vault can be emitted
 * inline by `streamCharacters` (WP A2). The body closes over nothing but its
 * arguments, so both callers get identical records.
 *
 * Chunking invariants live with `BLOB_CHUNK_BYTES` and must not be disturbed:
 * each chunk is base64-encoded separately, the reader rejoins the *encoded*
 * strings and detects completion by counting chunks, and a `doc_mount_blob`
 * always precedes its chunks.
 *
 * @param opts.skipProjectLinks omit `project_doc_mount_link` records. Character
 * vaults never carry project links, so the characters path passes this to keep
 * bundles clean.
 *
 * The run's `wardrobeItemIds` and `disguiseIds` collect the ids of the wardrobe
 * items and the disguises this store carries (`Wardrobe/*.md`,
 * `Disguises/*.md`), so the export can emit their wear-ledger rows and the mail
 * held for them once every store has been streamed.
 */
async function* streamOneStore(
  repos: ReturnType<typeof getRepositories>,
  mountPointId: string,
  { counts, leftOut, wardrobeItemIds, disguiseIds }: ExportRun,
  opts?: { skipProjectLinks?: boolean }
): AsyncGenerator<QtapRecord> {
  {
    const mp = await leftOut.one('doc_mount_point', () => repos.docMountPoints.findById(mountPointId));
    if (!mp) return;

    yield {
      kind: 'doc_mount_point',
      data: {
        id: mp.id,
        name: mp.name,
        basePath: mp.basePath,
        mountType: mp.mountType,
        storeType: mp.storeType,
        includePatterns: mp.includePatterns,
        excludePatterns: mp.excludePatterns,
        enabled: mp.enabled,
        // The names the store used to carry, so an address written before a
        // rename (in an exported chat, say) still resolves where it lands.
        ...(mp.formerNames?.length ? { formerNames: mp.formerNames } : {}),
      },
    };
    bump(counts, 'documentStores');

    // Theme drafts in Quilltap General stay home (lib/export/excluded-files.ts).
    const isExcluded = await docStoreExportExclusion(mp.id);
    let excluded = 0;

    const docs = mp.mountType === 'database' ? await repos.docMountDocuments.findByMountPointId(mp.id) : [];
    const blobMetas = await repos.docMountBlobs.listByMountPoint(mp.id);
    const linkMeta = await loadStoreLinkMeta(
      repos,
      mp,
      [...docs.map((d) => d.linkId), ...blobMetas.map((b) => b.linkId)]
        .filter((linkId): linkId is string => typeof linkId === 'string' && linkId.length > 0),
      leftOut,
    );
    // A Markdown file's own text says what closes it. Of any other file only its
    // link does, so a failed read here must not pass for "open".
    const flagged = new Map(
      (await repos.docMountFileLinks.findByIdsWithContentOrThrow(
        [...docs, ...blobMetas]
          .filter(({ linkId, relativePath }) => linkId && detectNativeText(relativePath) !== 'markdown')
          .map(({ linkId }) => linkId as string),
      )).map((link) => [link.id, exportedClosedFlags(link)] as const).filter(([, flags]) => Object.keys(flags).length > 0),
    );
    if (flagged.size > 0) logger.debug('Exporting files that only their link closes to characters', { mountPointId: mp.id, files: flagged.size });
    /** The `doc_mount_link_meta` record for a link, when it has meta. */
    const metaRecordFor = (linkId: string | null | undefined): QtapRecord | null => {
      const meta = linkId ? linkMeta.meta.get(linkId) : undefined;
      if (!linkId || !meta) return null;
      bump(counts, 'documentStoreLinkMeta');
      return {
        kind: 'doc_mount_link_meta',
        data: { mountPointId: mp.id, linkId, meta: exportedLinkMeta(meta), subjects: linkMeta.subjects.get(linkId) ?? [] },
      };
    };

    if (mp.mountType === 'database') {
      // Emit folder rows before documents so import can resolve folderId FKs
      const folders = leftOut.rows('doc_mount_folder', await repos.docMountFolders.readEveryOfMountPoint(mp.id), mp.name);
      // Sort by path length to ensure parents before children
      const sortedFolders = folders.sort((a, b) => a.path.length - b.path.length);
      for (const folder of sortedFolders) {
        if (isExcluded(folder.path)) {
          excluded++;
          continue;
        }
        yield {
          kind: 'doc_mount_folder',
          data: {
            id: folder.id,
            mountPointId: folder.mountPointId,
            parentId: folder.parentId,
            name: folder.name,
            path: folder.path,
          },
        };
        bump(counts, 'documentStoreFolders');
      }

      // A document's caption is on its link, as a blob's is. An SVG is a picture as
      // well as a document, and its origin travels with it too.
      const links = new Map((await repos.docMountFileLinks.findByIdsWithContentOrThrow(docs.map((d) => d.linkId))).map((link) => [link.id, link]));
      logger.debug('Exporting documents with their captions', { mountPointId: mp.id, documents: docs.length, captioned: [...links.values()].filter((link) => link.description).length });

      for (const d of docs) {
        const link = links.get(d.linkId);
        const svgLink = isSvgFilePath(d.relativePath) ? link : undefined;
        // doc_mount_documents row only ever holds text content — skip
        // links that point at blob-type content (they're exported as blobs).
        if (!isTextDocumentFileType(d.fileType)) {
          continue;
        }
        if (isExcluded(d.relativePath)) {
          excluded++;
          continue;
        }
        yield {
          kind: 'doc_mount_document',
          data: {
            mountPointId: d.mountPointId,
            relativePath: d.relativePath,
            fileName: d.fileName,
            fileType: d.fileType,
            content: d.content,
            contentSha256: d.contentSha256,
            plainTextLength: d.plainTextLength,
            lastModified: d.lastModified,
            folderId: d.folderId,
            fileId: d.fileId,
            linkId: d.linkId,
            linkGroupId: d.linkGroupId ?? null,
            ...(link?.description ? { description: link.description } : {}),
            ...(svgLink?.originalFileName ? { originalFileName: svgLink.originalFileName } : {}),
            ...(svgLink?.originalMimeType ? { originalMimeType: svgLink.originalMimeType } : {}),
            ...flagged.get(d.linkId),
          },
        };
        bump(counts, 'documentStoreDocuments');
        const docMeta = metaRecordFor(d.linkId);
        if (docMeta) yield docMeta;
        if (isWardrobeItemDocumentPath(d.relativePath)) {
          wardrobeItemIds.add(wardrobeItemIdForDocument(d));
        }
        if (isDisguiseDocumentPath(d.relativePath)) {
          const disguise = parseDisguiseFile(d, { quiet: true });
          if (disguise) disguiseIds.add(disguise.id);
        }
      }
    }

    for (const meta of blobMetas) {
      if (isExcluded(meta.relativePath)) {
        excluded++;
        continue;
      }
      const data = await repos.docMountBlobs.readData(meta.id);
      if (!data) {
        logger.debug('An upload has gone since the export listed it', { mountPointId: meta.mountPointId, blobId: meta.id });
        continue;
      }

      const chunkCount = chunkCountFor(data);

      yield {
        kind: 'doc_mount_blob',
        data: {
          mountPointId: meta.mountPointId,
          relativePath: meta.relativePath,
          originalFileName: meta.originalFileName,
          originalMimeType: meta.originalMimeType,
          storedMimeType: meta.storedMimeType,
          sizeBytes: meta.sizeBytes,
          sha256: meta.sha256,
          description: meta.description,
          descriptionUpdatedAt: meta.descriptionUpdatedAt ?? null,
          fileId: meta.fileId,
          linkId: meta.linkId,
          blobId: meta.id,
          extractedText: meta.extractedText ?? null,
          extractedTextSha256: meta.extractedTextSha256 ?? null,
          extractionStatus: meta.extractionStatus ?? 'none',
          extractionError: meta.extractionError ?? null,
          ...flagged.get(meta.linkId),
          chunkCount,
        },
      };
      bump(counts, 'documentStoreBlobs');

      for (const chunk of chunkBase64(data)) {
        yield {
          kind: 'doc_mount_blob_chunk',
          mountPointId: meta.mountPointId,
          sha256: meta.sha256,
          ...chunk,
        };
      }
      const blobMeta = metaRecordFor(meta.linkId);
      if (blobMeta) yield blobMeta;
    }

    if (excluded > 0) {
      logger.debug('Left theme drafts out of the export', { mountPointId: mp.id, records: excluded });
    }

    if (!opts?.skipProjectLinks) {
      const links = leftOut.rows('project_doc_mount_link', await repos.projectDocMountLinks.readEveryOfMountPoint(mp.id), mp.name);
      for (const link of links) {
        yield {
          kind: 'project_doc_mount_link',
          data: { projectId: link.projectId, mountPointId: link.mountPointId },
        };
        bump(counts, 'documentStoreProjectLinks');
      }
    }
  }
}

async function* streamDocumentStores(
  ids: string[],
  run: ExportRun
): AsyncGenerator<QtapRecord> {
  // Document stores are instance-scoped — use global repos on purpose.
  const repos = getRepositories();

  for (const id of ids) {
    yield* streamOneStore(repos, id, run);
  }
}

/**
 * The wear ledger (`wardrobe_wear_stats`) for every wardrobe item the export
 * carried — character-owned items and shared items riding in a store's
 * `Wardrobe/` folder alike. Emitted last, after every entity record, so the
 * importer has every item, character and chat in hand before it remaps a row.
 * The ledger is keyed by item id with no FK, so rows for an item are found by
 * id alone.
 */
async function* streamWardrobeWear({ wardrobeItemIds, counts }: ExportRun): AsyncGenerator<QtapRecord> {
  if (wardrobeItemIds.size === 0) return;
  const rows = await getRepositories().wardrobeWear.findRowsForItems(Array.from(wardrobeItemIds));
  for (const row of rows) {
    yield { kind: 'wardrobe_wear', data: row };
    bump(counts, 'wardrobeWear');
  }
  logger.debug('Exported wardrobe wear ledger rows', {
    itemCount: wardrobeItemIds.size,
    rowCount: rows.length,
  });
}

/**
 * Held mail (`held_mail`) for every disguise the export carried — in a
 * character's vault or in an exported store's `Disguises/` folder. The table
 * is instance-wide (a letter waits for a disguise, not for a chat or a
 * character), so it has no parent record of its own; it follows the
 * disguises it is addressed to, exactly as the wear ledger follows its
 * wardrobe items, and is emitted last for the same reason: the importer has
 * every character in hand before it remaps a sender. A chats export carries
 * no stores and so no held mail.
 */
async function* streamHeldMail({ disguiseIds, counts, leftOut }: ExportRun): AsyncGenerator<QtapRecord> {
  if (disguiseIds.size === 0) return;
  const rows = leftOut.rows('held_mail', await getRepositories().heldMail.readEveryOfDisguises(Array.from(disguiseIds)));
  for (const row of rows) {
    yield { kind: 'held_mail', data: row };
    bump(counts, 'heldMail');
  }
  logger.debug('Exported held mail', {
    disguiseCount: disguiseIds.size,
    rowCount: rows.length,
  });
}

/**
 * The stored files (refactor 4.17 file identity §5.9): each a `library_file`
 * record (its link, meta and subjects, keyed by link id) followed by its bytes
 * as a `file_blob` header plus ordered `file_blob_chunk` records keyed by the
 * same link id — the same shape as the document-store blob pair. Nothing here
 * reads a `files` row but the caption fallback in `loadLibraryFileContext`,
 * so the export stays whole once rows are no longer written. `file` and
 * `folder` records are no longer written; the importer still reads both.
 *
 * A file whose bytes are not there travels as its record alone, which says so.
 * One whose bytes cannot be read fails the export.
 */
async function* streamFiles(
  ids: string[],
  { counts, leftOut }: ExportRun
): AsyncGenerator<QtapRecord> {
  const repos = getRepositories();
  const { entries, damaged } = await readExportableLibraryFiles(repos, ids);
  refuseDamaged('doc_mount_link_meta', damaged);
  const context = await loadLibraryFileContext(entries, repos);
  let bytesMissing = 0;

  for (const entry of entries) {
    // Wrapped, so that "left out" and "its bytes are not there" stay apart.
    const answer = await leftOut.one('library_file', async () => ({ read: await readStoredFileBytes(entry.link, { unreadable: 'throw', ownView: true }) }));
    if (!answer) continue;
    const { read } = answer;
    if (!read) {
      bytesMissing++;
      logger.warn('The bytes of a stored file are not there; exporting its record only', { linkId: entry.link.id });
    }
    const record = libraryFileRecord(entry, context, read?.mimeType ?? null);
    yield { kind: 'library_file', data: record };
    bump(counts, 'files');

    if (!read) continue;
    const bytes = read.bytes;
    yield {
      kind: 'file_blob',
      fileId: record.id,
      sha256: read.sha256,
      sizeBytes: bytes.length,
      chunkCount: chunkCountFor(bytes),
    };
    for (const chunk of chunkBase64(bytes)) {
      yield { kind: 'file_blob_chunk', fileId: record.id, ...chunk };
    }
  }
  logger.debug('Streamed the stored files', { requested: ids.length, files: entries.length, bytesMissing });
}

async function* streamPromptTemplates(
  ids: string[],
  { counts, leftOut }: ExportRun
): AsyncGenerator<QtapRecord> {
  const globalRepos = getRepositories();
  for (const id of ids) {
    const template = await leftOut.one('prompt_template', () => globalRepos.promptTemplates.findById(id));
    // Built-ins are seeded from `prompts/` on every instance — they never
    // travel, exactly as with roleplay templates.
    if (!template || template.isBuiltIn) continue;
    yield { kind: 'prompt_template', data: template };
    bump(counts, 'promptTemplates');
  }
}

async function* streamProviderModels(
  ids: string[],
  { counts }: ExportRun
): AsyncGenerator<QtapRecord> {
  // The model catalogue is instance-global, not user-scoped.
  const every = await getRepositories().providerModels.readEvery();
  for (const model of chosenOf('provider_models', every, ids)) {
    yield { kind: 'provider_model', data: model };
    bump(counts, 'providerModels');
  }
}

async function* streamPluginConfigs(
  ids: string[],
  { counts }: ExportRun
): AsyncGenerator<QtapRecord> {
  const every = await getRepositories().pluginConfigs.readEvery();
  for (const config of chosenOf('plugin_configs', every, ids)) {
    // Redaction is mandatory: secret config keys (password-typed or marked
    // `secret`) never travel in a portable .qtap.
    const { config: safeConfig, redactedKeys } = redactPluginConfigSecrets(
      config.pluginName,
      config.config
    );

    const rest = config;
    yield {
      kind: 'plugin_config',
      data: {
        ...rest,
        config: safeConfig,
        ...(redactedKeys.length > 0 && { _redactedKeys: redactedKeys }),
      },
    };
    bump(counts, 'pluginConfigs');
  }
}

async function* streamInstanceSettings(
  ids: string[],
  { counts }: ExportRun
): AsyncGenerator<QtapRecord> {
  const idSet = new Set(ids);
  // Which keys travel is the registry's call (listPortableInstanceSettings);
  // each record carries the names behind the ids in its value, so the
  // importer can find the same profile, template or tag on another instance.
  const settings = await listPortableInstanceSettings();
  const names = createInstanceSettingNameIndex();
  for (const setting of settings) {
    if (!idSet.has(setting.key)) continue;
    const refs = await instanceSettingRefs(setting.key, setting.value, names);
    yield { kind: 'instance_setting', data: { ...setting, ...(refs.length > 0 && { refs }) } };
    bump(counts, 'instanceSettings');
  }
  logger.debug('Streamed instance settings', { count: counts.instanceSettings ?? 0 });
}

// ============================================================================
// TOP-LEVEL STREAMER
// ============================================================================

/**
 * Resolve the list of entity IDs to export based on scope + type, without
 * materializing any of the heavy payload. Returns an array of IDs only. A row
 * of "all" that is damaged is counted here, because no id leads to it.
 */
async function resolveExportIds(
  options: ExportOptions,
  leftOut: LeftOut
): Promise<string[]> {
  if (options.scope === 'selected') return options.selectedIds ?? [];

  const repos = getRepositories();
  const idsOf = <T extends { id: string }>(rows: readonly T[]): string[] => rows.map((row) => row.id);

  switch (options.type) {
    case 'characters':
      // The bare rows, of these and of projects and groups: the streamer reads
      // each one's store, and counts the one whose store cannot be used.
      return idsOf(leftOut.rows('character', await repos.characters.readEveryRaw()));
    case 'chats':
      return idsOf(leftOut.rows('chat', await repos.chats.readEvery()));
    case 'roleplay-templates':
      return idsOf(leftOut.rows('roleplay_template', await repos.roleplayTemplates.readEvery()).filter((t) => !t.isBuiltIn));
    case 'connection-profiles':
      return idsOf(leftOut.rows('connection_profile', await repos.connections.readEvery()));
    case 'image-profiles':
      return idsOf(leftOut.rows('image_profile', await repos.imageProfiles.readEvery()));
    case 'embedding-profiles':
      return idsOf(leftOut.rows('embedding_profile', await repos.embeddingProfiles.readEvery()));
    case 'tags':
      return idsOf(leftOut.rows('tag', await repos.tags.readEvery()));
    case 'projects':
      return idsOf(leftOut.rows('project', await repos.projects.readEveryRaw()));
    case 'groups':
      return idsOf(leftOut.rows('group', await repos.groups.readEveryRaw()));
    case 'document-stores':
      return idsOf(leftOut.rows('doc_mount_point', await repos.docMountPoints.readEvery()));
    case 'files': {
      // Stored files by link id (refactor 4.17 Phase 10), not `files` rows.
      const { entries, damaged } = await readExportableLibraryFiles(repos);
      return leftOut.rows('library_file', { rows: entries, skipped: damaged }).map((entry) => entry.link.id);
    }
    case 'prompt-templates':
      return idsOf(leftOut.rows('prompt_template', await repos.promptTemplates.readEvery()).filter((t) => !t.isBuiltIn));
    case 'provider-models':
      return idsOf(leftOut.rows('provider_model', await repos.providerModels.readEvery()));
    case 'plugin-configs':
      return idsOf(leftOut.rows('plugin_config', await repos.pluginConfigs.readEvery()));
    case 'instance-settings':
      // Keyed by setting key rather than a UUID — the table has no id column.
      return (await listPortableInstanceSettings()).map((s) => s.key);
    default:
      throw new Error(`Unknown export type: ${options.type}`);
  }
}

/**
 * Async generator over every line of the streaming export, envelope first,
 * footer last. It throws when something could not be read; what had been
 * yielded by then is not an export.
 */
export async function* streamExportRecords(
  options: ExportOptions
): AsyncGenerator<QtapRecord> {
  yield* inStrictScope(exportRecords(options));
}

/**
 * `records`, with every step of it run where a repository read that fails
 * throws. The scope is entered at each `next()`, because the body of a
 * generator runs in the scope of whoever asks for the next record.
 */
async function* inStrictScope<T>(records: AsyncGenerator<T>): AsyncGenerator<T> {
  try {
    for (;;) {
      const { value, done } = await withStrictRepositoryFailures(() => records.next());
      if (done) return;
      yield value;
    }
  } finally {
    await records.return(undefined);
  }
}

async function* exportRecords(options: ExportOptions): AsyncGenerator<QtapRecord> {
  logger.info('Creating NDJSON export', {
    type: options.type,
    scope: options.scope,
  });

  const counts: QuilltapExportCounts = {};
  const leftOut = new LeftOut(options.scope);
  const run: ExportRun = { counts, leftOut, wardrobeItemIds: new Set(), disguiseIds: new Set() };
  const ids = await resolveExportIds(options, leftOut);

  // Envelope with an empty counts object — footer carries the authoritative
  // counts once we've actually emitted every record.
  yield {
    kind: '__envelope__',
    format: 'qtap-ndjson',
    version: 1,
    manifest: buildManifest(options, {}),
  };

  const includeMemories = options.includeMemories ?? false;

  switch (options.type) {
    case 'characters':
      yield* streamCharacters(ids, includeMemories, run);
      break;
    case 'chats':
      yield* streamChats(ids, includeMemories, run);
      break;
    case 'roleplay-templates':
      yield* streamRoleplayTemplates(ids, run);
      break;
    case 'connection-profiles':
      yield* streamConnectionProfiles(ids, run);
      break;
    case 'image-profiles':
      yield* streamImageProfiles(ids, run);
      break;
    case 'embedding-profiles':
      yield* streamEmbeddingProfiles(ids, run);
      break;
    case 'tags':
      yield* streamTags(ids, run);
      break;
    case 'projects':
      yield* streamProjects(ids, run);
      break;
    case 'groups':
      yield* streamGroups(ids, run);
      break;
    case 'document-stores':
      yield* streamDocumentStores(ids, run);
      break;
    case 'files':
      yield* streamFiles(ids, run);
      break;
    case 'prompt-templates':
      yield* streamPromptTemplates(ids, run);
      break;
    case 'provider-models':
      yield* streamProviderModels(ids, run);
      break;
    case 'plugin-configs':
      yield* streamPluginConfigs(ids, run);
      break;
    case 'instance-settings':
      yield* streamInstanceSettings(ids, run);
      break;
    default:
      throw new Error(`Unknown export type: ${options.type}`);
  }

  yield* streamWardrobeWear(run);
  yield* streamHeldMail(run);

  const omitted = leftOut.list();
  yield { kind: '__footer__', counts, ...(omitted && { omitted }) };

  logger.info('NDJSON export stream complete', {
    type: options.type,
    counts,
    ...(omitted && { omitted }),
  });
}

/** How long an export's reader may go without reading before a lock need not wait for it. */
const EXPORT_STALL_MS = 60_000;

/**
 * Wrap {@link streamExportRecords} in a Web `ReadableStream<Uint8Array>`
 * suitable for a `Response` body. One newline-terminated JSON record per
 * enqueue — we never build a string larger than a single record.
 *
 * A lock waits for it (`mustFinish`) for as long as somebody is reading. A
 * reader that stops asking for {@link EXPORT_STALL_MS} would hold the instance
 * open for good, so from then on a lock may end the export: as an error, never
 * a clean close, because a file cut short must not look like a whole one.
 */
export function createNdjsonStream(
  options: ExportOptions
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let iterator: AsyncGenerator<QtapRecord> | null = null;
  let run: OpenRun | null = null;
  let stall: ReturnType<typeof setTimeout> | undefined;
  const watchForStall = (): void => {
    clearTimeout(stall);
    stall = setTimeout(() => {
      logger.info('NDJSON export reader has stopped reading; a lock may now end the export', { type: options.type });
      run?.letGo();
    }, EXPORT_STALL_MS);
    stall.unref?.();
  };
  const finish = (): void => {
    clearTimeout(stall);
    run?.end();
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const records = streamExportRecords(options);
      run = openStoppable('ndjson-export', {
        mustFinish: 'an export is being written',
        onStop: () => {
          logger.info('NDJSON export stream stopped by a lock', { type: options.type });
          controller.error(new RunStoppedError());
          // Queued behind a record being read now, so the run ends once the
          // export is done with the databases.
          records.return(undefined).catch(() => undefined).finally(finish);
        },
      });
      iterator = records;
      watchForStall();
    },
    async pull(controller) {
      if (!iterator) {
        controller.close();
        return;
      }
      clearTimeout(stall);
      try {
        const { value, done } = await iterator.next();
        if (run?.signal.aborted) return;
        if (done) {
          finish();
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
        watchForStall();
      } catch (err) {
        if (run?.signal.aborted) return;
        finish();
        logger.error(
          'NDJSON export stream failed',
          { type: options.type },
          toError(err)
        );
        controller.error(err);
      }
    },
    async cancel(reason) {
      logger.warn('NDJSON export stream cancelled', {
        type: options.type,
        reason: getErrorMessage(reason),
      });
      if (iterator && typeof iterator.return === 'function') {
        try {
          await iterator.return(undefined);
        } catch {
          // best-effort cleanup
        }
      }
      finish();
    },
  });
}

/**
 * Content-Type for streaming `.qtap` responses. Matches the de facto NDJSON
 * MIME type used by JSON-lines tooling.
 */
export const QTAP_NDJSON_CONTENT_TYPE = 'application/x-ndjson';
