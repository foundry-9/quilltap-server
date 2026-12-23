import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  signal,
  untracked,
  viewChildren,
} from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import type { CharacterListRow } from '@/lib/api/contract/responses/characters';
import type { ChatListResponse } from '@/lib/api/contract/responses/chats';
import type { AutonomousRoomListResponse } from '@/lib/api/contract/responses/system';
import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { transformSalonChatToCardData } from '@/lib/ui/chat-card';

import { injectCharactersList } from '../../data/characters-list';
import { injectChatSettings } from '../../data/chat-settings';
import { injectConnectionProfiles } from '../../data/profiles';
import { injectSubsystemBackgroundStyle } from '../../theme/subsystem-info';
import { ChatActions } from '../../ui/chat-actions';
import { EmptyStatePanel } from '../../ui/empty-state';
import { PageTitle } from '../../ui/page-title';
import { ToastService } from '../../ui/toast.service';
import { injectOpenTasksQueueAction } from '../../workspace/tasks-queue/open-tasks-queue-action';
import { ChatImportWizard } from '../character-new/chat-import/import-wizard';
import type { MappableProfile } from '../character-new/chat-import/speaker-mapper';
import { ChatCard } from './chat-card';
import { ChatVisibility } from './chat-visibility';

/** How long an imported chat's arrow is shown. */
const HIGHLIGHT_MS = 2500;

/**
 * The chat list: the `salon-list` workspace tab. The port of
 * `app/salon/SalonListView.tsx`.
 *
 * New Chat and New Autonomous Room are plain links to `/salon/new`, which the
 * workspace's link interceptor turns into the New Chat dialog.
 *
 * Quick-hide belongs to another lane ({@link ChatVisibility}, L7).
 */
@Component({
  selector: 'qt-salon-list-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatCard, ChatImportWizard, EmptyStatePanel, PageTitle],
  host: { class: 'contents' },
  template: `
    @if (loading()) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="text-lg qt-text">Loading chats...</p>
      </div>
    } @else if (error()) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="text-lg qt-text-destructive">Error: {{ error() }}</p>
      </div>
    } @else {
      <div class="chat-page qt-page-container qt-text" [style]="backgroundStyle()">
        <div class="mb-8 flex flex-wrap items-center justify-between gap-4 border-b qt-border-default/60 pb-6">
          <qt-page-title kind="salon-list" headingClass="qt-heading-1 leading-tight" />
          <div class="flex flex-wrap gap-3">
            <button
              type="button"
              class="qt-button chat-toolbar__button inline-flex items-center rounded-lg border qt-border-default qt-bg-muted/70 px-4 py-2 text-sm qt-text-primary qt-shadow-sm transition hover:qt-bg-muted focus-visible:outline-none focus-visible:ring-2 qt-focus-ring"
              (click)="importing.set(true)"
            >
              Import SillyTavern Chat
            </button>
            <a
              href="/salon/new?autonomous=1"
              class="qt-button chat-toolbar__button inline-flex items-center rounded-lg border qt-border-default qt-bg-muted/70 px-4 py-2 text-sm qt-text-primary qt-shadow-sm transition hover:qt-bg-muted focus-visible:outline-none focus-visible:ring-2 qt-focus-ring"
              title="Create an autonomous character-to-character room"
            >
              New Autonomous Room
            </a>
            <a href="/salon/new" class="qt-button chat-toolbar__button chat-toolbar__button--primary qt-button-primary">
              New Chat
            </a>
          </div>
        </div>

        @if (hasHiddenAutonomous()) {
          <div class="mb-6 rounded-lg border qt-border-default qt-bg-muted/40 px-4 py-3 qt-text-secondary qt-body-sm">
            You have autonomous rooms hidden by your visibility default. Toggle <em>Show Autonomous Rooms</em> in the user menu to include them.
          </div>
        }

        @if (cards().length === 0) {
          <qt-empty-state-panel rootClass="chat-empty-state">
            <p class="mb-4 text-lg qt-text-small">No chats yet</p>
            <a href="/salon/new" class="font-medium qt-text-brand hover:qt-text-brand/80">Start a new chat</a>
          </qt-empty-state-panel>
        } @else {
          <div class="chat-card-stack space-y-4">
            @for (card of cards(); track card.id) {
              <qt-chat-card
                [chat]="card"
                action="delete"
                [highlighted]="highlightedChatId() === card.id"
                (deleted)="deleteChat($event)"
                (memoriesPressed)="reextractMemories($event)"
                (renderPressed)="renderConversation($event)"
              />
            }
          </div>
        }

        @if (importing()) {
          @defer (on immediate) {
            <qt-chat-import-wizard
              [characters]="characters()"
              [profiles]="profiles()"
              (imported)="importCompleted($event)"
              (closed)="importing.set(false)"
            />
          }
        }
      </div>
    }
  `,
})
export class SalonListView {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly chatActions = inject(ChatActions);
  private readonly visibility = inject(ChatVisibility, { optional: true });
  private readonly openTasksQueue = injectOpenTasksQueueAction('CONVERSATION_RENDER');
  protected readonly backgroundStyle = injectSubsystemBackgroundStyle('salon');

