import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
  type OnInit,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';

import type { ConsoleAttachments, PendingConsoleAttachment } from '../data/console-attachments';
import { Icon } from './icon';

/** Text to put in the composer; a new `nonce` replaces what is there. */
export interface ComposerSeed {
  text: string;
  nonce: number;
}

/**
 * Sends a message. `fileIds` is given only when attachments are enabled and
 * any are ready. Return a promise to hold the text and attachments until it
 * settles: they are cleared when it resolves true and kept when it resolves
 * false. While it is pending Send is off and the attachments given to it cannot
 * be removed; one added meanwhile can, and stays for the next message.
 */
export type ComposerSend = (content: string, fileIds?: string[]) => void | Promise<boolean>;

/** The tallest the box grows to, in pixels. */
const MAX_HEIGHT = 120;

/**
 * The simple message box of the help chats and the consoles: a textarea that
 * grows, and Send. No formatting toolbar, no tool palette.
 *
 * With `attachments` (the consoles): an attach button, paste of files and
 * images, drag and drop, and a row of pending chips above the box. Send waits
 * for every upload, and a message of attachments alone may be sent. Without
 * it the composer is the Help Chat's, which is text only.
 *
 * While a reply is being written (`running`), Stop takes the place of Send.
 *
 * @example
 * <qt-help-chat-composer [send]="send" placeholder="Ask a question..." />
 */
