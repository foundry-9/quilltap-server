import { ChangeDetectionStrategy, Component, DestroyRef, Directive, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';

import type { OpenDocEntry } from '@/lib/ui/document-mode/document-mode';
import { documentPaneFor, findTabByIdentity } from '@/lib/workspace/child-tabs';
import { entityTabTitle } from '@/lib/workspace/tab-meta';

import { DialogPaneForTab } from '../../ui/dialog-layer';
import { WorkspacePortals, injectWorkspaceTabId, portalKey, tabCloseGuard } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { ChatDocuments } from './chat-documents';
import { DocumentPane } from './document-pane';
import { DocumentViewerPane } from './document-viewer-pane';

/**
 * One of a chat's open documents, bound to its pane: the port of
 * `DocumentPaneBinding` (`app/salon/[id]/components/DocumentPaneBinding.tsx`).
 * A file shown read-only gets the viewer in place of the editor.
 */
@Component({
  selector: 'qt-chat-document-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentPane, DocumentViewerPane],
  host: { class: 'contents' },
  template: `
    @let doc = entry().document;
    @if (doc.viewer; as viewer) {
      <qt-document-viewer-pane [displayTitle]="doc.displayTitle" [viewer]="viewer" (closeAsked)="docs.closeDocument(doc.id)" />
    } @else {
      <qt-document-pane
        [document]="doc"
        [isDirty]="entry().isDirty"
        [isSaving]="entry().isSaving"
        [inConflict]="entry().inConflict"
        [contentVersion]="entry().contentVersion"
        [baselineContent]="baseline()"
        [scrollPositions]="docs.scrollPositions"
        [roleplayTemplateId]="roleplayTemplateId()"
        [attentionTop]="entry().attentionTop"
        [focusRequest]="entry().focusRequest"
        (edited)="docs.change(doc.id, $event)"
        (blurred)="docs.flushSave(doc.id)"
        (conflictResolved)="docs.resolveConflict(doc.id, $event)"
        (closeAsked)="docs.closeDocument(doc.id)"
        (deleteAsked)="docs.deleteDocument(doc.id)"
        (renameAsked)="docs.renameDocument(doc.id, $event)"
        (focusResolved)="docs.setDocAttentionTop(doc.id, $event)"
        (focusProcessed)="docs.clearDocFocusRequest(doc.id)"
      />
    }
  `,
})
export class ChatDocumentPane {
  readonly entry = input.required<OpenDocEntry>();
  readonly roleplayTemplateId = input<string | null | undefined>(null);

  protected readonly docs = inject(ChatDocuments);
  private readonly pane = viewChild(DocumentPane);
  // The saver is not a signal; the entry changes at every load and save.
  protected readonly baseline = computed(() => this.docs.baselineContent(this.entry().document.id));

  constructor() {
    const docId = computed(() => this.entry().document.id);
    effect((onCleanup) => {
      const pane = this.pane();
      if (pane) onCleanup(this.docs.registerPane(docId(), () => pane.flushPending()));
    });
  }
}

/** Draws the element it is on inside another one, for as long as it lives. */
@Directive({ selector: '[qtDrawnIn]' })
export class DrawnIn {
  readonly target = input.required<HTMLElement>({ alias: 'qtDrawnIn' });

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    effect(() => {
      const target = this.target();
      if (element.parentElement !== target) target.append(element);
    });
    inject(DestroyRef).onDestroy(() => element.remove());
  }
}

/**
 * A chat's open documents, each in a workspace tab of its own: the documents'
 * half of `SalonModePanes` (`app/salon/[id]/components/SalonModePanes.tsx`).
 * The Salon's view mounts it once, inside the element that provides
 * `ChatDocuments`, beside the chat:
 *
 * ```html
 * <qt-chat-document-panes [chatId]="chatId()" [roleplayTemplateId]="chat()?.roleplayTemplateId" />
 * ```
 *
 * It opens a tab for each open document, in the pane opposite the chat's,
 * names it, and closes it with the document; closing the tab closes the
 * document. The editors belong to this component and are only drawn in those
 * tabs (`qt-tab-portal-host`), so they outlive a tab moved from one pane to
 * the other.
 */
