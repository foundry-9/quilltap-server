/**
 * What a job's tools said was done and the parent did not write, because a store took
 * no write when the batch was applied (#1512, #1529), or because another file had taken
 * the name of a document that a custom tool files, or of a letter.
 *
 * The replay is the one place where a buffered write is left out, so this is the one
 * place that answers for it, for every tool. It hands each write it leaves out to
 * {@link UndoneWork.leftOut}. When the batch is applied, and in the transaction that
 * applies it, {@link UndoneWork.settle}
 *
 * 1. takes an item that was never written out of what the chats say is carried and
 *    worn, so that no list names nothing; and
 * 2. tells the job's chat, in one note for each kind of thing and each audience.
 *
 * A note names what its call was about. A file that was only written again beside it
 * (`besideToolCall`) is named to nobody: it is looked for in step 1 alone. And a name
 * goes to the room only where the room had been shown the thing: taken up, put on or
 * handed over in this chat. Any other goes to the caller, who had read it. An item that
 * could not be looked for stays where it is, and its note says only that something was
 * not saved.
 *
 * In that transaction, so that the note is there exactly when the rest of the turn is:
 * a job that is tried again has posted none, and the next turn cannot start between
 * the two.
 *
 * A document whose change the Librarian had announced has its own note
 * (`reportRefusedDocumentWrites`), and its call gets none here
 * ({@link UndoneWork.toldElsewhere}). What a custom tool files she had not announced, so
 * it is told of here, like every other effect of the roll. She names no document that is closed to
 * characters, so of those {@link UndoneWork.closedDocument} tells: the operator which
 * file it was, and the caller only that it was not saved. A write that no tool made (`toolCall` absent) is
 * a record of Quilltap's own: nobody was told of it, and it is made another time.
 *
 * @module background-jobs/host/undone-work
 */

import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { parseFrontmatter } from '@/lib/doc-edit/markdown-parser';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { itemsThatExist, namedItemOf, type NamedItem, type NamedItemFamily } from '@/lib/mount-index/item-ids';
import { classifyMount } from '@/lib/mount-index/reach';
import type { ToolCallMark } from '@/lib/process/tool-call';
import { getRepositories } from '@/lib/repositories/factory';
import { postClosedDocumentNotes, postUndoneWorkNote, type ClosedDocument, type UndoneFacts, type UndoneKind } from '@/lib/services/undone-notifications/writer';
import type { ChildWritePayload } from '../ipc-types';
import { DOC_MOUNT_FOLDER_CREATE } from './write-partition';

const log = logger.child({ module: 'jobs:host:undone-work' });

/** What a tool's work is called when it was not done; any other tool's is `other`. */
function kindOf(tool: string): UndoneKind {
  if (tool === 'send_mail') return 'letter';
  if (tool === 'run_custom') return 'effect';
  if (tool === 'state') return 'state';
  if (tool.startsWith('wardrobe_')) return 'garment';
  if (tool.startsWith('inventory_')) return 'object';
  if (tool.startsWith('doc_')) return 'document';
  return 'other';
}

/** What was left out of one call. */
interface UndoneCall {
  mark: ToolCallMark;
  /** The Librarian tells of it. */
  told: boolean;
  items: Map<string, NamedItem>;
  /** To whom letters were addressed. */
  letters: string[];
  /** To whom those were whose file name another letter had. */
  collided: string[];
  /** One or more documents that it was to file, whose names other files have. */
  unfiled: boolean;
  /** Something that has no name to give, a folder made on the way apart. */
  more: boolean;
  /** A folder that a document tool made, of which the Librarian had told the room. */
  folder: boolean;
  /** An item of it was written all the same, later in the batch and elsewhere. */
  madeAfterAll: boolean;
}

export class UndoneWork {
  private readonly calls = new Map<string, UndoneCall>();
  /** The items whose files were not written, by id, and the stores those files were for; whether each is there all the same is asked at the end. */
  private readonly items = new Map<string, NamedItem & { stores: Set<string> }>();
  private readonly closed: Array<ClosedDocument & { callerId: string | null }> = [];

