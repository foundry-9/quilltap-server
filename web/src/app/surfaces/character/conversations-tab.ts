import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal, untracked } from '@angular/core';
import { QueryClient, injectQuery, keepPreviousData } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { transformCharacterChatToCardData, type CharacterChatShape } from '@/lib/ui/chat-card';

import { QuickHideState } from '../../data/quick-hide';
import { RealtimeService } from '../../data/realtime.service';
import { ChatActions } from '../../ui/chat-actions';
import { Icon } from '../../ui/icon';
import { ListPager } from '../../ui/list-pager';
import { ToastService } from '../../ui/toast.service';
import { notifyQueueChange } from '../../workspace/queue-status-badges';
import { injectOpenTasksQueueAction } from '../../workspace/tasks-queue/open-tasks-queue-action';
import { ChatCard } from '../salon-list/chat-card';
import { characterRequest } from './character-request';

const CHATS_PER_PAGE = 10;
/** How often a watch reads again while the socket is down. */
const WATCH_POLL_MS = 5000;
/** How long a watch on one chat waits for it to be indexed: a job can fail, or its provider not answer. */
const CHAT_WATCH_MS = 5 * 60_000;
/** A refresh of the whole archive has no single chat to wait on; it is watched for a minute. */
const ARCHIVE_WATCH_MS = 60_000;

/** Reading the list again while chats are transcribed and indexed. */
interface IndexWatch {
  /** The chat to wait for; null for the whole archive. */
  chatId: string | null;
  expiresAt: number;
}

interface ChatPage {
  chats: CharacterChatShape[];
  total: number;
}

const NO_CHATS: CharacterChatShape[] = [];

/**
 * A character's conversations, a page at a time, searched on the server.
 *
 * Asking for a chat (or the whole archive) to be transcribed again starts a
 * watch: the list is read on every `jobs` hint, or on a timer while the socket
 * is down, until the chat is indexed or the watch runs out.
 */
@Component({
  selector: 'qt-character-conversations-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatCard, Icon, ListPager],
  host: { class: 'block' },
  template: `
    @if (query.isPending()) {
      <div class="qt-loading-state py-12">
        <div class="flex items-center gap-3 qt-text-secondary">
          <div class="qt-spinner"></div>
          Loading conversations...
        </div>
      </div>
    } @else if (failure() && chats().length === 0) {
      <div class="text-center py-12">
        <p class="qt-text-destructive">{{ failure() }}</p>
        <button type="button" class="mt-4 qt-text-brand hover:underline" (click)="query.refetch()">Try again</button>
      </div>
    } @else {
      <div class="space-y-4">
        <div class="flex items-center gap-4">
          <div class="relative flex-1">
            <input
              #term
              type="text"
              class="qt-input pl-10"
              placeholder="Search conversations..."
              aria-label="Search conversations"
              [value]="search()"
              (input)="search.set(term.value)"
            />
            <qt-icon name="search" class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 qt-text-secondary" />
          </div>
          <button
            type="button"
            class="qt-button-ghost text-xs whitespace-nowrap"
            title="Re-render and re-embed all conversations for this character"
            [disabled]="refreshing() || chats().length === 0"
            (click)="refreshArchive()"
          >
            <qt-icon name="refresh" class="w-3.5 h-3.5" [class]="refreshing() ? 'animate-spin' : ''" />
            {{ refreshing() ? 'Refreshing...' : 'Refresh Conversation Archive' }}
          </button>
          <a [href]="newChatHref()" class="flex items-center gap-2 px-4 py-2 qt-button-primary font-medium text-sm whitespace-nowrap">
            <qt-icon name="plus" class="w-4 h-4" />
            New Chat
          </a>
        </div>

        @if (visible().length === 0) {
          <div class="text-center py-12 border border-dashed qt-border-default rounded-lg">
            <qt-icon name="chat" class="mx-auto h-12 w-12 qt-text-secondary" />
            <p class="mt-2 qt-text-small">
              {{ search() ? 'No conversations found matching "' + search() + '"' : 'No conversations with ' + characterName() + ' yet' }}
            </p>
            @if (!search()) {
              <a [href]="newChatHref()" class="mt-4 inline-flex items-center gap-2 qt-text-brand hover:underline">Start your first conversation</a>
            }
          </div>
        } @else {
          <div class="space-y-4 transition-opacity" [class]="query.isPlaceholderData() ? 'opacity-60' : ''" [attr.aria-busy]="query.isPlaceholderData()">
            @for (chat of visible(); track chat.id) {
              <qt-chat-card
                [chat]="chat"
                [showAvatars]="false"
                showPreview
                useRelativeDates
                action="delete"
                [characterName]="characterName()"
                (deleted)="deleteChat($event)"
                (memoriesPressed)="chatActions.reextractMemories($event)"
                (renderPressed)="renderChat($event)"
              />
            }
            <!-- Left out for a single page: even empty, the pager's element would keep the last card from being the last child, with a gap under it. -->
            @if (total() > pageSize) {
              <qt-list-pager [(page)]="page" [total]="total()" [pageSize]="pageSize" [disabled]="query.isPlaceholderData()" noun="conversations" />
            }
          </div>
        }
      </div>
    }
  `,
})
export class ConversationsTab {
  readonly characterId = input.required<string>();
  readonly characterName = input.required<string>();
  /** Goes up when something else rewrote the chats: every page is read again. */
  readonly refreshKey = input(0);

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  protected readonly chatActions = inject(ChatActions);
  private readonly quickHide = inject(QuickHideState, { optional: true });
  // Both kinds of asking queue the same job.
  private readonly openTasksQueue = injectOpenTasksQueueAction('CONVERSATION_RENDER');

