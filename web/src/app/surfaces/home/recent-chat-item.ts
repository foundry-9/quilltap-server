import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { chatActivityAt } from '@/lib/chat/chat-activity';
import { formatMessageTime } from '@/lib/format-time';
import type { RecentChat } from '@/lib/services/home-data.types';
import { activeCast, castNames } from '@/lib/ui/home/chat-cast';

import { AvatarStack } from '../../ui/avatar-stack';
import { ConciergeMark } from '../salon-staff/concierge-mark';

/**
 * One conversation in the home page's recent list: its picture, its title in
 * full (two lines if it needs them), and a line saying who, where and when.
 * The port of `RecentChatItem` (`components/homepage/RecentChatItem.tsx`).
 */
@Component({
  selector: 'qt-home-recent-chat',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AvatarStack, ConciergeMark],
  host: { class: 'contents' },
  template: `
    <a [attr.href]="'/salon/' + chat().id" class="qt-homepage-row">
      @if (chat().storyBackgroundUrl; as picture) {
        <div class="qt-homepage-row-picture">
          <img [src]="picture" alt="" />
        </div>
      } @else {
        <div class="qt-homepage-row-picture" data-kind="avatars">
          <qt-avatar-stack [entities]="cast()" size="sm" [maxDisplay]="2" />
        </div>
      }
      <div class="flex-1 min-w-0">
        <p class="qt-card-title qt-homepage-row-title">{{ chat().title }}</p>
        <p class="qt-card-subtitle truncate">
          {{ names() }}@if (chat().project; as project) { &middot; {{ project.name }} }
        </p>
      </div>
      <div class="flex flex-col items-end shrink-0">
        <span class="qt-meta">{{ time() }}</span>
        <span class="qt-meta qt-text-brand">{{ chat()._count.messages }} msgs<qt-concierge-mark [conciergeState]="chat().conciergeState" [conciergeSetBy]="chat().conciergeSetBy" [conciergeReason]="chat().conciergeReason" [dangerCategories]="chat().dangerCategories" /></span>
      </div>
    </a>
  `,
})
export class RecentChatItem {
  readonly chat = input.required<RecentChat>();

  protected readonly cast = computed(() => activeCast(this.chat()));
  protected readonly names = computed(() => castNames(this.cast()));
  protected readonly time = computed(() => formatMessageTime(chatActivityAt(this.chat())));
}
