/**
 * Database Abstraction Layer - Chat Documents Repository
 *
 * Backend-agnostic repository for ChatDocument entities.
 * Works with SQLite through the database abstraction layer.
 *
 * Handles document associations for Scriptorium Phase 3.5 Document Mode —
 * tracks which documents are open alongside each chat in the split-panel editor.
 * Closed documents are kept as inactive records for quick-reopen.
 */

import {
  ChatDocument,
} from '@/lib/schemas/chat-document.types';
import type { Database as DatabaseType } from 'better-sqlite3';
import { getRawDatabase } from '../backends/sqlite/client';
import { AbstractBaseRepository } from './base.repository';
import type { EveryRow } from './every-row';
import { logger } from '@/lib/logger';
import { processSingleton } from '@/lib/utils/process-singleton';
import { publishRealtime } from '@/lib/realtime/bus';
import { TypedQueryFilter } from '../interfaces';
import { lightColumns } from '../heavy-columns';
import { whereSql } from '../table';
import { chatDocuments } from '../tables/chats';
import { escapeLikeLiteral } from './like-escape';

/** A row has no heavy column. */
const EVERY_COLUMN = lightColumns(chatDocuments);

/**
 * Fold a path for the two sweep lookups ({@link ChatDocumentsRepository.findByFilePath},
 * {@link ChatDocumentsRepository.findUnderFolder}), so that a row recorded as
 * `Notes/a.md` is found for `notes/a.md` (#147). It only collects candidates:
 * two spellings need not be one file. A database store folds the letters A to Z
 * alone, so `Café.md` and `CAFÉ.md` are two documents there, and a disk may keep
 * `Lore` and `lore` apart. `isAnotherFile` in `lib/documents/core/move.ts` tells
 * them apart. One fold for both lookups, so the file sweep and the folder sweep
 * cannot disagree about a row.
 */
function foldSweepPath(filePath: string): string {
  return filePath.toLowerCase();
}

/**
 * A `LIKE` pattern that holds every path {@link foldSweepPath} folds to `folded`,
 * and some more. `LIKE` folds the letters A to Z only, so whatever another letter
 * could have been recorded as is left open: a letter outside ASCII, a `k` (the
 * Kelvin sign folds to it), and an `i` with a combining dot above (the capital
 * dotted I folds to those two characters).
 */
function likeFolded(folded: string): string {
  return folded.split(/(?:i\u0307|k|[\u0080-\uffff])+/).map(escapeLikeLiteral).join('%');
}

/** What a sweep asks of every row: which chat has which document, and where it is. */
export type ChatDocumentPlace = Pick<ChatDocument, 'id' | 'chatId' | 'filePath' | 'scope' | 'mountPoint'>;

/** The last answer of {@link ChatDocumentsRepository.findPlaces}, and the state of the database it was read in. */
const lastPlaces = processSingleton('chat-documents.places', () => ({
  read: null as { db: DatabaseType; state: string; places: readonly ChatDocumentPlace[] } | null,
}));

/**
 * What tells one state of the main database from the next: how many rows this
 * connection has changed, and the count SQLite keeps of the commits of others.
 * Null inside a transaction, which may yet be rolled back.
 */
function stateOf(db: DatabaseType): string | null {
  if (db.inTransaction) return null;
  const { changes } = db.prepare('SELECT total_changes() AS changes').get() as { changes: number };
  return `${changes}:${db.pragma('data_version', { simple: true })}`;
}

/** The rows at a path ({@link ChatDocumentsRepository.findByFilePath}); the job child's overlay asks it too. */
export function rowsAtPath<T extends Pick<ChatDocument, 'filePath'>>(rows: readonly T[], filePath: string): T[] {
  const wanted = foldSweepPath(filePath);
  return rows.filter(r => foldSweepPath(r.filePath) === wanted);
}

/** Where a row is: its path, and the store or scope the path is in. */
export type ChatDocumentAddress = Pick<ChatDocument, 'filePath' | 'scope' | 'mountPoint'>;

