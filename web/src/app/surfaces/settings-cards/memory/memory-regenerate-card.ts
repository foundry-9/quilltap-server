import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import { writeErrorText } from '@/lib/query/error-text';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { DialogService } from '../../../ui/dialog.service';
import { ToastService } from '../../../ui/toast.service';
import { injectJobFanOutStatus } from './job-fan-out-status';
import { QueryClient, injectMutation } from '@tanstack/angular-query';

interface RegenerateStatus {
  inFlightFanOut?: number;
  inFlightWipes?: number;
  inFlightExtractions?: number;
  inFlight?: number;
}

const STATUS_URL = '/api/v1/memories?action=regenerate-all';
/** The poll's pace, used only while the realtime socket is down. */
const POLL_INTERVAL_MS = 5000;

/**
 * The Regenerate Memories card: forget every memory a chat gave and draw them
 * again, in the background. The port of `MemoryRegenerateCard`.
 */
@Component({
  selector: 'qt-memory-regenerate-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [],
  host: { class: 'block' },
  template: `
    <div class="space-y-4">
      <p class="qt-text-small qt-text-muted">
        Wipes every memory linked to a conversation and re-runs the current extraction pipeline against the chat history. Manual memories that aren&rsquo;t tied to a chat are left alone. Memories whose chat has already been deleted are removed too. The work runs in the background; close this tab and come back whenever.
      </p>

      @if (progress(); as line) {
        <p class="qt-text-small qt-text-muted">{{ line }}</p>
      }

      <div class="flex items-center gap-3">
        <button
          type="button"
          class="qt-button qt-button-secondary hover:qt-text-destructive"
          [disabled]="regenerate.isPending()"
          (click)="start()"
        >
          {{ regenerate.isPending() ? 'Enqueuing…' : 'Delete and regenerate all memories' }}
        </button>
        <span class="qt-text-small qt-text-muted">Affects every chat-linked memory across all characters.</span>
      </div>

      @if (error(); as message) {
        <p class="qt-text-small qt-text-destructive">{{ message }}</p>
      }
    </div>
  `,
})
export class MemoryRegenerateCard {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);

  private readonly status = injectJobFanOutStatus<RegenerateStatus>({
    queryKey: queryKeys.memories.regenerateStatus,
    url: STATUS_URL,
    pollMs: POLL_INTERVAL_MS,
    inFlightOf: (status) => status.inFlight ?? 0,
  });
  /** What is still under way, in one line, or null when nothing is. */
  protected readonly progress = computed(() => {
    const status = this.status.data();
    if (!status || (status.inFlight ?? 0) === 0) return null;
    const lists = status.inFlightFanOut ?? 0;
    const wipes = status.inFlightWipes ?? 0;
    const extractions = status.inFlightExtractions ?? 0;
    const listing = lists > 0 ? `${lists} fan-out${lists === 1 ? '' : 's'} (building chat list), ` : '';
    return `In flight: ${listing}${wipes} chat wipe${wipes === 1 ? '' : 's'}, ${extractions} extraction${extractions === 1 ? '' : 's'}.`;
  });
  protected readonly error = signal<string | null>(null);

  protected readonly regenerate = injectMutation(() => ({
    mutationFn: () =>
      apiFetch<{ message?: string }>(STATUS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
    onSuccess: async (answer: { message?: string }) => {
      this.toasts.success(answer.message || 'Regeneration enqueued — chats will rebuild in the background');
      notifyQueueChange();
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.memories.regenerateStatus });
    },
    onError: (failure: Error) => {
      const message = writeErrorText(failure, 'Failed to start regeneration');
      this.error.set(message);
      this.toasts.error(message);
    },
  }));

  protected async start(): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: 'This will delete and rebuild every chat-linked memory, for every character. Hand-written entries are kept; the rest cannot be brought back once it goes.',
      confirmLabel: 'Rebuild memories',
      tone: 'danger',
    });
    if (!confirmed) return;
    this.error.set(null);
    this.regenerate.mutate();
  }
}
