import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  viewChild,
} from '@angular/core';

import { projectChatCard, projectChatTagIds } from '@/lib/projects/project-page';

import { QuickHideState } from '../../../data/quick-hide';
import { ErrorAlert } from '../../../ui/error-alert';
import { ContentWidth } from '../../../workspace/content-width';
import { ChatCard } from '../../salon-list/chat-card';
import type { ProjectChats } from '../project-chats-data';

/**
 * A project's chats, read a page at a time as the foot of the list comes into
 * view.
 *
 * The cards stand in two columns on a wide screen while the wide layout is on.
 * Quick-hide leaves out what `QuickHideState` hides.
 */
@Component({
  selector: 'qt-project-chats-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatCard, ErrorAlert],
  host: { class: 'contents' },
  template: `
    @if (list().loading()) {
      <div class="mt-8">
        <h2 class="qt-heading-3 qt-text mb-4">Chats</h2>
        <div class="qt-loading-state py-12 qt-text-secondary">
          <p>Loading chats...</p>
        </div>
      </div>
    } @else {
      <div class="mt-8">
        <div class="flex items-center justify-between mb-4">
          <h2 class="qt-heading-3 qt-text">
            Chats
            @if (list().total() > 0) {
              <span class="ml-2 text-base font-normal qt-text-secondary">({{ visible().length }})</span>
            }
          </h2>
          <a [href]="newChatHref()" class="qt-button qt-button-primary">New Chat</a>
        </div>

        @if (list().error(); as failure) {
          <qt-error-alert retryable [message]="failure" (retried)="list().readAgain()" />
        } @else if (visible().length === 0) {
          <div class="rounded-2xl qt-border border-dashed qt-bg-card px-8 py-12 text-center qt-shadow-sm">
            <p class="mb-4 text-lg qt-text-secondary">
              {{ list().chats().length === 0 ? 'No chats in this project yet.' : 'No visible chats (some may be hidden).' }}
            </p>
            <a [href]="newChatHref()" class="font-medium qt-text-primary hover:opacity-80">Start a new chat</a>
          </div>
        } @else {
          <div class="grid gap-4" [class]="width.isWide() ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'">
            @for (card of cards(); track card.id) {
              <qt-chat-card [chat]="card" [showProject]="false" action="remove" (removed)="list().removeChat($event)" />
            }
          </div>

          <div #foot class="qt-loading-state">
            @if (list().loadingMore()) {
              <p class="qt-text-secondary">Loading more chats...</p>
            } @else if (list().hasMore()) {
              <button type="button" class="qt-button qt-button-ghost" (click)="list().loadMore()">Load more</button>
            } @else {
              <p class="qt-text-xs qt-text-secondary">All chats loaded</p>
            }
          </div>
        }
      </div>
    }
  `,
})
export class ProjectChatsSection {
  readonly projectId = input.required<string>();
  readonly list = input.required<ProjectChats>();

  protected readonly width = inject(ContentWidth);
  private readonly quickHide = inject(QuickHideState, { optional: true });
  private readonly foot = viewChild<ElementRef<HTMLElement>>('foot');

  protected readonly newChatHref = computed(() => `/salon/new?projectId=${this.projectId()}`);
  protected readonly visible = computed(() =>
    this.list()
      .chats()
      .filter(
        (chat) =>
          !this.quickHide?.shouldHideChat({ characterTags: projectChatTagIds(chat), conciergeState: chat.conciergeState }),
      ),
  );
  protected readonly cards = computed(() => this.visible().map(projectChatCard));

  constructor() {
    // Watched afresh after each page, so a foot still in view asks for the next.
    effect((onCleanup) => {
      const foot = this.foot()?.nativeElement;
      const list = this.list();
      if (!foot || !list.hasMore() || list.loadingMore()) return;
      const observer = new IntersectionObserver(
        ([entry]) => {
          if (entry?.isIntersecting) void list.loadMore();
        },
        { threshold: 0.1 },
      );
      observer.observe(foot);
      onCleanup(() => observer.disconnect());
    });
  }
}
