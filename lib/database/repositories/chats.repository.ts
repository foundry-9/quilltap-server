/**
 * Chats Repository
 *
 * Backend-agnostic repository for Chat metadata and messages.
 * Works with SQLite through the database abstraction layer.
 *
 * Handles CRUD operations for Chat metadata and messages using two collections:
 * - 'chats': stores ChatMetadata documents
 * - 'chat_messages': stores messages as individual rows
 *
 * Chats use a participant-based model where each chat has an array of
 * ChatParticipant objects. All participants are CHARACTER type (user-controlled
 * characters have controlledBy: 'user'). Each CHARACTER participant has its own
 * connectionProfileId and optional imageProfileId.
 *
 * Operations are split into focused modules via composition:
 * - ChatParticipantsOps: participant add/update/remove/query
 * - ChatImpersonationOps: impersonation management
 * - ChatTokenTrackingOps: token usage aggregates
 * - ChatMessagesOps: message CRUD
 * - ChatTranscriptOps: a whole old transcript put into a new chat
 * - ChatSearchReplaceOps: text search and replace in messages
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { ChatTurnMode } from '@/lib/schemas/storyteller.types';
import type { ChatType } from '@/lib/schemas/chat.types';
import { TaggableBaseRepository, CreateOptions } from './base.repository';
import type { EveryRow } from './every-row';
import { deleteWaitingJobsOfChat } from './background-jobs.repository';
import { unitOfWork } from '../unit-of-work';
import { appendDisguiseRow, insertDisguiseRows } from './chat-disguise-timeline.repository';
import { isUnreadableError, RepositoryReadError } from '../repository-errors';
import { loggedUnreadable } from '../log-unreadable';
import { classifyDatabaseError } from '../sqlite-errors';
import { promptChangesOf, promptsChanged, stacksAfter } from './stored-prompts';
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types';
import {
  ChatMetadata,
  ChatMetadataInput,
  ChatEvent,
  ChatParticipantBase,
  ChatParticipantBaseInput,
  ParticipantStatus,
} from '@/lib/schemas/types';
import { logger } from '@/lib/logger';
import { TypedQueryFilter, QueryFilter, DatabaseCollection } from '../interfaces';
import { getDatabaseAsync, rawQuery } from '../manager';
import { sqlInList } from '../backends/sqlite/in-list';
import { tableExists } from '../backends/sqlite/introspection';
import type { EquippedSlots, EquippedOutfitState } from '@/lib/schemas/wardrobe.types';
import { WARDROBE_SLOT_TYPES, normalizeEquippedSlots } from '@/lib/schemas/wardrobe.types';
import type { ChatOpsContext, ChatMessageRow, SavedWithSeat } from './chats-ops-context';
import { ChatParticipantsOps, type SetParticipantStatusOptions } from './chats-participants.ops';
import { ChatImpersonationOps } from './chats-impersonation.ops';
import { ChatTokenTrackingOps } from './chats-tokens.ops';
import type { UsageTally } from '@/lib/llm/profile-usage';
import { ChatMessageRowSchema } from '@/lib/schemas/chat-message-row.types';
import { ChatMessagesOps, type AttachmentsOfChats, type AttachmentUse, type MessageMark, type RoomTextMarks } from './chats-messages.ops';
import {
  ChatTranscriptOps,
  type TranscriptInsertOptions,
  type TranscriptInsertReport,
} from './chats-transcript.ops';
import { ChatSearchReplaceOps, exceptChatTypesSql, type GlobalSearchChat, type GlobalMessageSearchFilters, type GlobalMessageSearchHit, type MessageReplaceOptions } from './chats-search.ops';
import { countRowsByTagIds } from './tag-counts';
import type { MessageReplaceCounts } from '@/lib/search-replace/message-plan';
import { getRepositories } from '@/lib/repositories/locator';
import { getErrorMessage } from '@/lib/error-utils';
import { publishRealtime } from '@/lib/realtime/bus';
import { lightColumns, type HeavyColumn } from '../heavy-columns';
import { chatMessages, chats } from '../tables/chats';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { idsInText } from '@/lib/utils/ids-in-text';

/** A chat as a list reads it: without the heavy columns. */
export type ChatListRow = Omit<ChatMetadata, HeavyColumn<'chats'>>;

const LIST_COLUMNS = lightColumns(chats);

/**
 * The chat's carried Inventory, written solely by
 * `ChatsRepository.setEquippedInventory`.
 */
const EQUIPPED_INVENTORY_FIELD = 'equippedInventory';

/**
 * The chat's turn mode ('rotation' | 'turns' | 'storyteller'), written solely by
 * `ChatsRepository.setTurnMode`.
 */
const TURN_MODE_FIELD = 'turnMode';

/** How far a chat's opening has got (`lib/chat/opening/run.ts`). */
export type OpeningState = 'pending' | 'running' | 'done';

function readOpeningState(value: unknown): OpeningState {
  return value === 'pending' || value === 'running' ? value : 'done';
}