  /**
   * A write that was not made, its store taking none; or a custom tool's filing, or a
   * letter, whose name was taken. Never throws.
   */
  async leftOut(write: ChildWritePayload, why: 'store-shut' | 'name-taken' = 'store-shut'): Promise<void> {
    try {
      const file = fileOf(write);
      const item = file && namedItemOf(file);
      if (item) {
        const stores = this.items.get(item.id)?.stores ?? new Set();
        this.items.set(item.id, { ...item, stores: stores.add(file.mountPointId) });
      }
      const call = this.callOf(write);
      if (!call) return;
      const kind = kindOf(call.mark.tool);
      if (why === 'name-taken') {
        if (file && kind === 'letter') call.collided.push(await addresseeOf(file));
        else call.unfiled = true;
        return;
      }
      if (write.method === DOC_MOUNT_FOLDER_CREATE) {
        if (kind !== 'document') return;
        const { path } = write.args[0] as { path?: unknown };
        if (typeof path === 'string' && !isUnderDisguisesFolder(path)) call.folder = true;
        else call.more = true;
      }
      // Those who read of a document had not read which item it was.
      else if (item && kind !== 'document') call.items.set(item.id, item);
      else if (file && kind === 'letter') call.letters.push(await addresseeOf(file));
      else call.more = true;
    } catch (error) {
      log.warn('Could not note what a write that was not made was for', { method: write.method, error: getErrorMessage(error) });
    }
  }

  /**
   * A write that was made. An item in it exists as the tools left it, whatever write
   * of it into another store was left out before: one that was made and given away in
   * the same turn is with its receiver.
   */
  made(write: ChildWritePayload): void {
    if (this.items.size === 0) return;
    const file = fileOf(write);
    const id = file && namedItemOf(file)?.id;
    if (!id || !this.items.delete(id)) return;
    for (const call of this.calls.values()) if (call.items.delete(id)) call.madeAfterAll = true;
  }

  /** A change to a document closed to characters that was refused, and the call it was of. */
  closedDocument(document: ClosedDocument, toolCall: ToolCallMark): void {
    this.closed.push({ ...document, callerId: toolCall.callerId });
  }

  /** The Librarian's own note tells of the call this write is of. */
  toldElsewhere(write: ChildWritePayload): void {
    const call = this.callOf(write);
    if (call) call.told = true;
  }

  private callOf(write: ChildWritePayload): UndoneCall | null {
    const mark = write.toolCall;
    if (!mark || mark.beside) return null;
    let call = this.calls.get(mark.call);
    if (!call) this.calls.set(mark.call, call = { mark, told: false, items: new Map(), letters: [], collided: [], unfiled: false, more: false, folder: false, madeAfterAll: false });
    return call;
  }

  /**
   * Put the chats right and tell the job's own. The caller has the main database's
   * transaction open, every write of the batch made. Never throws: the batch stands.
   */
  async settle(chatId: string | undefined, jobId: string): Promise<void> {
    if (this.items.size === 0 && this.calls.size === 0 && this.closed.length === 0) return;
    const { missing, shown, unknown } = await this.dropMissingItems(chatId, jobId);

    type Names = 'letters' | 'collided' | 'notMade' | 'notGiven' | 'notChanged';
    const notes = new Map<string, { kind: UndoneKind; to: string[] | null; facts: UndoneFacts & Record<Names, string[]> }>();
    const noteFor = (kind: UndoneKind, to: string[] | null) => {
      const key = JSON.stringify([kind, to]);
      let note = notes.get(key);
      if (!note) notes.set(key, note = { kind, to, facts: { letters: [], collided: [], notMade: [], notGiven: [], notChanged: [], more: false, unfiled: false } });
      return note.facts;
    };
    for (const { mark, told, items, letters, collided, unfiled, more, folder, madeAfterAll } of this.calls.values()) {
      if (told) continue;
      const kind = kindOf(mark.tool);
      const caller = mark.toldTo !== undefined ? mark.toldTo : [mark.callerId ?? SINGLE_USER_ID];
      if (unfiled) noteFor(kind, caller).unfiled = true;
      if (letters.length > 0) noteFor(kind, caller).letters.push(...letters);
      if (collided.length > 0) noteFor(kind, caller).collided.push(...collided);
      for (const { id, title, family } of items.values()) {
        if (kind === 'effect') {
          // Those who read of a roll had not read which item it was, but the room may have read who took it up.
          if (missing.has(id) && shown.has(id)) noteFor(family, null).notMade.push(title);
          else noteFor(kind, caller).more = true;
          continue;
        }
        const given = mark.tool === 'inventory_give';
        const facts = noteFor(kind, given || shown.has(id) ? null : caller);
        if (unknown.has(id)) facts.more = true;
        else (missing.has(id) ? facts.notMade : given ? facts.notGiven : facts.notChanged).push(title);
      }
      // What has a name has said it; but an effect's items are only some of what its roll was to do.
      if (letters.length > 0 || collided.length > 0 || (items.size > 0 && !(kind === 'effect' && more))) continue;
      if (folder) noteFor(kind, null).more = true;
      else if (more || !(madeAfterAll || unfiled)) noteFor(kind, caller).more = true;
    }
    if (notes.size === 0 && this.closed.length === 0) return;
    if (!chatId) {
      log.warn('Work of tools was not saved in a job with no chat to tell', { jobId, notes: notes.size, closedDocuments: this.closed.length });
      return;
    }
    if (this.closed.length > 0) await postClosedDocumentNotes({ chatId, documents: this.closed, callerIds: this.closed.map(({ callerId }) => callerId) });
    for (const { kind, to, facts } of notes.values()) {
      const posted = await postUndoneWorkNote({ chatId, kind, facts, targetParticipantIds: to });
      log.debug('Told the chat what a tool did not do after all', { jobId, chatId, kind, toRoom: to === null, posted: posted !== null });
    }
  }

