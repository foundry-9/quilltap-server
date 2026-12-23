import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { RecentChat } from '@/lib/services/home-data.types';

import { RecentChatItem } from './recent-chat-item';

/** Rows shown: about the height of the resume card beside them. */
export const RECENT_CHAT_ROWS = 6;

/**
 * The conversations before the latest one, in rows wide enough for a whole
 * title. The port of `RecentChatsSection`
 * (`components/homepage/RecentChatsSection.tsx`). Quick-hide has already been
 * applied by the band.
 */
@Component({
  selector: 'qt-home-recent-chats',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecentChatItem],
  host: { class: 'contents' },
  template: `
    <section class="qt-homepage-section" data-section="chats">
      <div class="qt-homepage-section-header">
        <h2 class="qt-homepage-section-title">Recent Conversations</h2>
        <a href="/salon" class="qt-homepage-section-link">View all &rarr;</a>
      </div>
      <div class="qt-homepage-section-content">
        @for (chat of rows(); track chat.id) {
          <qt-home-recent-chat [chat]="chat" />
        }
      </div>
    </section>
  `,
})
export class RecentChatsSection {
  /** Already filtered by quick-hide, newest first. */
  readonly chats = input.required<RecentChat[]>();

  protected readonly rows = computed(() => this.chats().slice(0, RECENT_CHAT_ROWS));
}
