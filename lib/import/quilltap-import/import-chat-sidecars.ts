/**
 * The rows attached to a chat, as a bundle carries them: conversation
 * annotations, informs, scene closes, open documents (Document Mode panes),
 * outfit history, the avatar timeline and the disguise ledger.
 *
 * All of them go with a chat when it is deleted, so an overwrite has to write
 * them back in the same transaction as the chat and its messages (#1099):
 * {@link replacedChatSidecarWriter} does that, and `execute.ts` imports the
 * replaced chats only once every id these rows can name is settled. A chat
 * that is new here has nothing to lose; `execute.ts` writes each kind of its
 * rows ({@link writeChatSidecars}) as soon as that kind's ids are ready.
 *
 * A damaged row is dropped with a warning in both cases. A write that fails
 * for another reason is a warning too for a new chat, and puts a replaced one
 * back. A record that does not say which chat it belongs to is counted once for
 * the whole import ({@link unattributableRowWarnings}).
 *
 * @module import/quilltap-import/import-chat-sidecars
 */

import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { ExportedChat, QuilltapExportCounts } from '@/lib/export/types';
import type { ChatSceneClose, SceneScope } from '@/lib/schemas/history.types';
import { isRetiredChatEventType } from '@/lib/schemas/types';
import { isRefusedBySchema } from '@/lib/database/repository-errors';
import { isConstraintError } from '@/lib/database/sqlite-errors';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import type { AnyExportData, IdMappingState } from './types';
import type { AttachedRowsWriter } from './import-entities';
import { importWardrobeHistory } from './import-wardrobe-history';
import { importAvatarTimeline } from './import-avatar-timeline';
import { importDisguiseTimeline, loadLocalMountPointIds } from './import-disguise-timeline';
import { buildImportedWardrobeItemIdMap } from './import-wardrobe-wear';
import { reconcileCourierDeliveries, remapChatInform } from './reconcile';
import { remapImportedMessageId } from './message-id-remap';

const moduleLogger = logger.child({ module: 'import:chat-sidecars' });

/** Every kind of attached row, in the order they are written. */
export const CHAT_SIDECAR_KINDS = [
  'conversationAnnotations',
  'chatInforms',
  'chatSceneCloses',
  'chatDocuments',
  'wardrobeHistory',
  'avatarTimeline',
  'disguiseTimeline',
] as const;

export type ChatSidecarKind = (typeof CHAT_SIDECAR_KINDS)[number];

/** The kinds that name nothing but the chat, its messages and its cast. */
export const TRANSCRIPT_SIDECARS: readonly ChatSidecarKind[] = [
  'conversationAnnotations',
  'chatInforms',
  'chatSceneCloses',
];

const KIND_NAMES: Record<ChatSidecarKind, string> = {
  conversationAnnotations: 'annotations',
  chatInforms: 'informs',
  chatSceneCloses: 'scene closes',
  chatDocuments: 'open documents',
  wardrobeHistory: 'outfit history',
  avatarTimeline: 'avatar timeline',
  disguiseTimeline: 'disguise ledger',
};

export type ChatSidecarCounts = Partial<Record<ChatSidecarKind, number>>;

/** Add a run's counts to the import's totals. */
export function addSidecarCounts(totals: QuilltapExportCounts, counts: ChatSidecarCounts): void {
  for (const kind of CHAT_SIDECAR_KINDS) {
    const count = counts[kind];
    if (count !== undefined) totals[kind] = (totals[kind] ?? 0) + count;
  }
}

/** Which chats' rows to write, and how a failure is answered. */
export interface ChatSidecarScope {
  data: AnyExportData;
  /** The bundle's chats, each already written here (`idMaps.chats`). */
  chats: readonly ExportedChat[];
  idMaps: IdMappingState;
  repos: RepositoryContainer;
  warnings: string[];
  /** Inside a replaced chat's transaction: a failed write throws. */
  replacing: boolean;
  /** Read before a transaction opens; each is worked out here when absent. */
  wardrobeItemIds?: ReadonlyMap<string, string>;
  localMountPointIds?: ReadonlySet<string> | null;
}

/** A row that cannot be read as what it claims to be. */
class DamagedRowError extends Error {}