  /**
   * Take the items that have no file out of every chat. `shown` are those of them that
   * the job's own chat had worn or carried; `unknown` could not be looked for, and stay.
   */
  private async dropMissingItems(chatId: string | undefined, jobId: string): Promise<Record<'missing' | 'shown' | 'unknown', Set<string>>> {
    const answer = { missing: new Set<string>(), shown: new Set<string>(), unknown: new Set<string>() };
    const { missing, shown, unknown } = answer;
    if (this.items.size === 0) return answer;
    const repos = getRepositories();
    for (const family of ['garment', 'object'] satisfies NamedItemFamily[]) {
      const items = new Map([...this.items].flatMap(([id, item]) => (item.family === family ? [[id, item.stores] as const] : [])));
      if (items.size === 0) continue;
      const found = await itemsThatExist(family, items);
      for (const id of found.unknown) unknown.add(id);
      for (const id of items.keys()) if (!found.there.has(id) && !found.unknown.has(id)) missing.add(id);
    }
    try {
      const here = chatId && missing.size > 0 ? await repos.chats.findById(chatId) : null;
      const inThisChat = JSON.stringify([here?.equippedOutfit, here?.equippedInventory]);
      for (const id of missing) if (inThisChat.includes(id)) shown.add(id);
      for (const id of missing) {
        if (this.items.get(id)!.family === 'garment') {
          await repos.chats.removeEquippedItemFromAllChats(id);
          continue;
        }
        for (const { chatId: carriedIn, characterId } of await repos.chats.findInventoryCarriers(id)) {
          // No carried-set lock: the batch holds the connection, and a holder of the lock may wait for it.
          await repos.chats.removeEquippedInventoryId(carriedIn, characterId, id);
        }
      }
    } catch (error) {
      log.warn('Could not take items that were not saved out of the chats', { jobId, items: missing.size, error: getErrorMessage(error) });
    }
    log.debug('Looked for the items that a batch did not save', { jobId, items: this.items.size, missing: missing.size, shown: shown.size, unknown: unknown.size });
    return answer;
  }
}

/** The text file a write puts into a store; null for any other write. */
function fileOf({ method, args }: ChildWritePayload): { mountPointId: string; relativePath: string; content: string } | null {
  if (method !== 'docMountFileLinks.linkDocumentContent') return null;
  const { mountPointId, relativePath, content } = args[0] as Record<string, unknown>;
  return typeof mountPointId === 'string' && typeof relativePath === 'string' && typeof content === 'string'
    ? { mountPointId, relativePath, content } : null;
}

/**
 * To whom a letter was addressed: the disguise it names, never who wears it, or else
 * the character whose postbox it is.
 */
async function addresseeOf(letter: { mountPointId: string; content: string }): Promise<string> {
  const disguise = parseFrontmatter(letter.content).data?.forDisguiseName;
  if (typeof disguise === 'string') return disguise;
  return (await classifyMount(letter.mountPointId, getRepositories()))?.ownerName ?? 'someone';
}
