import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { formatRelativeDate } from '@/lib/format-time';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { WARDROBE_SLOT_META, WARDROBE_SLOT_TYPES } from '@/lib/schemas/wardrobe.types';
import type { ConfirmFn } from '@/lib/ui/confirm';
import { staleCount, type OutfitHistoryEntry, type OutfitHistoryResponse } from '@/lib/ui/wardrobe/outfit-history';

import { now } from '../../ui/now';

/** An entry as it is drawn. */
function drawn(entry: OutfitHistoryEntry, characterName: string, nowMs: number) {
  const stale = staleCount(entry);
  return {
    entry,
    when: formatRelativeDate(entry.at, nowMs),
    at: new Date(entry.at).toLocaleString(),
    wearTitle:
      stale > 0
        ? `${stale} item${stale === 1 ? ' in this outfit is' : 's in this outfit are'} no longer available and will be left off.`
        : `Return ${characterName} to outfit ${entry.index}`,
    pieces: WARDROBE_SLOT_TYPES.flatMap((slot) =>
      (entry.slots[slot] ?? []).map((item) => {
        const gone = item.archived || item.missing;
        const { label, badgeClass } = WARDROBE_SLOT_META[slot];
        return {
          key: `${slot}:${item.itemId}`,
          badgeClass: gone ? 'qt-badge-secondary' : badgeClass,
          title: `${label}${gone ? (item.missing ? ' — no longer exists' : ' — archived') : ''}`,
          text: `${item.title ?? item.itemId}${item.missing ? ' · gone' : item.archived ? ' · archived' : ''}`,
        };
      }),
    ),
  };
}

/**
 * One character's numbered outfits in this chat, newest first, with *Wear
 * again* on every one but the current. The port of `OutfitHistoryTab`
 * (`components/wardrobe/outfit-history-tab.tsx`).
 *
 * *Wear again* stages, like every other gesture here: the outfit appears on
 * the Live outfit tab and nothing is sent until Done. It replaces any other
 * staging, so when there is some the operator is asked first; a staged pick
 * can be taken back with *Unstage*.
 */
@Component({
  selector: 'qt-outfit-history-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-2 mb-3' },
  template: `
    <p class="qt-text-xs qt-text-secondary px-1">
      Every change of clothes in this chat, numbered from the outfit they arrived in. Wear again stages one on the Live outfit tab; it goes on when you click Done, and Aurora will say so.
    </p>

    @if (history.isLoading()) {
      <p class="qt-text-xs qt-text-muted px-1">Consulting the record…</p>
    }
    @if (history.isError()) {
      <p class="qt-text-xs qt-text-danger px-1">{{ failure() }}</p>
    }
    @if (history.isSuccess() && entries().length === 0) {
      <p class="qt-text-xs qt-text-muted px-1">No outfits recorded yet. The first change of clothes starts the record.</p>
    }

    <ul class="space-y-2">
      @for (row of entries(); track row.entry.index) {
        <li class="qt-card p-2" [attr.data-testid]="'outfit-history-entry-' + row.entry.index">
          <div class="flex items-center gap-2 mb-1">
            <span class="qt-badge text-xs">#{{ row.entry.index }}</span>
            <span class="qt-text-xs qt-text-secondary" [attr.title]="row.at">{{ row.when }}</span>
            <span class="qt-text-xs qt-text-secondary">· {{ row.entry.changedBy }}</span>
            <span class="flex-1"></span>
            @if (row.entry.index === stagedIndex()) {
              <span class="qt-badge text-xs">Staged — on at Done</span>
              <button
                type="button"
                class="qt-button-secondary qt-button-sm"
                (click)="unstaged.emit()"
                [attr.title]="'Leave ' + characterName() + ' in what they are wearing now'"
              >Unstage</button>
            } @else if (row.entry.isCurrent) {
              <span class="qt-badge text-xs">Wearing now</span>
            } @else {
              <button type="button" class="qt-button-secondary qt-button-sm" (click)="wearAgain(row.entry)" [attr.title]="row.wearTitle">Wear again</button>
            }
          </div>
          <p class="qt-text-xs mb-1">{{ row.entry.summary }}</p>
          @if (row.pieces.length === 0) {
            <p class="qt-text-xs qt-text-muted italic">Nothing at all.</p>
          } @else {
            <div class="flex flex-wrap gap-1">
              @for (piece of row.pieces; track piece.key) {
                <span class="qt-badge text-xs" [class]="piece.badgeClass" [attr.title]="piece.title">{{ piece.text }}</span>
              }
            </div>
          }
        </li>
      }
    </ul>
  `,
})
export class OutfitHistoryTab {
  readonly chatId = input.required<string>();
  readonly characterId = input.required<string>();
  readonly characterName = input.required<string>();
  /** The Live tab holds unsaved staged edits for this character. */
  readonly hasStagedEdits = input.required<boolean>();
  /** The index the staging returns this character to, if any. */
  readonly stagedIndex = input.required<number | null>();
  readonly requestConfirmation = input.required<ConfirmFn>();

  /** Stage a return to an outfit on the Live tab. */
  readonly staged = output<OutfitHistoryEntry>();
  /** Throw away this character's staged edits (a staged pick included). */
  readonly unstaged = output<void>();

  private readonly now = now(60_000);
  protected readonly history = injectQuery(() => {
    const chatId = this.chatId();
    const characterId = this.characterId();
    return {
      queryKey: queryKeys.wardrobe.history(chatId, characterId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<OutfitHistoryResponse>(
          `/api/v1/chats/${chatId}?action=wardrobe-history&characterId=${encodeURIComponent(characterId)}`,
          { signal },
        ),
    };
  });
  protected readonly failure = computed(() =>
    apiErrorMessage(this.history.error(), 'The outfit record could not be read.'),
  );
  protected readonly entries = computed(() =>
    [...(this.history.data()?.entries ?? [])]
      .sort((a, b) => b.index - a.index)
      .map((entry) => drawn(entry, this.characterName(), this.now())),
  );

  protected async wearAgain(entry: OutfitHistoryEntry): Promise<void> {
    // A staged pick that still stands is simply replaced; other edits are the
    // operator's to give up.
    if (this.hasStagedEdits() && this.stagedIndex() === null) {
      const confirmed = await this.requestConfirmation()({
        body: `Discard the staged changes to ${this.characterName()}'s outfit and stage outfit ${entry.index} instead?`,
        confirmLabel: 'Discard changes',
        tone: 'danger',
      });
      if (!confirmed) return;
    }
    this.staged.emit(entry);
  }
}
