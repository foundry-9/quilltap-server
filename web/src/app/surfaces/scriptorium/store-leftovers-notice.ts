import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { injectMutation, injectQuery, QueryClient } from '@tanstack/angular-query';

import type { LeftoverAsListed, LeftoverKept, LeftoverRemoved, StoreLeftover, StoreLeftovers } from '@/lib/mount-index/store-leftovers.types';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { formatBytes } from '@/lib/utils/format-bytes';

import { DialogService } from '../../ui/dialog.service';
import { injectLoadFailure } from '../../ui/load-failure';
import { ToastService } from '../../ui/toast.service';

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** What one of them is, and whether anything else has its text. */
function particulars({ kind, documentPath, documentExists }: StoreLeftover): string {
  const document = documentPath === null ? null : `“${nameOf(documentPath)}”`;
  if (kind === 'earlier-text') {
    return `The earlier text of ${document ?? 'a document whose name was too long to record'}, set aside while a save was made and never collected. ` +
      (documentExists === false
        ? 'The document itself is no longer there, so this may be all that remains of it.'
        : 'If the document is cut short or garbled, this may be its only sound copy; compare the two before you part with it.');
  }
  if (documentExists === true) return `The new text of an interrupted save of ${document}. That save never touched the document, which is still there.`;
  if (documentExists === false) return `The first save of ${document}, interrupted. No document of that name exists, so this may be the only copy of whatever was written.`;
  return `The new text of an interrupted save${document ? ` of ${document}` : ''}. Whether the document is there could not be ascertained.`;
}

/** What goes for good with it. */
function losing({ kind, documentPath, documentExists }: StoreLeftover): string {
  const document = documentPath === null ? 'its document' : `“${nameOf(documentPath)}”`;
  if (kind === 'earlier-text') return `This is the earlier text of ${document}, and it may be the only complete copy.`;
  return documentExists === true
    ? `The new text of the interrupted save of ${document} goes with it. The document itself is left as it is.`
    : `It may be the only copy of what was written in ${document}.`;
}

/**
 * The store page's word about the hidden files that cut-off saves left in the store's
 * folder. Quilltap never removes one by itself: here each is made a visible file, or
 * removed for good. It draws nothing when there are none, and says so when nobody
 * could look.
 */
