import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal, untracked, viewChild } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { CONFLICT_HELD_MESSAGE, CONFLICT_UNSETTLED_MESSAGE, conflictCopiedMessage, type ConflictChoice } from '@/lib/ui/document-mode/document-conflict';
import { UNSAVED_EDITS_MESSAGE, type ActiveDocument } from '@/lib/ui/document-mode/document-mode';
import { DocumentSaver, documentWriteOutcome, refusalMessage } from '@/lib/ui/document-mode/document-saver';
import { postDocumentsAction, responseError } from '@/lib/ui/document-mode/standalone-document-api';
import { entityTabTitle } from '@/lib/workspace/tab-meta';
import type { DocumentStandaloneTabPayload } from '@/lib/workspace/types';

import { ToastService } from '../../ui/toast.service';
import { WorkspaceTabRef, injectCloseSelfTab, tabCloseGuard, tabTitle } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { DocumentPane, type DocumentEdit } from '../document/document-pane';
import { DocumentViewerPane } from '../document/document-viewer-pane';

/** What `open-document` answers with. */
interface OpenedDocument {
  document: Pick<ActiveDocument, 'filePath' | 'scope' | 'mountPoint' | 'mountPointName'> & { displayTitle?: string };
  content?: string;
  mtime?: number;
  viewer?: ActiveDocument['viewer'];
}

/** The fields that say which file a request is about. */
function fileOf({ filePath, scope, mountPoint }: ActiveDocument) {
  return { filePath, scope, mountPoint: mountPoint ?? undefined };
}

/**
 * A document in a tab of its own, with no chat: the port of
 * `StandaloneDocumentView` (`components/workspace/StandaloneDocumentView.tsx`).
 * It is bound to `/api/v1/documents`; no chat is told of the open or of any
 * save, and the tab's payload is the only record of it.
 *
 * It saves through the same machine as a chat's documents (`DocumentSaver`),
 * and closing the tab saves first and stays open if the store refuses.
 */
@Component({
  selector: 'qt-standalone-document-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentPane, DocumentViewerPane],
  host: { class: 'contents' },
  template: `
    @if (loadError(); as message) {
      <div class="flex flex-col items-center justify-center h-full gap-3 p-8 text-center">
        <p class="qt-text-primary font-medium">This document could not be opened.</p>
        <p class="qt-text-secondary text-sm max-w-md">{{ message }}</p>
        <button type="button" class="qt-button-secondary px-3 py-1.5 rounded-md text-sm" (click)="closeSelf()">Close tab</button>
      </div>
    } @else if (!doc()) {
      <div class="flex items-center justify-center h-full">
        <p class="qt-text-muted text-sm">Fetching the manuscript…</p>
      </div>
    } @else if (doc()!.viewer; as viewer) {
      <!-- An image, a PDF, a .docx…: shown, not edited. -->
      <qt-document-viewer-pane [displayTitle]="doc()!.displayTitle" [viewer]="viewer" (closeAsked)="close()" />
    } @else {
      <qt-document-pane
        [document]="doc()!"
        [isDirty]="isDirty()"
        [isSaving]="isSaving()"
        [inConflict]="inConflict()"
        [contentVersion]="contentVersion()"
        [baselineContent]="baseline()"
        [scrollPositions]="scrollPositions"
        (edited)="onEdit($event)"
        (blurred)="saver.flush()"
        (conflictResolved)="resolveConflict($event)"
        (closeAsked)="close()"
        (deleteAsked)="delete()"
        (renameAsked)="rename($event)"
      />
    }
  `,
})
export class StandaloneDocumentView {
  private readonly tab = inject(WorkspaceTabRef).tab;
  private readonly workspace = inject(WorkspaceService);
  private readonly toasts = inject(ToastService);
  protected readonly closeSelf = injectCloseSelfTab();