/** Whether a row is where it was seen, a path in other letter case being the same one ({@link foldSweepPath}). */
export function isRowStillAt(row: ChatDocumentAddress, seen: ChatDocumentAddress): boolean {
  return rowsAtPath([row], seen.filePath).length > 0
    && row.scope === seen.scope && (row.mountPoint || null) === (seen.mountPoint || null);
}

/** The rows under a folder ({@link ChatDocumentsRepository.findUnderFolder}); the job child's overlay asks it too. */
export function rowsUnderFolder(rows: ChatDocument[], folderPath: string): ChatDocument[] {
  const prefix = foldSweepPath(folderPath.endsWith('/') ? folderPath : `${folderPath}/`);
  return rows.filter(r => foldSweepPath(r.filePath).startsWith(prefix));
}

/**
 * Chat Documents Repository
 * Implements CRUD operations for chat-document associations.
 * Several documents may be open (`isActive`) per chat at once — each surfaces
 * as its own tab in the tabbed workspace. Closed documents are kept as inactive
 * rows for quick-reopen history.
 */
export class ChatDocumentsRepository extends AbstractBaseRepository<ChatDocument> {
  constructor() {
    super(chatDocuments);
  }

  // ============================================================================
  // Abstract method implementations
  // ============================================================================

  /**
   * Update a row. A patch that moves the row onto the identity (chat, path,
   * scope, store) another row of the same chat already holds — a document
   * renamed or moved onto a path the chat once had open — takes that row's
   * place: the other row is the same document's older history, and the
   * unique index allows one row per document (#414). The moved row stays
   * open if either was.
   */
  async update(id: string, data: Partial<ChatDocument>): Promise<ChatDocument | null> {
    if (!('filePath' in data) && !('scope' in data) && !('mountPoint' in data)) {
      return this._update(id, data);
    }
    const current = await this.readForUpdate(id);
    if (!current) {
      return this._update(id, data);
    }
    // Checked before the older row goes: a move that cannot be written takes nobody's place.
    const target = this.mergeForUpdate(current, data);
    const twin = await this.findByIdentityStrict(current.chatId, target);
    if (!twin || twin.id === id) {
      return this._update(id, data);
    }
    await this._delete(twin.id);
    logger.debug('Moved a chat document onto its own older row; the older row was removed', {
      context: 'ChatDocumentsRepository.update',
      chatId: current.chatId,
      id,
      removedId: twin.id,
      filePath: target.filePath,
      scope: target.scope,
    });
    return this._update(id, twin.isActive && !current.isActive && !('isActive' in data)
      ? { ...data, isActive: true }
      : data);
  }

  /**
   * {@link update} for a row whose file a move is taking from `from` to another
   * path in a database-backed store. Called in the job child, where the move is
   * only buffered: its repository proxy shows the job's later reads the new
   * path and sends the parent nothing, because the parent re-points the row
   * itself once the move has been made (#1115).
   */
  async followMove(
    id: string,
    data: Partial<ChatDocument>,
    from: { mountPointId: string; filePath: string },
  ): Promise<void> {
    logger.debug('A chat document follows its file', { context: 'ChatDocumentsRepository.followMove', id, ...from });
    await this.update(id, data);
  }

  /**
   * Give a row the path its file has now. A chat has one row for one document, so
   * where the same chat has the file open by that path already, that row stays: its
   * id is the one its tab holds, and the one a rename has just answered with. The
   * row that arrives goes, and so an old closed entry never takes the place of an
   * open one. Where the row that is there is closed, it is older history, and
   * {@link update} puts this one in its place (#414).
   *
   * Only while the row is still `from` (letter case aside, {@link isRowStillAt}). The
   * job child buffers this, and the parent applies it at the end of the turn: a
   * rename that somebody made meanwhile has taken the row along, and stands.
   *
   * @returns whether the row got the place; false when it had gone from `from`
   */
  async givePlace(id: string, from: ChatDocumentAddress, patch: Partial<ChatDocument>): Promise<boolean> {
    const row = await this.readForUpdate(id);
    if (!row || !isRowStillAt(row, from)) {
      logger.debug('A chat document is no longer where it was seen; it stays where it is', {
        context: 'ChatDocumentsRepository.givePlace', id, seenAt: from.filePath, isAt: row?.filePath ?? null,
      });
      return false;
    }
    const there = await this.findByIdentityStrict(row.chatId, { ...row, ...patch });
    if (there && there.id !== id && there.isActive) {
      logger.debug('A chat has this file open by its new path already; that entry stays and the other goes', {
        context: 'ChatDocumentsRepository.givePlace', chatId: row.chatId, kept: there.id, removed: id, from: row.filePath, to: there.filePath,
      });
      return this.delete(id);
    }
    return (await this.update(id, patch)) !== null;
  }

