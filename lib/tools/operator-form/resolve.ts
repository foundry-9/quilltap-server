/**
 * The operator's form for a built-in tool: the choices each listed field
 * (`fields.ts`) takes, as one character would run the tool in one chat.
 *
 * Read-only — it lists what is there and provisions nothing (a character
 * with no vault simply has no letters). Each field is resolved on its own: a
 * list that cannot be read is left out, so the field falls back to an
 * ordinary text box rather than sinking the whole form. Lists a tool shares
 * (a store's files behind `uri` and `path`) are read once per request.
 *
 * What is offered is what the tool itself will accept: objects go through
 * `loadInventoryContext` and are checked against `resolveInventoryRef`,
 * wardrobe items through `loadWearablePool`, files through the
 * `doc_list_files` handler, each exactly as the tools read them.
 *
 * Server-only. Runs in the parent (an API route), never the job child.
 *
 * @module tools/operator-form/resolve
 */

import { truncateText } from '@/lib/utils/truncate-text'
import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { ChatMetadata } from '@/lib/schemas/types';
import { canReceiveWhisper } from '@/lib/schemas/chat.types';
import { loadInventoryContext, type LoadedInventoryContext } from '@/lib/inventory/context';
import { inventoryDisplayName, isEquippable, kitState } from '@/lib/inventory/resolve';
import { resolveInventoryRef, type ResolveInventoryRefOptions } from '@/lib/inventory/refs';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';
import { loadWearablePool } from '@/lib/wardrobe/pool';
import { resolveHistorySlots, summarizeHistorySlots } from '@/lib/wardrobe/history/describe-entry';
import { listMailbox, letterFileName } from '@/lib/post-office/mailbox';
import { formatLetterDate } from '@/lib/post-office/instructions';
import { buildCarinaSection } from '@/lib/tools/handlers/self-inventory/builders';
import { editableMemoryObject } from '@/lib/tools/handlers/memory-edit-handler';
import type { UnreadPlace } from '@/lib/mount-index/unread-stores';
import { handleListFiles } from '@/lib/tools/handlers/doc-edit/text-handlers';
import {
  actingCharacterIsOpaqueToVaults,
  collectPeerCharacterIdsForReads,
  resolveGeneralStoreMount,
  type DocEditToolContext,
} from '@/lib/tools/handlers/doc-edit/shared';
import { getAccessibleMountPoints, resolveSelfVaultMountPointId, SELF_VAULT_TOKEN } from '@/lib/doc-edit/path-resolver';
import type { DocFileInfo } from '@/lib/tools/doc-list-files-tool';
import { listChatGallery } from '@/lib/photos/chat-gallery';
import { buildMountBlobUrl } from '@/lib/files/mount-file-url';
import { parseKeptImageFrontmatter } from '@/lib/photos/keep-image-markdown';
import { isPhotosRelativePath } from '@/lib/photos/photos-paths';
import { findStoreByRef } from '@/lib/mount-index/store-ref';
import { storeNameLookup } from '@/lib/chat-documents/store-ref';
import { readGeneralStateTier } from '@/lib/mount-index/general-state';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { readGroupStoreUnreadableState } from '@/lib/groups/group-store/overlay';
import { readProjectStoreUnreadableState } from '@/lib/projects/project-store/overlay';
import {
  isStateUnreadable,
  loadGroupCandidates,
  resolveGroupForContext,
  StateGroupResolutionError,
  type StoredStateTier,
} from '@/lib/state/state-cascade';
import { resolveCustomToolRoster } from '@/lib/pascal/custom-tools';
import { displayTitle } from '@/lib/pascal/custom-tool.types';
import { ALLOWED_PATH_PREFIXES } from '@/lib/tools/help-navigate-tool';
import { SETTINGS_CARDS, SETTINGS_GROUPS } from '@/lib/settings/registry';
import { settingsCardHref, settingsGroupHref } from '@/lib/settings/hrefs';
import { NAV_ITEMS } from '@/lib/navigation/registry';
import { toolFormFields, type InventoryChoiceSet, type ToolFieldSource } from './fields';
import type { ToolFieldChoice, ToolFieldChoices, ToolFormChoices } from './types';
import { compareTitles } from '@/lib/utils/title-sort';
import { getErrorMessage } from '@/lib/error-utils'
import { isUnreadableError } from '@/lib/database/repository-errors';

/** Most files one list offers; a longer store is narrowed by typing the path. */
const FILE_LIMIT = 1500;
const MEMORY_LIMIT = 40;
const CONVERSATION_LIMIT = 60;
const IMAGE_LIMIT = 120;
const STATE_PATH_LIMIT = 300;
const STATE_DEPTH = 4;

export interface ToolFormRequest {
  chatId: string;
  userId: string;
  toolName: string;
  /** The character the tool runs as; null when the chat seats none. */
  characterId: string | null;
  /** The form's current values — only the fields a list depends on are read. */
  args: Record<string, unknown>;
}

