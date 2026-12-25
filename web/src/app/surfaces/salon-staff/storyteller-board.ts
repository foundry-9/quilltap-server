import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { TIER_LABELS, type StorytellerBid, type StorytellerOrder } from '@/lib/schemas/storyteller.types';
import { disguisedFace } from '@/lib/ui/disguises/ledger-overlay';
import { TIER_BADGE, arrangeBids, cardClass, ordinal, statusLine } from '@/lib/ui/salon/storyteller-board';

import { RealtimeService } from '../../data/realtime.service';
import { askForBid, letRoundLie, readStorytellerRound } from '../../data/salon-staff';
import { Avatar, type AvatarImageSource } from '../../ui/avatar';
import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import { SalonSession } from '../salon/salon-session';
import { CardHandle, CardSorter, SortableCard } from './card-sorter';

/** The re-read while the realtime socket is down. */
const FALLBACK_POLL_MS = 60_000;

/**
 * The bids of a Storyteller's round, above the composer: a card for each seat
 * asked, filled in as it answers. The operator ticks those who go ahead and
 * runs them in order or all at once, or lets the round lie. Cards dragged into
 * an order speak in it; left alone, the room's rotation decides. A round that
 * is over folds to a line.
 *
 * A bid to destroy goes ahead alone, and "Select all" leaves it out.
 */
