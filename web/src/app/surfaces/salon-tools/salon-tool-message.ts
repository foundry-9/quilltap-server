import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { resolveToolRowAttributionMessage } from '@/lib/ui/salon/group-tool-messages';
import type { Message } from '@/lib/ui/salon/types';

import { SalonPictures } from '../salon/salon-pictures';
import { SalonSession } from '../salon/salon-session';
import { ToolMessage, type ToolMessageAuthor, type ToolMessageData } from './tool-message';

/**
 * A tool call in the transcript (the Salon's `tool-message` slot). One that
 * stands alone wears its author's face: the operator's for a run of theirs,
 * else the character's who spoke before it (bug 29).
 *
 * "Try uncensored" waits for `SalonSession.retryPicture` (lane L5): bind
 * `[retryable]="session.canTryUncensored()"` and
 * `(tryUncensored)="session.retryPicture($event)"` here.
 */
@Component({
  selector: 'qt-salon-tool-message',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ToolMessage],
  host: { class: 'contents' },
  template: `
    <qt-tool-message
      [message]="card()"
      [embedded]="embedded()"
      [author]="author()"
      (pictureOpened)="pictures.view($event.src, $event.filename, $event.fileId)"
    />
  `,
})
export class SalonToolMessage {
  readonly message = input.required<Message>();
  readonly embedded = input(false);

  protected readonly session = inject(SalonSession);
  protected readonly pictures = inject(SalonPictures);

  protected readonly card = computed(() => this.message() as ToolMessageData);
  protected readonly author = computed<ToolMessageAuthor | null>(() => {
    if (this.embedded()) return null;
    const lines = this.session.renderMessages();
    const message = this.message();
    const at = lines.findIndex((line) => line.id === message.id);
    const face = this.session.avatarOf(resolveToolRowAttributionMessage(message, at, lines));
    return face && { name: face.name, avatarUrl: face.avatarUrl ?? null, defaultImage: face.defaultImage ?? null };
  });
}