  private readonly visibilityDefault = injectChatSettings(
    (settings) => settings.autonomousRoomSettings?.visibilityDefault,
  );
  private readonly includeAutonomous = computed(
    () =>
      (this.visibilityDefault.data() ?? 'owner_only') !== 'owner_only' ||
      (this.visibility?.includeAutonomousRooms() ?? false),
  );

  private readonly chatsQuery = injectQuery(() => {
    const includeAutonomous = this.includeAutonomous();
    return {
      queryKey: queryKeys.chats.list({ includeAutonomous }),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<ChatListResponse>(includeAutonomous ? '/api/v1/chats?includeAutonomous=true' : '/api/v1/chats', {
          signal,
        }),
    };
  });
  // The import wizard's two lists, which the page waits for as React's does.
  private readonly charactersQuery = injectCharactersList<CharacterListRow>();
  private readonly profilesQuery = injectConnectionProfiles<MappableProfile>();
  protected readonly characters = computed(() => this.charactersQuery.data() ?? []);
  protected readonly profiles = computed(() => this.profilesQuery.data() ?? []);
  protected readonly importing = signal(false);

  // Whether there are any autonomous rooms to speak of, for the hint that they
  // are hidden. Asked only while they are.
  private readonly roomsQuery = injectQuery(() => ({
    queryKey: queryKeys.system.autonomousRooms,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<AutonomousRoomListResponse>('/api/v1/system/autonomous-rooms', { signal }),
    enabled: !this.includeAutonomous(),
  }));
  protected readonly hasHiddenAutonomous = computed(
    () => !this.includeAutonomous() && (this.roomsQuery.data()?.rooms?.length ?? 0) > 0,
  );

  protected readonly loading = computed(
    () => this.chatsQuery.isLoading() || this.charactersQuery.isLoading() || this.profilesQuery.isLoading(),
  );
  protected readonly error = computed(() => {
    const failure = this.chatsQuery.error();
    return failure ? getErrorMessage(failure, 'An error occurred') : null;
  });

  /** The chats quick-hide leaves in, as cards. */
  protected readonly cards = computed(() =>
    (this.chatsQuery.data()?.chats ?? [])
      .filter((chat) => {
        const characterTags = chat.tags.map((t) => t.tag.id);
        for (const participant of chat.participants) {
          if (participant.character?.tags) characterTags.push(...participant.character.tags);
        }
        return !this.visibility?.shouldHideChat({ characterTags, conciergeState: chat.conciergeState });
      })
      .map((chat) => transformSalonChatToCardData(chat)),
  );

  /** The chat just imported: brought to view with an arrow beside it. */
  protected readonly highlightedChatId = signal<string | null>(null);
  private readonly cardElements = viewChildren(ChatCard, { read: ElementRef<HTMLElement> });

  constructor() {
    afterRenderEffect((onCleanup) => {
      const id = this.highlightedChatId();
      if (!id) return;
      const element = untracked(
        () => this.cardElements()[this.cards().findIndex((card) => card.id === id)]?.nativeElement,
      );
      if (!element) return;
      element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const timer = setTimeout(() => this.highlightedChatId.set(null), HIGHLIGHT_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** The import wizard made a chat: re-read every chat list, then point at it. */
  async importCompleted(chatId: string): Promise<void> {
    await this.queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists });
    this.highlightedChatId.set(chatId);
  }

  protected async deleteChat(chatId: string): Promise<void> {
    if (await this.chatActions.deleteChat(chatId)) await this.chatsQuery.refetch();
  }

  protected async reextractMemories(chatId: string): Promise<void> {
    if (await this.chatActions.reextractMemories(chatId)) await this.chatsQuery.refetch();
  }

  /** Queue the chat's transcription into the search index. */
  protected async renderConversation(chatId: string): Promise<void> {
    try {
      await apiFetch(`/api/v1/chats/${chatId}?action=render-conversation`, { method: 'POST' });
      this.toasts.success('Conversation rendering queued', { action: this.openTasksQueue });
      notifyQueueChange();
      await this.chatsQuery.refetch();
    } catch (err) {
      this.toasts.error(
        err instanceof ApiFetchError
          ? apiErrorMessage(err, 'Failed to queue conversation rendering')
          : getErrorMessage(err, 'Failed to render conversation'),
      );
    }
  }
}
