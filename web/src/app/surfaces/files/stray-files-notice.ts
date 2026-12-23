import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { injectMutation, injectQuery, QueryClient } from '@tanstack/angular-query';

import type { StrayFileMode, StrayFileOutcome, StrayFileSurvey } from '@/lib/files/stray-files.types';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { formatBytes } from '@/lib/utils/format-bytes';

import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

function outcomeMessage(outcome: StrayFileOutcome): string {
  const parts: string[] = [];
  if (outcome.filed > 0) parts.push(`${count(outcome.filed, 'file')} filed under recovered/`);
  if (outcome.discarded > 0) parts.push(`${count(outcome.discarded, 'file')} discarded`);
  return parts.length > 0 ? `Strays settled: ${parts.join(', ')}.` : 'Nothing needed settling after all.';
}

/**
 * The Files page's word about files found loose in the instance's `files/`
 * directory, in no store: file them into Quilltap Uploads under `recovered/`,
 * or discard them. The port of `StrayFilesNotice`
 * (`app/files/StrayFilesNotice.tsx`). It draws nothing when there are none,
 * nor while the start-up filing is still moving older files into stores.
 */
@Component({
  selector: 'qt-stray-files-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (strays(); as found) {
      <div class="qt-alert qt-alert-warning mt-6" role="status" data-testid="stray-files-notice">
        <p class="qt-text-small">
          <strong>{{ files(found.strayCount, 'stray file') }}</strong> ({{ bytes(found.totalSize) }}) turned up loose in the files directory, belonging to no store at all.
          @if (found.duplicateCount > 0) {
            {{ found.duplicateCount === 1 ? 'One is a copy' : found.duplicateCount + ' are copies' }} of something already on file, and will simply be cleared away.
          }
          @if (found.uniqueCount > 0) {
            {{ found.uniqueCount === 1 ? 'One exists' : found.uniqueCount + ' exist' }} nowhere else, and may be filed here under <code class="qt-code-inline">recovered/</code> or thrown out.
          }
        </p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button type="button" class="qt-button-primary qt-button-sm" [disabled]="settle.isPending()" (click)="settle.mutate('file')">{{ settle.isPending() ? 'Settling…' : 'File them' }}</button>
          <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="settle.isPending()" (click)="discard(found)">Discard them</button>
        </div>
      </div>
    }
  `,
})
export class StrayFilesNotice {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);

  protected readonly files = count;
  protected readonly bytes = formatBytes;

  private readonly survey = injectQuery(() => ({
    queryKey: queryKeys.mountPoints.strayFiles(),
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<StrayFileSurvey>('/api/v1/mount-points?action=stray-files', { signal }),
  }));
  protected readonly strays = computed(() => {
    const survey = this.survey.data();
    return survey && !survey.waitingForStartupFiling && survey.strayCount > 0 ? survey : null;
  });

  protected readonly settle = injectMutation(() => ({
    mutationFn: (mode: StrayFileMode) =>
      apiFetch<StrayFileOutcome>('/api/v1/mount-points?action=settle-stray-files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      }),
    onSuccess: (outcome: StrayFileOutcome) => {
      if (outcome.errors.length > 0) {
        this.toasts.error(`${count(outcome.errors.length, 'stray file')} would not be settled. The logs have the particulars.`);
      } else {
        this.toasts.success(outcomeMessage(outcome));
      }
    },
    onError: (error: Error) => {
      this.toasts.error(apiErrorMessage(error, 'The strays could not be settled just now.'));
    },
    // The survey and the store's own listing (which gains recovered/) both changed.
    onSettled: () => this.queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.all }),
  }));

  protected async discard(survey: StrayFileSurvey): Promise<void> {
    const losing =
      survey.uniqueCount > 0
        ? ` ${count(survey.uniqueCount, 'file')} (${formatBytes(survey.uniqueSize)}) exist nowhere else and will be gone for good.`
        : '';
    const confirmed = await this.dialogs.confirm({
      body: `Discard ${count(survey.strayCount, 'stray file')}?${losing}`,
      confirmLabel: 'Discard files',
      tone: 'danger',
    });
    if (confirmed) this.settle.mutate('discard');
  }
}