function readOpeningPlan(value: unknown): unknown {
  if (typeof value !== 'string' || value.length === 0) return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * The autonomous block of a chat row as a new ordinary chat has it: no
 * budgets, no schedule, no run. What a seat saved with
 * `convertRoom` writes.
 */
const TO_ORDINARY_CHAT = {
  chatType: 'salon',
  budgetMaxTurns: null,
  budgetMaxTokens: null,
  budgetMaxWallClockMs: null,
  budgetEstimatedSpendCapUSD: null,
  scheduleCron: null,
  scheduleFreshnessWindowMs: null,
  scheduleNextRunAt: null,
  scheduleLastRunAt: null,
  runState: null,
  currentRunId: null,
  runStateMessage: null,
  runStartedAt: null,
  runEndedAt: null,
  runPausedAt: null,
  runPausedAccumMs: null,
  runTurnsConsumed: null,
  runTokensConsumed: null,
  runSpendUSD: null,
  runMilestonesAnnounced: 0,
  runDestructiveToolsAllowed: 0,
  budgetExcludeCacheHits: 1,
  runVisibility: null,
} as const;

/**
 * Tell every open window that a chat list changed (#866): a chat was made,
 * removed, renamed or moved between projects. Every such write ends in this
 * repository (the API, an import, a tool, a title job's replayed write), so
 * the hint is published here and not by each caller. The one exception is a
 * deleted project, which takes itself off its chats and sends the hint with its
 * commit (`lib/projects/delete-owner.ts`). `chatLists` reaches the
 * collection reads only; a chat that belongs to a project also changes that
 * project's own chat list and its count, which the `projects` row hint
 * reaches. In the job child publishing is a no-op.
 */
function publishChatListChanged(
  change: 'created' | 'deleted' | 'renamed' | 'moved',
  chatId: string,
  projectIds: ReadonlyArray<string | null | undefined>,
): void {
  logger.debug('Publishing a chatLists hint: a chat list changed', { change, chatId });
  publishRealtime('chatLists');
  for (const projectId of new Set(projectIds)) {
    if (projectId) publishRealtime('projects', projectId);
  }
}

/** How a chat is created. */
export interface ChatCreateOptions extends CreateOptions {
  /** The ledger rows its seats arrive with, written with the chat or not at all. */
  disguises?: readonly ChatDisguiseTimelineRow[];
}

/** How many rows of each kind went with a chat ({@link deleteChatRows}). */
interface DeletedChatRows {
  messages: number;
  annotations: number;
  documents: number;
  waitingJobs: number;
}

/**
 * Delete a chat's row and every main-database row that means nothing without
 * it and has no foreign key to take it: the messages, the annotations (a key
 * only on newer instances), the open documents and the waiting jobs. Null, with
 * nothing deleted, when there is no such chat. By value, so a row that does not
 * validate goes too.
 *
 * Synchronous on the raw connection: it runs inside one transaction, so the
 * chat and its rows go together or not at all.
 */
function deleteChatRows(db: DatabaseType, chatId: string): DeletedChatRows | null {
  if (db.prepare('DELETE FROM "chats" WHERE "id" = ?').run(chatId).changes === 0) return null;
  // A repository makes its table on first use, so one may not be there yet.
  const deleteFrom = (table: string) => (
    tableExists(db, table) ? db.prepare(`DELETE FROM "${table}" WHERE "chatId" = ?`).run(chatId).changes : 0
  );
  return {
    messages: deleteFrom('chat_messages'),
    annotations: deleteFrom('conversation_annotations'),
    documents: deleteFrom('chat_documents'),
    waitingJobs: deleteWaitingJobsOfChat(db, chatId),
  };
}

/**
 * Chats repository with database abstraction layer backend
 */
export class ChatsRepository extends TaggableBaseRepository<ChatMetadata> {

  // Ops modules
  private participantsOps: ChatParticipantsOps;
  private impersonationOps: ChatImpersonationOps;
  private tokensOps: ChatTokenTrackingOps;
  private messagesOps: ChatMessagesOps;
  private transcriptOps: ChatTranscriptOps;
  private searchOps: ChatSearchReplaceOps;

  constructor() {
    super(chats);

    // Build the shared context from bound methods
    const ctx: ChatOpsContext = {
      findById: this.findById.bind(this),
      readValidForUpdate: this.readValidForUpdate.bind(this),
      update: this.update.bind(this),
      getCollection: this.getCollection.bind(this),
      getMessagesCollection: this.getMessagesCollection.bind(this),
      generateId: this.generateId.bind(this),
      getCurrentTimestamp: this.getCurrentTimestamp.bind(this),
    };

    this.participantsOps = new ChatParticipantsOps(ctx);
    this.impersonationOps = new ChatImpersonationOps(ctx);
    this.tokensOps = new ChatTokenTrackingOps(ctx);
    this.messagesOps = new ChatMessagesOps(ctx);
    this.transcriptOps = new ChatTranscriptOps(ctx, {
      visibleMessages: (chatId) => this.messagesOps.countVisibleMessages(chatId),
      lastPlayedAt: (chatId) => this.getLastPlayedMessageAt(chatId),
    });
    this.searchOps = new ChatSearchReplaceOps(ctx, this.messagesOps);
  }

  // ============================================================================
  // PRIVATE HELPERS
  // ============================================================================

  /**
   * The messages' collection. Nothing makes the table here: the first
   * migration does, with the index on `createdAt`. A failure is logged and
   * named by the read or the write that asked for it.
   */
  private async getMessagesCollection(): Promise<DatabaseCollection<ChatMessageRow>> {
    return (await getDatabaseAsync()).getCollection<ChatMessageRow>(chatMessages.name);
  }

  // ============================================================================
  // CRUD OPERATIONS
  // ============================================================================

  /**
   * Find chats that include a specific character as a participant
   */
  async findByCharacterId(characterId: string): Promise<ChatMetadata[]> {
    return this.safeQuery(
      async () => {
        const chats = await this.findByFilter({
          'participants.characterId': characterId,
        } as TypedQueryFilter<ChatMetadata>);
        return chats;
      },
      'Failed to find chats by character ID',
      { characterId }
    );
  }

  /**
   * Find the N most-recent salon chats for a character that have a contextSummary,
   * sorted by lastMessageAt descending. Used by the memory-recap "Recent Conversations"
   * block. Filter, sort, and limit are all pushed to SQL.
   *
   * The `$exists` filter is only as honest as the column. Until bug 158, chat
   * creation seeded `contextSummary` with the chosen scenario, so every chat
   * matched here from the moment it was made and this method handed the greeting
   * a stage direction to open from. Only the summarizer writes that column now;
   * the scenario lives in `scenarioText`. Anything that starts seeding it again
   * re-opens the bug, and the seeding is what to look at, not this filter.
   *
   * Note: the participants JSON-array filter is the bottleneck at scale (no index can
   * cover it cheaply). If this is moved to a per-message hot path, consider denormalizing
   * participants into a join table.
   */
  async findRecentSummarizedByCharacter(
    characterId: string,
    options: { limit: number; excludeChatId?: string }
  ): Promise<ChatMetadata[]> {
    return this.safeQuery(
      async () => {
        const filter: Record<string, unknown> = {
          'participants.characterId': characterId,
          contextSummary: { $exists: true },
          // Exclude the stripped-down floating surfaces (Help Chat, Brahma
          // Console, Calliope) from the per-character memory-recap "Recent
          // Conversations" pool. Any new non-salon type should be added here too.
          chatType: { $nin: ['help', 'brahma', 'calliope'] },
        };
        if (options.excludeChatId) {
          filter.id = { $ne: options.excludeChatId };
        }
        return this.findByFilter(filter as TypedQueryFilter<ChatMetadata>, {
          sort: { lastMessageAt: 'desc' },
          limit: options.limit,
        });
      },
      'Failed to find recent summarized chats by character',
      { characterId, limit: options.limit }
    );
  }

  /**
   * The chats filed under a project (indexed on `projectId`).
   */
  async findByProjectId(projectId: string): Promise<ChatMetadata[]> {
    const chats = await this.findByFilter({ projectId } as TypedQueryFilter<ChatMetadata>);
    logger.debug('Chats found for project', { projectId, count: chats.length });
    return chats;
  }

  /**
   * The chats of these types, found by the index on `chatType`, in no order.
   * A chat from before chats had types has none, and is not found here. A row
   * that does not validate is left out, with a warning. Its stored prompts, scene
   * and state are not read.
   *
   * @throws when the chats cannot be read: that is not "there are none"
   */
  async findByTypes(types: readonly ChatType[]): Promise<ChatListRow[]> {
    if (types.length === 0) return [];
    const found = await this.selectColumns(LIST_COLUMNS, { chatType: { $in: types } });
    logger.debug('Chats found by type', { types, count: found.length });
    return found;
  }

  /**
   * Calliope's conversations about one theme draft (`chatType: 'calliope'`,
   * `themeDraftId`). The draft's delete takes them with it.
   */
  async findCalliopeByThemeDraft(themeDraftId: string): Promise<ChatMetadata[]> {
    return this.findByFilter({ chatType: 'calliope', themeDraftId } as TypedQueryFilter<ChatMetadata>);
  }

  /**
   * Create a new chat
   * @param data The chat data (without id, createdAt, updatedAt). Fields with defaults are optional.
   * @param options Optional CreateOptions to specify ID and createdAt (for sync).
   *   `disguises` are the rows its seats arrive with: the chat and they are one
   *   change.
   */
  async create(
    data: Omit<ChatMetadataInput, 'id' | 'createdAt' | 'updatedAt'>,
    options?: ChatCreateOptions
  ): Promise<ChatMetadata> {
    return this.safeWrite(
      async () => {
        const { disguises = [], ...createOptions } = options ?? {};
        const chat = disguises.length > 0
          ? this.createDressed(this.withCreateDefaults(data), createOptions, disguises)
          : await this._create(this.withCreateDefaults(data), options);

        logger.info('Chat created successfully', {
          chatId: chat.id,
          title: data.title,
        });
        publishChatListChanged('created', chat.id, [chat.projectId]);

        return chat;
      },
      'Failed to create chat',
      {}
    );
  }

  /** The chat and the ledger rows of its seats, in one transaction. */
  private createDressed(
    data: Omit<ChatMetadata, 'id' | 'createdAt' | 'updatedAt'>,
    options: CreateOptions,
    disguises: readonly ChatDisguiseTimelineRow[],
  ): ChatMetadata {
    const now = this.getCurrentTimestamp();
    const chat = this.validate({
      ...data,
      id: options.id || this.generateId(),
      createdAt: options.createdAt || now,
      updatedAt: options.updatedAt || now,
    });
    unitOfWork('main', 'Chat with its disguises', (tx) => {
      tx.table(chats).insert(this.toPersistedRow(chat));
      insertDisguiseRows(tx, disguises);
    });
    logger.debug('Chat created with its disguise ledger', { chatId: chat.id, rows: disguises.length });
    return chat;
  }

  /**
   * Throw what {@link create} would throw for a chat its schema refuses, having
   * written nothing. A caller that must clear an existing chat before creating
   * (an overwriting import) asks this first.
   */
  assertCreatable(
    data: Omit<ChatMetadataInput, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): void {
    const now = this.getCurrentTimestamp();
    try {
      this.validate({
        ...this.withCreateDefaults(data),
        id: options?.id || this.generateId(),
        createdAt: options?.createdAt || now,
        updatedAt: options?.updatedAt || now,
      });
    } catch (error) {
      logger.debug('Chat payload refused before anything was written', {
        title: data.title,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /** The required defaults a new chat gets when its input leaves them out. */
  private withCreateDefaults(
    data: Omit<ChatMetadataInput, 'id' | 'createdAt' | 'updatedAt'>
  ): Omit<ChatMetadata, 'id' | 'createdAt' | 'updatedAt'> {
    return {
      ...data,
      tags: data.tags ?? [],
      participants: data.participants ?? [],
      impersonatingParticipantIds: data.impersonatingParticipantIds ?? [],
    } as Omit<ChatMetadata, 'id' | 'createdAt' | 'updatedAt'>;
  }

  /**
   * Update chat metadata
   * updatedAt is NOT automatically set — only new messages should update it.
   * To update updatedAt, explicitly include it in the data parameter.
   * Background jobs (danger classification, title update, etc.) must NOT
   * pass updatedAt so the chat's modified timestamp reflects the last message.
   *
   * @param saved What is saved with it, in one transaction
   */
  async update(
    id: string,
    data: Partial<ChatMetadata>,
    saved?: SavedWithSeat,
  ): Promise<ChatMetadata | null> {
    // What a chat list shows of a chat that is not a message's doing: its
    // title and its project. A write that names either is compared with the
    // row, so that the hundred other updates a turn makes publish nothing.
    const mayChangeLists = data.title !== undefined || data.projectId !== undefined;
    // A change of the seats or the scene takes the prompts built from them along.
    const mayChangePrompts =
      data.compiledIdentityStacks === undefined && (data.participants !== undefined || data.scenarioText !== undefined);
    let existing: ChatMetadata | null = null;
    let updated: ChatMetadata | null;
    if (mayChangePrompts || saved) {
      const both = await this.updateWithPrompts(id, data, mayChangePrompts, saved);
      existing = both?.existing ?? null;
      updated = both?.updated ?? null;
    } else {
      existing = mayChangeLists ? await this.readForUpdate(id) : null;
      updated = await this._update(id, data, existing ?? undefined);
    }
    if (updated && existing && mayChangeLists) {
      const renamed = data.title !== undefined && data.title !== existing.title;
      const moved = data.projectId !== undefined && (data.projectId ?? null) !== (existing.projectId ?? null);
      if (renamed || moved) {
        publishChatListChanged(moved ? 'moved' : 'renamed', id, [existing.projectId, updated.projectId]);
      }
    }
    return updated;
  }

  /**
   * An update of the seats or the scene. What it means for the stored prompts is
   * worked out from the row as the transaction finds it, and `saved` lands with it.
   */
  private async updateWithPrompts(
    id: string,
    data: Partial<ChatMetadata>,
    mayChangePrompts: boolean,
    saved: SavedWithSeat = {},
  ): Promise<{ existing: ChatMetadata; updated: ChatMetadata } | null> {
    return this.safeWrite(async () => {
      await this.getCollection();
      const both = unitOfWork('main', 'Chat with its seats', (tx) => {
        const table = tx.table(chats);
        const existing = this.inHand(() => table.get(id) as ChatMetadata | null, id);
        if (!existing) return null;
        const converts = !!saved.convertRoom && existing.chatType === 'autonomous';
        const stacks = mayChangePrompts ? stacksAfter(existing, data) : undefined;
        const patch = {
          ...data,
          ...(converts ? TO_ORDINARY_CHAT : {}),
          ...(stacks === undefined ? {} : { compiledIdentityStacks: stacks }),
        } as Partial<ChatMetadata>;
        const updated = this.mergeForUpdate(existing, patch);
        table.updateById(id, this.namedColumns(updated, patch) as Partial<ChatMetadata>);
        if (stacks !== undefined) promptsChanged(id);
        if (saved.disguise) appendDisguiseRow(tx, saved.disguise);
        logger.debug('Chat written with its seats', {
          chatId: id, columns: Object.keys(patch), converts, disguise: saved.disguise?.kind ?? null,
          prompts: stacks === undefined ? 'kept' : stacks === null ? 'dropped' : 'some dropped',
        });
        return { existing, updated, converts };
      });
      if (both?.converts && saved.convertRoom) saved.convertRoom.converted = true;
      return both;
    }, this.updateErrorMessage(), { id });
  }

  /** A read inside a transaction, whose failure is named as {@link readForUpdate} names it. */
  private inHand<R>(read: () => R, id: string): R {
    try {
      return read();
    } catch (error) {
      if (isUnreadableError(error) || classifyDatabaseError(error) !== 'environment') throw error;
      throw loggedUnreadable(
        new RepositoryReadError(this.collectionName, 'Error reading the row to update', { cause: error }),
        'Error reading the row to update',
        { collection: this.collectionName, id, error: getErrorMessage(error) },
      );
    }
  }

  /**
   * Store identity stacks as the compiler built them, stamped with its `version`.
   * `seats` has a stack for each seat compiled, or null to keep none for it. With
   * `whole` they replace what is there; otherwise they are merged into the stored
   * map, which is discarded when it is of another version or shape. An empty map
   * is stored as null. It counts as a change itself, so of two compiles that
   * overlap the one that stores second starts again.
   *
   * @param since The count of `promptChangesOf` when the compile began; null
   *   compares nothing
   * @returns `'overtaken'` when the count has moved: nothing is stored then
   */
  async storeIdentityStacks(
    id: string,
    version: number,
    seats: Readonly<Record<string, string | null>>,
    { since, whole }: { since: number | null; whole: boolean },
  ): Promise<'stored' | 'overtaken' | 'gone'> {
    return this.safeWrite(async () => {
      await this.getCollection();
      const outcome = unitOfWork('main', 'Identity stacks', (tx) => {
        if (since !== null && promptChangesOf(id) !== since) return 'overtaken' as const;
        const table = tx.table(chats);
        const [row] = whole ? [] : this.inHand(() => table.select({ id }, { columns: ['compiledIdentityStacks'], onUnreadable: () => {} }), id);
        const stored = row?.compiledIdentityStacks as { version?: unknown; stacks?: Record<string, string> } | null | undefined;
        const before = stored?.version === version && stored.stacks ? stored.stacks : {};
        const stacks = Object.fromEntries(Object.entries({ ...before, ...seats }).filter(([, stack]) => stack !== null));
        const compiledIdentityStacks = Object.keys(stacks).length > 0 ? { version, stacks } : null;
        // An edit of a character is no change of the chat: a compile under way may have read it as it was.
        promptsChanged(id);
        return table.updateById(id, { compiledIdentityStacks }) ? 'stored' as const : 'gone' as const;
      });
      logger.debug('Identity stacks written', { chatId: id, seats: Object.keys(seats).length, whole, outcome });
      return outcome;
    }, 'Error storing identity stacks', { id });
  }

  /** A chat's date is its last message's: an update that names none leaves it alone. */
  protected override readonly updatesMoveDate = false;

  /**
   * Delete a chat. Its row, messages, annotations, open documents and waiting
   * jobs go in one transaction ({@link deleteChatRows}). What cannot be rolled
   * back follows once they have gone, and a step of it that fails is logged:
   * the shells, a console conversation's attachments, the vault summaries.
   *
   * @param options.syncVaults When true (default), sweep this conversation's
   *   summary file out of every participant character's vault. Bulk callers
   *   that manage vaults wholesale (backup restore, import) pass `false`.
   * @param options.endTerminals When true (default), end the chat's live
   *   terminals. A caller that deletes inside a transaction passes `false` and
   *   ends them once it has committed: a killed shell cannot be rolled back,
   *   and loading the terminal module would let another request's writes into
   *   the transaction.
   * @param options.discardAttachments When true (default), a console
   *   conversation's attachments are discarded with it. A route that reports
   *   how many went passes `false` and discards them itself, after this.
   * @throws when any of the rows cannot be deleted; the chat is then as it was
   */
  async delete(
    id: string,
    options?: { syncVaults?: boolean; endTerminals?: boolean; discardAttachments?: boolean },
  ): Promise<boolean> {
    const syncVaults = options?.syncVaults ?? true;
    return this.safeWrite(
      async () => {
        // Capture participants before the row is gone so we know which vaults
        // to sweep. Read fails closed — no participants means no cleanup.
        let participantCharacterIds: string[] = [];
        // The chat's project, whose own chat list loses a row. Unknown to a
        // bulk caller, which reads nothing first.
        let projectId: string | null | undefined;
        // A console conversation (Brahma, Calliope) takes its attachments with
        // it: only those still directly under its folder in Quilltap General.
        // Named here, before the messages go, and discarded once they have.
        // Bulk callers (restore, import) pass `syncVaults: false` and manage
        // stores wholesale.
        let discardFiles: (() => Promise<unknown>) | null = null;
        if (syncVaults) {
          try {
            const chat = await this.findById(id);
            if (chat) {
              projectId = chat.projectId;
              participantCharacterIds = Array.from(
                new Set(chat.participants.map(p => p.characterId))
              );
              if (options?.discardAttachments ?? true) {
                // Lazy: keeps the console engine out of everything that loads repositories, and a static import would close a cycle (lazyCycleDodges).
                const { consoleAttachmentFolderFor, readConsoleAttachmentIds, deleteConsoleAttachments } = await import('@/lib/console-engine/attachments');
                const folder = consoleAttachmentFolderFor(chat.chatType);
                if (folder) {
                  const { ids } = await readConsoleAttachmentIds(getRepositories(), id);
                  discardFiles = () => deleteConsoleAttachments(folder, getRepositories(), id, ids);
                }
              }
            }
          } catch (error) {
            // best-effort — proceed with the delete regardless
            logger.warn('Could not read what a chat leaves behind; deleting the chat anyway', {
              chatId: id,
              error: getErrorMessage(error),
            });
          }
        }

        // Ensures the table exists before the raw write.
        await this.getCollection();
        const removed = unitOfWork('main', 'Chat delete', ({ db }) => deleteChatRows(db, id));
        if (!removed) {
          logger.warn('Chat not found for deletion', { chatId: id });
          return false;
        }
        logger.debug('Deleted a chat\'s rows in one transaction', { chatId: id, ...removed });

        publishChatListChanged('deleted', id, [projectId]);
        if (removed.documents > 0) publishRealtime('chatDocuments', id);
        if (removed.waitingJobs > 0) publishRealtime('jobs');

        // End the chat's live terminals. The FK cascade has removed their
        // `terminal_sessions` rows, so a shell left running would keep writing
        // a transcript nothing names. In the job child the PTY map is empty.
        if (options?.endTerminals ?? true) {
          try {
            // Lazy: keeps node-pty out of everything that loads repositories, and a static import would close a cycle (lazyCycleDodges).
            const { ptyManager } = await import('@/lib/terminal/pty-manager');
            ptyManager.disposeChatSessions(id);
          } catch (error) {
            logger.warn('Failed to terminate terminal sessions for deleted chat', {
              chatId: id,
              error: getErrorMessage(error),
            });
          }
        }

        if (discardFiles) {
          try {
            await discardFiles();
          } catch (error) {
            logger.warn('Failed to discard the attachments of a deleted conversation', {
              chatId: id,
              error: getErrorMessage(error),
            });
          }
        }

        // Sweep the conversation's summary file out of each participant vault.
        if (syncVaults && participantCharacterIds.length > 0) {
          try {
            // Lazy: keeps the host-side vault bridge out of everything that loads repositories, and a static import would close a cycle (lazyCycleDodges).
            const { removeConversationSummariesFromVaults } = await import(
              '@/lib/file-storage/conversation-summary-vault-bridge'
            );
            await removeConversationSummariesFromVaults({
              chatId: id,
              participantCharacterIds,
              chatDeleted: true,
            });
          } catch (error) {
            logger.warn('Failed to sweep conversation summaries from vaults', {
              chatId: id,
              error: getErrorMessage(error),
            });
          }
        }

        logger.info('Chat deleted', { chatId: id });
        return true;
      },
      'Failed to delete chat',
      { chatId: id }
    );
  }

  // ============================================================================
  // TOKEN USAGE TRACKING (delegated to ChatTokenTrackingOps)
  // ============================================================================

  async addCallUsage(chatId: string, tally: UsageTally): Promise<void> {
    return this.tokensOps.addCallUsage(chatId, tally);
  }

  async addEstimatedCost(chatId: string, cost: number, priceSource?: ChatMetadata['priceSource']): Promise<void> {
    return this.tokensOps.addEstimatedCost(chatId, cost, priceSource);
  }

  // ============================================================================
  // PARTICIPANT OPERATIONS (delegated to ChatParticipantsOps)
  // ============================================================================

  async addParticipant(
    chatId: string,
    participant: Omit<ChatParticipantBaseInput, 'id' | 'createdAt' | 'updatedAt'>,
    saved?: SavedWithSeat,
  ): Promise<ChatMetadata | null> {
    return this.participantsOps.addParticipant(chatId, participant, saved);
  }

  async updateParticipant(
    chatId: string,
    participantId: string,
    data: Partial<Omit<ChatParticipantBase, 'id' | 'createdAt'>>,
    saved?: SavedWithSeat,
  ): Promise<ChatMetadata | null> {
    return this.participantsOps.updateParticipant(chatId, participantId, data, saved);
  }

  async removeParticipant(chatId: string, participantId: string): Promise<ChatMetadata | null> {
    return this.participantsOps.removeParticipant(chatId, participantId);
  }

  async setParticipantStatus(
    chatId: string,
    participantId: string,
    newStatus: ParticipantStatus,
    options?: SetParticipantStatusOptions
  ): Promise<{ chat: ChatMetadata | null; oldStatus: ParticipantStatus }> {
    return this.participantsOps.setParticipantStatus(chatId, participantId, newStatus, options);
  }

  // ============================================================================
  // IMPERSONATION OPERATIONS (delegated to ChatImpersonationOps)
  // ============================================================================

  async addImpersonation(chatId: string, participantId: string, saved?: SavedWithSeat): Promise<ChatMetadata | null> {
    return this.impersonationOps.addImpersonation(chatId, participantId, saved);
  }

  async removeImpersonation(chatId: string, participantId: string): Promise<ChatMetadata | null> {
    return this.impersonationOps.removeImpersonation(chatId, participantId);
  }

  async setActiveTypingParticipant(chatId: string, participantId: string | null): Promise<ChatMetadata | null> {
    return this.impersonationOps.setActiveTypingParticipant(chatId, participantId);
  }

  // ============================================================================
  // MESSAGE OPERATIONS (delegated to ChatMessagesOps)
  // ============================================================================

  async getMessages(chatId: string): Promise<ChatEvent[]> {
    return this.messagesOps.getMessages(chatId);
  }

  /**
   * Every line and event of a chat's transcript in its order, and the ones that
   * had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryEvent(chatId: string): Promise<EveryRow<ChatEvent>> {
    return this.messagesOps.readEveryEvent(chatId);
  }

  async addMessage(chatId: string, message: ChatEvent): Promise<ChatEvent> {
    return this.messagesOps.addMessage(chatId, message);
  }

  /**
   * Put an old transcript into a chat just made, in batches, and bring the
   * chat's row up to date once. Call `replayTranscript`
   * (`lib/chat/lines/replay-transcript.ts`), which is the door to it.
   */
  async insertTranscript(
    chatId: string,
    rows: readonly ChatEvent[],
    options: TranscriptInsertOptions,
  ): Promise<TranscriptInsertReport> {
    return this.transcriptOps.insertTranscript(chatId, rows, options);
  }

  async updateMessage(chatId: string, messageId: string, updates: Partial<ChatEvent>): Promise<ChatEvent | null> {
    return this.messagesOps.updateMessage(chatId, messageId, updates);
  }

  /** One message, or null when it is not there; throws when it cannot be read or does not validate. */
  async findMessage(chatId: string, messageId: string): Promise<ChatEvent | null> {
    return this.messagesOps.findMessage(chatId, messageId);
  }

  /** What says which of some messages are left out of the room's text, with no message text read (#698). */
  async findRoomTextMarks(chatId: string, messageIds: readonly string[]): Promise<RoomTextMarks[]> {
    return this.messagesOps.findRoomTextMarks(chatId, messageIds);
  }

  async findChatIdForMessage(messageId: string): Promise<string | null> {
    return this.messagesOps.findChatIdForMessage(messageId);
  }

  async getMessageCount(chatId: string): Promise<number> {
    return this.messagesOps.getMessageCount(chatId);
  }

  /** Message-row counts for many chats in one grouped query; absent means 0. Throws when that cannot be read. */
  async countMessagesByChatIds(chatIds: readonly string[]): Promise<Map<string, number>> {
    return this.messagesOps.countByChatIds(chatIds);
  }

  /** How many different files each chat's messages name; absent means 0. Throws when that cannot be read. */
  async countAttachmentsByChatIds(chatIds: readonly string[]): Promise<Map<string, number>> {
    return this.messagesOps.countAttachmentsByChatIds(chatIds);
  }

  /** Every file id the messages of these chats name, and the messages whose list is damaged; throws when they cannot be read. */
  async findAttachmentIdsInChats(chatIds: readonly string[]): Promise<AttachmentsOfChats> {
    return this.messagesOps.findAttachmentIdsInChats(chatIds);
  }

  /** The id of every row of a chat, in the order of the transcript. Throws when they cannot be read. */
  async findMessageIds(chatId: string): Promise<string[]> {
    return this.messagesOps.findMessageIds(chatId);
  }

  /** When these messages were said, by id; absent means not here. Throws when that cannot be read. */
  async findMessageDates(ids: readonly string[]): Promise<Map<string, string>> {
    return this.messagesOps.findDatesByIds(ids);
  }

  /** Which of these file ids a message in any chat names; throws when that cannot be read (#1055). */
  async findNamedAttachmentIds(ids: readonly string[]): Promise<Set<string>> {
    return this.messagesOps.findNamedAttachmentIds(ids);
  }

  /** Which messages use these files, by their `attachments`; throws when that cannot be read. */
  async findAttachmentUses(ids: readonly string[]): Promise<AttachmentUse[]> {
    return this.messagesOps.findAttachmentUses(ids);
  }

  /** The same in slices, for work that nobody waits for (`ChatMessagesOps.findAttachmentUsesInSlices`). */
  async findAttachmentUsesInSlices(ids: readonly string[], after?: MessageMark | null): Promise<{ uses: AttachmentUse[]; readTo: MessageMark | null }> {
    return this.messagesOps.findAttachmentUsesInSlices(ids, after);
  }

  /**
   * Which chats show these pictures, as the backdrop or as a character's
   * portrait there, whether or not a message names them: one entry for each
   * picture and chat.
   *
   * It runs on the server's one thread, so what it does is bounded: one pass
   * over the chats that show anything, however many pictures are asked about,
   * reading two short columns. Every id in the text of `characterAvatars` counts
   * and is one set lookup, so a chat whose portraits do not parse, or are
   * stored in an older form, still shows the ones its text names.
   *
   * @throws when the chats cannot be read: a picture nothing shows is deleted
   */
  async findShownPictures(ids: readonly string[]): Promise<Array<{ fileId: string; chatId: string }>> {
    const wanted = new Set(ids.filter(Boolean));
    if (wanted.size === 0) return [];
    return this.safeQuery(async () => {
      const rows = await rawQuery<Array<{ id: string; storyBackgroundImageId: string | null; characterAvatars: string | null }>>(
        `SELECT "id", "storyBackgroundImageId", "characterAvatars" FROM "chats"
          WHERE "storyBackgroundImageId" IS NOT NULL OR COALESCE("characterAvatars", '') NOT IN ('', '{}', 'null')`,
      );
      const shown: Array<{ fileId: string; chatId: string }> = [];
      for (const row of rows) {
        const named = idsInText(row.characterAvatars);
        if (row.storyBackgroundImageId) named.add(row.storyBackgroundImageId);
        if (row.characterAvatars && parseJsonOr<unknown>(row.characterAvatars, undefined) === undefined) {
          logger.warn('A chat\'s list of portraits is damaged; the ids in its text count as pictures in use', { chatId: row.id, ids: named.size });
        }
        for (const fileId of named) if (wanted.has(fileId)) shown.push({ fileId, chatId: row.id });
      }
      logger.debug('Chats showing some pictures', { asked: wanted.size, chats: rows.length, shown: shown.length });
      return shown;
    }, 'Failed to find which chats show some pictures', { count: wanted.size });
  }

  async getLastPlayedMessageAt(chatId: string): Promise<string | null> {
    return this.messagesOps.getLastPlayedMessageAt(chatId);
  }

  async deleteMessagesByIds(chatId: string, messageIds: string[]): Promise<number> {
    return this.messagesOps.deleteMessagesByIds(chatId, messageIds);
  }

  /**
   * Announce that this chat's transcript changed — bump the counter, publish
   * the hint. Every message write already ends here; callers outside this
   * repository need it only if they rewrite message rows some other way.
   */
  async announceTranscriptChange(chatId: string): Promise<void> {
    return this.messagesOps.announceTranscriptChange(chatId);
  }

  /**
   * The chat's transcript counter, or 0 when it has never changed.
   *
   * Read straight off the row rather than through the entity schema, because
   * the column is deliberately not part of it — see
   * `ChatMessagesOps.announceTranscriptChange` for why keeping it out is what
   * makes the counter safe against concurrent writers.
   */
  async getTranscriptVersion(chatId: string): Promise<number> {
    return this.safeQuery(async () => {
      const collection = await this.getCollection();
      const row = await collection.findOne({ id: chatId } as QueryFilter);
      const version = (row as { transcriptVersion?: unknown } | null)?.transcriptVersion;
      return typeof version === 'number' ? version : 0;
    }, 'Failed to read transcript version', { chatId }, 0);
  }

  // ============================================================================
  // CONCIERGE STATE
  // ============================================================================
  //
  // `conciergeMode` / `conciergeModeSetBy` / `conciergeModeReason` live in the
  // schema (they travel in exports and restores). The one sanctioned writer is
  // `applyConciergeFlip`
  // (`lib/services/dangerous-content/manual-flip.ts`), through
  // `setConciergeMode` below.

  /**
   * Write a chat's turn mode: the one writer of `turnMode`. 'rotation' is
   * stored as NULL. Returns whether a row was written.
   */
  async setTurnMode(chatId: string, mode: ChatTurnMode): Promise<boolean> {
    const stored = mode === 'rotation' ? null : mode;
    const written = await this.safeQuery(async () => {
      const collection = await this.getCollection();
      const result = await collection.updateOne(
        { id: chatId } as QueryFilter,
        { $set: { [TURN_MODE_FIELD]: stored, updatedAt: new Date().toISOString() } } as never,
      );
      return result.matchedCount > 0;
    }, 'Failed to write turn mode', { chatId, mode, context: 'storyteller' }, false);
    logger.debug('Turn mode write', { chatId, mode, written, context: 'storyteller' });
    return written;
  }

  /**
   * Write a chat's Concierge state. With `expected`, the write is a
   * compare-and-set: it lands only if the stored state is still `expected`
   * (NULL counts as `'moderated'`), so a decision made on a snapshot can never
   * overwrite a state that changed since. Returns whether a row was written.
   *
   * In the forked job child this is a buffered write (`set*` prefix) and
   * returns nothing meaningful; the Concierge's own moves therefore run in the
   * parent only.
   */
  async setConciergeMode(
    chatId: string,
    columns: {
      conciergeMode: 'moderated' | 'unmoderated' | 'locked';
      conciergeModeSetBy: 'operator' | 'concierge' | null;
      conciergeModeReason: 'manual' | 'refusals' | 'classifier' | 'migration' | null;
    },
    expected?: 'moderated' | 'unmoderated' | 'locked',
  ): Promise<boolean> {
    const filter: Record<string, unknown> = { id: chatId };
    if (expected) {
      filter.$or = expected === 'moderated'
        ? [{ conciergeMode: 'moderated' }, { conciergeMode: null }]
        : [{ conciergeMode: expected }];
    }
    const written = await this.safeQuery(async () => {
      const collection = await this.getCollection();
      const result = await collection.updateOne(
        filter as QueryFilter,
        { $set: columns } as never,
      );
      return result.matchedCount > 0;
    }, 'Failed to write the Concierge state', { chatId }, false);
    logger.debug('Concierge state write', {
      chatId,
      ...columns,
      expected,
      written,
    });
    return written;
  }

  /**
   * Record the chat-level danger classifier's verdict: its telemetry
   * (`isDangerousChat`, score, categories, when, at which message count).
   * Telemetry only — it never moves the chat's Concierge state.
   *
   * In the forked job child this is a buffered write (`set*` prefix). The
   * parent's commit hook reads `verdict` off it and, for a dangerous verdict,
   * asks `maybeSwitchAfterClassification` whether to move the chat.
   *
   * @param verdict What the Concierge's announcement would report, carried to
   *   the parent's commit hook. Not stored.
   */
  async setDangerClassification(
    chatId: string,
    telemetry: {
      isDangerousChat: boolean;
      dangerScore: number | null;
      dangerCategories: string[];
      dangerClassifiedAt: string;
      dangerClassifiedAtMessageCount: number;
    },
    verdict?: {
      score: number;
      threshold: number;
      categories: Array<{ category: string; score: number; label?: string }>;
      source?: 'moderation' | 'llm';
      providerName?: string;
    } | null,
  ): Promise<ChatMetadata | null> {
    const updated = await this.update(chatId, telemetry);
    logger.debug('Chat danger classification recorded', {
      chatId,
      isDangerousChat: telemetry.isDangerousChat,
      dangerScore: telemetry.dangerScore,
      hasVerdict: !!verdict,
    });
    return updated;
  }

  // ============================================================================
  // THE OPENING
  // ============================================================================
  //
  // `openingState` ('pending' | 'running' | 'done') and `openingPhase` (the
  // last opening phase completed) say how far a chat's opening has got — see
  // `lib/chat/opening/run.ts`; `openingPlan` holds what casting asked of the
  // opening (the operator's outfit choices, a continuation's source chat) as
  // JSON until the opening finishes. Like the refusal ledger they are deliberately
  // NOT declared in `ChatMetadataSchema`, so that none of them travels in an
  // export or a backup (a restored or imported chat reads as opened, the
  // column's default) or is part of the chat other code is given. The one
  // writer is `setOpeningState`, called only from `lib/chat/opening/` (a
  // grep-test holds it).

  /** How far a chat's opening has got. A chat that predates the column reads as opened. */
  async getOpeningState(chatId: string): Promise<{ state: OpeningState; phase: string | null; plan: unknown }> {
    return this.safeQuery(async () => {
      const collection = await this.getCollection();
      const row = await collection.findOne({ id: chatId } as QueryFilter) as
        { openingState?: unknown; openingPhase?: unknown; openingPlan?: unknown } | null;
      return {
        state: readOpeningState(row?.openingState),
        phase: typeof row?.openingPhase === 'string' ? row.openingPhase : null,
        plan: readOpeningPlan(row?.openingPlan),
      };
    }, 'Failed to read the opening state', { chatId }, { state: 'done' as OpeningState, phase: null, plan: null });
  }

  /**
   * Record how far a chat's opening has got. `phase` is the last phase
   * completed and `plan` what casting asked of the opening; omit either to
   * leave it as stored (null clears it). Returns whether a row was written.
   * Parent-only: the opening never runs in the job child.
   */
  async setOpeningState(
    chatId: string,
    state: OpeningState,
    phase?: string | null,
    plan?: unknown,
  ): Promise<boolean> {
    const set: Record<string, unknown> = { openingState: state };
    if (phase !== undefined) set.openingPhase = phase;
    if (plan !== undefined) set.openingPlan = plan === null ? null : JSON.stringify(plan);
    const written = await this.safeQuery(async () => {
      const collection = await this.getCollection();
      const result = await collection.updateOne({ id: chatId } as QueryFilter, { $set: set } as never);
      return result.matchedCount > 0;
    }, 'Failed to write the opening state', { chatId, state }, false);
    logger.debug('Opening state write', { chatId, state, phase: phase ?? '(unchanged)', written, context: 'opening' });
    return written;
  }

  /** The chats whose opening has not finished, by id — for the list's "not yet opened". */
  async findUnopenedChatStates(): Promise<Map<string, OpeningState>> {
    return this.safeQuery(async () => {
      const collection = await this.getCollection();
      const rows = await collection.find({ openingState: { $in: ['pending', 'running'] } } as QueryFilter) as
        Array<{ id?: unknown; openingState?: unknown }>;
      const states = new Map<string, OpeningState>();
      for (const row of rows) {
        if (typeof row.id === 'string') states.set(row.id, readOpeningState(row.openingState));
      }
      return states;
    }, 'Failed to list unopened chats', {}, new Map<string, OpeningState>());
  }

  /**
   * Return openings left `'running'` since before `olderThan` to `'pending'`,
   * keeping their phase, so the next open resumes them. The startup
   * reconciler's one write. Returns how many were reset.
   */
  async resetStaleOpenings(olderThan: string): Promise<number> {
    return this.safeQuery(async () => {
      const collection = await this.getCollection();
      const result = await collection.updateMany(
        { openingState: 'running', updatedAt: { $lt: olderThan } } as QueryFilter,
        { $set: { openingState: 'pending' } } as never,
      );
      return result.modifiedCount;
    }, 'Failed to reset stale openings', { olderThan }, 0);
  }

  // ============================================================================
  // CONCIERGE REFUSAL LEDGER
  // ============================================================================
  //
  // `moderationRefusalCount` / `lastModerationRefusalAt` are deliberately NOT
  // declared in `ChatMetadataSchema`, for the reason `transcriptVersion` is not:
  // they are this instance's bookkeeping, and must not travel in an export or a
  // backup or be part of the chat other code is given. Zod strips what it does
  // not declare, so no `update` can name them, and these three methods are the
  // only things that touch the columns. The ledger's
  // one writer above them is `recordModerationRefusal`
  // (`lib/services/dangerous-content/refusal-ledger.ts`).

  /**
   * Record one stated moderation refusal on a chat: an atomic
   * `moderationRefusalCount + 1` and a fresh `lastModerationRefusalAt`.
   * Returns the new count (0 when the chat does not exist).
   *
   * In the forked job child this is sent to the parent at once
   * (`SPECIAL_WRITES`) and returns nothing there; the parent applies it and
   * then runs the auto-switch check for the chat.
   *
   * @param refusedBy Who refused, for the log line and for that check, which
   *   names them in the Concierge's announcement. Not stored.
   */
  async incrementModerationRefusalCount(
    chatId: string,
    at: string,
    refusedBy?: { provider: string; modelName?: string | null } | null,
  ): Promise<number> {
    const updated = await this.safeQuery(async () => {
      const collection = await this.getCollection();
      const result = await collection.updateOne(
        { id: chatId } as QueryFilter,
        { $inc: { moderationRefusalCount: 1 }, $set: { lastModerationRefusalAt: at } } as never,
      );
      return result.matchedCount > 0;
    }, 'Failed to record a moderation refusal', { chatId }, false);

    if (!updated) {
      logger.warn('Moderation refusal not recorded: chat not found', { chatId });
      return 0;
    }

    const { count } = await this.getModerationRefusalLedger(chatId);
    logger.debug('Moderation refusal recorded on the chat ledger', {
      chatId,
      count,
      at,
      provider: refusedBy?.provider,
      modelName: refusedBy?.modelName ?? undefined,
    });
    return count;
  }

  /**
   * The chat's refusal ledger, read straight off the row (the columns are not
   * part of the entity schema — see above). A missing chat reads as empty.
   */
  async getModerationRefusalLedger(
    chatId: string,
  ): Promise<{ count: number; lastAt: string | null }> {
    return this.safeQuery(async () => {
      const collection = await this.getCollection();
      const row = await collection.findOne({ id: chatId } as QueryFilter) as
        { moderationRefusalCount?: unknown; lastModerationRefusalAt?: unknown } | null;
      const count = typeof row?.moderationRefusalCount === 'number' ? row.moderationRefusalCount : 0;
      const lastAt = typeof row?.lastModerationRefusalAt === 'string' ? row.lastModerationRefusalAt : null;
      return { count, lastAt };
    }, 'Failed to read the moderation refusal ledger', { chatId }, { count: 0, lastAt: null });
  }

  /**
   * Empty the chat's refusal ledger. Called by `applyConciergeFlip` when the
   * operator returns a chat to Moderated — a fresh start, so stale refusals
   * cannot immediately undo the operator's decision.
   */
  async resetModerationRefusalLedger(chatId: string): Promise<void> {
    await this.safeQuery(async () => {
      const collection = await this.getCollection();
      await collection.updateOne(
        { id: chatId } as QueryFilter,
        { $set: { moderationRefusalCount: 0, lastModerationRefusalAt: null } } as never,
      );
      return true;
    }, 'Failed to reset the moderation refusal ledger', { chatId }, false);
    logger.debug('Moderation refusal ledger reset', { chatId });
  }

  // ============================================================================
  // SEARCH AND REPLACE OPERATIONS (delegated to ChatSearchReplaceOps)
  // ============================================================================

  async countMessagesWithText(
    chatId: string,
    searchText: string,
    options?: MessageReplaceOptions
  ): Promise<number> {
    return this.searchOps.countMessagesWithText(chatId, searchText, options);
  }

  /** The chats among `chatIds` whose spoken messages match a person's search (through the index, or a chunked scan where the index cannot serve it). Throws on a failed read. */
  async findChatIdsMatching(
    text: string,
    chatIds: readonly string[]
  ): Promise<string[]> {
    return this.searchOps.findChatIdsMatching(text, chatIds);
  }

  /** The chats among `chatIds` whose messages (staff lines included) hold `likeText` as a substring, for Search & Replace. Throws on a failed read. */
  async findChatIdsWithMessageText(
    likeText: string,
    chatIds: readonly string[]
  ): Promise<string[]> {
    return this.searchOps.findChatIdsWithMessageText(likeText, chatIds);
  }

  async replaceInMessages(
    chatId: string,
    searchText: string,
    replaceText: string,
    options?: MessageReplaceOptions
  ): Promise<MessageReplaceCounts> {
    return this.searchOps.replaceInMessages(chatId, searchText, replaceText, options);
  }

  /** The chats global search lists, without their heavy columns. Throws on a failed read. */
  async listForGlobalSearch(): Promise<GlobalSearchChat[]> {
    return this.searchOps.listForGlobalSearch();
  }

  /**
   * How many chats carry each tag, leaving out chats of `exceptTypes`. A tag
   * no counted chat carries is absent from the map. Throws on a failed read.
   */
  async countByTagIds(
    tagIds: readonly string[],
    options: { exceptTypes?: readonly ChatType[] } = {},
  ): Promise<Map<string, number>> {
    const { exceptTypes = [] } = options;
    return countRowsByTagIds('chats', tagIds, exceptTypes.length > 0 ? exceptChatTypesSql(exceptTypes) : undefined);
  }

  /**
   * How many chats each character has a seat in, whatever the seat's status:
   * the number `findByCharacterId` finds, in one pass over `participants`
   * alone. Two seats in one chat count once. A character in no chat is absent
   * from the map (read it as 0). A chat whose `participants` does not parse
   * counts for nobody.
   *
   * @throws whatever the underlying query threw: a count that could not be
   *   read is not zero
   */
  async countByCharacterIds(characterIds: readonly string[]): Promise<Map<string, number>> {
    if (characterIds.length === 0) return new Map();
    return this.safeQuery(async () => {
      const wanted = sqlInList([...new Set(characterIds)]);
      const rows = await rawQuery<Array<{ characterId: string; total: number | bigint }>>(
        `SELECT seated.characterId AS characterId, COUNT(DISTINCT seated.chatId) AS total
           FROM (SELECT c."id" AS chatId,
                        CASE WHEN seat.type = 'object' THEN json_extract(seat.value, '$.characterId') END AS characterId
                   FROM "chats" AS c,
                        json_each(CASE WHEN json_valid(c."participants") THEN c."participants" ELSE '[]' END) AS seat) AS seated
          WHERE seated.characterId IN ${wanted.sql}
          GROUP BY seated.characterId`,
        wanted.params,
      );
      logger.debug('Counted chats by character', { asked: characterIds.length, seated: rows.length });
      return new Map(rows.map((row) => [row.characterId, Number(row.total)]));
    }, 'Failed to count chats by character', { characterCount: characterIds.length });
  }

  /** How many Salon chats there are; a chat with no type is one. Throws on a failed read. */
  async countSalonChats(): Promise<number> {
    return this.safeQuery(async () => {
      const [row] = await rawQuery<Array<{ total: number | bigint }>>(
        `SELECT COUNT(*) AS total FROM "chats" WHERE "chatType" IS NULL OR "chatType" = 'salon'`,
      );
      const total = Number(row.total);
      logger.debug('Counted Salon chats', { total });
      return total;
    }, 'Failed to count Salon chats');
  }

  /** The messages that may hold a phrase, by the message index, or `null` when it cannot serve it; see `ChatSearchReplaceOps`. */
  async findMessageIdsByPhrase(chatIds: readonly string[], phrase: string): Promise<string[] | null> {
    return this.searchOps.findMessageIdsByPhrase(chatIds, phrase);
  }

  async searchMessagesGlobal(
    chatIds: string[],
    searchText: string,
    limit?: number,
    filters?: GlobalMessageSearchFilters
  ): Promise<GlobalMessageSearchHit[]> {
    return this.searchOps.searchMessagesGlobal(chatIds, searchText, limit, filters);
  }

  async searchMessagesGlobalEveryWord(
    chatIds: string[],
    terms: readonly string[],
    limit?: number,
    filters?: GlobalMessageSearchFilters
  ): Promise<GlobalMessageSearchHit[]> {
    return this.searchOps.searchMessagesGlobalEveryWord(chatIds, terms, limit, filters);
  }

  // ============================================================================
  // EQUIPPED INVENTORY
  // ============================================================================
  //
  // `equippedInventory` is `{ [characterId]: string[] }` of Inventory object
  // ids. `setEquippedInventory` is the one writer
  // (reached through `lib/inventory/equip.ts` and `apply-defaults.ts`).

  /** The chat's whole carried-objects map, `{}` when none is stored. */
  async getEquippedInventory(chatId: string): Promise<Record<string, string[]>> {
    return this.safeQuery(
      async () => {
        const chat = await this.findById(chatId);
        return normalizeEquippedInventory(chat?.equippedInventory);
      },
      'Failed to get equipped inventory',
      { chatId, context: 'inventory' },
      {},
    );
  }

  /**
   * Replace one character's carried ids in a chat (deduplicated and sorted,
   * so equal sets hash equal) and patch the column alone. `null` removes the
   * character's entry, so arrival defaults apply again. Returns whether a row
   * was written.
   *
   * In the forked job child this is a buffered write (`set*` prefix),
   * replayed in the parent.
   */
  async setEquippedInventory(
    chatId: string,
    characterId: string,
    ids: readonly string[] | null,
  ): Promise<boolean> {
    const written = await this.safeQuery(async () => {
      const collection = await this.getCollection();
      const row = await collection.findOne({ id: chatId } as QueryFilter);
      if (!row) return false;
      const state = normalizeEquippedInventory((row as { equippedInventory?: unknown }).equippedInventory);
      if (ids === null) {
        delete state[characterId];
      } else {
        state[characterId] = Array.from(new Set(ids)).sort();
      }
      const result = await collection.updateOne(
        { id: chatId } as QueryFilter,
        { $set: { [EQUIPPED_INVENTORY_FIELD]: state } } as never,
      );
      return result.matchedCount > 0;
    }, 'Failed to write equipped inventory', { chatId, characterId, context: 'inventory' }, false);
    logger.debug('Equipped inventory write', {
      chatId,
      characterId,
      count: ids?.length ?? null,
      cleared: ids === null,
      written,
      context: 'inventory',
    });
    return written;
  }

  /**
   * The chats whose carried set for `characterId` lists `itemId`. A read that
   * throws when it fails: no chat found means there is nothing to drop. The
   * caller rewrites each one under its chat's carried-set lock
   * (`dropCarriedEverywhere`, `lib/inventory/equip.ts`).
   */
  async findChatIdsCarryingInventoryId(characterId: string, itemId: string): Promise<string[]> {
    const ids = await this.safeQuery(async () => {
      const collection = await this.getCollection();
      const rows = await collection.find({ [EQUIPPED_INVENTORY_FIELD]: { $like: `%${itemId}%` } } as QueryFilter);
      return (rows as Array<{ id: string; equippedInventory?: unknown }>)
        .filter((row) => normalizeEquippedInventory(row.equippedInventory)[characterId]?.includes(itemId))
        .map((row) => row.id);
    }, 'Failed to find chats carrying an inventory id', { characterId, itemId, context: 'inventory' });
    logger.debug('Chats carrying an inventory id', { characterId, itemId, chats: ids.length, context: 'inventory' });
    return ids;
  }

  /**
   * Every (chat, character) whose carried set lists `itemId`, whoever carries
   * it: an object in a shared tier (General, a project, a group) can be
   * carried by many characters. A read that throws when it fails; the caller rewrites each under its
   * chat's carried-set lock (`dropCarriedByEveryone`, `lib/inventory/equip.ts`).
   */
  async findInventoryCarriers(itemId: string): Promise<Array<{ chatId: string; characterId: string }>> {
    const carriers = await this.safeQuery(async () => {
      const collection = await this.getCollection();
      const rows = await collection.find({ [EQUIPPED_INVENTORY_FIELD]: { $like: `%${itemId}%` } } as QueryFilter);
      return (rows as Array<{ id: string; equippedInventory?: unknown }>).flatMap((row) =>
        Object.entries(normalizeEquippedInventory(row.equippedInventory))
          .filter(([, ids]) => ids.includes(itemId))
          .map(([characterId]) => ({ chatId: row.id, characterId })),
      );
    }, 'Failed to find carriers of an inventory id', { itemId, context: 'inventory' });
    logger.debug('Carriers of an inventory id', { itemId, carriers: carriers.length, context: 'inventory' });
    return carriers;
  }

  /**
   * Drop one object id from one character's carried set in one chat — a
   * read-modify-write of the whole map, so the caller holds that chat's
   * carried-set lock, as every `setEquippedInventory` caller does. Other
   * characters' entries are untouched. Returns whether the row changed, and
   * throws when it could not be read or written.
   *
   * In the forked job child this is a buffered write (`remove*` prefix),
   * replayed in the parent.
   */
  async removeEquippedInventoryId(chatId: string, characterId: string, itemId: string): Promise<boolean> {
    const written = await this.safeWrite(async () => {
      const collection = await this.getCollection();
      const row = await collection.findOne({ id: chatId } as QueryFilter);
      if (!row) return false;
      const state = normalizeEquippedInventory((row as { equippedInventory?: unknown }).equippedInventory);
      const ids = state[characterId];
      if (!ids || !ids.includes(itemId)) return false;
      state[characterId] = ids.filter((id) => id !== itemId);
      const result = await collection.updateOne(
        { id: chatId } as QueryFilter,
        { $set: { [EQUIPPED_INVENTORY_FIELD]: state } } as never,
      );
      return result.matchedCount > 0;
    }, 'Failed to remove an id from equipped inventory', { chatId, characterId, itemId, context: 'inventory' });
    logger.debug('Equipped inventory id removed', { chatId, characterId, itemId, written, context: 'inventory' });
    return written;
  }

  // ============================================================================
  // CHARACTER AVATARS
  // ============================================================================

  /**
   * Bind one character's avatar in a chat: read the row's `characterAvatars`
   * map and replace that one key, leaving every other character's entry as
   * stored. Two avatar jobs for one chat each write only their own key, so
   * the later commit cannot drop the other's binding (which a whole-map
   * `update` from each job's snapshot did). Returns whether a row was written.
   *
   * In the forked job child this is a buffered write (`set*` prefix),
   * replayed in the parent against the live row.
   */
  async setCharacterAvatar(
    chatId: string,
    characterId: string,
    entry: { imageId: string; generatedAt: string; afterMessageCount: number },
  ): Promise<boolean> {
    const written = await this.safeQuery(async () => {
      const collection = await this.getCollection();
      const row = await collection.findOne({ id: chatId } as QueryFilter);
      if (!row) return false;
      let current: unknown = (row as { characterAvatars?: unknown }).characterAvatars;
      if (typeof current === 'string') {
        try {
          current = JSON.parse(current);
        } catch {
          current = null;
        }
      }
      const state: Record<string, unknown> = current && typeof current === 'object' && !Array.isArray(current)
        ? { ...(current as Record<string, unknown>) }
        : {};
      state[characterId] = entry;
      const result = await collection.updateOne(
        { id: chatId } as QueryFilter,
        { $set: { characterAvatars: state } } as never,
      );
      return result.matchedCount > 0;
    }, 'Failed to bind a character avatar', { chatId, characterId, context: 'character-avatar' }, false);
    logger.debug('Character avatar bound in chat', {
      chatId,
      characterId,
      imageId: entry.imageId,
      written,
      context: 'character-avatar',
    });
    return written;
  }

  // ============================================================================
  // EQUIPPED OUTFIT STATE
  // ============================================================================

  /**
   * Get the full equipped outfit state for a chat (all characters)
   */
  async getEquippedOutfit(chatId: string): Promise<EquippedOutfitState | null> {
    return this.safeQuery(
      async () => {
        const chat = await this.findById(chatId);
        if (!chat || !chat.equippedOutfit) {
          return null;
        }
        // `equippedOutfit` is unconstrained JSON: rows written before a slot
        // existed carry fewer keys than `EquippedSlots` declares, and a raw
        // cast hands readers an `undefined` slot they then iterate. Normalize
        // on the way out so every consumer sees all five slots.
        const stored = chat.equippedOutfit as Record<string, unknown>;
        return Object.fromEntries(
          Object.entries(stored).map(([characterId, slots]) => [characterId, normalizeEquippedSlots(slots)]),
        ) as EquippedOutfitState;
      },
      'Failed to get equipped outfit',
      { chatId, context: 'wardrobe' },
      null
    );
  }

  /**
   * Get equipped slots for a specific character in a chat
   */
  async getEquippedOutfitForCharacter(chatId: string, characterId: string): Promise<EquippedSlots | null> {
    return this.safeQuery(
      async () => {
        const state = await this.getEquippedOutfit(chatId);
        if (!state || !state[characterId]) {
          return null;
        }
        return state[characterId];
      },
      'Failed to get equipped outfit for character',
      { chatId, characterId, context: 'wardrobe' },
      null
    );
  }

  /**
   * Set the entire equipped outfit for a character in a chat
   */
  async setEquippedOutfit(
    chatId: string,
    characterId: string,
    slots: EquippedSlots
  ): Promise<EquippedSlots | null> {
    return this.safeQuery(
      async () => {
        const existing = await this.getEquippedOutfit(chatId);
        const state: EquippedOutfitState = existing ?? {};

        state[characterId] = slots;

        await this.update(chatId, { equippedOutfit: state } as Partial<ChatMetadata>);

        return slots;
      },
      'Failed to set equipped outfit',
      { chatId, characterId, context: 'wardrobe' },
      null
    );
  }
  /**
   * Remove a wardrobe item from equipped outfits across all chats.
   * When a wardrobe item is deleted, any equipped slot referencing that item
   * is set to null so the outfit state remains valid.
   *
   * @param itemId The wardrobe item ID being removed
   * @returns Number of chats modified
   */
  async removeEquippedItemFromAllChats(itemId: string): Promise<number> {
    return this.safeWrite(
      async () => {
        // Only chats whose stored outfit JSON mentions the id can hold it;
        // the slot walk below is the exact test.
        const candidates = await this.findByFilter(
          { equippedOutfit: { $like: `%${itemId}%` } } as TypedQueryFilter<ChatMetadata>,
        );
        logger.debug('Chats whose equipped outfit may hold a wardrobe item', {
          itemId,
          candidates: candidates.length,
          context: 'wardrobe',
        });
        let modifiedCount = 0;

        for (const chat of candidates) {
          if (!chat.equippedOutfit) {
            continue;
          }

          const state = chat.equippedOutfit as EquippedOutfitState;
          let chatModified = false;

          for (const characterId of Object.keys(state)) {
            const slots = state[characterId];
            for (const slotKey of WARDROBE_SLOT_TYPES) {
              const before = slots[slotKey] ?? [];
              if (before.includes(itemId)) {
                slots[slotKey] = before.filter((id) => id !== itemId);
                chatModified = true;
              }
            }
          }

          if (chatModified) {
            await this.update(chat.id, { equippedOutfit: state } as Partial<ChatMetadata>);
            modifiedCount++;
          }
        }

        if (modifiedCount > 0) {
          logger.info('Removed wardrobe item from equipped outfits across chats', {
            itemId,
            chatsModified: modifiedCount,
            context: 'wardrobe',
          });
        }

        return modifiedCount;
      },
      'Error removing equipped item from all chats',
      { itemId, context: 'wardrobe' }
    );
  }
}

/**
 * `chats.equippedInventory` as a clean map: unconstrained JSON on disk (and a
 * string when read raw), so anything that is not a `{ id: string[] }` entry
 * is dropped on the way out.
 */
export function normalizeEquippedInventory(raw: unknown): Record<string, string[]> {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string[]> = {};
  for (const [characterId, ids] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(ids)) continue;
    out[characterId] = ids.filter((id): id is string => typeof id === 'string');
  }
  return out;
}
