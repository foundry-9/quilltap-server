import { ChangeDetectionStrategy, Component, computed, effect, inject, input } from '@angular/core';
import type { LexicalEditor } from 'lexical';

import { FormattingToolbar } from '../../ui/formatting-toolbar';
import type { PickedDocument } from '../../workspace/doors';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { ChatDocuments } from './chat-documents';
import { DocumentPickerModal } from './document-picker-modal';
import { FileConflictDialog } from './file-conflict-dialog';

/** The formatting toolbar over the composer, in the Salon's `formatting-toolbar` slot. */
@Component({
  selector: 'qt-salon-formatting-toolbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormattingToolbar],
  host: { class: 'contents' },
  template: `
    <qt-formatting-toolbar
      [editor]="editor()"
      [disabled]="disabled()"
      [roleplayTemplateId]="session.chat()?.roleplayTemplateId"
      [narrationDelimiters]="narration()"
      [showSource]="session.composer.showSource()"
      [sourceTextarea]="source()"
      sourceToggle
      (sourceChanged)="session.composer.sourceEdited($event)"
      (sourceToggled)="session.composer.toggleSource()"
    />
  `,
})
export class SalonFormattingToolbar {
  readonly disabled = input(false);
  readonly editor = input<LexicalEditor | null>(null);
  readonly source = input<HTMLTextAreaElement | null>(null);

  protected readonly session = inject(SalonSession);
  protected readonly narration = computed(() => this.session.template()?.narrationDelimiters);
}

/** Choosing a document to open beside the chat: `SalonDialogs.open('document-picker')`. */
@Component({
  selector: 'qt-salon-document-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentPickerModal],
  host: { class: 'contents' },
  template: `
    <qt-document-picker-modal
      [chatId]="session.chatId()"
      [projectId]="session.chat()?.projectId"
      [projectName]="session.chat()?.projectName"
      (picked)="open($event)"
      (closed)="dialog.close()"
    />
  `,
})
export class SalonDocumentPicker {
  protected readonly session = inject(SalonSession);
  protected readonly dialog = inject(SalonDialogRef);
  private readonly docs = inject(ChatDocuments);

  protected open(picked: PickedDocument): void {
    void this.docs.openDocument(picked);
    this.dialog.close();
  }
}

/** What to do with an attached file the server already has: opened while `ComposerState.conflict` is set. */
@Component({
  selector: 'qt-salon-file-conflict',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FileConflictDialog],
  host: { class: 'contents' },
  template: `
    @if (composer.conflict(); as conflict) {
      <qt-file-conflict-dialog
        [conflict]="conflict"
        [resolving]="composer.resolvingConflict()"
        (resolved)="composer.resolveConflict($event)"
        (closed)="composer.cancelConflict()"
      />
    }
  `,
})
export class SalonFileConflict {
  protected readonly composer = inject(SalonSession).composer;

  constructor() {
    const dialog = inject(SalonDialogRef);
    effect(() => {
      if (!this.composer.conflict()) dialog.close();
    });
  }
}