  protected readonly doc = signal<ActiveDocument | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly isDirty = signal(false);
  protected readonly isSaving = signal(false);
  protected readonly inConflict = signal(false);
  protected readonly contentVersion = signal(0);
  /** The text at the open or the last save. */
  protected readonly baseline = signal('');
  protected readonly scrollPositions = new Map<string, number>();
  private readonly pane = viewChild(DocumentPane);

  protected readonly saver = new DocumentSaver<ActiveDocument, { mtime?: number }>();
  /** A rename under way: a write waits for it and goes to the new path. */
  private renaming: Promise<void> | null = null;

  constructor() {
    this.saver.configure({
      logPrefix: '[StandaloneDocument]',
      current: () => this.doc(),
      write: async (doc, { content, mtime, keepalive, copyPath }) => {
        await this.renaming;
        const file = fileOf(this.doc() ?? doc);
        return documentWriteOutcome(
          await postDocumentsAction('write-document', { ...file, filePath: copyPath ?? file.filePath, createOnly: copyPath !== undefined || undefined, content, mtime }, keepalive),
        );
      },
      read: async (doc) => {
        const response = await postDocumentsAction('read-document', fileOf(doc));
        return response.ok ? response.json() : null;
      },
      setSaving: (saving) => this.isSaving.set(saving),
      onSaved: (content, { mtime }, stillDirty) => {
        this.baseline.set(content);
        this.isDirty.set(stillDirty);
        this.doc.update((doc) => doc && { ...doc, mtime });
      },
      onConflict: (doc, latest, hadLocalEdits) => {
        // With nothing unsaved the stored text is taken; otherwise the unsaved
        // text stays and only the store's time moves, so the next save lands.
        if (!hadLocalEdits) this.adopt({ ...doc, content: latest.content || '', mtime: latest.mtime });
        else this.doc.update((current) => current && { ...current, mtime: latest.mtime });
      },
      setConflict: (inConflict) => this.inConflict.set(inConflict),
      onCopied: (copyPath) => this.toasts.success(conflictCopiedMessage(copyPath)),
      onRefused: (doc, { body }) =>
        this.toasts.error(refusalMessage(body, `"${doc.filePath}" could not be saved. Your edits are still in the pane.`)),
    });

    const title = computed(() => this.doc()?.displayTitle);
    tabTitle(() => (title() ? entityTabTitle('document-standalone', title()) : null));
    // The strip's cross, Delete and the close chord ask this first (#222).
    tabCloseGuard(() => this.settleBeforeClose());
    inject(DestroyRef).onDestroy(() => this.saver.dispose());

    void this.open();
  }

  private payload(): DocumentStandaloneTabPayload {
    return untracked(this.tab).payload as DocumentStandaloneTabPayload;
  }

  /** Open the document, or make it, once: the view is kept while its tab is open. */
  private async open(): Promise<void> {
    const payload = this.payload();
    try {
      const response = await postDocumentsAction('open-document', {
        filePath: payload.filePath,
        title: payload.displayTitle,
        scope: payload.scope,
        mountPoint: payload.mountPoint ?? undefined,
        targetFolder: payload.targetFolder,
      });
      if (!response.ok) throw new Error(await responseError(response, "Couldn't open document."));
      const { document, content, mtime, viewer } = (await response.json()) as OpenedDocument;
      const displayTitle = document.displayTitle || document.filePath;
      this.adopt({
        id: payload.docKey,
        filePath: document.filePath,
        scope: document.scope,
        mountPoint: document.mountPoint,
        mountPointName: document.mountPointName ?? null,
        displayTitle,
        content: content || '',
        mtime,
        ...(viewer ? { viewer } : {}),
      });
      this.refreshTab(document.filePath, displayTitle, document.mountPoint);
    } catch (error) {
      const message = getErrorMessage(error);
      console.warn('[StandaloneDocument] Failed to open document', { message });
      this.loadError.set(message);
    }
  }

