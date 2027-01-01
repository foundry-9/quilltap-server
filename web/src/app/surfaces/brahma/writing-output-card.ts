import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher';

import { triggerDownload } from '../../data/file-download';
import { copyToClipboard } from '../../ui/copy-to-clipboard';
import { mintDialogId } from '../../ui/dialog-focus';
import { Icon } from '../../ui/icon';
import { ThinkingBlock } from '../../ui/thinking-block';
import { ToastService } from '../../ui/toast.service';
import { DocumentDestinationDialog, type DocumentDestination } from '../library/document-destination-dialog';
import { MessageBody } from '../salon/message-body';
import { saveConsoleOutput } from './console-data';

const CANNOT_SAVE = 'The piece could not be saved';

/**
 * One finished piece of the Writing Assistant's, in a frame of its own: copied
 * as its stored Markdown, downloaded, filed in a document store, and shown as
 * its source as well as drawn. A piece still being written has no controls.
 */
@Component({
  selector: 'qt-writing-output-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentDestinationDialog, Icon, MessageBody, ThinkingBlock],
  host: { class: 'block' },
  template: `
    <div class="qt-console-output" [class.qt-console-output-draft]="draft()">
      @if (reasoning()) {
        <qt-thinking-block align="start" [content]="reasoning()" />
      }
      @if (draft()) {
        <div class="qt-console-output-toolbar">
          <span class="text-xs qt-text-secondary italic">Draft — still being set in type…</span>
        </div>
      } @else {
        <div class="qt-console-output-toolbar" role="toolbar" aria-label="Output controls">
          <button
            type="button"
            class="qt-chat-message-action-icon"
            [attr.aria-label]="clipboard.copied() ? 'Copied' : 'Copy the Markdown'"
            [attr.title]="clipboard.copied() ? 'Copied!' : 'Copy the Markdown'"
            (click)="clipboard.copy(content())"
          >
            <qt-icon [name]="clipboard.copied() ? 'check' : 'copy'" />
          </button>
          <button type="button" class="qt-chat-message-action-icon" [attr.aria-label]="'Download ' + filename()" [attr.title]="'Download ' + filename()" (click)="download()">
            <qt-icon name="download" />
          </button>
          <button
            type="button"
            class="qt-chat-message-action-icon"
            aria-label="Save to a document store"
            title="Save to a document store"
            [disabled]="!chatId() || !messageId()"
            (click)="openSave()"
          >
            <qt-icon name="folder-plus" />
          </button>
          <span class="flex-1"></span>
          <div class="qt-console-output-view" role="group" aria-label="View">
            <button type="button" [attr.aria-pressed]="!source()" [class.qt-console-output-view-on]="!source()" (click)="source.set(false)">Rendered</button>
            <button type="button" [attr.aria-pressed]="source()" [class.qt-console-output-view-on]="source()" (click)="source.set(true)">Source</button>
          </div>
        </div>
      }
      <div class="qt-console-output-body">
        @if (source() && !draft()) {
          <pre class="qt-console-output-source">{{ content() }}</pre>
        } @else {
          <qt-message-body [content]="content()" [streaming]="draft()" />
        }
      </div>
      @if (savedAddress()) {
        <div class="qt-console-output-saved text-xs qt-text-secondary"><qt-message-body [content]="'Saved to ' + savedAddress()" /></div>
      }
    </div>

    @if (saveOpen()) {
      <qt-document-destination-dialog
        mode="save"
        note="Choose a store, a folder and a name. The piece is filed exactly as the Source view shows it."
        overlayClass="qt-console-modal-layer"
        [subject]="wantedName()"
        [working]="saving()"
        [submitBlocked]="!saveName().trim() || conflict() !== null"
        (destinationChanged)="conflict.set(null)"
        (closed)="closeSave()"
        (submitted)="save($event, 'fail')"
      >
        <div class="mt-3">
          <label [attr.for]="nameId" class="qt-label block mb-1">File name</label>
          <input #name type="text" class="qt-input w-full" [id]="nameId" [value]="saveName()" [readOnly]="saving()" (input)="rename(name.value)" />
        </div>
        @if (conflict(); as there) {
          <div class="mt-3 flex flex-wrap items-center gap-2" role="alert">
            <span class="text-sm qt-text-destructive">{{ changedMeanwhile() ?? 'A file of that name already sits there.' }}</span>
            <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="saving()" (click)="save(there, 'overwrite')">Overwrite it</button>
            <span class="text-xs qt-text-secondary">or choose another name above.</span>
          </div>
        }
      </qt-document-destination-dialog>
    }
  `,
})
export class WritingOutputCard {
  readonly content = input.required<string>();
  /** The name offered: `<slug>.md`, `<slug>-2.md`, … */
  readonly filename = input.required<string>();
  readonly chatId = input<string | null>(null);
  readonly messageId = input<string | null>(null);
  /** DISPLAY ONLY. */
  readonly reasoning = input('');
  /** Still being written. */
  readonly draft = input(false);

  private readonly toasts = inject(ToastService);
  protected readonly nameId = mintDialogId();
  protected readonly clipboard = copyToClipboard();
  protected readonly source = signal(false);
  protected readonly saveOpen = signal(false);
  protected readonly saveName = signal('');
  protected readonly wantedName = computed(() => this.saveName().trim() || this.filename());
  protected readonly saving = signal(false);
  /** Where a file of that name already is: only there may it be written over. */
  protected readonly conflict = signal<DocumentDestination | null>(null);
  /** What the server says when that file was changed while it was being written over. */
  protected readonly changedMeanwhile = signal<string | null>(null);
  protected readonly savedAddress = signal<string | null>(null);

  protected download(): void {
    void triggerDownload(new Blob([this.content()], { type: 'text/markdown;charset=utf-8' }), this.filename());
  }

  protected openSave(): void {
    this.saveName.set(this.filename());
    this.conflict.set(null);
    this.saveOpen.set(true);
  }

  protected closeSave(): void {
    if (this.saving()) return;
    this.saveOpen.set(false);
    this.conflict.set(null);
  }

  protected rename(name: string): void {
    this.saveName.set(name);
    this.conflict.set(null);
  }

  protected async save(destination: DocumentDestination, onConflict: 'fail' | 'overwrite'): Promise<void> {
    const chatId = this.chatId();
    const messageId = this.messageId();
    if (!chatId || !messageId) return;
    this.saving.set(true);
    try {
      const { mountPointId, folder: folderPath } = destination;
      const saved = await saveConsoleOutput(chatId, { messageId, mountPointId, folderPath, filename: this.wantedName(), onConflict });
      this.saveOpen.set(false);
      this.conflict.set(null);
      this.savedAddress.set(saved.address || null);
      this.toasts.success(`Filed in ${saved.storeName}: ${saved.path}`);
    } catch (error) {
      if (error instanceof ApiFetchError && error.status === 409) {
        const { code } = (error.info ?? {}) as { code?: unknown };
        this.changedMeanwhile.set(code === 'CHANGED_ELSEWHERE' ? apiErrorMessage(error, CANNOT_SAVE) : null);
        this.conflict.set(destination);
      } else this.toasts.error(apiErrorMessage(error, CANNOT_SAVE));
    } finally {
      this.saving.set(false);
    }
  }
}