  // ============================================================================
  // Realtime: every writer of a row goes through these three
  // ============================================================================

  /**
   * Tell the windows that show this chat that its open documents changed. From
   * the write itself, so that a close made by a delete on a record's own page,
   * a move's sweep, a job's replayed write, an import and a restore are all
   * covered, with or without a Librarian note (#1153). A no-op in the job child.
   */
  private published(chatId: string): void {
    publishRealtime('chatDocuments', chatId);
  }

  protected async _create(...args: Parameters<AbstractBaseRepository<ChatDocument>['_create']>): Promise<ChatDocument> {
    const created = await super._create(...args);
    this.published(created.chatId);
    return created;
  }

  protected async _update(id: string, data: Partial<ChatDocument>, known?: ChatDocument): Promise<ChatDocument | null> {
    const updated = await super._update(id, data, known);
    if (updated) this.published(updated.chatId);
    return updated;
  }

  protected async _delete(id: string): Promise<boolean> {
    // The row says which chat it was of, and is gone afterwards. A failed read
    // only costs the hint: the delete is what was asked for.
    const row = await this.findById(id).catch(() => null);
    const deleted = await super._delete(id);
    if (deleted && row) this.published(row.chatId);
    return deleted;
  }

  // ============================================================================
  // Custom query methods
  // ============================================================================

  /**
   * Find an active document for a chat.
   *
   * Multi-document Document Mode allows several open (`isActive`) documents per
   * chat, so this returns the earliest-opened active row — used by the legacy
   * single-pane `/salon/[id]` route and as the default target for doc tools that
   * don't name a specific document. Prefer {@link findOpenForChat} when you need
   * the full open set.
   */
  async findActiveForChat(chatId: string): Promise<ChatDocument | null> {
    return this.safeQuery(
      async () => {
        const results = await this.findOpenForChat(chatId);
        return results.length > 0 ? results[0] : null;
      },
      'Error finding active document for chat',
      { chatId },
      null
    );
  }