@Component({
  selector: 'qt-chat-document-panes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatDocumentPane, DialogPaneForTab, DrawnIn],
  host: { class: 'contents' },
  template: `
    @for (pane of panes(); track pane.docId) {
      @if (pane.node; as node) {
        <div class="qt-salon-portaled-pane" [qtDrawnIn]="node" [qtDialogPaneForTab]="pane.tabId">
          <qt-chat-document-pane [entry]="pane.entry" [roleplayTemplateId]="roleplayTemplateId()" />
        </div>
      }
    }
  `,
})
export class ChatDocumentPanes {
  readonly chatId = input.required<string>();
  readonly roleplayTemplateId = input<string | null | undefined>(null);

  private readonly docs = inject(ChatDocuments);
  private readonly workspace = inject(WorkspaceService);
  private readonly portals = inject(WorkspacePortals);
  private readonly chatTabId = injectWorkspaceTabId();
  /** The tab this view opened, or found open, for each document. */
  private readonly tabs = new Map<string, string>();
  /** Documents whose tab was closed and whose own close is not yet settled. */
  private readonly closing = signal<ReadonlySet<string>>(new Set());

  protected readonly panes = computed(() => {
    const nodes = this.portals.nodes();
    const tabs = this.workspace.state().tabs;
    const chatId = this.chatId();
    return this.docs.openDocs().map((entry) => {
      const docId = entry.document.id;
      return {
        docId,
        entry,
        node: nodes[portalKey('document', chatId, docId)] ?? null,
        tabId: findTabByIdentity(tabs, 'document', { chatId, chatDocumentId: docId }),
      };
    });
  });

  constructor() {
    // Closing the chat's own tab takes its documents down with it.
    // One held open (a refused save, a version yet to be chosen) holds the
    // chat, and its tab comes forward.
    tabCloseGuard(async () => {
      const held = await this.docs.settleAll();
      if (held === null) return true;
      const displayTitle = this.docs.openDocs().find(({ document }) => document.id === held)?.document.displayTitle;
      this.workspace.openTab('document', { chatId: this.chatId(), chatDocumentId: held, displayTitle });
      return false;
    });
    effect(() => {
      const { tabs } = this.workspace.state();
      const documents = this.docs.openDocs().map(({ document: { id, displayTitle } }) => ({ id, displayTitle }));
      const closing = this.closing();
      const chatId = this.chatId();
      untracked(() => this.keepTabs(tabs, documents, closing, chatId));
    });
  }

  private keepTabs(
    tabs: Readonly<Record<string, unknown>>,
    documents: readonly { id: string; displayTitle: string }[],
    closing: ReadonlySet<string>,
    chatId: string,
  ): void {
    const { chatTabId, workspace } = this;
    if (!chatTabId) return;
    const open = new Set(documents.map(({ id }) => id));

    // A tab that is gone was closed by the person: its document closes too. If
    // the store refuses what it holds unsaved, it stays open and gets its tab back.
    const closed = [...this.tabs].filter(([, tabId]) => !tabs[tabId]).map(([docId]) => docId);
    for (const docId of closed) {
      this.tabs.delete(docId);
      if (open.has(docId)) this.closeDocument(docId);
    }

    for (const { id, displayTitle } of documents) {
      if (closing.has(id) || closed.includes(id)) continue;
      if (!this.tabs.has(id)) {
        const payload = { chatId, chatDocumentId: id, displayTitle };
        // A tab the restored layout already holds is taken as it is, without
        // bringing it forward; a document just opened gets one opposite the chat.
        const state = workspace.state();
        const tabId =
          findTabByIdentity(state.tabs, 'document', payload) ??
          workspace.openTab('document', payload, { parentTabId: chatTabId, pane: documentPaneFor(state, chatTabId) });
        this.tabs.set(id, tabId);
      }
      workspace.setTabTitle(this.tabs.get(id)!, entityTabTitle('document', displayTitle));
    }

    for (const [docId, tabId] of [...this.tabs]) {
      if (open.has(docId)) continue;
      this.tabs.delete(docId);
      if (tabs[tabId]) workspace.closeTab(tabId);
    }
  }

  private closeDocument(docId: string): void {
    this.closing.update((ids) => new Set(ids).add(docId));
    void this.docs.closeDocument(docId).finally(() => {
      this.closing.update((ids) => new Set([...ids].filter((id) => id !== docId)));
    });
  }
}
