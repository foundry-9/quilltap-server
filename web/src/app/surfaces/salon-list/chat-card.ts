import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, output } from '@angular/core';

import { chatActivityAt } from '@/lib/chat/chat-activity';
import { formatChatListDate } from '@/lib/format-time';
import {
  SCRIPTORIUM_TOOLTIPS,
  chatCardTitle,
  formatParticipantNames,
  type ChatCardData,
} from '@/lib/ui/chat-card';

import { injectUserCharacterNames } from '../../data/user-character-names';
import { ActivateOnKey } from '../../ui/activate-on-key';
import { AvatarStack } from '../../ui/avatar-stack';
import { copyToClipboard } from '../../ui/copy-to-clipboard';
import { Icon } from '../../ui/icon';
import { injectNarrowLayout } from '../../ui/narrow-layout';
import { DAY_GRANULARITY_MS, now } from '../../ui/now';
import { ToastService } from '../../ui/toast.service';
import { Tooltip } from '../../ui/tooltip';
import { injectWorkspaceNavigate } from '../../workspace/workspace-navigate';
import { TagDisplay } from '../aurora/tags/tag-display';

/** What the card's action button does: delete the chat, or take it out of the project. */
export type ChatCardAction = 'delete' | 'remove';

/**
 * One chat in a list: the port of `ChatCard` (`components/chat/ChatCard.tsx`).
 * The Salon list draws it; so do a project's chats (L17) and a character's
 * History (L11).
 *
 * The host is the card itself, so a list's spacing falls on it. Pressing
 * anywhere but a control opens the chat's tab.
 *
 * One slot belongs to another lane and is empty until it lands: the
 * Concierge's mark beside the title (L5).
 *
 * @example
 * <qt-chat-card [chat]="card" action="delete" (deleted)="remove($event)" />
 */