/**
 * The row itself is refused (its schema, a constraint), or a stored row the
 * write had to read is damaged; not a read or a write that failed.
 */
function isRowAtFault(error: unknown): boolean {
  return error instanceof DamagedRowError || isRefusedBySchema(error) || isConstraintError(error);
}

const isFailedWrite = (error: unknown): boolean => !isRowAtFault(error);

/** Drop a row with a warning, or throw when a replaced chat must be put back. */
function dropRow(scope: ChatSidecarScope, what: string, error: unknown): void {
  if (scope.replacing && isFailedWrite(error)) {
    throw new Error(`${what} could not be written: ${getErrorMessage(error)}`, { cause: error });
  }
  moduleLogger.warn('Failed to import a row attached to a chat', { what, error: getErrorMessage(error) });
  scope.warnings.push(`Failed to import ${what}: ${publicErrorMessage(error)}`);
}

/** Whether a record says which chat it belongs to; one that lost its body does not. */
const namesAChat = (row: unknown): boolean => {
  const chatId = (row as { chatId?: unknown } | null | undefined)?.chatId;
  return typeof chatId === 'string' && chatId !== '';
};

/**
 * One warning per kind for the records that name no chat. {@link rowsOf} passes
 * them over for every chat, so they are counted here, once per import.
 */
export function unattributableRowWarnings(data: AnyExportData): string[] {
  const lines: string[] = [];
  for (const kind of CHAT_SIDECAR_KINDS) {
    const rows: unknown = data[kind];
    if (!Array.isArray(rows)) continue;
    const dropped = rows.filter((row) => !namesAChat(row)).length;
    if (dropped === 0) continue;
    lines.push(`Dropped ${dropped} damaged record(s) (${KIND_NAMES[kind]}): nothing in the file says which chat they belong to`);
    moduleLogger.warn('Dropped rows that name no chat', { kind, dropped });
  }
  return lines;
}

/** The bundle's rows of one kind that belong to the scope's chats. */
function rowsOf<S extends { chatId: string }>(scope: ChatSidecarScope, kind: ChatSidecarKind, rows: readonly S[]): S[] {
  const chatIds = new Set(scope.chats.map((chat) => chat.id));
  const kept = rows.filter((row) => namesAChat(row) && chatIds.has(row.chatId));
  moduleLogger.debug('Importing rows attached to chats', {
    kind,
    replacing: scope.replacing,
    chats: chatIds.size,
    total: rows.length,
    kept: kept.length,
  });
  return kept;
}

const destinationChatId = (scope: ChatSidecarScope, sourceChatId: string): string =>
  scope.idMaps.chats.get(sourceChatId) ?? sourceChatId;

/**
 * Conversation annotations. `sourceMessageId` goes through `idMaps.messages`
 * for a chat whose message ids were reminted (bug 228). `participantId` needs no
 * remap, because a chat's seats keep their ids here. A file from before 5.0.3
 * names no seats; those that are certain were filled in with the repairs of the
 * file's rows (`lib/backup/row-repairs.ts`), before anything was written.
 */
async function writeAnnotations(scope: ChatSidecarScope): Promise<number> {
  let written = 0;
  const rows = rowsOf(scope, 'conversationAnnotations', scope.data.conversationAnnotations ?? []);
  for (const annotation of rows) {
    try {
      const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...annotationData } = annotation;
      await scope.repos.conversationAnnotations.create({
        ...annotationData,
        chatId: destinationChatId(scope, annotation.chatId),
        participantId: annotation.participantId ?? null,
        ...(annotation.sourceMessageId && {
          sourceMessageId: remapImportedMessageId(scope.idMaps, annotation.chatId, annotation.sourceMessageId),
        }),
      });
      written++;
    } catch (error) {
      dropRow(scope, 'conversation annotation', error);
    }
  }
  return written;
}

/**
 * Inform rows (`chat_informs`), consumed ones included: a consumed row is what
 * lets a swipe of the turn that consumed it re-apply the same passage in this
 * instance. Then the waiting Courier messages, which name the informs their
 * bundle carried by their source ids; that runs even with no informs in the
 * file, so that an id naming nothing here is dropped.
 *
 * Must follow both the chat *and* its messages: the row points at a chat
 * participant, at the Host record message documenting the post, and (when
 * consumed) at the assistant message that carried it. Every one of those is
 * verified before a row is written — an inform aimed at a seat that is not
 * here would sit pending forever, and a record pointer into empty space is a
 * transcript lie. `remapChatInform` owns that judgement; here we only gather
 * the sets it checks against.
 */
