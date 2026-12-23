import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { formatMessageTime } from '@/lib/format-time';
import {
  getAnnouncementAccentClasses,
  getAnnouncementImportance,
  getAnnouncementOutcomeState,
  getAnnouncementSenderName,
  getInterventionSummary,
  getSystemKindDisplayLabel,
} from '@/lib/ui/salon/system-message-labels';
import type { Message } from '@/lib/ui/salon/types';
import { resolveWhisperTargetLabel } from '@/lib/ui/salon/whisper-visibility';

import { Icon } from '../../ui/icon';
import { MentionChip } from '../salon/mention-chip';
import { SalonSession } from '../salon/salon-session';

/**
 * What every bar of a Staff announcement says, folded or open: a dot for its
 * weight (or a roll's outcome), who sends it, its kind, whom it is whispered
 * to, and when. The port of `AnnouncementBarContents`.
 */
@Component({
  selector: 'qt-announcement-bar-contents',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <span [class]="'qt-chat-announcement-dot ' + dot()" aria-hidden="true"></span>
    <span class="qt-chat-system-bar-sender">{{ sender() }}</span>
    <!-- The bar carries the outcome by colour alone. -->
    @if (outcome(); as state) {
      <span class="sr-only">{{ state }}</span>
    }
    @if (kind(); as label) {
      <span class="qt-chat-system-bar-kind">{{ label }}</span>
    }
    @if (adjusted(); as summary) {
      <span class="qt-intervention-badge" [title]="summary">
        <qt-icon name="hand-raised" class="w-3 h-3" aria-hidden="true" />
        <span class="sr-only">{{ summary }}</span>
      </span>
    }
    @if (audience(); as names) {
      <span class="qt-chat-system-bar-whisper" [title]="'Whispered to ' + names"><span class="sr-only">whispered </span>to {{ names }}</span>
    }
    <span class="qt-chat-system-bar-time">{{ time() }}</span>
    <qt-icon
      [name]="expanded() ? 'chevron-down' : 'chevron-right'"
      class="qt-chat-system-bar-chevron"
      [class.qt-chat-system-bar-chevron-down]="expanded()"
      aria-hidden="true"
    />
  `,
})
export class AnnouncementBarContents {
  readonly message = input.required<Message>();
  readonly expanded = input(false);

  private readonly session = inject(SalonSession);
  protected readonly sender = computed(() => getAnnouncementSenderName(this.message(), this.session.announcerNames()));
  protected readonly kind = computed(() => getSystemKindDisplayLabel(this.message()));
  protected readonly outcome = computed(() => getAnnouncementOutcomeState(this.message()));
  protected readonly adjusted = computed(() => getInterventionSummary(this.message()));
  protected readonly dot = computed(() => {
    const outcome = this.outcome();
    return outcome ? `qt-chat-announcement-dot-outcome-${outcome}` : `qt-chat-announcement-dot-${getAnnouncementImportance(this.message())}`;
  });
  /** Whom it is whispered to: folded, nothing else tells an aside from a proclamation. */
  protected readonly audience = computed(() =>
    (this.message().targetParticipantIds ?? [])
      .map((id) => resolveWhisperTargetLabel(id, this.session.participantNames(), this.session.chat()?.user?.id))
      .join(', '),
  );
  protected readonly time = computed(() => formatMessageTime(this.message().createdAt));
}

/** The bar at the head of an open announcement in the chat's column; pressing it folds the announcement away. */
@Component({
  selector: 'qt-announcement-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AnnouncementBarContents],
  host: { class: 'contents' },
  template: `
    <button
      type="button"
      class="qt-chat-system-bar qt-chat-system-bar-expanded"
      [class]="accent()"
      aria-expanded="true"
      (click)="session.toggleAnnouncement(message().id)"
    >
      <qt-announcement-bar-contents [message]="message()" [expanded]="true" />
    </button>
  `,
})
export class AnnouncementBar {
  readonly message = input.required<Message>();
  protected readonly session = inject(SalonSession);
  protected readonly accent = computed(() => getAnnouncementAccentClasses(this.message()));
}

/**
 * The names first mentioned in a folded announcement, beside its bar: its
 * words are out of sight, so the chips in them would be too.
 */
@Component({
  selector: 'qt-folded-mentions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MentionChip],
  host: { class: 'contents' },
  template: `
    @for (mention of mentions(); track $index) {
      <qt-mention-chip [mention]="mention" [text]="mention.card.name" />
    }
  `,
})
export class FoldedMentions {
  readonly messageId = input.required<string>();
  private readonly session = inject(SalonSession);
  protected readonly mentions = computed(() => this.session.mentions.byMessage().get(this.messageId()) ?? []);
}