  /** Take `next` as the document's text: what the pane shows, and what is saved. */
  private adopt(next: ActiveDocument): void {
    // The Angular editor reports no re-reading of a loaded text, so there is none to absorb.
    this.saver.reset(next.content, false);
    this.baseline.set(next.content);
    this.isDirty.set(false);
    this.doc.set(next);
    this.contentVersion.update((version) => version + 1);
  }

  /**
   * Write what the tab shows into its payload, so that a reload opens the real
   * file: a blank document gets the path the server chose instead of another
   * blank, and a store is kept by its id, which outlives a rename.
   */
  private refreshTab(filePath: string, displayTitle: string, mountPoint?: string | null, focus = false): void {
    this.workspace.openTab(
      'document-standalone',
      { ...this.payload(), filePath, displayTitle, ...(mountPoint ? { mountPoint } : {}) } satisfies DocumentStandaloneTabPayload,
      { focus },
    );
  }

  protected onEdit({ content, version }: DocumentEdit): void {
    if (version !== this.contentVersion()) return;
    this.doc.update((doc) => doc && { ...doc, content });
    this.isDirty.set(this.saver.change(content, 'source') === 'dirty');
  }

  /** Save what is unsaved. False, with the Librarian's word, when the store refuses it. */
  private async settle(): Promise<boolean> {
    this.pane()?.flushPending();
    this.saver.cancelAutosave();
    if (this.saver.hasUnsavedEdits() && !(await this.saver.save())) {
      this.toasts.error(this.saver.inConflict ? CONFLICT_HELD_MESSAGE : UNSAVED_EDITS_MESSAGE);
      return false;
    }
    return true;
  }

  protected async close(): Promise<void> {
    if (await this.settleBeforeClose()) this.closeSelf();
  }

  private async settleBeforeClose(): Promise<boolean> {
    if (await this.settle()) return true;
    const held = this.doc();
    // The pane asks which version to keep: bring it to where it can be answered.
    if (held && this.saver.inConflict) this.refreshTab(held.filePath, held.displayTitle, held.mountPoint, true);
    return false;
  }

  protected async resolveConflict(choice: ConflictChoice): Promise<void> {
    const settled = await this.saver.resolveConflict(choice);
    if (!settled && choice !== 'mine') this.toasts.error(CONFLICT_UNSETTLED_MESSAGE);
  }

  protected async rename(newTitle: string): Promise<void> {
    const current = this.doc();
    const title = newTitle.trim();
    if (!current || !title || title === current.displayTitle) return;
    // Never rename over edits the store refused: the text stays in the pane.
    if (!(await this.settle())) return;
    this.renaming = this.sendRename(current, title);
    await this.renaming;
    this.renaming = null;
  }

  private async sendRename(current: ActiveDocument, newTitle: string): Promise<void> {
    try {
      const response = await postDocumentsAction('rename-document', { ...fileOf(current), newTitle });
      if (!response.ok) {
        this.toasts.error(await responseError(response, "Couldn't rename document."));
        return;
      }
      const { document } = (await response.json()) as OpenedDocument;
      const { filePath } = document;
      const displayTitle = document.displayTitle || filePath;
      // The place in the text goes with the file to its new path.
      const place = this.scrollPositions.get(current.filePath);
      if (place !== undefined) this.scrollPositions.set(filePath, place);
      this.doc.update((doc) => doc && { ...doc, filePath, displayTitle });
      this.refreshTab(filePath, displayTitle);
    } catch (error) {
      console.error('[StandaloneDocument] Failed to rename document', { error: getErrorMessage(error) });
    }
  }

  protected async delete(): Promise<void> {
    const current = this.doc();
    if (!current) return;
    this.saver.cancelAutosave();
    try {
      const response = await postDocumentsAction('delete-document', fileOf(current));
      if (!response.ok) {
        this.toasts.error(await responseError(response, "Couldn't delete document."));
        return;
      }
      this.closeSelf();
    } catch (error) {
      console.error('[StandaloneDocument] Failed to delete document', { error: getErrorMessage(error) });
    }
  }
}