async function writeInforms(scope: ChatSidecarScope): Promise<number> {
  const { idMaps, repos, warnings } = scope;
  /** Source inform id → the id it was created under here. */
  const informIds = new Map<string, string>();
  /** Per destination chat: the seats and the message ids it actually has, and its new batch ids. */
  const knownByChatId = new Map<string, Parameters<typeof remapChatInform>[2]>();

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
      for (const event of await repos.chats.getMessages(chatId)) {
        const id = (event as { id?: string }).id;
        if (id) messageIds.add(id);
      }
    } catch (error) {
      if (scope.replacing) throw error;
      moduleLogger.warn('Failed to read chat while importing informs', { chatId, error: getErrorMessage(error) });
    }
    const known = { participantIds, messageIds, newBatchIds: new Map<string, string>() };
    knownByChatId.set(chatId, known);
    return known;
  };

  let dropped = 0;
  for (const inform of rowsOf(scope, 'chatInforms', scope.data.chatInforms ?? [])) {
    const chatId = destinationChatId(scope, inform.chatId);
    const result = remapChatInform(inform, idMaps, await knownFor(chatId));

    if (!result.ok) {
      dropped++;
      warnings.push(`Dropped an imported inform: ${result.reason}`);
      moduleLogger.warn('Dropped imported inform with an unresolvable reference', {
        informId: inform.id,
        chatId,
        reason: result.reason,
      });
      continue;
    }

    if (result.consumedByMessageIdCleared) {
      moduleLogger.warn('Imported inform lost its consumedByMessageId', {
        informId: inform.id,
        chatId,
        consumedByMessageId: inform.consumedByMessageId,
      });
    }

    try {
      const created = await repos.chatInforms.create(result.data);
      informIds.set(inform.id, created.id);
    } catch (error) {
      dropped++;
      dropRow(scope, 'inform', error);
    }
  }
  moduleLogger.debug('Imported chat informs', {
    imported: informIds.size,
    dropped,
    newBatchIds: [...knownByChatId.values()].reduce((sum, known) => sum + known.newBatchIds.size, 0),
  });

  await reconcileCourierDeliveries(
    scope.chats, idMaps, informIds, repos, warnings, scope.replacing ? isFailedWrite : undefined
  );
  return informIds.size;
}

/** One scene close with every pointer rewritten for this instance. */
function remapSceneClose(
  close: ChatSceneClose,
  chatId: string,
  idMaps: IdMappingState
): Omit<ChatSceneClose, 'id' | 'createdAt' | 'updatedAt'> {
  const remapMessage = (messageId: string | null | undefined) =>
    messageId ? remapImportedMessageId(idMaps, close.chatId, messageId) ?? messageId : messageId ?? null;
  return {
    chatId,
    seq: close.seq,
    kind: close.kind,
    throughMessageId: remapMessage(close.throughMessageId) ?? close.throughMessageId,
    throughAt: close.throughAt,
    title: close.title ?? '',
    record: (close.record ?? []).map((item) => ({
      ...item,
      firstMessageId: remapMessage(item.firstMessageId),
      lastMessageId: remapMessage(item.lastMessageId),
      witnessCharacterIds: (item.witnessCharacterIds ?? []).map((id) => idMaps.characters.get(id) ?? id),
      scopes: (item.scopes ?? []).flatMap((scope): SceneScope[] => {
        if (scope.kind === 'general') return [scope];
        const mapped = scope.kind === 'group' ? idMaps.groups.get(scope.id) : idMaps.projects.get(scope.id);
        return mapped ? [{ kind: scope.kind, id: mapped }] : [];
      }),
    })),
  };
}

/**
 * Scene closes (`chat_scene_closes`). After the chat and its messages: a close
 * points at the message it closed through and each item at its range. A pointer
 * that did not land is kept (the close's `throughAt` places it); a scope whose
 * group or project is not here is dropped from the item. The close keeps its
 * id when it is free; a taken id gets a new one, recorded in
 * `idMaps.sceneCloses`, which the memory import remaps `sceneCloseId` through.
 */
