import { DestroyRef, Injectable, Injector, computed, effect, inject, signal, untracked, type Signal } from '@angular/core';

import { formatAutosaveNotification } from '@/lib/doc-edit/unified-diff';
import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage } from '@/lib/query/fetcher';
import {
  closeDocumentForChat,
  deleteDocumentForChat,
  fetchChatDocumentState,
  fetchOpenDocumentRecords,
  openDocumentForChat,
  persistChatDocumentState,
  readDocumentContentForChat,
  renameDocumentForChat,
  requestDocumentWrite,
  toActiveDocument,
} from '@/lib/ui/document-mode/chat-document-api';
import { CONFLICT_HELD_MESSAGE, CONFLICT_UNSETTLED_MESSAGE, conflictCopiedMessage, type ConflictChoice } from '@/lib/ui/document-mode/document-conflict';
import {
  UNSAVED_EDITS_MESSAGE,
  friendlyOpenDocumentError,
  getDocumentModeState,
  resolveFocusTarget,
  type ActiveDocument,
  type DocFocusTarget,
  type DocumentMode,
  type DocumentWriteResponse,
  type OpenDocEntry,
  type OpenDocumentParams,
} from '@/lib/ui/document-mode/document-mode';
import { DocumentSaver, documentWriteOutcome, refusalMessage } from '@/lib/ui/document-mode/document-saver';

import { ToastService, toastIdFor } from '../../ui/toast.service';
import type { DocumentEdit } from './document-pane';

/** What Document Mode reads of a chat's row. */
export interface DocumentModeChat {
  documentMode?: DocumentMode | null;
}

export interface ChatDocumentsSource {
  /** Told of each write of the chat's row, so that a read which overlaps it does not undo it. */
  changing?: <T>(write: Promise<T>) => Promise<T>;
  chatId: () => string;
  /** The chat as last read, or null until it is. */
  chat: () => DocumentModeChat | null;
  /** The Librarian's announcement of an open, a save, a rename or a delete, to be put in the transcript. */
  onLibrarianMessage?: (message: unknown) => void;
}

/**
 * The documents open beside a chat. Several may be open, each in a tab of its
 * own; everything is addressed by the `chat_documents` row id. Each has a save
 * machine (`DocumentSaver`): one write at a time, thirty seconds after the last
 * key or when the editor loses the focus; what is unsaved is never closed or
 * renamed over.
 *
 * The Salon's view lists it in its `providers` and calls {@link connect} once;
 * `qt-chat-document-panes` draws it.
 *
 * **Which text wins, and where it goes.** Four rules: an edit made on an
 * earlier load of a document is dropped (`DocumentEdit.version`); a copy read
 * again from the store is taken only if nothing was typed or saved while it was
 * being read; a write waits for a rename under way and goes to the new path;
 * and a file a character has moved is followed even while its text is unsaved.
 */
@Injectable()
export class ChatDocuments {
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly toasts = inject(ToastService);

  private readonly entries = signal<readonly OpenDocEntry[]>([]);
  private readonly focused = signal<string | null>(null);
  private readonly mode = signal<DocumentMode>('normal');

  readonly openDocs: Signal<readonly OpenDocEntry[]> = this.entries.asReadonly();
  readonly focusedDocId: Signal<string | null> = this.focused.asReadonly();
  readonly documentMode: Signal<DocumentMode> = this.mode.asReadonly();
  /** True while any document is open. */
  readonly documentActive = computed(() => this.entries().length > 0);
  /** The focused document, else the first. */
  readonly activeDocument = computed(
    () => this.entries().find((entry) => entry.document.id === this.focused())?.document ?? this.entries()[0]?.document ?? null,
  );
  /** Where each file was scrolled to, by path; kept when a document is opened again. */
  readonly scrollPositions = new Map<string, number>();

  private source: ChatDocumentsSource | null = null;
  private readonly savers = new Map<string, DocumentSaver<ActiveDocument, DocumentWriteResponse>>();
  /** Each drawn pane's way of handing up what is typed and not yet reported. */
  private readonly panes = new Map<string, () => void>();
  /** The rename under way for a document. */
  private readonly renames = new Map<string, Promise<void>>();
  /** How many of this page's own opens, closes and deletes have begun or ended: see {@link changing}. */
  private changes = 0;
  /** This page's own changes that are still being saved: see {@link stableRead}. */
  private readonly writes = new Set<Promise<unknown>>();
  /** One read of the server at a time, and one more for whoever asked meanwhile. */
  private readonly reconcile = coalesced(() => this.reconcileOnce());
  private readonly reloadFromServerOnce = coalesced(() => this.readModeAndDocuments());

