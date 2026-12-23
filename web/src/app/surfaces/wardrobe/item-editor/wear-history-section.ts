import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { formatDate } from '@/lib/format-time';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { WardrobeWearHistoryResponse } from '@/lib/ui/wardrobe/wear-history.types';
import { formatWornWhen } from '@/lib/wardrobe/wear-display';

/**
 * The read-only foot of the item editor: when the item was made, how often it
 * has been put on, first and last wear (with a link to the chat, when it
 * still exists) and who has worn it. The port of `WardrobeWearHistorySection`
 * (`components/wardrobe/wardrobe-item-editor/WardrobeWearHistorySection.tsx`).
 * An existing item only: a new one has no history.
 */
@Component({
  selector: 'qt-wardrobe-wear-history-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <section [attr.aria-labelledby]="headingId()" class="border-t qt-border-default pt-4">
      <h3 [id]="headingId()" class="qt-label mb-2">Wear history</h3>

      @if (query.isLoading()) {
        <p class="qt-text-xs qt-text-secondary">Consulting the ledger…</p>
      } @else if (query.isError()) {
        <p class="qt-text-xs qt-text-secondary">The wear ledger could not be read just now.</p>
      } @else {
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          @if (createdAt(); as created) {
            <div class="contents">
              <dt class="qt-text-secondary">Created</dt>
              <dd class="qt-text">{{ date(created) }}</dd>
            </div>
          }
          @if (history(); as ledger) {
            <div class="contents">
              <dt class="qt-text-secondary">Times worn</dt>
              <dd class="qt-text">{{ ledger.wearCount }}</dd>
            </div>
            @if (ledger.wearCount > 0) {
              <div class="contents">
                <dt class="qt-text-secondary">First worn</dt>
                <dd class="qt-text">{{ date(ledger.firstWornAt) }}</dd>
              </div>
              <div class="contents">
                <dt class="qt-text-secondary">Last worn</dt>
                <dd class="qt-text">{{ date(ledger.lastWornAt) }}@if (query.data()?.lastWornChat; as chat) {, in <a [href]="'/salon/' + chat.id" class="qt-link">“{{ chat.title }}”</a>} @else if (ledger.lastWornChatId) {, in a chat since deleted}</dd>
              </div>
            }
            @if (wearers().length > 0) {
              <div class="contents">
                <dt class="qt-text-secondary">Worn by</dt>
                <dd>
                  <ul class="space-y-1">
                    @for (wearer of wearers(); track wearer.key) {
                      <li class="flex items-center gap-2 qt-text">
                        @if (wearer.avatarUrl) {
                          <img
                            [src]="wearer.avatarUrl"
                            alt=""
                            class="w-5 h-5 rounded-full object-cover qt-bg-muted border qt-border-default flex-shrink-0"
                          />
                        } @else {
                          <span aria-hidden="true" class="w-5 h-5 rounded-full qt-bg-muted border qt-border-default flex-shrink-0"></span>
                        }
                        <span class="min-w-0 break-words">{{ wearer.name }}</span>
                        <span class="qt-text-xs qt-text-secondary">{{ wearer.tally }}</span>
                      </li>
                    }
                  </ul>
                </dd>
              </div>
            }
          }
        </dl>
        @if (isComposite()) {
          <p class="mt-2 qt-text-xs qt-text-secondary">Wearing this outfit also counts a wear for each garment it put on.</p>
        }
      }
    </section>
  `,
})
export class WardrobeWearHistorySection {
  readonly itemId = input.required<string>();
  /** The item's own GET URL. */
  readonly itemUrl = input.required<string>();
  readonly createdAt = input<string | null | undefined>(null);
  /** An outfit: wearing it credits its garments too. */
  readonly isComposite = input(false);

  protected readonly query = injectQuery(() => {
    const itemId = this.itemId();
    const itemUrl = this.itemUrl();
    return {
      queryKey: queryKeys.wardrobe.wearHistory(itemId, itemUrl),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<WardrobeWearHistoryResponse>(`${itemUrl}?action=wear-history`, { signal }),
      // Opened rarely and always wanted current: a wear may have landed since.
      staleTime: 0,
    };
  });

  protected readonly headingId = computed(() => `wear-history-${this.itemId()}`);
  protected readonly history = computed(() => this.query.data()?.history);
  protected readonly wearers = computed(() => {
    const known = new Map((this.query.data()?.wearers ?? []).map((who) => [who.characterId ?? '', who]));
    return (this.history()?.wearers ?? []).map((wearer) => {
      const who = known.get(wearer.characterId ?? '');
      return {
        key: wearer.characterId ?? 'unattributed',
        name: who?.name ?? (wearer.characterId === null ? 'Unattributed' : 'A departed character'),
        avatarUrl: who?.avatarUrl ?? null,
        tally: `${wearer.wearCount}×, last ${formatWornWhen(wearer.lastWornAt)}`,
      };
    });
  });

  protected readonly date = formatDate;
}