@Component({
  selector: 'qt-help-chat-composer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <ng-template #box>
      <textarea
        #field
        aria-label="Message"
        rows="1"
        class="qt-help-composer-input"
        style="min-height: 38px; max-height: 120px"
        [value]="text()"
        [placeholder]="placeholder()"
        [disabled]="disabled()"
        (input)="typed(field)"
        (keydown.enter)="entered($event)"
        (paste)="pasted($event)"
      ></textarea>
      @if (running()) {
        <button
          type="button"
          class="qt-help-composer-send"
          aria-label="Stop"
          [disabled]="stopping()"
          [attr.title]="stopping() ? 'Stopping…' : 'Stop the reply, keeping what has been written'"
          (click)="stopped.emit()"
        >
          <qt-icon name="stop" class="w-4 h-4" />
        </button>
      } @else {
        <button
          type="button"
          class="qt-help-composer-send"
          aria-label="Send"
          [disabled]="!canSend()"
          [attr.title]="attachments()?.uploading() ? 'Waiting for the attachments to finish uploading' : 'Send'"
          (click)="submit()"
        >
          <qt-icon name="send" class="w-4 h-4" />
        </button>
      }
    </ng-template>

    @if (attachments(); as files) {
      <div
        class="qt-console-composer"
        [class.qt-console-composer-dragover]="dragOver()"
        (dragover)="draggedOver($event)"
        (dragleave)="dragOver.set(false)"
        (drop)="dropped($event)"
      >
        @if (files.pending().length > 0) {
          <ul class="qt-console-attachment-row" aria-label="Attachments to send">
            @for (chip of files.pending(); track chip.key) {
              <li class="qt-console-attachment-chip" [class.qt-console-attachment-chip-error]="chip.status === 'error'">
                @if (chip.previewUrl) {
                  <img [src]="chip.previewUrl" alt="" class="qt-console-attachment-thumb" />
                } @else {
                  <qt-icon name="file" class="w-4 h-4 shrink-0" />
                }
                <span class="truncate" [attr.title]="chip.filename">{{ chip.filename }}</span>
                @if (chip.status === 'uploading') {
                  <span class="text-xs qt-text-secondary" aria-live="polite">Uploading…</span>
                }
                @if (chip.status === 'error') {
                  <span class="text-xs qt-text-destructive" role="alert">{{ chip.error }}</span>
                }
                <button
                  type="button"
                  class="qt-console-attachment-remove"
                  [attr.aria-label]="'Remove ' + chip.filename"
                  [disabled]="beingSent(chip)"
                  [attr.title]="beingSent(chip) ? 'Already on its way with your message' : null"
                  (click)="files.remove(chip.key)"
                >
                  <qt-icon name="close" class="w-3 h-3" />
                </button>
              </li>
            }
          </ul>
          @if (attachmentNote()) {
            <p class="qt-console-attachment-note" role="status">{{ attachmentNote() }}</p>
          }
        }
        <div class="qt-help-composer">
          <button type="button" class="qt-console-composer-attach" aria-label="Attach files" title="Attach files" [disabled]="disabled()" (click)="picker.click()">
            <qt-icon name="paperclip" class="w-4 h-4" />
          </button>
          <input #picker type="file" multiple class="hidden" aria-label="Attach files" aria-hidden="true" tabindex="-1" (change)="picked(picker)" />
          <ng-container [ngTemplateOutlet]="box" />
        </div>
      </div>
    } @else {
      <div class="qt-help-composer"><ng-container [ngTemplateOutlet]="box" /></div>
    }
  `,
})
export class HelpChatComposer implements OnInit {
  readonly send = input.required<ComposerSend>();
  readonly disabled = input(false);
  /** A reply is being written: Stop is offered in place of Send. */
  readonly running = input(false);
  /** Stop has been pressed and the reply has not yet ended. */
  readonly stopping = input(false);
  readonly placeholder = input('Ask a question...');
  /** Enable attachments (attach, paste, drop, chips). Absent: no attachments. */
  readonly attachments = input<ConsoleAttachments>();
  /**
   * Text to put in the composer, for the author to read and send. A new
   * `nonce` replaces what is there; the same one does nothing.
   */
  readonly seed = input<ComposerSeed | null>(null);
  /** Text to start with when the composer is drawn (a kept draft); a `seed` wins. */
  readonly initialText = input('');
  /** One line shown under the chips while there are any (where a picture will go). */
  readonly attachmentNote = input<string | null>(null);

  /** The composer's text after every change, including the clear on send. */
  readonly textChanged = output<string>();
  /** Stop was pressed. */
  readonly stopped = output<void>();

  private readonly field = viewChild<ElementRef<HTMLTextAreaElement>>('field');
  private readonly seedNonce = computed(() => this.seed()?.nonce ?? null);
  protected readonly text = linkedSignal<number | null, string>({
    source: this.seedNonce,
    computation: (nonce, previous) => (nonce === null ? (previous?.value ?? '') : (untracked(this.seed)?.text ?? '')),
  });
  protected readonly dragOver = signal(false);
  /** A Send whose outcome decides whether the text stays. */
  private readonly holding = signal(false);
  /** The attachments that Send was given: its message names them, so they are not to be discarded. */
  private readonly sendingIds = signal<ReadonlySet<string>>(new Set());
  protected readonly canSend = computed(() => {
    const files = this.attachments();
    if (this.disabled() || this.holding() || files?.uploading()) return false;
    return this.text().trim().length > 0 || (files?.readyIds().length ?? 0) > 0;
  });

  constructor() {
    // Bring a seeded message into view: grow the box to fit and put the caret at its end.
    afterRenderEffect(() => {
      if (this.seedNonce() === null) return;
      const field = this.field()?.nativeElement;
      if (!field) return;
      untracked(() => {
        // Written here too: words that come straight back after a send are the bound value of before, so they would not be drawn.
        field.value = this.text();
        this.fit(field);
        field.focus();
        field.setSelectionRange(field.value.length, field.value.length);
        this.textChanged.emit(field.value);
      });
    });
  }

  ngOnInit(): void {
    if (!this.seed() && this.initialText()) this.text.set(this.initialText());
  }

  /** Put the keyboard in the box. */
  focus(): void {
    this.field()?.nativeElement.focus();
  }

  protected submit(): void {
    if (!this.canSend()) return;
    const content = this.text().trim();
    const ids = this.attachments()?.readyIds() ?? [];
    const outcome = ids.length > 0 ? this.send()(content, ids) : this.send()(content);
    if (!outcome) {
      this.clear(ids);
      return;
    }
    this.holding.set(true);
    this.sendingIds.set(new Set(ids));
    void outcome
      .then((sent) => {
        if (sent) this.clear(ids);
      })
      .finally(() => {
        this.holding.set(false);
        this.sendingIds.set(new Set());
      });
  }

  protected beingSent(chip: PendingConsoleAttachment): boolean {
    return chip.id !== null && this.sendingIds().has(chip.id);
  }

  protected typed(field: HTMLTextAreaElement): void {
    this.text.set(field.value);
    this.textChanged.emit(field.value);
    this.fit(field);
  }

  protected entered(event: Event): void {
    if ((event as KeyboardEvent).shiftKey) return;
    event.preventDefault();
    this.submit();
  }

  protected picked(picker: HTMLInputElement): void {
    const files = Array.from(picker.files ?? []);
    if (files.length > 0) this.attachments()?.addFiles(files);
    picker.value = '';
  }

  protected pasted(event: ClipboardEvent): void {
    const files = Array.from(event.clipboardData?.files ?? []);
    const attachments = this.attachments();
    if (!attachments || files.length === 0) return;
    event.preventDefault();
    attachments.addFiles(files);
  }

  protected draggedOver(event: DragEvent): void {
    if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return;
    event.preventDefault();
    this.dragOver.set(true);
  }

  protected dropped(event: DragEvent): void {
    event.preventDefault();
    this.dragOver.set(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) this.attachments()?.addFiles(files);
  }

  private clear(sentIds: readonly string[]): void {
    if (sentIds.length > 0) this.attachments()?.clearAfterSend(sentIds);
    this.text.set('');
    this.textChanged.emit('');
    const field = this.field()?.nativeElement;
    if (!field) return;
    // Written here too: a send in the same turn as the last keystroke leaves the bound value unchanged, so it would not be drawn.
    field.value = '';
    field.style.height = 'auto';
  }

  private fit(field: HTMLTextAreaElement): void {
    field.style.height = 'auto';
    field.style.height = `${Math.min(field.scrollHeight, MAX_HEIGHT)}px`;
  }
}