@Component({
  selector: 'qt-store-leftovers-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (found(); as list) {
      <section class="qt-alert-warning mb-6" aria-labelledby="store-leftovers-heading" data-testid="store-leftovers-notice">
        <h2 id="store-leftovers-heading" class="qt-label">Left behind by interrupted saves</h2>
        <p class="qt-text-small mt-1">
          Some saves in this store were cut off in mid-sentence, by a crash or some other calamity, and these hidden files were abandoned in its folder. Quilltap will never dispose of them on its own; that melancholy office is yours.
        </p>
        <ul class="mt-3 space-y-3">
          @for (one of list.leftovers; track one.path) {
            <li class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0 flex-1">
                <code class="qt-code-inline break-all">{{ one.path }}</code>
                <p class="qt-text-small mt-1">{{ about(one) }}</p>
                <p class="qt-text-xs mt-1">{{ bytes(one.sizeBytes) }}, last written {{ when(one.mtimeMs) }}</p>
              </div>
              <div class="flex shrink-0 gap-2">
                @if (one.documentPath !== null) {
                  <button
                    type="button"
                    class="qt-button-secondary qt-button-sm"
                    [disabled]="busy() || !canKeep()"
                    [attr.aria-label]="'Keep ' + one.path + ' as a visible file'"
                    (click)="keep.mutate(one)"
                  >Keep as a file</button>
                }
                <button
                  type="button"
                  class="qt-button-secondary qt-button-sm hover:qt-text-destructive"
                  [disabled]="busy() || !canRemove()"
                  [attr.aria-label]="'Remove ' + one.path"
                  (click)="askToRemove(one)"
                >Remove</button>
              </div>
            </li>
          }
        </ul>
        @if (list.notShown > 0) {
          <p class="qt-text-small mt-3">And {{ list.notShown }} more, which will step forward once these are dealt with.</p>
        }
        @if (list.notRead > 0) {
          <p class="qt-text-small mt-3">{{ list.notRead === 1 ? 'One place' : list.notRead + ' places' }} in the folder could not be looked into, so there may be others.</p>
        }
        @if (!canRemove()) {
          <p class="qt-text-small mt-3">This store takes no changes just now, so its leftovers must stay where they are.</p>
        }
      </section>
    } @else if (failure(); as why) {
      <p class="qt-alert-warning mb-6" data-testid="store-leftovers-failure">Whether an interrupted save has left anything in this store’s folder could not be ascertained. {{ why }}</p>
    }
  `,
})
export class StoreLeftoversNotice {
  readonly storeId = input.required<string>();
  /** Whether the store lets a file go. The server asks again. */
  readonly canRemove = input(true);
  /** Whether it takes a new one. */
  readonly canKeep = input(true);

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);

  protected readonly about = particulars;
  protected readonly bytes = formatBytes;
  protected readonly when = (at: number): string => new Date(at).toLocaleString();

  private readonly query = injectQuery(() => {
    const id = this.storeId();
    return {
      queryKey: queryKeys.mountPoints.leftovers(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<StoreLeftovers>(`/api/v1/mount-points/${id}?action=leftovers`, { signal }),
    };
  });
  protected readonly failure = injectLoadFailure(this.query, 'The list of files left by interrupted saves', 'The folder would not say why.');
  protected readonly found = computed(() => {
    const list = this.query.data();
    return list && list.leftovers.length > 0 ? list : null;
  });

  protected readonly keep = injectMutation(() => ({
    mutationFn: (one: StoreLeftover) => this.send<LeftoverKept>(`/api/v1/mount-points/${this.storeId()}?action=keep-leftover`, one),
    onSuccess: ({ keptAs, leftoverRemoved }: LeftoverKept) => {
      if (leftoverRemoved) this.toasts.success(`Kept as “${keptAs}”, in plain sight.`);
      else this.toasts.warning(`Kept as “${keptAs}”, though the hidden file could not be removed and is still there as well.`);
    },
    onError: (error: Error) => void this.toasts.error(apiErrorMessage(error, 'The file could not be kept just now.')),
    onSettled: () => this.refresh(),
  }));
  private readonly remove = injectMutation(() => ({
    mutationFn: (one: StoreLeftover) => this.send<LeftoverRemoved>(`/api/v1/mount-points/${this.storeId()}?action=remove-leftover`, one),
    onSuccess: ({ path }: LeftoverRemoved) => void this.toasts.success(`“${nameOf(path)}” has been removed for good.`),
    onError: (error: Error) => void this.toasts.error(apiErrorMessage(error, 'The file could not be removed just now.')),
    onSettled: () => this.refresh(),
  }));
  protected readonly busy = computed(() => this.keep.isPending() || this.remove.isPending());

  protected async askToRemove(one: StoreLeftover): Promise<void> {
    if (this.busy()) return;
    const confirmed = await this.dialogs.confirm({
      body: `Remove “${nameOf(one.path)}” for good? ${losing(one)} This cannot be undone.`,
      confirmLabel: 'Remove file',
      tone: 'danger',
    });
    if (confirmed && !this.busy()) this.remove.mutate(one);
  }

  /** The file as it was listed: the server refuses one that has changed since. */
  private send<T>(url: string, { path, sizeBytes, mtimeMs }: LeftoverAsListed): Promise<T> {
    return apiFetch<T>(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, sizeBytes, mtimeMs }),
    });
  }

  /** The list, and the store's own files, which may have one more. */
  private refresh(): Promise<void> {
    return this.queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.store(this.storeId()) });
  }
}
