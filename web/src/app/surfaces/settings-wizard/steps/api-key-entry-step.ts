import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { planKeyValidation } from '@/lib/ui/first-run/key-validation';
import type { ProviderInfo } from '@/lib/ui/first-run/types';
import { isProviderValidated } from '@/lib/ui/first-run/wizard-state';
import { createApiKey, testConnection, updateApiKeyValue } from '@/lib/ui/first-run/wizard-api';

import { ProviderTile } from '../../../startup/first-run/provider-tile';
import { Icon } from '../../../ui/icon';
import { ProviderWizardState } from '../provider-wizard-state';

/** What the step holds for one provider's credentials. */
interface ProviderKeyForm {
  key: string;
  baseUrl: string;
  validating: boolean;
  validated: boolean;
  error: string | null;
  apiKeyId: string | null;
  storedByWizard: boolean;
}

const EMPTY_FORM: ProviderKeyForm = {
  key: '',
  baseUrl: '',
  validating: false,
  validated: false,
  error: null,
  apiKeyId: null,
  storedByWizard: false,
};

/** Each instance's own ids for its labels. */
let instances = 0;

/**
 * Step 2: a key, an address, or both, for each chosen provider, and Validate.
 *
 * A key is tested before it is stored and stored at most once a run
 * (`planKeyValidation`). A key the instance already holds is shown as a mask:
 * its value never reaches the page.
 */
@Component({
  selector: 'qt-api-key-entry-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ProviderTile],
  host: { class: 'block' },
  template: `
    <div class="space-y-6">
      <div>
        <h2 class="qt-heading-2">Configure API Keys</h2>
        <p class="qt-text-muted mt-1">
          Enter your API keys and validate the connection for each selected provider.
        </p>
      </div>

      <div class="space-y-6">
        @for (provider of selectedProviders(); track provider.id) {
          @let form = formOf(provider.id);
          @let needs = provider.configRequirements;
          <div class="qt-card p-5">
            <div class="flex items-center gap-3 mb-4">
              <qt-provider-tile [provider]="provider.id" />
              <h3 class="font-semibold text-lg">{{ provider.displayName }}</h3>
              @if (form.validated) {
                <qt-icon name="check" class="w-5 h-5 qt-text-success ml-auto" />
              }
            </div>

            <div class="space-y-4">
              @if (needs.requiresApiKey) {
                <div>
                  <label [attr.for]="id + '-key-' + provider.id" class="qt-text-label block mb-1.5">{{
                    needs.apiKeyLabel || 'API Key'
                  }}</label>
                  <input
                    #keyField
                    [attr.id]="id + '-key-' + provider.id"
                    type="password"
                    class="qt-input w-full"
                    placeholder="Enter your API key"
                    [value]="form.key"
                    [disabled]="form.validating"
                    (input)="editKey(provider.id, keyField.value)"
                  />
                </div>
              }

              @if (needs.requiresBaseUrl) {
                <div>
                  <label [attr.for]="id + '-baseurl-' + provider.id" class="qt-text-label block mb-1.5">{{
                    needs.baseUrlLabel || 'Base URL'
                  }}</label>
                  <input
                    #urlField
                    [attr.id]="id + '-baseurl-' + provider.id"
                    type="text"
                    class="qt-input w-full"
                    [placeholder]="needs.baseUrlPlaceholder || 'https://...'"
                    [value]="form.baseUrl"
                    [disabled]="form.validating"
                    (input)="editBaseUrl(provider.id, urlField.value)"
                  />
                  @if (needs.baseUrlDefault && !form.baseUrl) {
                    <p class="qt-text-xs qt-text-muted mt-1">Default: {{ needs.baseUrlDefault }}</p>
                  }
                </div>
              }

              @if (form.error; as failure) {
                <div class="qt-alert qt-alert-error">{{ failure }}</div>
              }

              @if (form.validated) {
                <div class="qt-alert qt-alert-info">Connection validated successfully.</div>
              }

              <button
                type="button"
                class="qt-button qt-button-primary"
                [disabled]="form.validating || (needs.requiresApiKey && !form.key.trim())"
                (click)="validate(provider)"
              >
                @if (form.validating) {
                  <span class="flex items-center gap-2">
                    <span class="qt-spinner qt-spinner-sm"></span>
                    Validating...
                  </span>
                } @else {
                  {{ form.validated ? 'Re-validate' : 'Validate' }}
                }
              </button>
            </div>
          </div>
        }
      </div>

      @if (selectedProviders().length === 0) {
        <div class="qt-alert qt-alert-warning">
          No providers selected. Go back and select at least one provider.
        </div>
      }
    </div>
  `,
})
export class ApiKeyEntryStep {
  private readonly wizard = inject(ProviderWizardState);
  private readonly state = this.wizard.state;