@Component({
  selector: 'qt-chat-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AvatarStack, Icon, TagDisplay, Tooltip],
  hostDirectives: [ActivateOnKey],
  host: {
    class: 'block qt-entity-card chat-card relative cursor-pointer hover:qt-bg-surface-alt transition-colors',
    role: 'button',
    tabindex: '0',
    '(click)': 'openChat($event)',
  },
  template: `
    <!-- Highlight animation arrow for imported chats -->
    @if (highlighted()) {
      <div class="absolute right-4 top-1/2 transform -translate-y-1/2 pointer-events-none chat-card-highlight-arrow">
        <span class="text-6xl qt-text-warning font-black" style="text-shadow: 0 0 10px rgba(255, 255, 0, 0.8)">←</span>
      </div>
    }

    <div class="flex items-stretch justify-between gap-4">
      <div class="flex items-stretch flex-1 min-w-0 gap-4">
        <!-- Story background thumbnail (preferred) or avatar stack -->
        @if (showAvatars() && chat().storyBackgroundUrl; as background) {
          <div class="flex-shrink-0 self-stretch w-24 min-h-[4rem] max-h-32 rounded-lg overflow-hidden qt-bg-muted">
            <img [src]="background" alt="" class="w-full h-full object-cover" />
          </div>
        } @else if (showAvatars() && chat().participants.length > 0) {
          <!-- On a phone four large portraits are wider than the card; two small ones leave the words room. -->
          <qt-avatar-stack
            [entities]="chat().participants"
            [size]="narrow() ? 'sm' : 'lg'"
            [maxDisplay]="narrow() ? 2 : 4"
          />
        }

        <div class="flex-1 min-w-0">
          <!-- Title row -->
          <div class="flex items-center gap-2 mb-1 flex-wrap">
            <h3 class="qt-card-title truncate min-w-0">{{ title() }}</h3>
            <qt-tooltip content="Messages">
              <span
                class="chat-card__badge inline-flex items-center gap-1 rounded-full qt-bg-primary/10 px-2.5 py-0.5 qt-body-sm font-semibold flex-shrink-0"
              >
                <qt-icon name="chat" class="w-3 h-3" />
                {{ chat().messageCount }}
              </span>
            </qt-tooltip>
            @if (chat().memoryCount !== undefined) {
              <qt-tooltip content="Memories — click to delete and re-extract">
                <button
                  type="button"
                  class="chat-card__badge inline-flex items-center gap-1 rounded-full qt-bg-primary/10 px-2.5 py-0.5 qt-body-sm font-semibold flex-shrink-0 hover:qt-bg-primary/20 transition-colors cursor-pointer"
                  [attr.aria-label]="chat().memoryCount + ' memories — delete and re-extract'"
                  (click)="press($event, 'reextract')"
                >
                  <qt-icon name="book" class="w-3 h-3" />
                  {{ chat().memoryCount }}
                </button>
              </qt-tooltip>
            }
            @if (chat().scriptoriumStatus; as status) {
              <qt-tooltip [content]="scriptoriumTooltips[status]">
                <button
                  type="button"
                  class="chat-card__badge inline-flex items-center gap-1 rounded-full px-2 py-0.5 qt-body-sm font-semibold flex-shrink-0 transition-colors cursor-pointer"
                  [class]="scriptoriumClass()"
                  [attr.aria-label]="scriptoriumTooltips[status]"
                  (click)="press($event, 'render')"
                >
                  <qt-icon name="file" class="w-3 h-3" />
                </button>
              </qt-tooltip>
            }
            <!-- Slot: the Concierge's mark (components/chat/ConciergeMark.tsx, L5), from
                 chat().conciergeState, conciergeSetBy, conciergeReason and dangerCategories,
                 with the classes "text-sm flex-shrink-0". -->
            @if (chat().isAutonomous) {
              <qt-tooltip content="Autonomous character-to-character room">
                <span
                  class="chat-card__badge inline-flex items-center gap-1 rounded-full qt-bg-muted qt-text-secondary px-2 py-0.5 qt-body-sm font-semibold flex-shrink-0"
                >
                  <qt-icon name="clock" class="w-3 h-3" />
                  Autonomous
                </span>
              </qt-tooltip>
            }
            <qt-tooltip content="Copy link to this chat">
              <button
                type="button"
                class="chat-card__badge inline-flex items-center justify-center rounded-full qt-bg-muted qt-text-secondary w-6 h-6 flex-shrink-0 hover:qt-bg-surface-alt transition-colors cursor-pointer"
                aria-label="Copy link to this chat"
                (click)="copyLink($event)"
              >
                @if (clipboard.copied()) {
                  <qt-icon name="check" class="w-3 h-3 qt-text-success" />
                } @else {
                  <qt-icon name="link" class="w-3 h-3" />
                }
              </button>
            </qt-tooltip>
          </div>

          <!-- Metadata row -->
          <p class="qt-text-small qt-text-secondary">{{ metadata() }}</p>

          @if (showPreview() && chat().previewText) {
            <p class="qt-text-small qt-text-secondary line-clamp-1 mt-2">{{ chat().previewText }}</p>
          }

          <!-- Project and tags row -->
          @if ((showProject() && chat().project) || chat().tags?.length) {
            <div class="mt-2 flex items-center gap-2 flex-wrap">
              @if (showProject() && chat().project; as project) {
                <a
                  [href]="'/prospero/' + project.id"
                  class="inline-flex items-center gap-1 qt-text-xs px-2 py-1 rounded-full qt-bg-muted hover:qt-bg-surface-alt transition-colors"
                >
                  <qt-icon name="folder" class="w-3 h-3" [style.color]="project.color || null" />
                  <span>{{ project.name }}</span>
                </a>
              }
              <qt-tag-display [tags]="tags()" />
            </div>
          }
        </div>
      </div>

      @if (action(); as kind) {
        <div class="flex items-center">
          <qt-tooltip [content]="actionLabel()">
            <button
              type="button"
              [class]="
                kind === 'delete'
                  ? 'chat-card__action qt-button-icon qt-button-ghost h-10 w-10 hover:qt-text-destructive'
                  : 'inline-flex h-10 w-10 items-center justify-center rounded-lg qt-bg-muted qt-text-secondary shadow transition hover:qt-text-destructive hover:qt-bg-destructive/10'
              "
              [attr.aria-label]="actionLabel()"
              (click)="press($event, kind)"
            >
              <qt-icon [name]="kind === 'delete' ? 'trash' : 'close'" class="w-5 h-5" />
            </button>
          </qt-tooltip>
        </div>
      }
    </div>
  `,
})
export class ChatCard {
  readonly chat = input.required<ChatCardData>();
  /** Show the story thumbnail or the avatar stack, and the participants' names. */
  readonly showAvatars = input(true, { transform: booleanAttribute });
  /** Show the project's link. */
  readonly showProject = input(true, { transform: booleanAttribute });
  /** Show the preview line. */
  readonly showPreview = input(false, { transform: booleanAttribute });
  /** Say "Today" and "Yesterday" rather than the date. */
  readonly useRelativeDates = input(false, { transform: booleanAttribute });
  /** The action button at the end of the card; none when null. */
  readonly action = input<ChatCardAction | null>(null);
  /** The card was just imported: an arrow points at it for a moment. */
  readonly highlighted = input(false, { transform: booleanAttribute });
  /** On a character's page: names an untitled chat after them. */
  readonly characterName = input<string>();

