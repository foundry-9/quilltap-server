import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import type { Message } from '@/lib/ui/salon/types';
import { formatBytes } from '@/lib/utils/format-bytes';

import { cancelCourierTurn, resolveCourierTurn } from '../../data/salon-staff';
import { copyToClipboard } from '../../ui/copy-to-clipboard';
import { ToastService } from '../../ui/toast.service';
import { SalonSession } from '../salon/salon-session';
import { CourierReplies } from './courier-replies';

/**
 * A turn the operator carries to another client by hand: the prompt to copy,
 * the files to take with it, and a field for the reply.
 */
@Component({
  selector: 'qt-courier-bubble',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-courier-bubble">
      <div class="qt-courier-bubble-header">
        <span class="qt-courier-bubble-title"
          >✉ {{ characterName() }} — awaiting carrier
          @if (fullPrompt()) {
            <span class="qt-courier-bubble-mode-badge">{{ showFull() ? 'full context' : 'delta' }}</span>
          }
        </span>
        <span class="qt-courier-bubble-hint">{{
          fullPrompt() && !showFull()
            ? 'Showing only what is new since the last reply. If your LLM client has lost the earlier conversation, switch to full context below.'
            : 'Copy the bundle below, paste it into your LLM, then paste the reply back here.'
        }}</span>
      </div>

      <div class="qt-courier-bubble-prompt">
        <div class="qt-courier-bubble-prompt-toolbar">
          @if (fullPrompt()) {
            <button
              type="button"
              class="qt-button qt-button-secondary qt-button-sm"
              [title]="showFull() ? 'Back to the delta-only bundle' : 'Show the full-context bundle instead'"
              (click)="showFull.set(!showFull())"
            >
              {{ showFull() ? '↩ Use delta' : '↧ Use full context' }}
            </button>
          }
          <button
            type="button"
            class="qt-button qt-button-sm"
            [class]="copied() ? 'qt-button-success' : 'qt-button-primary'"
            title="Copy the prompt to your clipboard"
            (click)="copy()"
          >
            {{ copied() ? '✓ Copied' : '📋 Copy prompt' }}
          </button>
        </div>
        <pre class="qt-courier-bubble-prompt-body">{{ prompt() }}</pre>
      </div>

      @if (message().pendingExternalAttachments?.length) {
        <div class="qt-courier-bubble-attachments">
          <div class="qt-courier-bubble-attachments-label">Referenced attachments — download and re-upload in your destination client:</div>
          <ul class="qt-courier-bubble-attachments-list">
            @for (file of message().pendingExternalAttachments; track file.fileId) {
              <li>
                <a class="qt-link" [href]="file.downloadUrl" [attr.download]="file.filename">{{ file.filename }}</a>
                <span class="qt-courier-bubble-attachment-meta">{{ file.mimeType }}, {{ sizeOf(file.sizeBytes) }}</span>
              </li>
            }
          </ul>
        </div>
      }

      <div class="qt-courier-bubble-paste">
        <label class="qt-courier-bubble-paste-label" [attr.for]="'courier-paste-' + message().id">Paste the reply from your LLM:</label>
        <textarea
          #field
          class="qt-textarea qt-courier-bubble-textarea"
          rows="8"
          [id]="'courier-paste-' + message().id"
          [value]="reply()"
          placeholder="{{ characterName() }}'s response, exactly as your LLM returned it…"
          [disabled]="busy() !== null"
          (input)="replies.keep(message().id, field.value)"
        ></textarea>
      </div>

      @if (error(); as reason) {
        <div class="qt-courier-bubble-error">{{ reason }}</div>
      }

      <div class="qt-courier-bubble-actions">
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" [disabled]="busy() !== null" (click)="cancel()">
          {{ busy() === 'cancelling' ? 'Cancelling…' : 'Cancel turn' }}
        </button>
        <button type="button" class="qt-button qt-button-primary qt-button-sm" [disabled]="busy() !== null || !reply().trim()" (click)="submit()">
          {{ busy() === 'submitting' ? 'Submitting…' : 'Submit reply' }}
        </button>
      </div>
    </div>
  `,
})
export class CourierBubble {
  readonly message = input.required<Message>();
  readonly characterName = input.required<string>();

  private readonly session = inject(SalonSession);
  protected readonly replies = inject(CourierReplies);
  private readonly clipboard = copyToClipboard();
  private readonly toasts = inject(ToastService);
  protected readonly sizeOf = formatBytes;

  protected readonly fullPrompt = computed(() => this.message().pendingExternalPromptFull || null);
  protected readonly showFull = signal(false);
  protected readonly prompt = computed(() => (this.showFull() && this.fullPrompt()) || this.message().pendingExternalPrompt || '');
  protected readonly reply = computed(() => this.replies.of(this.message().id));
  protected readonly busy = signal<'submitting' | 'cancelling' | null>(null);
  protected readonly error = signal<string | null>(null);
  /** The prompt last copied: the button says so only of the one on screen. */
  private readonly copiedPrompt = signal<string | null>(null);
  protected readonly copied = computed(() => this.clipboard.copied() && this.copiedPrompt() === this.prompt());

  protected async copy(): Promise<void> {
    const prompt = this.prompt();
    if (await this.clipboard.copy(prompt)) this.copiedPrompt.set(prompt);
    else this.error.set("Couldn't reach the clipboard. Select the prompt and copy it by hand.");
  }

  protected async submit(): Promise<void> {
    const text = this.reply().trim();
    if (!text) return;
    await this.settle('submitting', "Couldn't dispatch the reply", async () => {
      const { cutAt } = await resolveCourierTurn(this.session.chatId(), this.message().id, text);
      if (cutAt) this.sayItWasCut(cutAt);
    });
  }

  /**
   * The bubble goes once the reply is filed, so the notice is a toast. It stays
   * until it is closed: what was cut is kept nowhere.
   */
  private sayItWasCut(at: string): void {
    this.toasts.warning(
      `The carrier's reply went on to speak for ${at}, so it has been filed only as far as that line. What followed was not kept; should you want it, edit the message.`,
      { duration: 'sticky' },
    );
  }

  protected async cancel(): Promise<void> {
    await this.settle('cancelling', "Couldn't cancel the turn", () => cancelCourierTurn(this.session.chatId(), this.message().id));
  }

  private async settle(as: 'submitting' | 'cancelling', failure: string, ask: () => Promise<unknown>): Promise<void> {
    const { id } = this.message();
    this.error.set(null);
    this.busy.set(as);
    try {
      await ask();
      this.replies.keep(id, '');
      void this.session.data.fetchChat();
    } catch (err) {
      this.error.set(`${failure}: ${apiErrorMessage(err, 'the server did not answer')}`);
    } finally {
      this.busy.set(null);
    }
  }
}