  /** Ties the documents to their chat. Called once, by the view that provides them. */
  connect(source: ChatDocumentsSource): void {
    this.source = source;

    // From the chat when it is first read, and again when the server's mode
    // changes (a character opened or closed a document). Keyed on the field:
    // a chat read again with the same mode reconciles nothing.
    const hasChat = computed(() => source.chat() !== null);
    const mode = computed(() => source.chat()?.documentMode ?? undefined);
    effect(
      () => {
        if (!hasChat()) return;
        const { mode: next } = getDocumentModeState({ documentMode: mode() });
        untracked(() => void this.adoptMode(next));
      },
      { injector: this.injector },
    );

    // A document opened in this chat from somewhere else: a qtap:// link, the search.
    const onOpened = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string; chatDocumentId?: string; mode?: DocumentMode } | null>).detail;
      if (!detail || detail.chatId !== source.chatId()) return;
      void this.reconcile().then(() => {
        if (detail.chatDocumentId) this.focused.set(detail.chatDocumentId);
        // The server set the chat's mode with the open; the chat has not been read again yet.
        if (this.entries().length > 0) this.mode.set(detail.mode ?? 'split');
      });
    };
    window.addEventListener('qtap-document-opened', onOpened);
    this.destroyRef.onDestroy(() => {
      window.removeEventListener('qtap-document-opened', onOpened);
      for (const saver of this.savers.values()) saver.dispose();
    });
  }

  /** A pane is drawn for this document; `flush` hands up its pending keystrokes. Answers the unregister. */
  registerPane(docId: string, flush: () => void): () => void {
    this.panes.set(docId, flush);
    return () => {
      if (this.panes.get(docId) === flush) this.panes.delete(docId);
    };
  }

  setFocusedDoc(docId: string): void {
    this.focused.set(docId);
  }

  // --- Editing and saving ------------------------------------------------------

  change(docId: string, { content, version }: DocumentEdit): void {
    const entry = this.entry(docId);
    const saver = this.savers.get(docId);
    // Typed on a text that has since been replaced: it is no edit of this one.
    if (!entry || !saver || entry.contentVersion !== version) return;
    const change = saver.change(content, 'source');
    this.update(docId, (e) => ({ ...e, isDirty: change === 'dirty', document: { ...e.document, content } }));
  }

  /** Save now if anything is unsaved: the editor lost the focus. */
  flushSave(docId: string): void {
    this.savers.get(docId)?.flush();
  }

  /** Resolves false when the store refused the write and the edits remain unsaved. */
  saveDocument(docId: string): Promise<boolean> {
    return this.savers.get(docId)?.save() ?? Promise.resolve(true);
  }

  /** Settle a document changed elsewhere over unsaved text, as the person chose. */
  async resolveConflict(docId: string, choice: ConflictChoice): Promise<void> {
    const settled = await this.savers.get(docId)?.resolveConflict(choice);
    if (!settled && choice !== 'mine') this.toasts.error(CONFLICT_UNSETTLED_MESSAGE);
  }

  /** Save every open document before the chat's own tab closes. The first one held open, or null. */
  async settleAll(): Promise<string | null> {
    const held: string[] = [];
    for (const { document } of this.entries()) if (!(await this.settle(document.id))) held.push(document.id);
    if (held.length === 0) return null;
    this.focused.set(held[0]!);
    this.toasts.error(this.heldMessage(held));
    return held[0]!;
  }

  /** The text last saved: what the gutter's marks and the save's diff are measured from. */
  baselineContent(docId: string): string {
    return this.savers.get(docId)?.savedContent ?? '';
  }

  // --- Opening, closing, renaming, deleting --------------------------------------

  async openDocument(params: OpenDocumentParams): Promise<ActiveDocument | null> {
    const targetMode = params.mode || 'split';
    try {
      const data = await this.changing(
        openDocumentForChat(this.chatId(), {
          filePath: params.filePath,
          title: params.title,
          scope: params.scope || 'project',
          mountPoint: params.mountPoint,
          mode: targetMode,
          targetFolder: params.targetFolder,
        }),
      );
      const doc = toActiveDocument(data.document, data.content || '', data.mtime, data.viewer);
      this.adopt(doc);
      this.focused.set(doc.id);
      this.mode.set(targetMode);
      this.announce(data.librarianMessage);
      return this.entry(doc.id)?.document ?? doc;
    } catch (error) {
      this.toasts.error(friendlyOpenDocumentError(error, params.filePath, params.title));
      console.warn('[DocumentMode] Failed to open document', { error: getErrorMessage(error) });
      return null;
    }
  }

  /** Close one document, or the focused one. */
  async closeDocument(docId?: string): Promise<void> {
    const targetId = docId ?? this.focused();
    if (!targetId) return;
    const errorToastId = toastIdFor('document-close', targetId);

    // Never close over edits the store refused (#175): the pane stays open
    // with its text, and the operator is told why.
    if (!(await this.settle(targetId))) {
      this.toasts.error(this.heldMessage([targetId]), { id: errorToastId });
      return;
    }
    try {
      await this.changing(closeDocumentForChat(this.chatId(), targetId));
    } catch (error) {
      // The server still has it open; keep the pane rather than let the next
      // reconcile bring it back unexplained (#306).
      console.error('[DocumentMode] Failed to close document', { docId: targetId, error: getErrorMessage(error) });
      this.toasts.error(apiErrorMessage(error, 'The document could not be closed. Please try again.'), {
        id: errorToastId,
        action: { label: 'Retry', onClick: () => void this.closeDocument(targetId) },
      });
      return;
    }
    this.remove(targetId);
    this.toasts.dismiss(errorToastId);
    // The mode returns to normal only once the last document closes.
    if (this.entries().length === 0) {
      this.mode.set('normal');
      await this.persistMode('normal');
    }
  }

  async renameDocument(docId: string, newTitle: string): Promise<void> {
    const entry = this.entry(docId);
    const title = newTitle.trim();
    if (!entry || !title || title === entry.document.displayTitle) return;
    if (!(await this.settle(docId))) {
      this.toasts.error(this.heldMessage([docId]));
      return;
    }
    const errorToastId = toastIdFor('document-rename', docId);
    const rename = this.changing(renameDocumentForChat(this.chatId(), title, docId)).then(
      ({ document, librarianMessage }) => {
        this.update(docId, (e) => ({
          ...e,
          document: { ...e.document, filePath: document.filePath, displayTitle: document.displayTitle || document.filePath },
        }));
        this.toasts.dismiss(errorToastId);
        this.announce(librarianMessage);
      },
      // Handled here, so that a write waiting on the rename still goes, to the old path.
      (error: unknown) => {
        console.error('[DocumentMode] Failed to rename document', { docId, error: getErrorMessage(error) });
        this.toasts.error(apiErrorMessage(error, 'The document could not be renamed. Please try again.'), { id: errorToastId });
      },
    );
    this.renames.set(docId, rename);
    await rename;
    if (this.renames.get(docId) === rename) this.renames.delete(docId);
  }

  async deleteDocument(docId: string): Promise<void> {
    if (!this.entry(docId)) return;
    const errorToastId = toastIdFor('document-delete', docId);
    this.savers.get(docId)?.cancelAutosave();
    try {
      const { librarianMessage } = await this.changing(deleteDocumentForChat(this.chatId(), docId));
      this.remove(docId);
      if (this.entries().length === 0) this.mode.set('normal');
      this.toasts.dismiss(errorToastId);
      this.announce(librarianMessage);
    } catch (error) {
      console.error('[DocumentMode] Failed to delete document', { docId, error: getErrorMessage(error) });
      this.toasts.error(apiErrorMessage(error, 'The document could not be deleted. Please try again.'), { id: errorToastId });
      // The document stays, so its unsaved text is due its autosave again. No
      // write at once: a locked file would refuse that too, with a second toast.
      const kept = this.entry(docId);
      if (kept?.isDirty) this.savers.get(docId)?.change(kept.document.content, 'source');
    }
  }

  // --- What changed on the server ---------------------------------------------------

  /** A character has finished a turn: read every open document again. An unsaved one is left alone. */
  async handleLLMEditEnd(): Promise<void> {
    for (const { document } of this.entries()) {
      // A viewed file has no text to read; its viewer follows the store itself.
      if (document.viewer) continue;
      try {
        await this.refresh(document);
      } catch (error) {
        console.warn('[DocumentMode] Failed to refetch document after LLM edit', { docId: document.id, error: getErrorMessage(error) });
      }
    }
  }

  /** Read the chat's mode, its open documents and their text again. */
  reloadFromServer(): Promise<void> {
    return this.reloadFromServerOnce();
  }

  private async readModeAndDocuments(): Promise<void> {
    try {
      const { chat } = await this.stableRead(() => fetchChatDocumentState(this.chatId()));
      this.mode.set(getDocumentModeState(chat).mode);
      await this.reconcile();
    } catch (error) {
      console.error('[DocumentMode] Failed to reload from server', { error: getErrorMessage(error) });
    }
  }

  /** Show a character's `doc_focus` in the document it names, and bring that document forward. */
  handleDocFocus(target: DocFocusTarget): void {
    const docId = resolveFocusTarget(this.entries(), target, this.focused());
    if (!docId) return;
    if (target.clear_focus) {
      this.update(docId, (e) => ({ ...e, attentionTop: null, focusRequest: null }));
      return;
    }
    // The eye is placed once the pane has found the text and scrolled to it.
    this.update(docId, (e) => ({ ...e, focusRequest: { anchor: target.anchor, highlight: target.highlight, line: target.line } }));
    this.focused.set(docId);
  }

  setDocAttentionTop(docId: string, top: number | null): void {
    this.update(docId, (e) => ({ ...e, attentionTop: top }));
  }

  clearDocFocusRequest(docId: string): void {
    this.update(docId, (e) => ({ ...e, focusRequest: null }));
  }

  toggleFocusMode(): void {
    const next: DocumentMode = this.mode() === 'focus' ? 'split' : 'focus';
    this.mode.set(next);
    void this.persistMode(next);
  }

  // ---------------------------------------------------------------------------------

  private chatId(): string {
    if (!this.source) throw new Error('ChatDocuments used before it was connected to a chat');
    return this.source.chatId();
  }

  private entry(docId: string): OpenDocEntry | undefined {
    return this.entries().find((e) => e.document.id === docId);
  }

  private update(docId: string, updater: (entry: OpenDocEntry) => OpenDocEntry): void {
    this.entries.update((entries) => entries.map((e) => (e.document.id === docId ? updater(e) : e)));
  }

  private announce(message: unknown): void {
    if (message) this.source?.onLibrarianMessage?.(message);
  }

  /**
   * A change this page is making on the server. A read of the open documents
   * that crosses one may have set out before it was saved, and would take down a
   * pane that has just been opened, so such a read is made again
   * ({@link stableRead}).
   */
  private async changing<T>(write: Promise<T>): Promise<T> {
    this.changes += 1;
    this.writes.add(write);
    try {
      return await (this.source?.changing?.(write) ?? write);
    } finally {
      this.writes.delete(write);
      this.changes += 1;
    }
  }

  /**
   * A read of what the server holds that no change of this page's own began,
   * ended or was under way during. A read that ends while a change is still
   * being saved may be from before it, so it waits for the change and reads again.
   */
  private async stableRead<T>(read: () => Promise<T>): Promise<T> {
    for (;;) {
      await Promise.allSettled([...this.writes]);
      const changes = this.changes;
      const answer = await read();
      if (changes === this.changes && this.writes.size === 0) return answer;
    }
  }

  private async persistMode(documentMode: DocumentMode): Promise<void> {
    try {
      await this.changing(persistChatDocumentState(this.chatId(), { documentMode }));
    } catch (error) {
      console.error('[DocumentMode] Failed to persist chat document state', { error: getErrorMessage(error) });
    }
  }

  /** Why a document is held open: its edits were refused, or the person has yet to choose a version. */
  private heldMessage(docIds: readonly string[]): string {
    return docIds.some((id) => this.savers.get(id)?.inConflict) ? CONFLICT_HELD_MESSAGE : UNSAVED_EDITS_MESSAGE;
  }

  /** Write what a document holds unsaved. False when the store refused it. */
  private async settle(docId: string): Promise<boolean> {
    this.panes.get(docId)?.();
    const saver = this.savers.get(docId);
    if (!saver) return true;
    saver.cancelAutosave();
    return !saver.hasUnsavedEdits() || saver.save();
  }

  /** Take `doc` as the document's text: what the pane shows, and what is saved. */
  private adopt(doc: ActiveDocument): void {
    let saver = this.savers.get(doc.id);
    if (!saver) {
      saver = this.makeSaver(doc.id);
      this.savers.set(doc.id, saver);
    } else if (saver.hasUnsavedEdits()) {
      // Opened again while it holds unsaved text (a second pick of the same
      // file): the text stays.
      this.update(doc.id, (e) => ({ ...e, document: { ...doc, content: e.document.content, mtime: e.document.mtime } }));
      return;
    }
    // The Angular editor reports no re-reading of a loaded text, so there is none to absorb.
    saver.reset(doc.content, false);
    const existing = this.entry(doc.id);
    const entry: OpenDocEntry = {
      document: doc,
      isDirty: false,
      isSaving: existing?.isSaving ?? false,
      inConflict: false,
      contentVersion: (existing?.contentVersion ?? 0) + 1,
      attentionTop: existing?.attentionTop ?? null,
      focusRequest: existing?.focusRequest ?? null,
    };
    if (existing) this.update(doc.id, () => entry);
    else this.entries.update((entries) => [...entries, entry]);
  }

  private remove(docId: string): void {
    this.savers.get(docId)?.dispose();
    this.savers.delete(docId);
    const order = this.entries();
    const index = order.findIndex((e) => e.document.id === docId);
    const remaining = order.filter((e) => e.document.id !== docId);
    this.entries.set(remaining);
    if (this.focused() === docId) {
      const neighbour = remaining[Math.min(Math.max(index, 0), remaining.length - 1)];
      this.focused.set(neighbour ? neighbour.document.id : null);
    }
  }

  private makeSaver(docId: string): DocumentSaver<ActiveDocument, DocumentWriteResponse> {
    const saver = new DocumentSaver<ActiveDocument, DocumentWriteResponse>();
    saver.configure({
      logPrefix: '[DocumentMode]',
      current: () => this.entry(docId)?.document ?? null,
      write: async (doc, { content, saved, mtime, keepalive, copyPath }) => {
        await this.renames.get(docId);
        const { filePath, scope, mountPoint, displayTitle } = this.entry(docId)?.document ?? doc;
        // The diff is made here so that the server can post one announcement
        // of the save, with what changed, in the same round trip.
        const diffContent = formatAutosaveNotification(saved, content, copyPath ?? (displayTitle || filePath)) || undefined;
        const response = await requestDocumentWrite(this.chatId(), {
          filePath: copyPath ?? filePath,
          scope,
          mountPoint,
          content,
          mtime,
          diffContent,
          createOnly: copyPath !== undefined || undefined,
        }, keepalive);
        return documentWriteOutcome<DocumentWriteResponse>(response);
      },
      read: (doc) => this.read(doc),
      setSaving: (isSaving) => this.update(docId, (e) => ({ ...e, isSaving })),
      onSaved: (_content, data, isDirty) => {
        this.update(docId, (e) => ({ ...e, isDirty, document: { ...e.document, mtime: data.mtime } }));
        this.announce(data.librarianMessage);
      },
      onConflict: (doc, latest, hadLocalEdits) => {
        // With nothing unsaved the stored text is taken; otherwise the unsaved
        // text stays and only the store's time moves, so the next save lands.
        if (!hadLocalEdits) this.adopt({ ...doc, content: latest.content || '', mtime: latest.mtime });
        else this.update(docId, (e) => ({ ...e, document: { ...e.document, mtime: latest.mtime } }));
      },
      setConflict: (inConflict) => this.update(docId, (e) => ({ ...e, inConflict })),
      onCopied: (copyPath, data) => {
        this.toasts.success(conflictCopiedMessage(copyPath));
        this.announce(data.librarianMessage);
      },
      onRefused: (doc, { body }) => {
        this.toasts.error(refusalMessage(body, `"${doc.displayTitle || doc.filePath}" could not be saved. Your edits are still in the pane.`));
      },
    });
    return saver;
  }

  private read({ filePath, scope, mountPoint }: Pick<ActiveDocument, 'filePath' | 'scope' | 'mountPoint'>) {
    return readDocumentContentForChat(this.chatId(), { filePath, scope, mountPoint });
  }

  /**
   * Read one open document again, and show the stored text if it differs from
   * what was last saved here. Nothing happens to a document with unsaved text,
   * nor to one that was typed in or saved while the answer was on its way: the
   * answer is then older than what is on the screen.
   */
  private async refresh(doc: ActiveDocument): Promise<void> {
    const saver = this.savers.get(doc.id);
    if (saver?.hasUnsavedEdits()) return;
    const before = saver?.savedContent;
    const data = await this.read(doc);
    this.panes.get(doc.id)?.();

    // Closed, or opened by another reading of the list, in the meantime.
    const now = this.savers.get(doc.id);
    if (saver && now !== saver) return;
    if (now && (now.hasUnsavedEdits() || (saver && now.savedContent !== before))) return;

    const fresh = data.content || '';
    const existing = this.entry(doc.id);
    if (existing && !data.viewer === !existing.document.viewer && fresh === now?.savedContent) {
      // The same text: no new editor for it.
      this.update(doc.id, (e) => ({ ...e, document: { ...e.document, mtime: data.mtime } }));
      return;
    }
    this.adopt({ ...(existing?.document ?? doc), content: fresh, mtime: data.mtime, viewer: data.viewer });
  }

  /**
   * Bring the open documents into step with the server's: close the ones it no
   * longer has open, open the ones it has, read the rest again.
   */
  private async reconcileOnce(): Promise<void> {
    try {
      const { documents } = await this.stableRead(() => fetchOpenDocumentRecords(this.chatId()));
      const serverIds = new Set(documents.map((record) => record.id));
      // Their unsaved edits are saved first (#261).
      const held = new Set(await this.dropServerClosed(this.entries().map((e) => e.document.id).filter((id) => !serverIds.has(id))));

      for (const record of documents) {
        // The path first, whatever is unsaved: a character may have moved the
        // file, and the next save must go where it is now.
        const { filePath, scope, mountPoint, mountPointName } = record;
        this.update(record.id, (e) => ({
          ...e,
          document: { ...e.document, filePath, scope, mountPoint, mountPointName, displayTitle: record.displayTitle || e.document.displayTitle },
        }));
        await this.refresh(this.entry(record.id)?.document ?? toActiveDocument(record));
      }

      const focused = this.focused();
      if (!focused || (!serverIds.has(focused) && !held.has(focused))) {
        this.focused.set(documents.length ? documents[documents.length - 1].id : null);
      }
    } catch (error) {
      console.error('[DocumentMode] Failed to reconcile open documents', { error: getErrorMessage(error) });
    }
  }

  /**
   * Take down panes the server has closed, writing each one's unsaved text
   * first (#261). A pane whose save the store refuses stays open with its
   * text; the ids of those are answered.
   */
  private async dropServerClosed(docIds: readonly string[]): Promise<string[]> {
    const held: string[] = [];
    for (const docId of docIds) {
      if (await this.settle(docId)) this.remove(docId);
      else held.push(docId);
    }
    if (held.length > 0) {
      console.warn('[DocumentMode] Kept server-closed documents open over refused saves', { held });
      this.toasts.error(this.heldMessage(held));
    }
    return held;
  }

  private async adoptMode(mode: DocumentMode): Promise<void> {
    this.mode.set(mode);
    if (mode !== 'normal') {
      await this.reconcile();
      return;
    }
    // The server closed the last document. A pane whose save is refused stays, and the mode with it.
    const held = await this.dropServerClosed(this.entries().map((e) => e.document.id));
    if (held.length > 0) {
      this.mode.set('split');
      this.focused.set(held[held.length - 1]);
    } else {
      this.focused.set(null);
    }
  }
}

/**
 * `run` one at a time. A call made while it runs gets one more run after it,
 * however many such calls there are, and every caller waits for the last run:
 * two reads of the server that overlap can answer in either order, and the
 * older answer would be applied over the newer.
 */
function coalesced(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await run();
        } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  };
}
