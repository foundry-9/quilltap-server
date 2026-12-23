import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import type { RecentChat } from '@/lib/services/home-data.types';
import { chatCharacterTags } from '@/lib/ui/home/chat-cast';

import { QuickHideState } from '../../data/quick-hide';
import { Icon } from '../../ui/icon';
import { RecentChatsSection } from './recent-chats-section';
import { ResumeCard } from './resume-card';

/**
 * The home page's first band: the conversation last touched, as a resume card,
 * beside the ones before it. The port of `ChatsBand`
 * (`components/homepage/ChatsBand.tsx`). Quick-hide is applied here, once, so
 * the resume card is always the newest chat the operator is willing to have on
 * screen.
 */
@Component({
  selector: 'qt-home-chats-band',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, RecentChatsSection, ResumeCard],
  host: { class: 'contents' },
  template: `
    @if (latest(); as chat) {
      <div class="qt-homepage-chats" [attr.data-solo]="earlier().length === 0 ? 'true' : null">
        <qt-home-resume-card [chat]="chat" />
        @if (earlier().length > 0) {
          <qt-home-recent-chats [chats]="earlier()" />
        }
      </div>
    } @else {
      <section class="qt-homepage-section" data-section="resume">
        <div class="qt-homepage-section-content">
          <div class="qt-homepage-empty">
            <p class="qt-card-title">The salon stands ready</p>
            <p class="qt-card-subtitle">
              No conversation is under way. Choose a companion, or begin one from a blank page.
            </p>
            <a href="/salon/new" class="qt-button qt-button-primary gap-2">
              <qt-icon name="chat" class="w-4 h-4" />
              Start your first chat
            </a>
          </div>
        </div>
      </section>
    }
  `,
})
export class ChatsBand {
  readonly chats = input.required<RecentChat[]>();

  private readonly quickHide = inject(QuickHideState, { optional: true });

  // One rule, shared with every other chat list.
  private readonly visible = computed(() =>
    this.chats().filter(
      (chat) =>
        !this.quickHide?.shouldHideChat({ characterTags: chatCharacterTags(chat), conciergeState: chat.conciergeState }),
    ),
  );
  protected readonly latest = computed(() => this.visible()[0]);
  protected readonly earlier = computed(() => this.visible().slice(1));
}