async function writeSceneCloses(scope: ChatSidecarScope): Promise<number> {
  const { idMaps, repos } = scope;
  let written = 0;
  for (const close of rowsOf(scope, 'chatSceneCloses', scope.data.chatSceneCloses ?? [])) {
    try {
      let row: ReturnType<typeof remapSceneClose>;
      try {
        row = remapSceneClose(close, destinationChatId(scope, close.chatId), idMaps);
      } catch (error) {
        throw new DamagedRowError(getErrorMessage(error));
      }
      const taken = await repos.chatSceneCloses.findById(close.id);
      const created = await repos.chatSceneCloses.create(row, taken ? undefined : { id: close.id });
      idMaps.sceneCloses.set(close.id, created.id);
      if (created.id !== close.id) {
        moduleLogger.debug('Scene close id was taken; imported under a new id', { sourceId: close.id, id: created.id });
      }
      written++;
    } catch (error) {
      dropRow(scope, 'a scene close', error);
    }
  }
  return written;
}

/**
 * Open documents (Document Mode pane state). After the document stores,
 * because a row names its store by id and that id is remapped through
 * `idMaps.mountPoints`, which only the store import fills. A store this
 * archive does not carry keeps its id (it may be this instance's own). A row
 * from an older archive names its store by name; it is kept as written and
 * pointed at the store's id by the reconcile that follows the import. Path and
 * scope survive without remapping.
 */
async function writeOpenDocuments(scope: ChatSidecarScope): Promise<number> {
  let written = 0;
  for (const pane of rowsOf(scope, 'chatDocuments', scope.data.chatDocuments ?? [])) {
    try {
      const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...paneData } = pane;
      await scope.repos.chatDocuments.create({
        ...paneData,
        chatId: destinationChatId(scope, pane.chatId),
        mountPoint: pane.mountPoint
          ? scope.idMaps.mountPoints.get(pane.mountPoint) ?? pane.mountPoint
          : pane.mountPoint,
      });
      written++;
    } catch (error) {
      dropRow(scope, 'chat document', error);
    }
  }
  return written;
}

/**
 * One of the three timelines, through its own importer. Each counts the rows
 * it could not write in a warning, and never merges into a live timeline.
 */
async function writeTimeline(
  scope: ChatSidecarScope,
  what: string,
  run: (options: { abortOn?: (error: unknown) => boolean }) => Promise<number>
): Promise<number> {
  try {
    return await run({ abortOn: scope.replacing ? isFailedWrite : undefined });
  } catch (error) {
    dropRow(scope, what, error);
    return 0;
  }
}

/**
 * Write the given kinds of attached rows for the scope's chats. A kind the
 * bundle has no rows of is left out of the counts.
 */
export async function writeChatSidecars(
  scope: ChatSidecarScope,
  kinds: readonly ChatSidecarKind[] = CHAT_SIDECAR_KINDS
): Promise<ChatSidecarCounts> {
  const { data, idMaps, repos, warnings } = scope;
  const writers: Record<ChatSidecarKind, () => Promise<number>> = {
    conversationAnnotations: () => writeAnnotations(scope),
    chatInforms: () => writeInforms(scope),
    chatSceneCloses: () => writeSceneCloses(scope),
    chatDocuments: () => writeOpenDocuments(scope),
    wardrobeHistory: () => writeTimeline(scope, 'the outfit history', (options) => importWardrobeHistory(
      rowsOf(scope, 'wardrobeHistory', data.wardrobeHistory ?? []), data.documents ?? [], idMaps, warnings,
      { ...options, itemIds: scope.wardrobeItemIds }
    )),
    avatarTimeline: () => writeTimeline(scope, 'the avatar timeline', (options) => importAvatarTimeline(
      rowsOf(scope, 'avatarTimeline', data.avatarTimeline ?? []), idMaps, warnings, options
    )),
    disguiseTimeline: () => writeTimeline(scope, 'the disguise ledger', (options) => importDisguiseTimeline(
      rowsOf(scope, 'disguiseTimeline', data.disguiseTimeline ?? []), idMaps, repos, warnings,
      { ...options, localMountPointIds: scope.localMountPointIds }
    )),
  };

  const counts: ChatSidecarCounts = {};
  for (const kind of kinds) {
    const carried = (data[kind]?.length ?? 0) > 0;
    // The informs' step also settles the waiting Courier messages.
    if (!carried && kind !== 'chatInforms') continue;
    const written = await writers[kind]();
    if (carried) counts[kind] = written;
  }
  return counts;
}