  protected readonly pageSize = CHATS_PER_PAGE;
  protected readonly search = signal('');
  /** A new term starts at its first page. */
  protected readonly page = linkedSignal({ source: this.search, computation: () => 0 });

  // The term and the page are in the key, so a slow answer for an older term
  // is never the one on screen; a page stays up, dimmed, while the next loads.
  protected readonly query = injectQuery(() => {
    const id = this.characterId();
    const search = this.search();
    const page = this.page();
    return {
      queryKey: queryKeys.characters.chats(id, { search, page }),
      queryFn: async ({ signal: abort }: { signal: AbortSignal }): Promise<ChatPage> => {
        const params = new URLSearchParams({ limit: String(CHATS_PER_PAGE), offset: String(page * CHATS_PER_PAGE) });
        if (search) params.set('search', search);
        const { chats = [], total } = await apiFetch<Partial<ChatPage>>(`/api/v1/characters/${id}?action=chats&${params}`, { signal: abort });
        return { chats, total: total ?? chats.length };
      },
      placeholderData: keepPreviousData,
    };
  });
  protected readonly chats = computed(() => this.query.data()?.chats ?? NO_CHATS);
  protected readonly total = computed(() => this.query.data()?.total ?? 0);
  protected readonly visible = computed(() =>
    this.chats()
      .filter(
        (chat) =>
          !this.quickHide?.shouldHideChat({
            characterTags: (chat.tags ?? []).map(({ tag }) => tag.id),
            conciergeState: chat.conciergeState,
          }),
      )
      .map(transformCharacterChatToCardData),
  );
  protected readonly failure = computed(() => {
    const error = this.query.error();
    return error ? apiErrorMessage(error, 'Failed to load conversations') : null;
  });
  protected readonly newChatHref = computed(() => `/aurora/${this.characterId()}?action=chat`);

  protected readonly refreshing = signal(false);
  private readonly watch = signal<IndexWatch | null>(null);
  /** The watch, until its chat reads as indexed. */
  private readonly watching = computed(() => {
    const watch = this.watch();
    if (!watch?.chatId) return watch;
    return this.chats().find((chat) => chat.id === watch.chatId)?.scriptoriumStatus === 'embedded' ? null : watch;
  });

  constructor() {
    let known: number | null = null;
    effect(() => {
      const key = this.refreshKey();
      if (known !== null && known !== key) untracked(() => this.readAllAgain());
      known = key;
    });

    const realtime = inject(RealtimeService);
    const readAgain = () => void this.query.refetch();
    realtime.onTopic('jobs', () => {
      if (this.watching()) readAgain();
    });
    realtime.fallbackPoll(WATCH_POLL_MS, readAgain, () => this.watching() !== null);
    effect((onCleanup) => {
      const watch = this.watch();
      if (!watch) return;
      const timer = setTimeout(() => this.watch.set(null), Math.max(0, watch.expiresAt - Date.now()));
      onCleanup(() => clearTimeout(timer));
    });
  }

  private readAllAgain(): void {
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.chatLists(this.characterId()) });
  }

  protected async deleteChat(chatId: string): Promise<void> {
    if (!(await this.chatActions.deleteChat(chatId))) return;
    // The next conversation slides up into the gap; the page before is shown
    // when this emptied the last one.
    const lastPage = Math.max(0, Math.ceil((this.total() - 1) / CHATS_PER_PAGE) - 1);
    this.page.set(Math.min(this.page(), lastPage));
    this.readAllAgain();
  }

  protected async renderChat(chatId: string): Promise<void> {
    try {
      await characterRequest(
        `/api/v1/chats/${chatId}?action=render-conversation`,
        { method: 'POST' },
        'Failed to queue conversation rendering',
      );
    } catch (error) {
      this.toasts.error(getErrorMessage(error, 'Failed to render conversation'));
      return;
    }
    this.toasts.success('Conversation rendering queued', { action: this.openTasksQueue });
    notifyQueueChange();
    void this.query.refetch();
    this.watch.set({ chatId, expiresAt: Date.now() + CHAT_WATCH_MS });
  }

  protected async refreshArchive(): Promise<void> {
    this.refreshing.set(true);
    try {
      const { queued, failed, total } = await characterRequest<{ queued: number; failed: number; total: number }>(
        `/api/v1/characters/${this.characterId()}?action=refresh-archive`,
        { method: 'POST' },
        'Failed to refresh conversation archive',
      );
      const message = `Queued re-render for ${queued} of ${total} conversations`;
      if (failed > 0) {
        this.toasts.warning(`${message}. ${failed} could not be queued; pray try again presently.`, { action: this.openTasksQueue });
      } else {
        this.toasts.success(message, { action: this.openTasksQueue });
      }
      notifyQueueChange();
      this.watch.set({ chatId: null, expiresAt: Date.now() + ARCHIVE_WATCH_MS });
    } catch (error) {
      this.toasts.error(getErrorMessage(error, 'Failed to refresh conversation archive'));
    } finally {
      this.refreshing.set(false);
    }
  }
}
