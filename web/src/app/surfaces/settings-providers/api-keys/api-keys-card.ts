import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';

import type { ApiKeyListRow } from '@/lib/api/contract/responses/api-keys';
import { getErrorMessage } from '@/lib/error-utils';
import { compareTitles } from '@/lib/utils/title-sort';

import { injectApiKeys, injectInvalidateProfileLists } from '../../../data/profiles';
import { EmptyState } from '../../../ui/empty-state';
import { ErrorAlert } from '../../../ui/error-alert';
import { LoadingState } from '../../../ui/loading-state';
import { injectAutoAssociate } from '../auto-associate';
import { injectApiKeyActions } from './api-key-actions';
import { ApiKeyCard } from './api-key-card';
import { ApiKeyModal } from './api-key-modal';
import { ExportKeysDialog } from './export-keys-dialog';
import { ImportKeysDialog } from './import-keys-dialog';

const NO_KEYS: ApiKeyListRow[] = [];

/**
 * The API Keys card ("By kind"): every key with its Test and Delete, adding
 * one, and moving them all to or from an encrypted file. The port of
 * `ApiKeysTab` (`components/settings/api-keys-tab.tsx`).
 */
@Component({
  selector: 'qt-api-keys-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ApiKeyCard, ApiKeyModal, EmptyState, ErrorAlert, ExportKeysDialog, ImportKeysDialog, LoadingState],
  host: { class: 'contents' },
  template: `
    @if (query.isLoading() && keys().length === 0) {
      <qt-loading-state message="Loading API keys..." />
    } @else {
      <div>
        @if (loadFailure(); as message) {
          <qt-error-alert [message]="message" rootClass="mb-4" retryable (retried)="refresh()" />
        }
        @if (actions.deleteError(); as message) {
          <qt-error-alert [message]="message" rootClass="mb-4" />
        }

        <div class="mb-8">
          <div class="flex items-center justify-between gap-4 mb-4">
            <h2 class="qt-text-section qt-text flex-1">Your API Keys ({{ keys().length }})</h2>
            <div class="flex gap-2 flex-shrink-0">
              <button type="button" class="qt-button-secondary qt-button-sm" (click)="open.set('import')">Import</button>
              <button
                type="button"
                class="qt-button-secondary qt-button-sm"
                [disabled]="keys().length === 0"
                (click)="open.set('export')"
              >
                Export
              </button>
              <button type="button" class="qt-button-secondary qt-button-sm" (click)="open.set('add')">+ Add API Key</button>
            </div>
          </div>

          @if (keys().length === 0) {
            <qt-empty-state
              title="No API keys yet"
              description="Add one to get started."
              actionLabel="Add API Key"
              (acted)="open.set('add')"
            />
          } @else {
            <div class="qt-card-grid-auto">
              @for (key of keys(); track key.id) {
                <qt-api-key-card [apiKey]="key" [actions]="actions" />
              }
            </div>
          }
        </div>

        @switch (open()) {
          @case ('add') {
            <qt-api-key-modal (closed)="open.set(null)" />
          }
          @case ('export') {
            <qt-export-keys-dialog [keyCount]="keys().length" (closed)="open.set(null)" />
          }
          @case ('import') {
            <qt-import-keys-dialog (closed)="open.set(null)" />
          }
        }
      </div>
    }
  `,
})
export class ApiKeysCard {
  protected readonly query = injectApiKeys<ApiKeyListRow>();
  protected readonly actions = injectApiKeyActions();
  protected readonly open = signal<'add' | 'export' | 'import' | null>(null);
  protected readonly keys = computed(() => [...(this.query.data() ?? NO_KEYS)].sort((a, b) => compareTitles(a.label, b.label)));
  protected readonly loadFailure = computed(() => {
    const error = this.query.error();
    return error ? getErrorMessage(error, 'Failed to fetch API keys') : null;
  });
  private readonly invalidate = injectInvalidateProfileLists();

  constructor() {
    // Link what can be linked as the card opens; nothing waits on it.
    void injectAutoAssociate()();
  }

  protected refresh(): void {
    void this.invalidate('apiKeys');
  }
}