interface FormContext extends ToolFormRequest {
  repos: RepositoryContainer;
  chat: ChatMetadata;
  /** Lists shared between fields, read once per request. */
  once: <T>(key: string, load: () => Promise<T>) => Promise<T>;
}

/** The choices for every listed field of one tool. A tool with none answers `{}`. */
export async function resolveToolFormChoices(
  repos: RepositoryContainer,
  chat: ChatMetadata,
  request: ToolFormRequest,
): Promise<ToolFormChoices> {
  const fields = toolFormFields(request.toolName);
  const cache = new Map<string, Promise<unknown>>();
  const ctx: FormContext = {
    ...request,
    repos,
    chat,
    once: <T>(key: string, load: () => Promise<T>): Promise<T> => {
      if (!cache.has(key)) cache.set(key, load());
      return cache.get(key) as Promise<T>;
    },
  };

  const out: ToolFormChoices = {};
  await Promise.all(
    Object.entries(fields).map(async ([path, source]) => {
      try {
        // Strict: a read that failed must reach the catch, never read as "none".
        const choices = await withStrictRepositoryFailures(() => resolveSource(ctx, source));
        if (choices) out[path] = choices;
      } catch (error) {
        // The field stays an ordinary text box.
        logger.warn('[ToolForm] A field\'s choices could not be read', {
          context: 'tool-form',
          chatId: request.chatId,
          toolName: request.toolName,
          field: path,
          source: source.source,
          error: getErrorMessage(error),
        });
      }
    }),
  );
  logger.debug('[ToolForm] Choices resolved', {
    context: 'tool-form',
    chatId: request.chatId,
    toolName: request.toolName,
    characterId: request.characterId,
    fields: Object.fromEntries(Object.entries(out).map(([path, c]) => [path, c.options.length])),
  });
  return out;
}