@Component({
  selector: 'qt-storyteller-board',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, CardHandle, CardSorter, Icon, SortableCard],
  host: { class: 'contents' },
  template: `
    @if (summary(); as text) {
      <div class="qt-storyteller-summary" role="status">
        <qt-icon name="users" class="w-3.5 h-3.5" />
        <span>{{ text }}</span>
      </div>
    } @else if (round()) {
      <section class="qt-storyteller-board" aria-label="The storyteller's board">
        <div class="qt-storyteller-board-header">
          <span>
            The company bids
            @if (pending() > 0) {
              <span class="qt-storyteller-meta"> — {{ pending() }} still considering…</span>
            }
          </span>
          <span class="qt-storyteller-board-tools">
            @if (arranged()) {
              <button
                type="button"
                class="qt-button-ghost qt-button-sm"
                title="Put the cards back and let the room's rotation set the order"
                [disabled]="shut()"
                (click)="arrangement.set(null)"
              >
                Reset order
              </button>
            }
            <button type="button" class="qt-button-ghost qt-button-sm" [disabled]="shut() || biddable().length === 0" (click)="selectAll()">Select all</button>
          </span>
        </div>

        <qt-card-sorter #sorter (reordered)="arrangement.set($event)">
          <div class="qt-storyteller-cards">
            @for (bid of cards(); track bid.participantId) {
              <div
                [qtSortableCard]="bid.participantId"
                [movable]="bid.status === 'bid' && !shut()"
                [class]="cardClass(bid, isChosen(bid), bid.status === 'bid' && !shut(), sorter.drag()?.id === bid.participantId)"
              >
                <div class="qt-storyteller-card-head">
                  @if (placeOf(bid); as place) {
                    <span class="qt-storyteller-card-order" [title]="'Speaks ' + ordinal(place)">{{ place }}</span>
                  }
                  @if (bid.status === 'bid') {
                    <input
                      type="checkbox"
                      [checked]="isChosen(bid)"
                      [disabled]="shut()"
                      [attr.aria-label]="'Let ' + bid.characterName + ' go ahead'"
                      (change)="toggle(bid)"
                    />
                  }
                  <qt-avatar [name]="bid.characterName" [src]="faceOf(bid.participantId)" size="xs" />
                  <span class="qt-storyteller-card-name" [title]="bid.characterName">{{ bid.characterName }}</span>
                  @if (bid.status === 'bid' && bid.tier; as tier) {
                    <span [class]="'qt-badge ' + tierBadge[tier]">{{ tierLabels[tier] }}</span>
                  }
                  @if (bid.status === 'bid' && !shut()) {
                    <button type="button" qtCardHandle class="qt-storyteller-card-handle" [attr.aria-label]="'Move ' + bid.characterName + '’s card'">⋮⋮</button>
                  }
                </div>
                @if (bid.status === 'bid' && bid.plan) {
                  <div class="qt-storyteller-plan">{{ bid.plan }}</div>
                }
                @if (statusLine(bid); as line) {
                  <div class="qt-storyteller-meta">{{ line }}</div>
                }
                @if (bid.status === 'bid') {
                  @if (bid.tier === 'destroy') {
                    <div class="qt-storyteller-warning">This bid means to delete something, and cannot be undone. It goes ahead alone.</div>
                  }
                  @if (bid.tierRaised && bid.statedTier && bid.tier) {
                    <div class="qt-storyteller-meta">
                      Asked for {{ tierLabels[bid.statedTier] }}, named {{ bid.tier === 'act' ? 'an' : 'a' }} {{ tierLabels[bid.tier] }} tool.
                    </div>
                  }
                  @if (bid.tools.length > 0) {
                    <div class="qt-storyteller-meta">Tools: {{ bid.tools.join(', ') }}</div>
                  }
                  @if (bid.reason) {
                    <div class="qt-storyteller-meta">{{ bid.reason }}</div>
                  }
                }
                <div class="qt-storyteller-meta">Talkativeness {{ bid.talkativeness.toFixed(2) }}{{ bid.silent ? ' · silent' : '' }}</div>
                @if (bid.status === 'kept-quiet' || bid.status === 'error') {
                  <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="shut() || asking()" (click)="ask(bid)">Ask anyway</button>
                }
              </div>
            }
          </div>
        </qt-card-sorter>

        @if (biddable().length > 1) {
          <div class="qt-storyteller-meta">{{
            arranged() ? 'Chosen bids run in the order shown.' : 'Drag the cards to set the running order; left alone, the room’s rotation decides.'
          }}</div>
        }
        @if (destroyMixed()) {
          <div class="qt-storyteller-warning">A Destroy bid must be chosen on its own.</div>
        }

        <div class="qt-storyteller-actions">
          <button type="button" class="qt-button-primary qt-button-sm" [disabled]="shut() || chosenBids().length === 0 || destroyMixed()" (click)="run('sequential')">
            Run in order
          </button>
          <button
            type="button"
            class="qt-button-secondary qt-button-sm"
            title="Simple and Lookup bids speak at once; Act and Destroy bids follow one at a time"
            [disabled]="shut() || chosenBids().length < 2 || destroyMixed()"
            (click)="run('simultaneous')"
          >
            All at once
          </button>
          <button type="button" class="qt-button-ghost qt-button-sm" [disabled]="shut() || lying()" (click)="letLie()">Let it lie</button>
        </div>
      </section>
    }
  `,
})
export class StorytellerBoard {
  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  private readonly realtime = inject(RealtimeService);
  protected readonly cardClass = cardClass;
  protected readonly statusLine = statusLine;
  protected readonly ordinal = ordinal;
  protected readonly tierBadge = TIER_BADGE;
  protected readonly tierLabels = TIER_LABELS;

  private readonly key = computed(() => queryKeys.chats.storytellerRound(this.session.chatId()));
  private readonly query = injectQuery(() => ({
    queryKey: this.key(),
    queryFn: ({ signal: abort }: { signal: AbortSignal }) => readStorytellerRound(this.session.chatId(), abort),
    enabled: !!this.session.chatId(),
    refetchInterval: this.realtime.refetchInterval(FALLBACK_POLL_MS),
  }));
  protected readonly round = computed(() => this.query.data()?.round ?? null);
  private readonly roundId = computed(() => this.round()?.id ?? null);

  // A new round begins with nobody ticked and the cards in their own order.
  private readonly chosen = linkedSignal<string | null, ReadonlySet<string>>({ source: this.roundId, computation: () => new Set() });
  /** The order the operator has set by hand. */
  protected readonly arrangement = linkedSignal<string | null, string[] | null>({ source: this.roundId, computation: () => null });
  protected readonly arranged = computed(() => this.arrangement() !== null);

