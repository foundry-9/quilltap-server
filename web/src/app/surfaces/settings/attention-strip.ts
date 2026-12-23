import { ChangeDetectionStrategy, Component, computed, inject, input, output, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  attentionChipHref,
  attentionChips,
  type AttentionApiKeyRow,
  type AttentionChip,
  type AttentionProviderRow,
  type BackfillProgressResponse,
  type TasksQueueStatsResponse,
} from '@/lib/settings/attention';

import { injectPlugins } from '../../data/plugins';
import { injectApiKeys, injectProviders } from '../../data/profiles';
import { Icon } from '../../ui/icon';
import { ChatSettingsState } from './chat-settings-state';

/**
 * The lit chips and whether every question behind them has been answered: the
 * port of `useAttentionChips` (`components/settings/AttentionStrip.tsx`).
 * Which condition lights which chip is `lib/settings/attention.ts`, shared
 * with React. The queries are the cards' own (the same keys and addresses), so
 * the cache is shared with them. Call it where it may inject and where
 * {@link ChatSettingsState} is provided.
 */
export function injectAttentionChips(): { chips: Signal<AttentionChip[]>; ready: Signal<boolean> } {
  const state = inject(ChatSettingsState);
  const apiKeys = injectApiKeys<AttentionApiKeyRow>();
  const providers = injectProviders<AttentionProviderRow>({ staleTime: Infinity });
  const backfill = injectQuery(() => ({
    queryKey: queryKeys.memories.backfillProgress,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<BackfillProgressResponse>('/api/v1/memories?action=backfill-embeddings', { signal }),
  }));
  const tasks = injectQuery(() => ({
    queryKey: queryKeys.system.tasksQueue,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<TasksQueueStatsResponse>('/api/v1/system/tools?action=tasks-queue', { signal }),
  }));
  const plugins = injectPlugins();

  return {
    chips: computed(() =>
      attentionChips({
        settings: state.settings(),
        apiKeys: apiKeys.data(),
        providers: providers.data(),
        connectionProfiles: state.connectionProfiles(),
        imageProfiles: state.imageProfiles(),
        embeddingProfiles: state.embeddingProfiles(),
        backfill: backfill.data(),
        tasks: tasks.data(),
        plugins: plugins.data(),
      }),
    ),
    ready: computed(
      () =>
        !state.loading() &&
        !state.loadingProfiles() &&
        !apiKeys.isLoading() &&
        !providers.isLoading() &&
        !backfill.isLoading() &&
        !tasks.isLoading() &&
        !plugins.isLoading(),
    ),
  };
}

/**
 * The attention strip: a row of chips above the Settings rail, one per
 * condition the page can already know. The port of `AttentionStrip`. Each chip
 * names the condition and links to the card that fixes it. Nothing lit,
 * nothing rendered.
 */
@Component({
  selector: 'qt-attention-strip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  // A block while it draws something: its parent spaces its children with
  // margins, which a `contents` box cannot take and an empty one must not.
  host: { '[class.block]': 'chips().length > 0', '[class.hidden]': 'chips().length === 0' },
  template: `
    @if (chips().length > 0) {
      <ul class="qt-settings-attention" aria-label="Settings that need attention">
        @for (chip of chips(); track chip.id) {
          <li>
            <a
              class="qt-settings-attention-chip"
              [attr.href]="href(chip)"
              [attr.data-condition]="chip.id"
              (click)="choose($event, chip)"
            >
              <qt-icon name="alert-triangle" class="w-4 h-4" />
              <span>{{ chip.label }}</span>
            </a>
          </li>
        }
      </ul>
    }
  `,
})
export class AttentionStrip {
  readonly chips = input.required<readonly AttentionChip[]>();
  /** A chip was clicked: open its card in place (the page owns navigation inside itself). */
  readonly selected = output<AttentionChip>();

  protected readonly href = attentionChipHref;

  protected choose(event: Event, chip: AttentionChip): void {
    event.preventDefault();
    this.selected.emit(chip);
  }
}
