import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { fetchJson } from '@/lib/fetch-helpers';
import { toKeyProviderOptions, type KeyProviderRow, type ProfileAssociation, type ProviderOption } from '@/lib/ui/api-keys';

import { injectInvalidateProfileLists, injectProviders } from '../../../data/profiles';
import { asyncOperation } from '../../../ui/async-operation';
import { ErrorAlert } from '../../../ui/error-alert';
import { FormActions } from '../../../ui/form-actions';
import { Modal, ModalFooter } from '../../../ui/modal';
import { injectAnnounceAssociations } from '../auto-associate';
import { profileDraft } from '../profiles/profile-draft';

/** What `POST /api/v1/api-keys` answers, as far as the dialog reads it. */
interface CreatedKey {
  associations?: ProfileAssociation[];
}

const NO_OPTIONS: ProviderOption[] = [];

let nextModalId = 0;

/**
 * Adds an API key. It refreshes the key list itself and announces the profiles
 * the server linked to the new key.
 *
 * The key as typed lives only in this component, which the caller mounts per
 * opening: it goes to the server in the request's body and nowhere else, and
 * is gone when the dialog closes. Nothing here reads a stored key back.
 */
@Component({
  selector: 'qt-api-key-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, FormActions, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal title="Add New API Key" [dirty]="form.dirty()" (closed)="closed.emit()">
      @if (create.error(); as message) {
        <qt-error-alert [message]="message" rootClass="mb-4" />
      }

      <div class="space-y-4">
        <div>
          <label [attr.for]="id + '-label'" class="block qt-text-label mb-2">Label *</label>
          <input
            #labelBox
            type="text"
            name="label"
            class="qt-input"
            placeholder="e.g., My OpenAI Key"
            data-autofocus
            [id]="id + '-label'"
            [value]="form.value().label"
            (input)="form.setField('label', labelBox.value)"
          />
          <p class="qt-text-xs mt-1">A friendly name to identify this key</p>
        </div>

        <div>
          <label [attr.for]="id + '-provider'" class="block qt-text-label mb-2">Provider *</label>
          <select
            #providerBox
            name="provider"
            class="qt-select"
            [id]="id + '-provider'"
            [disabled]="providers.isPending()"
            (change)="form.setField('provider', providerBox.value)"
          >
            @if (providers.isPending()) {
              <option value="">Loading providers...</option>
            } @else {
              <option value="" [selected]="!form.value().provider">Select a provider</option>
              @for (option of options(); track option.value) {
                <option [value]="option.value" [selected]="option.value === form.value().provider">{{ option.label }}</option>
              }
            }
          </select>
        </div>

        <div>
          <label [attr.for]="id + '-key'" class="block qt-text-label mb-2">API Key *</label>
          <input
            #keyBox
            type="password"
            name="apiKey"
            class="qt-input"
            placeholder="Your API key (will be encrypted)"
            [id]="id + '-key'"
            [value]="form.value().apiKey"
            (input)="form.setField('apiKey', keyBox.value)"
          />
          <p class="qt-text-xs mt-1">Your key is encrypted and never exposed</p>
        </div>
      </div>

      <ng-container qtModalFooter>
        <qt-form-actions
          [submitLabel]="create.loading() ? 'Creating...' : 'Create API Key'"
          [loading]="create.loading()"
          [disabled]="!valid()"
          (cancelled)="closed.emit()"
          (submitted)="submit()"
        />
      </ng-container>
    </qt-modal>
  `,
})
export class ApiKeyModal {
  /** Provider to preselect (the per-provider card's Add menu); absent, the picker starts empty. */
  readonly initialProvider = input<string>();
  readonly closed = output<void>();

  protected readonly id = `qt-api-key-modal-${++nextModalId}`;
  /** Providers that can hold an API key, from the shared providers list. */
  protected readonly providers = injectProviders<KeyProviderRow, ProviderOption[]>({ select: toKeyProviderOptions });
  protected readonly options = computed(() => this.providers.data() ?? NO_OPTIONS);

  /** The key as typed; a provider chosen on the way in is not a change. */
  protected readonly form = profileDraft(() => ({ label: '', provider: this.initialProvider() ?? '', apiKey: '' }));
  protected readonly create = asyncOperation<CreatedKey>();
  protected readonly valid = computed(() => {
    const { label, provider, apiKey } = this.form.value();
    return !this.providers.isPending() && !!label.trim() && !!provider && !!apiKey.trim();
  });

  private readonly announce = injectAnnounceAssociations();
  private readonly invalidate = injectInvalidateProfileLists();

  protected async submit(): Promise<void> {
    const created = await this.create.execute(async () => {
      const response = await fetchJson<{ apiKey: CreatedKey }>('/api/v1/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.form.value()),
      });
      if (!response.ok || !response.data) throw new Error(response.error || 'Failed to create API key');
      return response.data.apiKey;
    });
    if (!created) return;
    this.announce(created.associations);
    void this.invalidate('apiKeys');
    this.closed.emit();
  }
}
