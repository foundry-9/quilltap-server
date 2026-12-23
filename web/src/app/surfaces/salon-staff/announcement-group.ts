import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { getAnnouncementAccentClasses } from '@/lib/ui/salon/system-message-labels';
import type { Message } from '@/lib/ui/salon/types';

import { SalonSession } from '../salon/salon-session';
import { AnnouncementBarContents, FoldedMentions } from './announcement-bar';

/** A folded announcement: a chip as wide as its words, which opens it. The port of `AnnouncementChip`. */
@Component({
  selector: 'qt-announcement-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AnnouncementBarContents, FoldedMentions],
  host: { '[class]': "mentioned() ? 'qt-chat-announcement-chip-wrap' : 'contents'" },
  template: `
    <button
      type="button"
      class="qt-chat-announcement-chip"
      [class]="accent()"
      [class.qt-chat-announcement-chip-whisper]="!!message().targetParticipantIds?.length"
      [id]="'message-' + message().id"
      [attr.data-message-id]="message().id"
      [attr.data-staff]="message().systemSender || null"
      aria-expanded="false"
      (click)="session.toggleAnnouncement(message().id)"
    >
      <qt-announcement-bar-contents [message]="message()" />
    </button>
    @if (mentioned()) {
      <qt-folded-mentions [messageId]="message().id" />
    }
  `,
})
export class AnnouncementChip {
  readonly message = input.required<Message>();
  protected readonly session = inject(SalonSession);
  protected readonly accent = computed(() => getAnnouncementAccentClasses(this.message()));
  protected readonly mentioned = computed(() => this.session.mentions.byMessage().has(this.message().id));
}

/** A run of folded announcements, packed into one wrapping row: the port of `AnnouncementGroup`. */
@Component({
  selector: 'qt-announcement-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AnnouncementChip],
  host: { class: 'contents' },
  template: `
    <div class="qt-chat-announcement-group">
      @for (message of messages(); track message.id) {
        <qt-announcement-chip [message]="message" />
      }
    </div>
  `,
})
export class AnnouncementGroup {
  readonly messages = input.required<Message[]>();
}
