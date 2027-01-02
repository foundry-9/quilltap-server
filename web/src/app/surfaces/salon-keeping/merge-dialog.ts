import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import type { ChatListResponse, ChatListRow } from '@/lib/api/contract/responses/chats';
import { chatActivityAt } from '@/lib/chat/chat-activity';
import { formatRelativeDate } from '@/lib/format-time';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { DisguiseSelection } from '@/lib/schemas/disguise.types';
import { disguisesAsBefore } from '@/lib/ui/disguises/ledger-overlay';
import { mergeCandidates, presentCharacters } from '@/lib/ui/salon/merge-conversation';
import type { OutfitSelection, PreviousOutfitSummary } from '@/lib/ui/wardrobe/outfit-selection';

import { ErrorAlert } from '../../ui/error-alert';
import { Icon } from '../../ui/icon';
import { injectLoadFailure } from '../../ui/load-failure';
import { Modal, ModalFooter, ModalHeaderActions } from '../../ui/modal';
import { now } from '../../ui/now';
import { ToastService } from '../../ui/toast.service';
import { DisguiseSelector } from '../disguises/disguise-selector';
import { injectDisguiseLedger } from '../disguises/wearing-data';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { OutfitSelector } from '../wardrobe/outfit-selector';

/**
 * Merge In: another conversation's characters, and a recap of where it left
 * off, folded into this one. First which conversation, then who comes, in what
 * clothes and under what face. Whoever is here already is left out, as the
 * server leaves them out.
 */
