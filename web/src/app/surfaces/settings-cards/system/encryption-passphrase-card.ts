import { ChangeDetectionStrategy, Component, computed, inject, signal, type WritableSignal } from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

interface ArchiveSummary {
  total: number;
  reencrypted: number;
  failures: { fileId: string; filename: string; reason: string }[];
}

interface ChangeAnswer {
  success?: boolean;
  archives?: ArchiveSummary;
}

/**
 * The Encryption Passphrase card: change, set or remove the passphrase round the
 * key file. Archived characters' bundles are sealed under it too, so a change
 * rewrites each: the card says how many before, and names any left behind after.
 * The port of `ChangePassphraseCard`.
 */
@Component({
  selector: 'qt-encryption-passphrase-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED],
  host: { class: 'block' },
  template: `
    <form class="space-y-4" (submit)="submit($event)">
      <p class="qt-text-small qt-text-muted">
        Change the passphrase that protects your encryption key file. This does not re-encrypt your database — it only re-wraps the key with a new passphrase. Leave the new passphrase empty to remove passphrase protection entirely.
      </p>

      @if ((archiveCount() ?? 0) > 0) {
        <p class="qt-text-small qt-text-muted">
          {{ sealed() }}
          This cannot be interrupted halfway without leaving some archives on the old passphrase; if that happens, the ones left behind are named below.
        </p>
      }

      <div>
        <label class="block qt-text-label mb-2" [attr.for]="id + '-current'">Current Passphrase</label>
        <input
          type="password"
          class="qt-input"
          autocomplete="current-password"
          placeholder="Leave empty if no passphrase is set"
          [id]="id + '-current'"
          [qtValue]="current()"
          (qtValueChange)="type(current, $event)"
        />
        <p class="qt-text-xs mt-1 qt-text-muted">
          If you have not previously set a passphrase, leave this field empty.
        </p>
      </div>

      <div>
        <label class="block qt-text-label mb-2" [attr.for]="id + '-new'">New Passphrase</label>
        <input
          type="password"
          class="qt-input"
          autocomplete="new-password"
          placeholder="Enter new passphrase (or leave empty to remove)"
          [id]="id + '-new'"
          [qtValue]="next()"
          (qtValueChange)="type(next, $event)"
        />
      </div>

      <div>
        <label class="block qt-text-label mb-2" [attr.for]="id + '-confirm'">Confirm New Passphrase</label>
        <input
          type="password"
          class="qt-input"
          autocomplete="new-password"
          placeholder="Confirm new passphrase"
          [id]="id + '-confirm'"
          [qtValue]="confirmed()"
          (qtValueChange)="type(confirmed, $event)"
        />
        @if (mismatch()) {
          <p class="qt-text-xs mt-1 qt-text-destructive">Passphrases do not match</p>
        }
      </div>

      @if (status() === 'error' && failure()) {
        <div class="qt-alert-error">{{ failure() }}</div>
      }

      @if (status() === 'success') {
        <div class="qt-alert-success">
          Passphrase changed successfully. The new passphrase will be required on the next restart.
          {{ rewritten() }}
        </div>
        @if (leftBehind().length > 0) {
          <div class="qt-alert-error">
            <p>{{ leftBehindLine() }}</p>
            <ul class="mt-1 list-disc list-inside">
              @for (bundle of leftBehind(); track bundle.fileId || bundle.filename) {
                <li class="qt-text-small">{{ bundle.filename }} — {{ bundle.reason }}</li>
              }
            </ul>
          </div>
        }
      }

      <button type="submit" class="qt-button-primary" [disabled]="!valid()">
        {{ status() === 'submitting' ? 'Changing...' : 'Change Passphrase' }}
      </button>
    </form>
  `,
})
export class EncryptionPassphraseCard {
  protected readonly id = fieldId();
  protected readonly current = signal('');
  protected readonly next = signal('');
  protected readonly confirmed = signal('');
  protected readonly status = signal<'idle' | 'submitting' | 'success' | 'error'>('idle');
  protected readonly failure = signal('');
  private readonly archives = signal<ArchiveSummary | null>(null);

  /** How many bundles the change will rewrite. A courtesy: a failed read shows nothing. */
  private readonly listed = injectQuery(() => ({
    queryKey: queryKeys.files.list({ category: 'ARCHIVE' }),
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<{ files?: unknown[] }>('/api/v1/files?category=ARCHIVE', { signal: abort }),
    select: (data: { files?: unknown[] }) => (data.files ? data.files.length : null),
    retry: false,
  }));
  /** The count the last change reported, which outranks the listing's. */
  private readonly reported = signal<number | null>(null);
  protected readonly archiveCount = computed(() => this.reported() ?? this.listed.data() ?? null);

  protected readonly mismatch = computed(
    () => this.next().length > 0 && this.confirmed().length > 0 && this.next() !== this.confirmed(),
  );
  protected readonly valid = computed(() => this.next() === this.confirmed() && this.status() !== 'submitting');
  protected readonly sealed = computed(() =>
    this.archiveCount() === 1
      ? 'Your 1 archived-character bundle is sealed under this passphrase and will be rewritten to open with the new one.'
      : `Your ${this.archiveCount()} archived-character bundles are sealed under this passphrase and will each be rewritten to open with the new one.`,
  );
  protected readonly leftBehind = computed(() => this.archives()?.failures ?? []);
  protected readonly rewritten = computed(() => {
    const count = this.archives()?.reencrypted ?? 0;
    if (count === 0 || this.leftBehind().length > 0) return '';
    return count === 1
      ? 'Your archived-character bundle was rewritten under the new passphrase.'
      : `All ${count} archived-character bundles were rewritten under the new passphrase.`;
  });
  protected readonly leftBehindLine = computed(() =>
    this.leftBehind().length === 1
      ? 'One archived-character bundle could not be rewritten and still expects the old passphrase:'
      : `${this.leftBehind().length} archived-character bundles could not be rewritten and still expect the old passphrase:`,
  );

  private readonly change = injectMutation(() => ({
    mutationFn: (body: { oldPassphrase: string; newPassphrase: string }) =>
      apiFetch<ChangeAnswer>('/api/v1/system/unlock?action=change-passphrase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
  }));
  private readonly queryClient = inject(QueryClient);

  protected type(field: WritableSignal<string>, value: string): void {
    field.set(value);
    this.status.set('idle');
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.valid()) return;
    this.status.set('submitting');
    this.failure.set('');
    this.archives.set(null);
    try {
      const answer = await this.change.mutateAsync({ oldPassphrase: this.current(), newPassphrase: this.next() });
      if (!answer.success) {
        this.failure.set(errorSentence(answer) ?? 'Failed to change passphrase');
        this.status.set('error');
        return;
      }
      if (answer.archives) {
        this.archives.set(answer.archives);
        if (answer.archives.total >= 0) this.reported.set(answer.archives.total);
      }
      for (const field of [this.current, this.next, this.confirmed]) field.set('');
      this.status.set('success');
      // Whether there is a passphrase may have changed: the Auto-Lock card, and
      // the lock itself, read it from this entry.
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.system.unlock });
    } catch (error) {
      this.failure.set(apiErrorMessage(error, 'Failed to change passphrase'));
      this.status.set('error');
    }
  }
}