  private readonly running = signal(false);
  protected readonly asking = signal(false);
  protected readonly lying = signal(false);
  /** The room is speaking, or about to: the board waits. */
  protected readonly shut = computed(() => {
    const { streams, regeneration } = this.session;
    return this.running() || streams.inFlight() || streams.sending() || streams.responding() || regeneration.running();
  });

  protected readonly cards = computed(() => arrangeBids(this.round()?.bids ?? [], this.arrangement()));
  protected readonly biddable = computed(() => this.cards().filter((bid) => bid.status === 'bid'));
  /** In the board's order, which is the order they run in once the operator has set it. */
  protected readonly chosenBids = computed(() => this.biddable().filter((bid) => this.isChosen(bid)));
  protected readonly pending = computed(() => (this.round()?.bids ?? []).filter((bid) => bid.status === 'pending').length);
  protected readonly destroyMixed = computed(() => this.chosenBids().length > 1 && this.chosenBids().some((bid) => bid.tier === 'destroy'));

  /** What became of a round that is no longer open. */
  protected readonly summary = computed(() => {
    const round = this.round();
    if (!round || round.status === 'open') return null;
    const names = round.selection?.names ?? [];
    if (round.status === 'running') return `Speaking now: ${names.join(', ')}`;
    if (round.closedReason === 'let-lie') return 'The last round was let lie.';
    if (round.closedReason === 'superseded' || round.closedReason === 'abandoned') return 'The last round closed unrun.';
    return names.length > 0
      ? `Last round: ${names.join(', ')}${round.selection?.order === 'simultaneous' ? ' (all at once)' : ''}`
      : 'The last round has run.';
  });

  protected isChosen(bid: StorytellerBid): boolean {
    return this.chosen().has(bid.participantId);
  }

  /** When a chosen bid speaks, once the operator has set an order. */
  protected placeOf(bid: StorytellerBid): number {
    return this.arranged() ? this.chosenBids().indexOf(bid) + 1 : 0;
  }

  protected faceOf(participantId: string): string | AvatarImageSource | null {
    const disguise = this.session.disguises().disguiseAt(participantId);
    if (disguise) return disguisedFace(disguise).avatarUrl ?? null;
    const character = this.session.chat()?.participants.find((p) => p.id === participantId)?.character;
    return (character as AvatarImageSource | null | undefined) ?? null;
  }

  protected toggle(bid: StorytellerBid): void {
    const next = new Set(this.chosen());
    if (!next.delete(bid.participantId)) {
      for (const other of this.biddable()) {
        if (bid.tier === 'destroy' || other.tier === 'destroy') next.delete(other.participantId);
      }
      next.add(bid.participantId);
    }
    this.chosen.set(next);
  }

  protected selectAll(): void {
    this.chosen.set(new Set(this.biddable().filter((bid) => bid.tier !== 'destroy').map((bid) => bid.participantId)));
  }

  protected async ask(bid: StorytellerBid): Promise<void> {
    await this.settle(this.asking, 'Could not ask for that bid', (roundId) => askForBid(this.session.chatId(), roundId, bid.participantId));
  }

  protected async letLie(): Promise<void> {
    await this.settle(this.lying, 'Could not close the round', (roundId) => letRoundLie(this.session.chatId(), roundId));
  }

  protected async run(order: StorytellerOrder): Promise<void> {
    const roundId = this.roundId();
    const ids = this.chosenBids().map((bid) => bid.participantId);
    if (!roundId || ids.length === 0) return;
    this.running.set(true);
    try {
      await this.session.streams.runStorytellerSelection(roundId, ids, order, this.arranged());
    } finally {
      this.running.set(false);
      this.readAgain();
    }
  }

  private async settle(busy: { set: (value: boolean) => void }, failure: string, act: (roundId: string) => Promise<unknown>): Promise<void> {
    const roundId = this.roundId();
    if (!roundId) return;
    busy.set(true);
    try {
      await act(roundId);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, failure));
    } finally {
      busy.set(false);
      this.readAgain();
    }
  }

  private readAgain(): void {
    void this.queryClient.invalidateQueries({ queryKey: this.key() });
  }
}
