import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { isProvisionalMessage } from '@/lib/ui/salon/transcript-reconcile';
import type { Message } from '@/lib/ui/salon/types';

import { Icon } from '../../ui/icon';
import { Tooltip } from '../../ui/tooltip';
import { SalonSession } from '../salon/salon-session';
import { SalonLlmLogs } from './llm-logs';
import { SceneCloses } from './scene-closes';

/**
 * A line's buttons for closing the scene there, dismissing what came before
 * it, and looking at the model calls behind it (the Salon's `line-actions`
 * slot): this lane's part of `MessageActionBar`.
 */
@Component({
  selector: 'qt-line-actions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, Tooltip],
  host: { class: 'contents' },
  template: `
    @if (closable()) {
      <qt-tooltip content="Close the scene through here">
        <button type="button" [class]="button" aria-label="Close the scene through here" [disabled]="unsaved()" (click)="closes.closeThrough(message().id)">
          <qt-icon name="book" />
        </button>
      </qt-tooltip>
      <qt-tooltip content="Dismiss everything before here">
        <button type="button" [class]="button" aria-label="Dismiss everything before here" [disabled]="unsaved()" (click)="closes.dismissBefore(message().id)">
          <qt-icon name="eye-off" />
        </button>
      </qt-tooltip>
    }
    @if (hasLogs()) {
      <qt-tooltip content="View LLM request/response logs">
        <button type="button" class="qt-chat-message-action-icon" aria-label="View LLM request/response logs" (click)="llm.inspect(message().id)">
          <qt-icon name="cpu" />
        </button>
      </qt-tooltip>
    }
  `,
})
export class LineActions {
  readonly message = input.required<Message>();

  private readonly session = inject(SalonSession);
  protected readonly closes = inject(SceneCloses);
  protected readonly llm = inject(SalonLlmLogs);
  protected readonly button = 'qt-chat-message-action-icon disabled:opacity-30 disabled:cursor-not-allowed';

  /** Not of a line being rolled again: it is about to be another. */
  protected readonly closable = computed(
    () => this.session.regeneration.state()?.messageId !== this.message().id && this.closes.isClosable(this.message()),
  );
  /** The server does not know the line yet, so nothing can be closed at it. */
  protected readonly unsaved = computed(() => isProvisionalMessage(this.message()));
  protected readonly hasLogs = computed(
    () => this.message().role === 'ASSISTANT' && this.llm.messagesWithLogs().has(this.message().id),
  );
}