  protected readonly id = `qt-wizard-keys-${instances++}`;

  protected readonly selectedProviders = computed(() => {
    const { availableProviders, selectedProviders } = this.state();
    return selectedProviders
      .map((id) => availableProviders.find((p) => p.id === id))
      .filter((p): p is ProviderInfo => p !== undefined);
  });

  /** The forms start from what the wizard already knows, so Back and Next lose nothing validated. */
  private readonly forms = signal<Record<string, ProviderKeyForm>>(
    Object.fromEntries(this.selectedProviders().map((provider) => [provider.id, this.initialForm(provider)])),
  );

  private initialForm(provider: ProviderInfo): ProviderKeyForm {
    const { apiKeys, baseUrls } = this.state();
    const known = apiKeys[provider.id];
    return {
      key: known?.key || '',
      baseUrl: baseUrls[provider.id] || provider.configRequirements.baseUrlDefault || '',
      validating: false,
      validated: isProviderValidated(this.state(), provider),
      error: known?.error || null,
      apiKeyId: known?.apiKeyId || null,
      storedByWizard: known?.storedByWizard || false,
    };
  }

  protected formOf(providerId: string): ProviderKeyForm {
    return this.forms()[providerId] ?? EMPTY_FORM;
  }

  private patch(providerId: string, updates: Partial<ProviderKeyForm>): void {
    this.forms.update((forms) => ({ ...forms, [providerId]: { ...(forms[providerId] ?? EMPTY_FORM), ...updates } }));
  }

  protected editKey(providerId: string, key: string): void {
    this.patch(providerId, { key, validated: false, error: null });
    this.wizard.dispatch({ type: 'INVALIDATE_API_KEY', providerId });
  }

  /** The wizard must not go on with the earlier address or the earlier validation (#332). */
  protected editBaseUrl(providerId: string, baseUrl: string): void {
    this.patch(providerId, { baseUrl, validated: false, error: null });
    this.wizard.dispatch({ type: 'INVALIDATE_API_KEY', providerId });
    this.wizard.dispatch({ type: 'SET_BASE_URL', providerId, url: baseUrl });
  }

  protected async validate(provider: ProviderInfo): Promise<void> {
    const form = this.formOf(provider.id);
    // An emptied address means the default the page names under the field.
    const { requiresBaseUrl, baseUrlDefault } = provider.configRequirements;
    const baseUrl = form.baseUrl.trim() || (requiresBaseUrl && baseUrlDefault) || undefined;
    const label = `${provider.displayName} (Setup Wizard)`;
    const plan = planKeyValidation({
      requiresKey: provider.configRequirements.requiresApiKey,
      key: form.key,
      apiKeyId: form.apiKeyId,
      storedByWizard: form.storedByWizard,
    });

    if (plan.kind === 'missing') {
      this.patch(provider.id, { error: 'API key is required' });
      return;
    }

    this.patch(provider.id, { validating: true, error: null });

    try {
      // Test first; nothing is stored unless the provider accepts the key.
      const tested = await testConnection({
        provider: provider.id,
        apiKey: plan.kind === 'new' ? plan.key : undefined,
        apiKeyId: plan.kind === 'stored' ? plan.apiKeyId : undefined,
        baseUrl,
      });
      if (!tested.valid) {
        this.patch(provider.id, { validating: false, validated: false, error: tested.error || 'Connection test failed' });
        return;
      }

      let apiKeyId = plan.kind === 'stored' ? plan.apiKeyId : form.apiKeyId;
      let storedByWizard = form.storedByWizard;
      if (plan.kind === 'new') {
        if (plan.replaceId) {
          await updateApiKeyValue(plan.replaceId, plan.key);
          apiKeyId = plan.replaceId;
          storedByWizard = true;
        } else {
          // A key already stored with this value is reused, not stored twice
          // (#646). This run did not store it, so validating a different key
          // later stores a new one rather than overwriting it.
          const stored = await createApiKey(provider.id, label, plan.key);
          apiKeyId = stored.id;
          storedByWizard = !stored.reused;
        }
      }

      this.patch(provider.id, {
        validating: false,
        validated: true,
        error: null,
        apiKeyId,
        storedByWizard,
        baseUrl: baseUrl ?? '',
      });
      this.wizard.dispatch({
        type: 'SET_API_KEY',
        providerId: provider.id,
        entry: { label, key: form.key, validated: true, apiKeyId: apiKeyId || undefined, storedByWizard },
      });
      if (baseUrl) this.wizard.dispatch({ type: 'SET_BASE_URL', providerId: provider.id, url: baseUrl });
    } catch (err) {
      this.patch(provider.id, { validating: false, validated: false, error: getErrorMessage(err, 'Validation failed') });
    }
  }
}