  /**
   * Find every open (`isActive`) document for a chat, oldest-opened first.
   *
   * This is the source of truth for which documents are open as tabs in the
   * tabbed workspace; the client restores one pane per row on chat reopen.
   * Ordered by createdAt so tab order is stable across cold reloads (the
   * workspace's own localStorage tracks user reordering within a session).
   */
  async findOpenForChat(chatId: string): Promise<ChatDocument[]> {
    return this.safeQuery(
      async () => {
        const results = await this.findByFilter({
          chatId,
          isActive: true,
        } as TypedQueryFilter<ChatDocument>);
        return results.sort(
          (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
        );
      },
      'Error finding open documents for chat',
      { chatId },
      []
    );
  }

  /**
   * Every document a chat has had open, and the ones that had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfChat(chatId: string): Promise<EveryRow<ChatDocument>> {
    return this.readEveryWhere({ chatId } as TypedQueryFilter<ChatDocument>);
  }

  /**
   * Find all documents associated with a chat (including inactive)
   */
  async findByChatId(chatId: string): Promise<ChatDocument[]> {
    return this.safeQuery(
      async () => {
        return this.findByFilter({ chatId } as TypedQueryFilter<ChatDocument>);
      },
      'Error finding documents by chat ID',
      { chatId },
      []
    );
  }

  /**
   * Find the most recently updated documents across ALL chats, newest first.
   * Used by the Open-Document picker so recent files persist beyond the
   * current chat. Callers over-fetch and then dedupe by file identity and
   * re-rank current-chat-first before capping.
   */
  async findRecentAcrossChats(limit: number): Promise<ChatDocument[]> {
    return this.safeQuery(
      async () => {
        const recent = await this.selectColumns(EVERY_COLUMN, {}, { orderBy: { updatedAt: 'desc', id: 'asc' }, limit });
        logger.debug('Found recent chat documents', { context: 'ChatDocumentsRepository.findRecentAcrossChats', limit, found: recent.length });
        return recent;
      },
      'Error finding recent documents across chats',
      { limit },
      []
    );
  }

  /**
   * Open a document for a chat. Several documents may be open at once (each
   * becomes its own workspace tab), so previously-open documents are left
   * active — this is the difference from the old single-document policy.
   * If the requested document was previously opened, reactivates that row
   * instead of creating a duplicate. Auto-saves are handled by the caller
   * before this method is invoked.
   *
   * One row per (chat, path, scope, store): the read is strict, opens of one
   * document run one after another, and a lost race on the unique index
   * resolves to the row that won (#414). A missing store and an empty one are
   * the same — the project and general scopes have none.
   */
  async openDocument(chatId: string, data: {
    filePath: string;
    scope: string;
    mountPoint?: string | null;
    displayTitle?: string | null;
  }): Promise<ChatDocument> {
    const identity = {
      filePath: data.filePath,
      scope: data.scope as ChatDocument['scope'],
      mountPoint: data.mountPoint || null,
    };
    const { row, created } = await this.upsertByKey({
      key: { chatId, ...identity },
      find: () => this.findByIdentityStrict(chatId, identity),
      create: () => ({
        chatId,
        ...identity,
        displayTitle: data.displayTitle ?? null,
        isActive: true,
      }),
      update: (existing) => ({
        isActive: true,
        displayTitle: data.displayTitle ?? existing.displayTitle,
      }),
    });
    logger.debug('Opened a document for a chat', {
      context: 'ChatDocumentsRepository.openDocument',
      chatId,
      chatDocumentId: row.id,
      scope: identity.scope,
      created,
    });
    return row;
  }

  /**
   * The chat's row for one document, compared the way the unique index
   * compares it (a NULL store and an empty one alike). A failed read throws
   * rather than answering "never opened".
   */
  private async findByIdentityStrict(
    chatId: string,
    identity: { filePath: string; scope: string; mountPoint?: string | null },
  ): Promise<ChatDocument | null> {
    const rows = await this.findByFilterOrThrow({
      chatId,
      filePath: identity.filePath,
      scope: identity.scope,
    } as TypedQueryFilter<ChatDocument>);
    const store = identity.mountPoint || null;
    return rows.find((row) => (row.mountPoint || null) === store) ?? null;
  }

  /**
   * Close a single open document for a chat by its row id (multi-document
   * Document Mode closes one tab at a time). Deactivates instead of deleting,
   * preserving history for quick-reopen. Returns false if the row doesn't exist
   * or doesn't belong to the chat.
   */
  async closeDocumentById(chatId: string, chatDocumentId: string): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const doc = await this.readValidForUpdate(chatDocumentId);
        if (!doc || doc.chatId !== chatId) {
          return false;
        }
        await this.update(doc.id, { isActive: false });
        return true;
      },
      'Error closing document by id',
      { chatId, chatDocumentId },
      false,
    );
  }

  /**
   * Close the earliest-opened active document for a chat. Retained for the
   * legacy single-pane route, which doesn't track per-document ids. Deactivates
   * instead of deleting, preserving history for quick-reopen.
   */
  async closeDocument(chatId: string): Promise<boolean> {
    const currentDoc = await this.findActiveForChat(chatId);
    if (!currentDoc) {
      return false;
    }

    await this.update(currentDoc.id, { isActive: false });

    return true;
  }

  /**
   * Rewrite every chat_documents row whose filePath exactly matches `oldPath`
   * to carry `newPath` instead. Used by startup migrations when an overlay or
   * scaffold file is renamed, so split-panel editor state from old sessions
   * does not 404 on next chat open. Returns the number of rows updated.
   */
  async renameFilePath(oldPath: string, newPath: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const stale = await this.findByFilter({
          filePath: oldPath,
        } as TypedQueryFilter<ChatDocument>);
        let count = 0;
        for (const row of stale) {
          const updated = await this.update(row.id, { filePath: newPath });
          if (updated) count++;
        }
        return count;
      },
      'Error renaming chat document filePath',
      { oldPath, newPath },
      0,
    );
  }

  /**
   * Where every row's document is, without parsing the rows: a delete or a move of
   * many files asks for each of them, several times. So the answer is kept while
   * nothing in the main database changes ({@link stateOf}), and is then the very
   * same array. Throws when the table cannot be read.
   */
  async findPlaces(): Promise<readonly ChatDocumentPlace[]> {
    const collection = await this.getCollection();
    const db = getRawDatabase();
    // Read before the rows: a change made while they are read must not pass for one they show.
    const state = db ? stateOf(db) : null;
    if (state !== null && lastPlaces.read?.db === db && lastPlaces.read?.state === state) return lastPlaces.read.places;
    const rows = await collection.find({} as TypedQueryFilter<ChatDocument>);
    const places = rows.map(({ id, chatId, filePath, scope, mountPoint }) => ({ id, chatId, filePath, scope, mountPoint: mountPoint ?? null }));
    lastPlaces.read = db && state !== null ? { db, state, places } : null;
    logger.debug('Read where the chat documents are', { context: 'ChatDocumentsRepository.findPlaces', rows: places.length, kept: state !== null });
    return places;
  }

  /** The rows whose path fits a pattern of {@link likeFolded}. */
  private findLike(pattern: string): Promise<ChatDocument[]> {
    return this.selectColumns(EVERY_COLUMN, { $sql: whereSql(`"chat_documents"."filePath" LIKE ? ESCAPE '\\'`, [pattern]) });
  }

  /**
   * Every row (any chat, any scope) whose filePath may be `filePath`, whatever
   * its letter case ({@link foldSweepPath}), the way {@link findUnderFolder}
   * matches its prefix: a move typed as `notes/a.md` may have moved the file a
   * row recorded as `Notes/a.md`. The document core's move sweep reads these and
   * keeps the ones that are that file, in the moved file's store
   * (`lib/documents/core/move.ts`). SQL finds the candidates ({@link likeFolded})
   * and {@link rowsAtPath} decides.
   */
  async findByFilePath(filePath: string): Promise<ChatDocument[]> {
    return this.safeQuery(
      async () => {
        const found = rowsAtPath(await this.findLike(likeFolded(foldSweepPath(filePath))), filePath);
        logger.debug('Found chat documents by file path', {
          context: 'ChatDocumentsRepository.findByFilePath',
          filePath,
          found: found.length,
        });
        return found;
      },
      'Error finding chat documents by file path',
      { filePath },
      [],
    );
  }

  /**
   * Every row (any chat, any scope) whose filePath sits under `folderPath/`.
   * The folder counterpart of {@link findByFilePath}, matched with the same
   * fold ({@link foldSweepPath}), and like it a list of candidates: on a disk
   * that keeps letter case apart, `Notes` and `notes` are two folders.
   */
  async findUnderFolder(folderPath: string): Promise<ChatDocument[]> {
    return this.safeQuery(
      async () => {
        const inside = foldSweepPath(folderPath.endsWith('/') ? folderPath : `${folderPath}/`);
        const found = rowsUnderFolder(await this.findLike(`${likeFolded(inside)}%`), folderPath);
        logger.debug('Found chat documents under a folder', {
          context: 'ChatDocumentsRepository.findUnderFolder',
          folderPath,
          found: found.length,
        });
        return found;
      },
      'Error finding chat documents under a folder',
      { folderPath },
      [],
    );
  }

  /**
   * Delete all document associations for a chat (cascade cleanup)
   */
  async deleteByChatId(chatId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const docs = await this.findByChatId(chatId);
        let count = 0;
        for (const doc of docs) {
          const deleted = await this.delete(doc.id);
          if (deleted) count++;
        }
        return count;
      },
      'Error deleting documents by chat ID',
      { chatId },
      0
    );
  }
}
