import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal, type TemplateRef } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { apiFetch } from '@/lib/query/fetcher';
import { settingErrorMessage } from '@/lib/ui/settings/card-fields';

import { ToastService } from '../../../ui/toast.service';
import { CONTROLLED } from './controlled';

type Document = Record<string, unknown>;

/**
 * One numeric dial on an instance-wide setting: a GET that answers
 * `{ [field]: number }` and a PUT that takes the same shape and echoes what it
 * stored.
 *
 * It commits on blur or Enter. An entry left blank, out of bounds or not a
 * number goes back without comment (the bounds are in the copy; a blank is
 * never a 0); an unchanged one is tidied ("30.7" to "30") and nothing is sent,
 * unless the number on show is not known to be what is stored: the GET said
 * `damaged`, or gave no answer; then it is saved, as a changed one is. A
 * refused save shows the server's sentence inline and as a toast, then the
 * entry goes back.
 *
 * Projected: `[intro]`, the paragraph above; `[footnote]`, the small print
 * beneath. A warning for the value in the field is a template passed as
 * `warning`, which reads `entered()` and `data()` through a template reference.
 *
 * @example
 * <qt-instance-number-setting
 *   [queryKey]="queryKeys.settings.dataRetention" url="/api/v1/settings/data-retention" field="staleChatDays"
 *   [fallback]="30" [min]="1" [max]="365" unit="days" label="Keep for" inputId="stale-chat-days"
 *   loadingText="Loading…" loadFailure="…" saveFailure="…" saved="Retention window saved"
 * >
 *   <ng-container intro>…</ng-container>
 *   <ng-container footnote>…</ng-container>
 * </qt-instance-number-setting>
 */
@Component({
  selector: 'qt-instance-number-setting',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, NgTemplateOutlet],
  host: { class: 'block' },
  template: `
    @if (query.isLoading()) {
      <p class="qt-text-small qt-text-muted">{{ loadingText() }}</p>
    } @else {
      <div class="space-y-4">
        <p class="qt-text-small qt-text-muted"><ng-content select="[intro]" /></p>

        <div>
          <label [attr.for]="inputId()" class="qt-text-label block mb-2">{{ label() }}</label>
          <div class="flex items-center gap-2">
            <input
              #entry
              type="number"
              class="qt-input w-28"
              [id]="inputId()"
              [min]="min()"
              [attr.max]="max() ?? null"
              [disabled]="saving.isPending()"
              [qtValue]="draft() ?? storedText()"
              (qtValueChange)="draft.set($event)"
              (qtCommit)="commit()"
              (keydown.enter)="entry.blur()"
            />
            <span class="qt-text-small qt-text-secondary">{{ unit() }} ({{ range() }}; the default is {{ fallback() }})</span>
          </div>
          <p class="qt-text-xs qt-text-secondary mt-1"><ng-content select="[footnote]" /></p>
        </div>

        @if (damaged()) {
          <p class="qt-text-small qt-text-warning" role="status">
            The saved value was damaged. This is what could be salvaged of it: enter a number, this one or another, and it is saved afresh.
          </p>
        }

        @if (warning(); as shown) {
          <ng-container [ngTemplateOutlet]="shown" />
        }

        @if (error(); as message) {
          <p class="qt-text-small qt-text-destructive">{{ message }}</p>
        }
      </div>
    }
  `,
})
export class InstanceNumberSetting {
  /** The cache key, from `queryKeys.settings`. */
  readonly queryKey = input.required<readonly unknown[]>();
  /** The `/api/v1/settings/…` address that answers both GET and PUT. */
  readonly url = input.required<string>();
  /** The numeric field this dial edits. */
  readonly field = input.required<string>();
  /** The server's default. */
  readonly fallback = input.required<number>();
  readonly min = input.required<number>();
  /** Left out for none: any whole number from `min` up. */
  readonly max = input<number>();
  readonly loadFailure = input.required<string>();
  readonly saveFailure = input.required<string>();
  /** The toast after a change is saved. */
  readonly saved = input.required<string>();
  readonly inputId = input.required<string>();
  readonly loadingText = input.required<string>();
  readonly label = input.required<string>();
  /** The word after the field: "days", "turns". */
  readonly unit = input.required<string>();
  /** What to warn of, given the value in the field. */
  readonly warning = input<TemplateRef<unknown>>();

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  /** The entry under way; null shows the stored value. */
  protected readonly draft = signal<string | null>(null);

  protected readonly query = injectQuery(() => {
    const url = this.url();
    // eslint-disable-next-line @tanstack/query/exhaustive-deps -- url is left out of the key: the caller's key names the setting, and url is its one fixed address
    return {
      queryKey: this.queryKey(),
      queryFn: ({ signal: abort }: { signal: AbortSignal }) => apiFetch<Document>(url, { signal: abort }),
    };
  });
  private readonly stored = computed(() => {
    const value = this.query.data()?.[this.field()];
    return typeof value === 'number' ? value : this.fallback();
  });
  protected readonly storedText = computed(() => String(this.stored()));
  /** What is stored is damaged, and what is shown is the server's repair of it. */
  protected readonly damaged = computed(() => this.query.data()?.['damaged'] === true);
  /** Whether the number on show is the one that is stored. */
  private readonly known = computed(() => this.query.data() !== undefined && !this.damaged());

  protected readonly saving = injectMutation(() => ({
    mutationFn: (value: number) =>
      apiFetch<Document>(this.url(), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [this.field()]: value }),
      }),
    onSuccess: (settings: Document) => {
      this.queryClient.setQueryData(this.queryKey(), settings);
      this.draft.set(null);
      this.toasts.success(this.saved());
    },
    onError: (error: Error) => {
      console.warn('[InstanceNumberSetting] Save failed', {
        url: this.url(),
        field: this.field(),
        error: getErrorMessage(error),
      });
      this.toasts.error(settingErrorMessage(error, this.saveFailure()));
      this.draft.set(null);
    },
  }));

  /** The number in the field as it stands: NaN while it is blank or not one. */
  readonly entered = computed(() => {
    const draft = this.draft();
    if (draft === null) return this.stored();
    // Number('') is 0, which a dial whose minimum is 0 would take for an entry.
    return draft.trim() === '' ? NaN : Number(draft);
  });
  /** The GET's whole answer, for facts sent beside the field. */
  readonly data = computed(() => this.query.data());

  protected readonly range = computed(() => {
    const max = this.max();
    return max === undefined ? `at least ${this.min()}` : `${this.min()}–${max}`;
  });
  protected readonly error = computed(() => {
    const saveError = this.saving.error();
    if (saveError) return settingErrorMessage(saveError, this.saveFailure());
    const loadError = this.query.error();
    return loadError ? settingErrorMessage(loadError, this.loadFailure()) : null;
  });

  protected commit(): void {
    const value = Math.floor(this.entered());
    const max = this.max();
    const nothingNew = this.draft() === null || (value === this.stored() && this.known());
    if (nothingNew || !Number.isFinite(value) || value < this.min() || (max !== undefined && value > max)) {
      this.draft.set(null);
      return;
    }
    this.saving.mutate(value);
  }
}
