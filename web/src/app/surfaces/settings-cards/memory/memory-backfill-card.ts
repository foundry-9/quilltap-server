import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';

import { readErrorText, writeErrorText } from '@/lib/query/error-text';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { ToastService } from '../../../ui/toast.service';
import { injectJobFanOutStatus } from './job-fan-out-status';
import { QueryClient, injectMutation } from '@tanstack/angular-query';

const BACKFILL_URL = '/api/v1/memories?action=backfill-embeddings';
/** The poll's pace, used only while the realtime socket is down. */
const POLL_INTERVAL_MS = 4_000;

/**
 * The Embedding Backfill card: how many memories carry no embedding, and a batch
 * of jobs to give them one. The port of `MemoryBackfillCard`.
 */
@Component({
  selector: 'qt-memory-backfill-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  host: { class: 'block' },
  template: `
    @if (status.isLoading()) {
      <p class="qt-text-small qt-text-muted">Loading backfill status&hellip;</p>
    } @else {
      <div class="space-y-4">
        <p class="qt-text-small qt-text-muted">
          Some older memories may not carry an embedding &mdash; usually because the pre-write gate fell back to a keyword check when the embedding provider was briefly unavailable, or because the memory was imported before the gate became embedding-aware. Such memories can&rsquo;t be found by semantic search and are invisible to the deduplication gate, which lets phrase-variants accumulate. Running the backfill enqueues an embedding job for each of them so they rejoin the fold.
        </p>

        <div class="qt-body">
          <div class="flex items-center gap-4">
            <div>
              <span class="qt-text-muted">Memories missing an embedding: </span>
              <strong>{{ remaining().toLocaleString() }}</strong>
            </div>
            <div>
              <span class="qt-text-muted">Embedding jobs in flight: </span>
              <strong>{{ inFlight().toLocaleString() }}</strong>
            </div>
          </div>
        </div>

        <div class="flex items-center gap-3">
          <button
            type="button"
            class="qt-button qt-button-secondary"
            [disabled]="starter.isPending() || remaining() === 0"
            (click)="start()"
          >
            {{ remaining() === 0 ? 'Nothing to backfill' : 'Backfill up to 500 memories' }}
          </button>
          <span class="qt-text-small qt-text-muted">Run repeatedly for large backlogs. Jobs drain in the background.</span>
        </div>

        @if (error(); as message) {
          <p class="qt-text-small qt-text-destructive">{{ message }}</p>
        }
      </div>
    }
  `,
})
export class MemoryBackfillCard {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  protected readonly status = injectJobFanOutStatus<{ progress: { remaining: number; inFlight: number } }>({
    queryKey: queryKeys.memories.backfillProgress,
    url: BACKFILL_URL,
    pollMs: POLL_INTERVAL_MS,
  });
  protected readonly remaining = computed(() => this.status.data()?.progress?.remaining ?? 0);
  protected readonly inFlight = computed(() => this.status.data()?.progress?.inFlight ?? 0);
  /** Why the last start failed; the next good reading clears it. */
  private readonly startError = linkedSignal<number, string | null>({
    source: () => this.status.dataUpdatedAt(),
    computation: () => null,
  });
  protected readonly error = computed(() => {
    const loadError = this.status.error();
    return this.startError() ?? (loadError ? readErrorText(loadError, 'Failed to load backfill progress') : null);
  });

  protected readonly starter = injectMutation(() => ({
    mutationFn: () =>
      apiFetch<{ message?: string; enqueued?: number }>(BACKFILL_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchSize: 500 }),
      }),
    onSuccess: async (answer: { message?: string; enqueued?: number }) => {
      this.toasts.success(answer.message || `Enqueued ${answer.enqueued} embedding jobs`);
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.memories.backfillProgress });
    },
    onError: (failure: Error) => {
      const message = writeErrorText(failure, 'Failed to start backfill');
      this.startError.set(message);
      this.toasts.error(message);
    },
  }));

  protected start(): void {
    this.startError.set(null);
    this.starter.mutate();
  }
}
