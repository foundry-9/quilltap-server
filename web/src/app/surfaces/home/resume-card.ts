import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { chatActivityAt } from '@/lib/chat/chat-activity';
import { formatMessageTime } from '@/lib/format-time';
import type { RecentChat } from '@/lib/services/home-data.types';
import { activeCast, castNames, messageCountLabel } from '@/lib/ui/home/chat-cast';

import { AvatarStack } from '../../ui/avatar-stack';
import { Icon } from '../../ui/icon';
import { ConciergeMark } from '../salon-staff/concierge-mark';

/**
 * The conversation last touched, given room: its story background at size, its
 * title in full, who is in it, a line on where things stand, and one button to
 * step back in. The port of `ResumeCard` (`components/homepage/ResumeCard.tsx`).
 */
@Component({
  selector: 'qt-home-resume-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AvatarStack, ConciergeMark, Icon],
  host: { class: 'contents' },
  template: `
    <section class="qt-homepage-section" data-section="resume">
      <a [attr.href]="href()" class="qt-homepage-resume-picture" tabindex="-1" aria-hidden="true">
        @if (chat().storyBackgroundUrl; as picture) {
          <img [src]="picture" alt="" />
        } @else {
          <qt-avatar-stack [entities]="cast()" size="lg" [maxDisplay]="4" />
        }
      </a>
      <div class="qt-homepage-resume-body">
        <div class="qt-homepage-section-header">
          <h2 class="qt-homepage-section-title">Where You Left Off</h2>
          <span class="qt-meta">{{ time() }}</span>
        </div>
        <div class="qt-homepage-section-content">
          <h3 class="qt-homepage-resume-title">
            <a [attr.href]="href()">{{ chat().title }}</a>
          </h3>
          <p class="qt-card-subtitle">
            {{ names() }}@if (chat().project; as project) { &middot; {{ project.name }} }
          </p>
          @if (chat().summaryExcerpt; as excerpt) {
            <p class="qt-homepage-resume-excerpt">{{ excerpt }}</p>
          }
          <div class="qt-homepage-resume-actions">
            <a [attr.href]="href()" class="qt-button qt-button-primary gap-2" [attr.aria-label]="'Resume ' + chat().title">
              <qt-icon name="play" class="w-4 h-4" />
              Resume
            </a>
            <span class="qt-meta">{{ count() }}<qt-concierge-mark [conciergeState]="chat().conciergeState" [conciergeSetBy]="chat().conciergeSetBy" [conciergeReason]="chat().conciergeReason" [dangerCategories]="chat().dangerCategories" /></span>
          </div>
        </div>
      </div>
    </section>
  `,
})
export class ResumeCard {
  readonly chat = input.required<RecentChat>();

  protected readonly href = computed(() => `/salon/${this.chat().id}`);
  protected readonly cast = computed(() => activeCast(this.chat()));
  protected readonly names = computed(() => castNames(this.cast()));
  protected readonly time = computed(() => formatMessageTime(chatActivityAt(this.chat())));
  protected readonly count = computed(() => messageCountLabel(this.chat()._count.messages));
}
