import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { formatMessageTime } from '@/lib/format-time';
import { getImageAttachments } from '@/lib/ui/salon/message-row';
import { isProvisionalMessage } from '@/lib/ui/salon/transcript-reconcile';
import type { Message } from '@/lib/ui/salon/types';
import { formatTokenCount } from '@/lib/utils/format-tokens';

import { Icon } from '../../ui/icon';
import { Tooltip } from '../../ui/tooltip';
import { ConfirmationBadge } from './confirmation-badge';
import { SalonSession } from './salon-session';
import { SalonSlot } from './salon-slot';
import { SalonPictures } from './salon-pictures';

/**
 * The icons at the foot of a message, with its time and its tokens. Inert
 * while the line is being re-rolled. The scene-close and LLM-log buttons are
 * L7's, and are drawn here when that lane provides what they act on.
 */
@Component({
  selector: 'qt-message-action-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmationBadge, Icon, SalonSlot, Tooltip],
  host: { class: 'contents' },
  template: `
    <div class="qt-chat-message-action-bar" [class.qt-chat-message-action-bar-disabled]="disabled()">
      <div class="qt-chat-message-action-bar-icons">
        @if (message().systemSender) {
          <qt-tooltip content="Collapse this message">
            <button type="button" class="qt-chat-message-action-icon" aria-label="Collapse this message" (click)="session.toggleAnnouncement(message().id)">
              <qt-icon name="chevron-down" class="rotate-180" />
            </button>
          </qt-tooltip>
        }
        <qt-tooltip content="Copy message">
          <button type="button" class="qt-chat-message-action-icon" aria-label="Copy message" (click)="session.actions.copy(message().content)">
            <qt-icon name="copy" />
          </button>
        </qt-tooltip>
        @if (images().length > 0) {
          <qt-tooltip [content]="images().length > 1 ? 'Save an image to a photo album' : 'Save image to a photo album'">
            <button type="button" class="qt-chat-message-action-icon disabled:opacity-30 disabled:cursor-not-allowed" aria-label="Save image to a photo album" [disabled]="unsaved()" (click)="pictures.save(message(), images()[0].id)">
              <qt-icon name="bookmark" />
            </button>
          </qt-tooltip>
        }
        <qt-tooltip [content]="source() ? 'View rendered' : 'View source'">
          <button type="button" class="qt-chat-message-action-icon" [attr.aria-label]="source() ? 'View rendered' : 'View source'" (click)="session.actions.toggleSource(message().id)">
            <qt-icon [name]="source() ? 'eye' : 'code'" />
          </button>
        </qt-tooltip>
        <qt-tooltip content="Edit message">
          <button type="button" class="qt-chat-message-action-icon disabled:opacity-30 disabled:cursor-not-allowed" aria-label="Edit message" [disabled]="unsaved()" (click)="session.actions.startEdit(message())">
            <qt-icon name="pencil" />
          </button>
        </qt-tooltip>
        <qt-tooltip content="Delete message">
          <button type="button" class="qt-chat-message-action-icon qt-chat-message-action-icon-danger disabled:opacity-30 disabled:cursor-not-allowed" aria-label="Delete message" [disabled]="unsaved()" (click)="session.actions.deleteMessage(message().id)">
            <qt-icon name="trash" />
          </button>
        </qt-tooltip>
        @if (message().role === 'ASSISTANT') {
          <qt-tooltip content="Regenerate response">
            <button type="button" class="qt-chat-message-action-icon" aria-label="Regenerate response" (click)="session.regeneration.regenerate(message().id)">
              <qt-icon name="refresh" />
            </button>
          </qt-tooltip>
          @if (!message().systemSender && session.canTryUncensored()) {
            <qt-tooltip content="Try uncensored — regenerate on the Concierge's uncensored desk">
              <button type="button" class="qt-chat-message-action-icon" aria-label="Try uncensored" (click)="session.tryUncensored(message().id)">
                <qt-icon name="shield" />
              </button>
            </qt-tooltip>
          }
        }
        @if (hasOthers()) {
          <qt-tooltip content="Re-attribute to a different participant">
            <button type="button" class="qt-chat-message-action-icon disabled:opacity-30 disabled:cursor-not-allowed" aria-label="Re-attribute to a different participant" [disabled]="unsaved()" (click)="session.reattributing.set(message().id)">
              <qt-icon name="swap" />
            </button>
          </qt-tooltip>
        }
        <qt-salon-slot piece="line-actions" [with]="{ message: message() }" />
        <qt-confirmation-badge [message]="message()" />
        @if (canResend()) {
          <qt-tooltip content="Resend this message">
            <button type="button" class="qt-chat-message-action-icon disabled:opacity-30 disabled:cursor-not-allowed" aria-label="Resend this message" [disabled]="unsaved()" (click)="session.resend(message())">
              <qt-icon name="send" />
            </button>
          </qt-tooltip>
        }
        @if (swipe(); as group) {
          <qt-tooltip content="Previous response">
            <button type="button" class="qt-chat-message-action-icon disabled:opacity-30 disabled:cursor-not-allowed" aria-label="Previous response" [disabled]="group.current === 0" (click)="session.data.stepSwipe(message().swipeGroupId!, 'prev')">
              <qt-icon name="chevron-left" />
            </button>
          </qt-tooltip>
          <span class="qt-text-xs px-1">{{ group.current + 1 }}/{{ group.total }}</span>
          <qt-tooltip content="Next response">
            <button type="button" class="qt-chat-message-action-icon disabled:opacity-30 disabled:cursor-not-allowed" aria-label="Next response" [disabled]="group.current === group.total - 1" (click)="session.data.stepSwipe(message().swipeGroupId!, 'next')">
              <qt-icon name="chevron-right" />
            </button>
          </qt-tooltip>
        }
      </div>
      <div class="qt-chat-message-action-timestamp flex items-center gap-2">
        <span>{{ time() }}</span>
        @if (tokens(); as count) {
          <div class="inline-flex items-center gap-2 text-xs qt-text-secondary">
            <span class="inline-flex items-center gap-1">
              <span title="Prompt tokens">{{ count.prompt }}</span>
              <span>/</span>
              <span title="Completion tokens">{{ count.completion }}</span>
              <span class="qt-text-secondary/60">tokens</span>
            </span>
          </div>
        }
      </div>
    </div>
  `,
})
export class MessageActionBar {
  readonly message = input.required<Message>();
  readonly disabled = input(false);