  /** The action button of a `delete` card; carries the chat's id. */
  readonly deleted = output<string>();
  /** The action button of a `remove` card. */
  readonly removed = output<string>();
  /** The memory count was pressed: rebuild this chat's memories. */
  readonly memoriesPressed = output<string>();
  /** The Scriptorium badge was pressed: transcribe this chat again. */
  readonly renderPressed = output<string>();

  protected readonly scriptoriumTooltips = SCRIPTORIUM_TOOLTIPS;
  protected readonly narrow = injectNarrowLayout();
  protected readonly clipboard = copyToClipboard(1500);

  private readonly navigate = injectWorkspaceNavigate();
  private readonly toasts = inject(ToastService);
  private readonly characterDisplayName = injectUserCharacterNames();
  // A day-boundary tick, one timer firing once at local midnight, is all this
  // readout needs to roll "today" over to "Yesterday" on a list left open.
  private readonly today = now(DAY_GRANULARITY_MS);

  protected readonly title = computed(() => chatCardTitle(this.chat(), this.characterName()));
  protected readonly tags = computed(() => this.chat().tags?.map(({ tag }) => tag));
  protected readonly actionLabel = computed(() => (this.action() === 'delete' ? 'Delete chat' : 'Remove from project'));

  protected readonly scriptoriumClass = computed(() => {
    switch (this.chat().scriptoriumStatus) {
      case 'embedded':
        return 'qt-bg-success/10 qt-text-success hover:qt-bg-success/20';
      case 'rendered':
        return 'qt-bg-warning/10 qt-text-warning hover:qt-bg-warning/20';
      default:
        return 'qt-bg-destructive/10 qt-text-destructive hover:qt-bg-destructive/20';
    }
  });

  /** Who is in it, whom they are with, and when it last moved. */
  protected readonly metadata = computed(() => {
    const chat = this.chat();
    const avatars = this.showAvatars();
    const date = formatChatListDate(chatActivityAt(chat), this.useRelativeDates(), this.today());
    const names = avatars ? formatParticipantNames(chat.participants) : '';
    const withWhom = chat.userCharacter
      ? `${avatars ? ' ' : ''}with ${this.characterDisplayName(chat.userCharacter)}`
      : '';
    return `${names}${withWhom}${avatars || chat.userCharacter ? ' • ' : ''}${date}`;
  });

  /** A press on the card, but not on a control or a link in it, opens the chat. */
  protected openChat(event: Event): void {
    const target = event.target as HTMLElement;
    if (target.closest('button') || target.closest('a[href]')) return;
    this.navigate(`/salon/${this.chat().id}`);
  }

  protected press(event: Event, what: ChatCardAction | 'reextract' | 'render'): void {
    event.preventDefault();
    event.stopPropagation();
    const id = this.chat().id;
    if (what === 'delete') this.deleted.emit(id);
    else if (what === 'remove') this.removed.emit(id);
    else if (what === 'reextract') this.memoriesPressed.emit(id);
    else this.renderPressed.emit(id);
  }

  protected async copyLink(event: Event): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    if (await this.clipboard.copy(`${window.location.origin}/salon/${this.chat().id}`)) {
      this.toasts.success('Link copied to clipboard');
    } else {
      this.toasts.error('Failed to copy link');
    }
  }
}