/**
 * The writer `importChats` calls inside each replaced chat's transaction. The
 * reads that go to another database are made here, before any transaction
 * opens. The scene-close ids and the counts reach the import's own state only
 * once the chat is in for good. Each warning names the chat: this runs once per
 * chat, and the rows' own warnings do not say whose they are.
 */
export async function replacedChatSidecarWriter(
  chats: readonly ExportedChat[],
  data: AnyExportData,
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  totals: QuilltapExportCounts
): Promise<AttachedRowsWriter> {
  const bySourceId = new Map(chats.map((chat) => [chat.id, chat]));
  const wardrobeItemIds = buildImportedWardrobeItemIdMap(data.documents ?? [], idMaps);
  const localMountPointIds = (data.disguiseTimeline?.length ?? 0) > 0
    ? await loadLocalMountPointIds()
    : new Set<string>();

  return async ({ sourceId, id, replacing, warnings }) => {
    const chat = bySourceId.get(sourceId);
    const staged: IdMappingState = {
      ...idMaps,
      chats: new Map(idMaps.chats).set(sourceId, id),
      sceneCloses: new Map(),
    };
    const rowWarnings: string[] = [];
    const counts = await writeChatSidecars({
      data,
      chats: chat ? [chat] : [],
      idMaps: staged,
      repos,
      warnings: rowWarnings,
      replacing,
      wardrobeItemIds,
      localMountPointIds,
    });
    warnings.push(...rowWarnings.map((warning) => `Chat "${chat?.title ?? sourceId}": ${warning}`));
    moduleLogger.debug('Wrote the attached rows of a replaced chat', { chatId: id, replacing, counts });
    return () => {
      for (const [from, to] of staged.sceneCloses) idMaps.sceneCloses.set(from, to);
      addSidecarCounts(totals, counts);
    };
  };
}

/** Chat id → the ids of the messages the bundle would give it. */
export function transcriptMessageIds(chats: readonly ExportedChat[]): Map<string, Set<string>> {
  return new Map(chats.map((chat) => [
    chat.id,
    new Set(
      (Array.isArray(chat.messages) ? chat.messages : [])
        .filter((message) => message?.id && !isRetiredChatEventType(message.type))
        .map((message) => message.id)
    ),
  ]));
}

/**
 * What an import that stopped partway owes its chats: one warning for each new
 * chat that came in without some of its attached rows, and one naming the
 * chats that were to be replaced and were not. A new chat goes by the title it
 * was created under (`idMaps.writtenChatTitles`): the file's title may be that
 * of the user's own chat, which the user must not delete by mistake.
 */
export function unfinishedChatWarnings(
  data: AnyExportData,
  written: readonly ExportedChat[],
  titles: ReadonlyMap<string, string> | undefined,
  unattached: ReadonlySet<ChatSidecarKind>,
  awaitingReplacement: readonly ExportedChat[]
): string[] {
  const lines: string[] = [];
  for (const chat of written) {
    const missing = CHAT_SIDECAR_KINDS.filter((kind) =>
      unattached.has(kind) && (data[kind] ?? []).some((row) => row?.chatId === chat.id)
    ).map((kind) => KIND_NAMES[kind]);
    if (missing.length > 0) {
      lines.push(`The chat "${titles?.get(chat.id) ?? chat.title}" was imported without all of its attached records (${missing.join(', ')}), because the import stopped before they were written.`);
    }
  }
  if (awaitingReplacement.length > 0) {
    const titles = awaitingReplacement.map((chat) => `"${chat.title}"`).join(', ');
    lines.push(`The import stopped before it replaced these chats, so your own copies are unchanged: ${titles}.`);
  }
  if (lines.length > 0) {
    moduleLogger.warn('An import stopped with chats unfinished', {
      withoutAttachedRows: lines.length - (awaitingReplacement.length > 0 ? 1 : 0),
      notReplaced: awaitingReplacement.length,
    });
  }
  return lines;
}