  protected readonly session = inject(SalonSession);
  protected readonly pictures = inject(SalonPictures);
  /**
   * The line is still the bubble drawn as it was sent. What changes a stored
   * line waits until the saved row takes the bubble's place, under an id of its
   * own: an editor opened before that would go with the bubble, and the words
   * typed in it. A picture is kept from a stored line too: the server knows
   * nothing of the bubble's id, and would refuse it.
   */
  protected readonly unsaved = computed(() => isProvisionalMessage(this.message()));
  protected readonly images = computed(() => getImageAttachments(this.message()));
  protected readonly source = computed(() => this.session.actions.sourceViews().has(this.message().id));
  protected readonly canResend = computed(
    () => this.message().role === 'USER' && this.session.actions.canResend(this.message().id),
  );
  protected readonly hasOthers = computed(() =>
    this.session.participantData().some((p) => p.id !== this.message().participantId),
  );
  protected readonly swipe = computed(() => {
    const { role, swipeGroupId } = this.message();
    const group = role === 'ASSISTANT' && swipeGroupId ? this.session.data.swipeStates()[swipeGroupId] : undefined;
    return group && group.total > 1 ? group : null;
  });
  protected readonly time = computed(() => formatMessageTime(this.message().createdAt));
  protected readonly tokens = computed(() => {
    const { promptTokens, completionTokens, tokenCount } = this.message();
    if (!this.session.settings()?.tokenDisplaySettings?.showPerMessageTokens) return null;
    if (!(tokenCount ?? (promptTokens ?? 0) + (completionTokens ?? 0))) return null;
    if (!promptTokens && !completionTokens) return null;
    return { prompt: formatTokenCount(promptTokens ?? 0), completion: formatTokenCount(completionTokens ?? 0) };
  });
}