@Component({
  selector: 'qt-merge-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguiseSelector, ErrorAlert, Icon, Modal, ModalFooter, ModalHeaderActions, OutfitSelector],
  host: { class: 'contents' },
  template: `
    <!-- Choices, and a search: nothing typed that is worth guarding. -->
    <qt-modal
      [title]="source() ? 'Merge “' + source()!.title + '”' : 'Merge a Conversation In'"
      maxWidth="2xl"
      [busy]="merging()"
      [dirty]="false"
      footerClass="qt-dialog-footer-default flex items-center justify-between"
      (closed)="dialog.close()"
    >
      <ng-container qtModalHeaderActions>
        <button type="button" aria-label="Close" class="qt-button qt-button-ghost p-2" [disabled]="merging()" (click)="dialog.close()">
          <qt-icon name="close" class="w-6 h-6" />
        </button>
      </ng-container>

      @if (source(); as from) {
        <div class="space-y-4">
          @if (incoming().length === 0) {
            <div class="py-8 text-center qt-text-secondary">Everyone from that conversation is already here — nothing to merge.</div>
          } @else {
            <p class="text-sm qt-text-secondary">Choose who joins this conversation as LLM-driven participants. A recap of “{{ from.title }}” will be added at the latest point.</p>
            <div>
              <span id="merge-who-joins" class="mb-2 qt-label">Who joins</span>
              <div class="space-y-1.5" role="group" aria-labelledby="merge-who-joins">
                @for (character of incoming(); track character.id) {
                  <label class="flex items-center gap-2 rounded px-2 py-1.5 text-sm transition cursor-pointer hover:qt-bg-muted/40">
                    <input
                      type="checkbox"
                      class="qt-checkbox"
                      [checked]="!left().has(character.id)"
                      [disabled]="merging()"
                      (change)="toggle(character.id)"
                    />
                    <span class="qt-text-primary">{{ character.name }}</span>
                  </label>
                }
              </div>
              @if (joining().length === 0) {
                <p class="mt-2 text-xs qt-text-warning italic">Select at least one character to merge in.</p>
              }
            </div>
            @if (joining().length > 0) {
              @if (outfits.isLoading()) {
                <div class="py-4 text-center qt-text-secondary">Reading their wardrobes…</div>
              } @else {
                <qt-outfit-selector
                  [characters]="joining()"
                  [disabled]="merging()"
                  [sourceChatId]="from.id"
                  [previousOutfitSummary]="outfits.data()?.summary ?? null"
                  [chatId]="session.chatId()"
                  (selectionsChanged)="outfitSelections.set($event)"
                />
                <qt-disguise-selector
                  [characters]="joining()"
                  [defaultModes]="asBefore().modes"
                  [previousDisguises]="asBefore().previous"
                  [disabled]="merging()"
                  [chatId]="session.chatId()"
                  (selectionsChanged)="disguiseSelections.set($event)"
                />
              }
            }
          }
        </div>
      } @else {
        <div class="space-y-3">
          <p class="text-sm qt-text-secondary">Choose a conversation to fold into this one. Its characters and a recap of where it left off will be brought in at the latest point here.</p>
          <input
            #term
            type="text"
            class="qt-input"
            aria-label="Search conversations"
            placeholder="Search conversations…"
            [value]="search()"
            (input)="search.set(term.value)"
          />
          @if (chats.isLoading()) {
            <div class="py-12 text-center qt-text-secondary">Gathering conversations…</div>
          } @else if (chatsFailure(); as failure) {
            <qt-error-alert retryable [message]="failure" (retried)="chats.refetch()" />
          } @else if (candidates().length === 0) {
            <div class="py-12 text-center qt-text-secondary">{{ search() ? 'No matching conversations.' : 'No other conversations to merge in.' }}</div>
          } @else {
            <div class="space-y-2">
              @for (row of candidates(); track row.chat.id) {
                <button
                  type="button"
                  class="w-full rounded-lg border qt-border-default p-3 text-left transition"
                  [class]="row.isRunning ? 'cursor-not-allowed' : 'hover:qt-border-primary/50 hover:qt-bg-muted/50'"
                  [disabled]="row.isRunning"
                  (click)="pick(row.chat)"
                >
                  <div class="flex items-baseline justify-between gap-3">
                    <span class="flex items-center gap-2 min-w-0">
                      <span class="font-semibold truncate" [class]="row.isRunning ? 'qt-text-secondary' : 'qt-text-primary'">{{ row.chat.title || 'Untitled conversation' }}</span>
                      @if (row.isAutonomous) {
                        <span class="inline-flex items-center gap-1 rounded-full qt-bg-muted qt-text-secondary px-2 py-0.5 text-xs font-semibold shrink-0">
                          <qt-icon name="clock" class="w-3 h-3" />
                          Autonomous
                        </span>
                      }
                      @if (row.isRunning) {
                        <span class="inline-flex items-center rounded-full qt-badge-autonomous-running px-2 py-0.5 text-xs font-semibold shrink-0">
                          Running
                        </span>
                      }
                    </span>
                    <span class="text-xs qt-text-secondary shrink-0">{{ when(row.at) }}</span>
                  </div>
                  <div class="mt-1 text-xs qt-text-secondary truncate">{{ row.company || 'No characters' }}</div>
                  @if (row.isRunning) {
                    <div class="mt-1 text-xs qt-text-warning">Pause or stop this room before merging it in.</div>
                  }
                </button>
              }
            </div>
          }
        </div>
      }

      <ng-container qtModalFooter>
        @if (source()) {
          <button type="button" class="qt-button qt-button-ghost" [disabled]="merging()" (click)="source.set(null)">← Back</button>
        } @else {
          <span></span>
        }
        <div class="flex items-center gap-2">
          <button type="button" class="qt-button qt-button-ghost" [disabled]="merging()" (click)="dialog.close()">Cancel</button>
          @if (source()) {
            <button type="button" class="qt-button qt-button-primary" [disabled]="merging() || joining().length === 0" (click)="merge()">
              {{ merging() ? 'Merging…' : joining().length > 1 ? 'Merge In (' + joining().length + ')' : 'Merge In' }}
            </button>
          }
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class MergeDialog {
  protected readonly dialog = inject(SalonDialogRef);
  protected readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  // The dialog can sit open for a while, and "12m ago" goes on counting.
  private readonly now = now(60_000);

  protected readonly search = signal('');
  /** The conversation chosen; none yet is the first step. */
  protected readonly source = signal<ChatListRow | null>(null);
  /** Those of it who stay behind. */
  protected readonly left = signal<ReadonlySet<string>>(new Set());
  protected readonly outfitSelections = signal<OutfitSelection[]>([]);
  protected readonly disguiseSelections = signal<DisguiseSelection[]>([]);
  protected readonly merging = signal(false);

  protected readonly chats = injectQuery(() => ({
    queryKey: queryKeys.chats.list({ includeAutonomous: true }),
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<ChatListResponse>('/api/v1/chats?includeAutonomous=true', { signal: abort }),
  }));
  protected readonly chatsFailure = injectLoadFailure(this.chats, 'The list of conversations', 'The conversations could not be read.');
  protected readonly candidates = computed(() =>
    mergeCandidates(this.chats.data()?.chats ?? [], this.session.chatId(), this.search()).map((chat) => ({
      chat,
      at: chatActivityAt(chat),
      company: presentCharacters(chat).map(({ name }) => name).join(', '),
      isAutonomous: chat.chatType === 'autonomous',
      isRunning: chat.chatType === 'autonomous' && chat.runState === 'running',
    })),
  );

  protected readonly outfits = injectQuery(() => {
    const id = this.source()?.id ?? 'none';
    return {
      queryKey: queryKeys.wardrobe.outfitSummary(id),
      queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
        apiFetch<{ summary: PreviousOutfitSummary }>(`/api/v1/chats/${id}?action=outfit-summary`, { signal: abort }),
      enabled: this.source() !== null,
    };
  });

  // Each arrives under the face the source chat has them in now, unless told otherwise.
  private readonly sourceDisguises = injectDisguiseLedger(() => this.source()?.id ?? null).overlay;
  protected readonly asBefore = computed(() => disguisesAsBefore(this.sourceDisguises()));

  private readonly here = computed(
    () => new Set((this.session.chat()?.participants ?? []).flatMap((p) => (p.type === 'CHARACTER' && p.character?.id ? [p.character.id] : []))),
  );
  protected readonly incoming = computed(() => {
    const source = this.source();
    return source ? presentCharacters(source).filter(({ id }) => !this.here().has(id)) : [];
  });
  protected readonly joining = computed(() => this.incoming().filter(({ id }) => !this.left().has(id)));

  protected when(at: string): string {
    return formatRelativeDate(at, this.now());
  }

  protected pick(chat: ChatListRow): void {
    if (chat.chatType === 'autonomous' && chat.runState === 'running') return;
    this.outfitSelections.set([]);
    this.disguiseSelections.set([]);
    this.left.set(new Set());
    this.source.set(chat);
  }

  protected toggle(characterId: string): void {
    this.left.update((left) => {
      const next = new Set(left);
      if (!next.delete(characterId)) next.add(characterId);
      return next;
    });
  }

  protected async merge(): Promise<void> {
    const source = this.source();
    const joining = this.joining();
    const characterIds = joining.map(({ id }) => id);
    if (!source || characterIds.length === 0) return;
    const coming = <S extends { characterId: string }>(all: S[]) => all.filter((one) => characterIds.includes(one.characterId));
    const disguiseSelections = coming(this.disguiseSelections());
    this.merging.set(true);
    try {
      const data = await this.session.change<{ merge?: { mergedCharacterIds?: string[]; notSeated?: { characterId: string; reason: string }[] } } | undefined>('merge-conversation', {
        sourceChatId: source.id,
        characterIds,
        outfitSelections: coming(this.outfitSelections()),
        // "Arrives as": only the rows the operator changed.
        ...(disguiseSelections.length > 0 ? { disguiseSelections } : {}),
      });
      const count = data?.merge?.mergedCharacterIds?.length ?? characterIds.length;
      this.toasts.success(
        count === 1 ? `Merged 1 character from “${source.title}”` : `Merged ${count} characters from “${source.title}”`,
      );
      for (const { characterId, reason } of data?.merge?.notSeated ?? []) {
        this.toasts.error(`${joining.find(({ id }) => id === characterId)?.name ?? 'Somebody'} was not merged in: ${reason}`);
      }
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.chats.all });
      await this.session.data.fetchChat();
      this.dialog.close();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to merge conversation'));
    } finally {
      this.merging.set(false);
    }
  }
}