function resolveSource(ctx: FormContext, source: ToolFieldSource): Promise<ToolFieldChoices | null> {
  switch (source.source) {
    case 'cast':
      return castChoices(ctx, source);
    case 'characters':
      return characterChoices(ctx, source);
    case 'carina':
      return carinaChoices(ctx);
    case 'mail':
      return mailChoices(ctx);
    case 'inventory':
      return inventoryChoices(ctx, source.which);
    case 'inventoryFolders':
      return inventoryFolderChoices(ctx);
    case 'wardrobe':
      return wardrobeChoices(ctx, source.which);
    case 'outfitHistory':
      return outfitHistoryChoices(ctx);
    case 'memories':
      return memoryChoices(ctx, source.fill === true);
    case 'stores':
      return storeChoices(ctx);
    case 'files':
      return fileChoices(ctx, source);
    case 'openDocuments':
      return openDocumentChoices(ctx);
    case 'terminals':
      return terminalChoices(ctx);
    case 'images':
      return imageChoices(ctx, source.from);
    case 'groups':
      return groupChoices(ctx);
    case 'statePaths':
      return statePathChoices(ctx, source.contextField, source.groupField);
    case 'customTools':
      return customToolChoices(ctx);
    case 'conversations':
      return conversationChoices(ctx, source.current === true);
    case 'helpUrls':
      return Promise.resolve(helpUrlChoices());
    case 'static':
      return Promise.resolve({ options: source.options.map((value) => ({ value, label: value })), allowCustom: true });
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const closed = (options: ToolFieldChoice[], emptyNote?: string): ToolFieldChoices => ({
  options,
  allowCustom: false,
  ...(emptyNote ? { emptyNote } : {}),
});

const open = (options: ToolFieldChoice[], extra: Partial<ToolFieldChoices> = {}): ToolFieldChoices => ({
  options,
  allowCustom: true,
  ...extra,
});

function snippet(text: string | null | undefined, max = 90): string {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim();
  return truncateText(flat, max, { trimEnd: true });
}

function shortDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

function argString(ctx: FormContext, field: string | undefined): string {
  const value = field ? ctx.args[field] : undefined;
  return typeof value === 'string' ? value.trim() : '';
}

/** The notes of a list, empty or not, that something it is drawn from could not be read for. */
const unreadNotes = (things: string): Pick<ToolFieldChoices, 'emptyNote' | 'unreadNote'> => {
  const note = `Not all the ${things} could be read — type the one you want.`;
  return { emptyNote: note, unreadNote: note };
};

/**
 * A list to pick from alone, unless part of it could not be read: what is
 * missing may be the one that is wanted, so it can then be typed.
 */
const maybeIncomplete = (options: ToolFieldChoice[], unread: number, things: string, emptyNote: string): ToolFieldChoices =>
  unread > 0 ? open(options, unreadNotes(things)) : closed(options, emptyNote);

/** A field that needs a character, in a chat that seats none. */
const NO_CHARACTER = 'There is no character in this chat to run the tool as.';

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

/** A character as a choice: by name, or by id when the name would not tell two apart. */
function nameChoices(
  rows: ReadonlyArray<{ id: string; name: string }>,
  opts: { acceptsId?: boolean; as?: 'name' | 'id'; group?: (id: string) => string | undefined; detail?: (id: string) => string | undefined },
): ToolFieldChoice[] {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.name.trim().toLowerCase(), (counts.get(row.name.trim().toLowerCase()) ?? 0) + 1);
  return rows.map((row) => {
    const shared = (counts.get(row.name.trim().toLowerCase()) ?? 0) > 1;
    const byId = opts.as === 'id' || (shared && opts.acceptsId === true);
    const detail = opts.detail?.(row.id) ?? (shared ? `id ${row.id.slice(0, 8)}` : undefined);
    return {
      value: byId ? row.id : row.name,
      label: row.name,
      ...(detail ? { detail } : {}),
      ...(opts.group?.(row.id) ? { group: opts.group(row.id) } : {}),
    };
  });
}

async function castChoices(
  ctx: FormContext,
  source: Extract<ToolFieldSource, { source: 'cast' }>,
): Promise<ToolFieldChoices> {
  const ids = Array.from(
    new Set(
      (ctx.chat.participants ?? [])
        .filter((p) => p.characterId && p.characterId !== ctx.characterId)
        .filter((p) => (source.present ? canReceiveWhisper(p.status) : p.status !== 'removed'))
        .map((p) => p.characterId as string),
    ),
  );
  const names = await ctx.repos.characters.findNamesByIds(ids, { excludeArchived: true });
  const rows = ids
    .filter((id) => names.has(id))
    .map((id) => ({ id, name: names.get(id) as string }))
    .sort((a, b) => compareTitles(a.name, b.name));
  return closed(nameChoices(rows, { acceptsId: source.acceptsId }), 'No one else is in this chat.');
}

async function characterChoices(
  ctx: FormContext,
  source: Extract<ToolFieldSource, { source: 'characters' }>,
): Promise<ToolFieldChoices> {
  const all = await ctx.once('characters', () => ctx.repos.characters.findAllRaw());
  const cast = new Set((ctx.chat.participants ?? []).filter((p) => p.status !== 'removed').map((p) => p.characterId));
  const rows = all
    .filter((c) => !c.archivedAt)
    .filter((c) => source.includeSelf || c.id !== ctx.characterId)
    .map((c) => ({ id: c.id, name: c.name }))
    .sort((a, b) => Number(cast.has(b.id)) - Number(cast.has(a.id)) || compareTitles(a.name, b.name));
  const options = nameChoices(rows, {
    acceptsId: source.acceptsId,
    as: source.as,
    group: (id) => (cast.has(id) ? 'In this chat' : 'Everyone else'),
  });
  // A name is free text to these tools; an id is not something to type by hand.
  return source.as === 'id' ? closed(options) : open(options);
}

async function carinaChoices(ctx: FormContext): Promise<ToolFieldChoices> {
  if (!ctx.characterId) return open([], { emptyNote: NO_CHARACTER });
  const section = await buildCarinaSection(ctx.characterId);
  const reachable = section.available ? section.reachable : [];
  const options = reachable.map((entry) => ({
    value: entry.name,
    label: entry.name,
    ...(entry.isAnswerer ? { detail: 'Carina answerer' } : {}),
  }));
  // Brahma answers to his own name where the house allows it; a name may be typed.
  return open(options, { emptyNote: 'No character here is set up to answer Carina\'s questions.' });
}

async function mailChoices(ctx: FormContext): Promise<ToolFieldChoices> {
  if (!ctx.characterId) return closed([], NO_CHARACTER);
  const letters = await ctx.once('mail', async () => {
    const character = await ctx.repos.characters.findByIdRaw(ctx.characterId as string);
    // A read never provisions: a character with no vault yet has no letters.
    const vaultId = character && !character.archivedAt ? character.characterDocumentMountPointId : null;
    return vaultId ? listMailbox(vaultId) : [];
  });
  return closed(
    letters.map((letter) => ({
      value: letterFileName(letter.path),
      label: `From ${letter.from} — ${formatLetterDate(letter.sentAt)}`,
      detail: snippet(letter.body),
    })),
    'The postbox is empty.',
  );
}

// ---------------------------------------------------------------------------
// The Inventory
// ---------------------------------------------------------------------------

function loadInventory(ctx: FormContext): Promise<LoadedInventoryContext> {
  return ctx.once('inventory', () => loadInventoryContext(ctx.repos, ctx.characterId as string, ctx.chatId));
}

/** The rule each set applies, and the options its tool resolves a `ref` with. */
const INVENTORY_SETS: Record<
  InventoryChoiceSet,
  {
    refOptions: ResolveInventoryRefOptions;
    keep: (item: ResolvedInventoryItem, own: boolean, equipped: boolean, inv: LoadedInventoryContext) => boolean;
    empty: string;
  }
> = {
  any: {
    refOptions: { includeArchetypes: true, includeArchived: true },
    keep: () => true,
    empty: 'Nothing is in this character\'s inventory or within reach.',
  },
  own: {
    refOptions: { includeArchetypes: true, includeArchived: true },
    keep: (_item, own) => own,
    empty: 'This character has no objects of their own.',
  },
  givable: {
    refOptions: {},
    keep: (item, own) => own && item.kind !== 'kit' && !item.isArchetype && !item.archivedAt,
    empty: 'This character has no objects of their own to give.',
  },
  equippable: {
    refOptions: { includeArchetypes: true },
    // An archetype is taken up as a new instance of the character's own.
    keep: (item, _own, equipped) => !item.archivedAt && (item.isArchetype || item.kind === 'kit' || (isEquippable(item) && !equipped)),
    empty: 'Nothing within reach is waiting to be taken up.',
  },
  carried: {
    refOptions: {},
    keep: (item, _own, equipped, inv) => {
      if (item.archivedAt || item.isArchetype) return false;
      if (item.kind !== 'kit') return equipped;
      const carried = inv.pool.items.filter((other) => inv.equippedIds.has(other.id));
      return kitState(item, carried, (id) => inv.serverPool.resolveId(id)) !== 'none';
    },
    empty: 'This character is carrying nothing here.',
  },
};

function inventoryGroup(item: ResolvedInventoryItem, own: boolean): string {
  if (item.kind === 'kit') return 'Kits';
  if (item.isArchetype) return 'Archetypes';
  if (own) return 'Own objects';
  return item.origin?.name ? `Shared — ${item.origin.name}` : 'Shared';
}

async function inventoryChoices(ctx: FormContext, which: InventoryChoiceSet): Promise<ToolFieldChoices> {
  if (!ctx.characterId) return closed([], NO_CHARACTER);
  const inv = await loadInventory(ctx);
  const set = INVENTORY_SETS[which];
  const options: ToolFieldChoice[] = [];
  for (const item of inv.pool.items) {
    const own = inv.pool.owns(item.id);
    const equipped = inv.equippedIds.has(item.id);
    if (!set.keep(item, own, equipped, inv)) continue;
    // Send the object's own words when the tool would land on exactly this
    // object by them (the transcript then reads "Excalibur", not an id);
    // otherwise its id, which never lands elsewhere.
    const words = item.title?.trim() || item.name;
    const landing = resolveInventoryRef(words, inv.pool, inv.equippedIds, set.refOptions);
    const unambiguous = landing.length === 1 && landing[0].item.id === item.id;
    const state = item.archivedAt ? 'archived' : item.isArchetype ? null : equipped ? 'carried now' : own ? 'not carried' : 'within reach';
    options.push({
      value: unambiguous ? words : item.id,
      label: inventoryDisplayName(item),
      ...(state ? { detail: state } : {}),
      group: inventoryGroup(item, own),
    });
  }
  const order = ['Own objects', 'Kits', 'Archetypes'];
  options.sort(
    (a, b) =>
      (order.indexOf(a.group ?? '') + 1 || 9) - (order.indexOf(b.group ?? '') + 1 || 9) ||
      (a.group ?? '').localeCompare(b.group ?? '') ||
      compareTitles(a.label, b.label),
  );
  return maybeIncomplete(options, inv.serverPool.unreadMounts.length, 'objects', set.empty);
}

async function inventoryFolderChoices(ctx: FormContext): Promise<ToolFieldChoices> {
  if (!ctx.characterId) return open([], { emptyNote: NO_CHARACTER });
  const inv = await loadInventory(ctx);
  const folders = Array.from(new Set(inv.pool.items.map((item) => item.folder).filter((f): f is string => !!f))).sort();
  return open(folders.map((folder) => ({ value: folder, label: folder })),
    inv.serverPool.unreadMounts.length > 0 ? unreadNotes('folders') : { emptyNote: 'Nothing is filed in a folder.' });
}

// ---------------------------------------------------------------------------
// The wardrobe
// ---------------------------------------------------------------------------

function loadWardrobe(ctx: FormContext) {
  return ctx.once('wardrobe', async () => {
    const characterId = ctx.characterId as string;
    const [pool, worn] = await Promise.all([
      // As the character's own tools read it (the project tier roster-gated).
      loadWearablePool(ctx.repos, characterId, undefined, { chatId: ctx.chatId }),
      ctx.repos.chats.getEquippedOutfitForCharacter(ctx.chatId, characterId),
    ]);
    const wornIds = new Set<string>(Object.values(worn ?? {}).flatMap((ids) => (Array.isArray(ids) ? ids : [])));
    return { pool, wornIds };
  });
}

async function wardrobeChoices(ctx: FormContext, which: 'reachable' | 'own' | 'worn'): Promise<ToolFieldChoices> {
  if (!ctx.characterId) return closed([], NO_CHARACTER);
  const { pool, wornIds } = await loadWardrobe(ctx);
  const items = pool
    .wearable()
    .filter((item) => (which === 'own' ? pool.owns(item) : which === 'worn' ? wornIds.has(item.id) : true));
  const options = items
    .map((item) => {
      const own = pool.owns(item);
      const parts = [
        item.componentItemIds && item.componentItemIds.length > 0 ? 'outfit' : null,
        (item.types ?? []).join(', ') || null,
        wornIds.has(item.id) ? 'worn now' : null,
      ].filter(Boolean);
      return {
        value: item.id,
        label: item.title,
        ...(parts.length > 0 ? { detail: parts.join(' · ') } : {}),
        group: own ? 'Own wardrobe' : item.origin?.name ? `Shared — ${item.origin.name}` : 'Shared',
      };
    })
    .sort(
      (a, b) =>
        Number(b.group === 'Own wardrobe') - Number(a.group === 'Own wardrobe') ||
        a.group.localeCompare(b.group) ||
        compareTitles(a.label, b.label),
    );
  const empty =
    which === 'worn' ? 'This character is wearing nothing from the wardrobe here.' : which === 'own' ? 'This character has no wardrobe items of their own.' : 'The wardrobe is empty.';
  return maybeIncomplete(options, pool.unread.length, 'garments', empty);
}

async function outfitHistoryChoices(ctx: FormContext): Promise<ToolFieldChoices> {
  if (!ctx.characterId) return closed([], NO_CHARACTER);
  const [{ pool }, rows] = await Promise.all([
    loadWardrobe(ctx),
    ctx.repos.wardrobeHistory.findEntries(ctx.chatId, ctx.characterId),
  ]);
  const options = [...rows].reverse().map((row) => ({
    value: row.entryIndex,
    label: `Outfit ${row.entryIndex}${row.isCurrent ? ' (worn now)' : ''}`,
    detail: [shortDate(row.createdAt), snippet(summarizeHistorySlots(resolveHistorySlots(pool, row.slots)), 140)].filter(Boolean).join(' — '),
  }));
  return closed(options, 'No outfits have been recorded for this character in this chat.');
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

async function memoryChoices(ctx: FormContext, fill: boolean): Promise<ToolFieldChoices> {
  if (!ctx.characterId) return open([], { emptyNote: NO_CHARACTER });
  const memories = await ctx.once('memories', () => ctx.repos.memories.findRecent(ctx.characterId as string, MEMORY_LIMIT));
  const options = memories.map((memory) => {
    const { id: _id, ...rest } = editableMemoryObject(memory);
    return {
      value: memory.id,
      label: snippet(memory.summary || memory.content, 110),
      detail: [shortDate(memory.createdAt), `importance ${Number(memory.importance ?? 0).toFixed(2)}`, memory.keystone ? 'keystone' : null]
        .filter(Boolean)
        .join(' · '),
      // The whole memory, for a tool that takes it whole.
      ...(fill ? { fill: rest as Record<string, unknown> } : {}),
    };
  });
  // Only the most recent are listed; any memory's id (from a search) may be pasted.
  return open(options, { truncated: memories.length >= MEMORY_LIMIT, emptyNote: 'This character has no memories yet.' });
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/** With no `offer`: a person reads what this answers, and a person has no tools. */
function docContext(ctx: FormContext): DocEditToolContext {
  return {
    chatId: ctx.chatId,
    userId: ctx.userId,
    projectId: ctx.chat.projectId || undefined,
    characterId: ctx.characterId || undefined,
  };
}

/** The stores the character can reach, as `doc_list_files` finds them, with which one is their own vault. */
function loadStores(ctx: FormContext) {
  return ctx.once('stores', async () => {
    const context = docContext(ctx);
    const unread: string[] = [];
    const [peers, guardOwnVault, selfId] = await Promise.all([
      collectPeerCharacterIdsForReads(context),
      actingCharacterIsOpaqueToVaults(context),
      resolveSelfVaultMountPointId(ctx.characterId),
    ]);
    const mounts = await getAccessibleMountPoints({
      projectId: context.projectId,
      characterId: context.characterId,
      extraCharacterIds: guardOwnVault ? undefined : peers,
      guardOwnVault,
    }, unread);
    return { mounts, selfId, unread };
  });
}

/** Every file and folder the character's `doc_list_files` would list, unfiltered. */
function loadFiles(ctx: FormContext): Promise<{ files: DocFileInfo[]; unread: readonly UnreadPlace[]; incomplete: boolean }> {
  return ctx.once('files', async () => {
    const listed = await handleListFiles({}, docContext(ctx));
    if (!listed.success || !listed.result) throw new Error(listed.error || 'The stores could not be listed');
    return { files: listed.result.files, unread: listed.result.unread ?? [], incomplete: listed.result.incomplete === true };
  });
}

async function storeChoices(ctx: FormContext): Promise<ToolFieldChoices> {
  const { mounts, selfId, unread } = await loadStores(ctx);
  const options = mounts
    .map((mount) => ({
      value: mount.name,
      label: mount.name,
      ...(mount.id === selfId ? { detail: `this character's own vault (also "${SELF_VAULT_TOKEN}")` } : {}),
    }))
    .sort((a, b) => Number(Boolean(b.detail)) - Number(Boolean(a.detail)) || compareTitles(a.label, b.label));
  return open(options, unread.length > 0 ? unreadNotes('document stores') : { emptyNote: 'No document store is within this character\'s reach.' });
}

const SCOPE_LABEL: Record<string, string> = { project: 'Project files', general: 'General files' };

async function fileChoices(
  ctx: FormContext,
  source: Extract<ToolFieldSource, { source: 'files' }>,
): Promise<ToolFieldChoices> {
  const wanted = (file: DocFileInfo): boolean =>
    source.kinds === 'any' || (file.kind === 'folder' ? source.kinds === 'folder' : source.kinds === 'file');
  const listing = await loadFiles(ctx);
  const files = listing.files.filter(wanted);
  const noun = source.kinds === 'folder' ? 'folder' : 'file';

  if (source.as === 'uri') {
    const options = files
      .filter((file) => !!file.uri)
      .slice(0, FILE_LIMIT)
      .map((file) => ({
        value: file.uri as string,
        label: file.path,
        group: file.mount_point ?? SCOPE_LABEL[file.scope] ?? file.scope,
      }));
    // A path that does not exist yet (a new file) is typed as a qtap:// address.
    return open(options, { truncated: files.length > FILE_LIMIT, ...(listing.incomplete ? unreadNotes(`${noun}s`) : { emptyNote: `No ${noun} is within this character's reach.` }) });
  }

  // As a path: the store (or legacy scope) the form names decides the list.
  const dependsOn = [source.storeField, source.scopeField].filter((f): f is string => !!f);
  const store = argString(ctx, source.storeField);
  const scope = argString(ctx, source.scopeField);
  let inStore: DocFileInfo[];
  // The store that is named may be the one that could not be read, or have a place in it that could not.
  let storeUnread = listing.incomplete;
  const isUnreadIn = (name: string | undefined): boolean => listing.unread.some((place) => place.storeName.toLowerCase() === name);
  if (scope === 'general') {
    // `general` is the Quilltap General store (#402); the unfiltered listing
    // shows its files under the store's own name.
    const general = await resolveGeneralStoreMount();
    const name = general?.name.toLowerCase();
    logger.debug('Run Tool: listing the general scope from Quilltap General', { found: !!general });
    if (general) storeUnread = isUnreadIn(name);
    inStore = name ? files.filter((file) => file.mount_point?.toLowerCase() === name) : [];
  } else if (scope === 'project') {
    inStore = files.filter((file) => file.scope === scope && !file.mount_point);
  } else if (store) {
    const { mounts, selfId } = await loadStores(ctx);
    const named =
      store.toLowerCase() === SELF_VAULT_TOKEN
        ? mounts.find((m) => m.id === selfId)
        : findStoreByRef(store, mounts);
    const name = named?.name.toLowerCase();
    if (named) storeUnread = isUnreadIn(name);
    inStore = name ? files.filter((file) => file.mount_point?.toLowerCase() === name) : [];
  } else {
    return open([], { dependsOn, emptyNote: `Choose a store first to list its ${noun}s — or type a path.` });
  }
  return open(
    inStore.slice(0, FILE_LIMIT).map((file) => ({ value: file.path, label: file.path })),
    { dependsOn, truncated: inStore.length > FILE_LIMIT, ...(storeUnread ? unreadNotes(`${noun}s`) : { emptyNote: `That store holds no ${noun}s yet — type a path.` }) },
  );
}

async function openDocumentChoices(ctx: FormContext): Promise<ToolFieldChoices> {
  const docs = await ctx.repos.chatDocuments.findOpenForChat(ctx.chatId);
  // A row records its store by id; the label shows the name it carries now.
  const nameOf = await storeNameLookup(ctx.repos);
  return open(
    docs.map((doc) => ({
      value: doc.filePath,
      label: doc.displayTitle || doc.filePath,
      detail: [nameOf(doc.mountPoint) || doc.scope, doc.displayTitle ? doc.filePath : null].filter(Boolean).join(' · '),
    })),
    { emptyNote: 'No document is open beside this chat.' },
  );
}

// ---------------------------------------------------------------------------
// Terminals, pictures
// ---------------------------------------------------------------------------

async function terminalChoices(ctx: FormContext): Promise<ToolFieldChoices> {
  const sessions = await ctx.repos.terminalSessions.findByChatId(ctx.chatId);
  return closed(
    sessions.map((session) => ({
      value: session.id,
      label: session.label || session.shell || 'Terminal',
      detail: [session.exitedAt == null ? 'live' : 'exited', session.cwd].filter(Boolean).join(' · '),
    })),
    'This chat has no terminal sessions.',
  );
}

async function imageChoices(ctx: FormContext, from: 'chat' | 'album' | 'both'): Promise<ToolFieldChoices> {
  const options: ToolFieldChoice[] = [];
  // Of two places, one that cannot be read does not cost the other.
  let unread = false;
  const part = async (add: () => Promise<void>): Promise<void> => {
    try {
      await add();
    } catch (error) {
      if (from !== 'both' || !isUnreadableError(error)) throw error;
      unread = true;
      logger.warn('[ToolForm] Some pictures could not be read; the others are offered', {
        context: 'tool-form', chatId: ctx.chatId, characterId: ctx.characterId, error: getErrorMessage(error),
      });
    }
  };

  if (from !== 'album') await part(async () => {
    const gallery = await ctx.once('gallery', () => listChatGallery(ctx.chatId, ctx.repos, { strict: true }));
    const newest = [...gallery].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const entry of newest.slice(0, IMAGE_LIMIT)) {
      // What an album already holds is offered from the album, below.
      if (entry.source === 'kept') continue;
      options.push({
        value: entry.id,
        label: entry.filename || entry.id,
        detail: [entry.source.replace('-', ' '), entry.characterName, shortDate(entry.createdAt)].filter(Boolean).join(' · '),
        group: 'In this chat',
        thumbnail: entry.url,
      });
    }
  });

  if (from !== 'chat' && ctx.characterId) await part(async () => {
    const kept = await ctx.once('album', async () => {
      const character = await ctx.repos.characters.findByIdRaw(ctx.characterId as string);
      const vaultId = character && !character.archivedAt ? character.characterDocumentMountPointId : null;
      if (!vaultId) return [];
      const links = await ctx.repos.docMountFileLinks.findByMountPointId(vaultId);
      return links
        .filter((link) => isPhotosRelativePath(link.relativePath))
        .map((link) => ({ link, meta: parseKeptImageFrontmatter(link.extractedText ?? null), vaultId }));
    });
    const newest = [...kept].sort((a, b) => String(b.link.createdAt).localeCompare(String(a.link.createdAt)));
    for (const { link, meta, vaultId } of newest.slice(0, IMAGE_LIMIT)) {
      options.push({
        value: link.id,
        label: meta.caption ? snippet(meta.caption, 80) : (link.relativePath.split('/').pop() ?? link.id),
        detail: ['kept', shortDate(String(link.createdAt)), meta.tags.length > 0 ? meta.tags.join(', ') : null].filter(Boolean).join(' · '),
        group: 'In this character\'s album',
        thumbnail: buildMountBlobUrl(vaultId, link.relativePath),
      });
    }
  });

  // Any image's id may be pasted (one from another chat, say).
  if (unread) return open(options, unreadNotes('pictures'));
  return open(options, { emptyNote: from === 'album' ? 'This character\'s album is empty.' : 'There are no pictures here yet.' });
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

async function groupChoices(ctx: FormContext): Promise<ToolFieldChoices> {
  const { groups, incomplete } = await characterGroups(ctx);
  const options = groups
    .map((group) => ({ value: group.name, label: group.name }))
    .sort((a, b) => compareTitles(a.label, b.label));
  // With a group missing from the list, its name can still be typed.
  if (incomplete) return open(options, { ...unreadNotes('groups'), emptyNote: 'This character\'s groups could not be read — type a group\'s name.' });
  return closed(options, 'This character belongs to no group.');
}

/** The groups the `state` tool would reach for this character, and whether any could not be read. */
function characterGroups(ctx: FormContext): ReturnType<typeof loadGroupCandidates> {
  return ctx.once('groups', () =>
    loadGroupCandidates(ctx.chat, ctx.characterId ? { kind: 'character', characterId: ctx.characterId } : { kind: 'none' }));
}

/** Every key path in a state object, parents before children, to a sensible depth. */
function statePaths(state: unknown, prefix = '', depth = 0, out: ToolFieldChoice[] = []): ToolFieldChoice[] {
  if (out.length >= STATE_PATH_LIMIT || state === null || typeof state !== 'object') return out;
  const entries: Array<[string, unknown]> = Array.isArray(state)
    ? state.slice(0, 10).map((value, i): [string, unknown] => [`${prefix}[${i}]`, value])
    : Object.entries(state as Record<string, unknown>).map(([key, value]): [string, unknown] => [prefix ? `${prefix}.${key}` : key, value]);
  for (const [path, value] of entries) {
    if (out.length >= STATE_PATH_LIMIT) break;
    const nested = value !== null && typeof value === 'object';
    out.push({
      value: path,
      label: path,
      detail: nested ? (Array.isArray(value) ? `list of ${value.length}` : `${Object.keys(value as object).length} keys`) : snippet(JSON.stringify(value), 60),
    });
    if (nested && depth + 1 < STATE_DEPTH) statePaths(value, path, depth + 1, out);
  }
  return out;
}

async function statePathChoices(ctx: FormContext, contextField: string, groupField: string): Promise<ToolFieldChoices> {
  const dependsOn = [contextField, groupField];
  const context = argString(ctx, contextField);
  const tier = context === 'project' || context === 'group' || context === 'general' ? context : null;
  const state = tier ? await readTierForPaths(ctx, tier, argString(ctx, groupField)) : ctx.chat.state ?? {};
  if (state === null) {
    return open([], { dependsOn, emptyNote: `The ${tier} state could not be read, so its paths cannot be listed.` });
  }
  const options = statePaths(state);
  return open(options, {
    dependsOn,
    truncated: options.length >= STATE_PATH_LIMIT,
    emptyNote: 'Nothing is stored there yet — type a path to set one.',
  });
}

/**
 * The state of a tier kept in a store, or null when it could not be read or its
 * `state.json` cannot be used: the cases in which the `state` tool refuses the
 * tier. A tier that is not there (no project, no group) is empty.
 */
async function readTierForPaths(ctx: FormContext, tier: StoredStateTier, groupRef: string): Promise<unknown> {
  let reason = 'state.json cannot be used, or could not be read';
  try {
    const state = await withStrictRepositoryFailures(() => loadTierState(ctx, tier, groupRef));
    if (state !== null) return state;
  } catch (error) {
    reason = getErrorMessage(error);
  }
  logger.warn('[ToolForm] A state tier could not be read; its paths are not listed', {
    context: 'tool-form',
    chatId: ctx.chatId,
    characterId: ctx.characterId,
    tier,
    error: reason,
  });
  return null;
}

async function loadTierState(ctx: FormContext, tier: StoredStateTier, groupRef: string): Promise<unknown> {
  switch (tier) {
    case 'project': {
      const project = ctx.chat.projectId ? await ctx.repos.projects.findById(ctx.chat.projectId) : null;
      if (!project) return {};
      return (await isStateUnreadable(project, readProjectStoreUnreadableState)) ? null : project.state ?? {};
    }
    case 'general': {
      const general = await readGeneralStateTier();
      return general.readable ? general.state : null;
    }
    case 'group': {
      const { groups: candidates, incomplete } = await characterGroups(ctx);
      // The one that could not be read may be the one that is meant.
      if (incomplete && !groupRef) return null;
      try {
        const group = resolveGroupForContext({ groupRef: groupRef || undefined, candidates });
        return (await isStateUnreadable(group, readGroupStoreUnreadableState)) ? null : group.state ?? {};
      } catch (error) {
        if (!(error instanceof StateGroupResolutionError)) throw error;
        // No group, or more than one and none named yet: nothing to list until one is.
        return incomplete ? null : {};
      }
    }
  }
}

// ---------------------------------------------------------------------------
// The rest
// ---------------------------------------------------------------------------

async function customToolChoices(ctx: FormContext): Promise<ToolFieldChoices> {
  const character = ctx.characterId ? await ctx.repos.characters.findByIdRaw(ctx.characterId) : null;
  const roster = await resolveCustomToolRoster({
    userId: ctx.userId,
    chatId: ctx.chatId,
    characterId: ctx.characterId,
    characterMountPointId: character?.characterDocumentMountPointId ?? null,
    projectId: ctx.chat.projectId ?? null,
  });
  const options = Array.from(roster.tools.values())
    .map(({ definition, mountName }) => ({
      value: definition.name,
      label: displayTitle(definition),
      detail: [definition.name !== displayTitle(definition) ? definition.name : null, snippet(definition.description, 80), mountName]
        .filter(Boolean)
        .join(' · '),
    }))
    .sort((a, b) => compareTitles(a.label, b.label));
  return maybeIncomplete(options, roster.incomplete ? 1 : 0, 'custom tools', 'This chat can see no custom tools.');
}

async function conversationChoices(ctx: FormContext, current: boolean): Promise<ToolFieldChoices> {
  const chats = ctx.characterId ? await ctx.repos.chats.findByCharacterId(ctx.characterId) : [];
  const recent = chats
    .filter((chat) => chat.id !== ctx.chatId)
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
    .slice(0, CONVERSATION_LIMIT);
  const options: ToolFieldChoice[] = [
    { value: current ? 'current' : ctx.chatId, label: 'This conversation', detail: ctx.chat.title || undefined },
    ...recent.map((chat) => ({
      value: chat.id,
      label: chat.title || 'Untitled conversation',
      detail: shortDate(String(chat.updatedAt ?? '')),
    })),
  ];
  return open(options, { truncated: chats.length > CONVERSATION_LIMIT + 1 });
}

function helpUrlChoices(): ToolFieldChoices {
  const groupTitle = new Map(SETTINGS_GROUPS.map((group) => [group.id as string, group.title]));
  const options: ToolFieldChoice[] = [];
  for (const item of NAV_ITEMS) {
    if (item.target.type !== 'destination') continue;
    const href = item.target.href;
    const pathname = href.split('?')[0];
    if (!ALLOWED_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) continue;
    if (options.some((o) => o.value === href)) continue;
    options.push({ value: href, label: item.label, detail: href, group: 'Pages' });
  }
  for (const group of SETTINGS_GROUPS) {
    options.push({ value: settingsGroupHref(group.id), label: group.title, detail: group.description, group: 'Settings groups' });
  }
  for (const card of SETTINGS_CARDS) {
    options.push({
      value: settingsCardHref(card.id),
      label: card.title,
      detail: card.description,
      group: `Settings — ${groupTitle.get(card.group) ?? card.group}`,
    });
  }
  return open(options);
}
