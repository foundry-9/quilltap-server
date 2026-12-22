import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { planKeyValidation } from '@/lib/ui/first-run/key-validation';
import { existingProfilesFrom, saveStackConfiguration } from '@/lib/ui/first-run/save-configuration';
import type { ProviderInfo } from '@/lib/ui/first-run/types';
import {
  createApiKey,
  fetchModels,
  fetchProviders,
  loadExistingConfig,
  testConnection,
  updateApiKeyValue,
} from '@/lib/ui/first-run/wizard-api';

import { Icon } from '../../ui/icon';
import { ModelSelector } from '../../ui/model-selector';
import { FirstRunStep } from '../first-run-step';
import { PageNavigator } from '../page-navigator';
import { ProviderTile } from './provider-tile';

/** What the page holds for one provider's credentials (React's `ProviderKeyFormState`). */
interface ProviderForm {
  key: string;
  baseUrl: string;
  validating: boolean;
  validated: boolean;
  error: string | null;
  apiKeyId: string | null;
  storedByWizard: boolean;
}

const CAPABILITY_LABELS: ReadonlyArray<readonly [keyof ProviderInfo['capabilities'], string]> = [
  ['chat', 'Chat'],
  ['embeddings', 'Embeddings'],
  ['imageGeneration', 'Images'],
  ['webSearch', 'Web Search'],
];

const errorText = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/** Each instance's own ids for its labels (React's `useId`). */
let instances = 0;

/**
 * Step 3 of first run on `/setup/providers`: the **minimal provider step**.
 *
 * React draws its six-step `ProviderWizard` here
 * (`components/setup-wizard/ProviderWizard.tsx` with `steps/**`). By the
 * owner's ruling for row A5, the Angular app draws only what one working
 * connection profile needs, on one page:
 *
 *  1. pick one provider that can chat (the wizard's provider cards, one
 *     choice instead of several);
 *  2. enter its API key, its base URL, or both, as the provider requires, and
 *     Validate: the key is tested before it is stored, stored at most once,
 *     and labelled "<provider> (Setup Wizard)" (`ApiKeyEntryStep`'s rules,
 *     through `planKeyValidation`);
 *  3. pick a chat model from the provider's list (`ModelSelectionStep`'s
 *     Primary Chat Model);
 *  4. Save & Complete: `saveStackConfiguration` writes the default chat
 *     profile and sets the background model to Auto (the provider's cheapest),
 *     then the page loads `/` afresh.
 *
 * Left to lane L25, which builds the provider and profile settings UI and
 * replaces this step: several providers at once, a Manual background model,
 * the embedding and image steps, Test All and the summary, the wizard's step
 * indicator with Back, Next and Skip, and the Settings re-entry mode.
 *
 * Wording, classes and the order of the calls are the React steps'; the
 * requests and rules are `lib/ui/first-run/`, shared with React.
 */
@Component({
  selector: 'qt-provider-setup-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FirstRunStep, Icon, ModelSelector, ProviderTile],
  template: `
    <div class="qt-auth-page flex items-center justify-center min-h-screen p-4">
      <div class="qt-card max-w-2xl w-full p-6 space-y-6">
        <qt-first-run-step [step]="3" />

        <div>
          <h1 class="qt-heading-2">Choose Your Providers</h1>
          <p class="qt-text-muted mt-1">
            Select the AI providers you wish to engage. Each brings its own particular talents to the enterprise.
          </p>
        </div>

        <div class="min-h-[300px] space-y-8">
          @if (loading()) {
            <div class="qt-loading-state py-12" role="status">
              <div class="qt-spinner qt-spinner-sm mr-3"></div>
              <span class="qt-text-muted">Loading available providers...</span>
            </div>
          } @else if (loadError(); as failure) {
            <div class="qt-alert qt-alert-error" role="alert">
              <p>{{ failure }}</p>
              <button type="button" class="qt-button qt-button-secondary mt-2" (click)="load()">Retry</button>
            </div>
          } @else {
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              @for (provider of chatProviders(); track provider.id) {
                <button
                  type="button"
                  class="w-full p-4 text-left rounded-lg transition-all"
                  [class]="provider.id === selectedId() ? 'qt-option-selected' : 'qt-option-unselected'"
                  [attr.aria-pressed]="provider.id === selectedId()"
                  [disabled]="saving()"
                  (click)="pick(provider)"
                >
                  <div class="flex items-start gap-3">
                    <qt-provider-tile [provider]="provider.id" size="large" />
                    <div class="flex-1 min-w-0">
                      <div class="flex items-center gap-2">
                        <span class="font-semibold">{{ provider.displayName }}</span>
                        @if (provider.id === selectedId()) {
                          <qt-icon name="check" class="w-5 h-5 qt-text-brand" />
                        }
                      </div>
                      <p class="qt-text-muted qt-text-small mt-1">{{ provider.description }}</p>
                      <div class="flex flex-wrap gap-1.5 mt-2">
                        @for (capability of capabilitiesOf(provider); track capability) {
                          <span class="qt-text-xs px-2 py-0.5 rounded-full qt-bg-primary/10 qt-text-primary">
                            {{ capability }}
                          </span>
                        }
                      </div>
                    </div>
                  </div>
                </button>
              }
            </div>

            @if (!selected()) {
              <p class="qt-text-muted qt-text-small text-center">Select at least one provider to get started.</p>
            }

            @if (selected(); as provider) {
              <section class="space-y-4">
                <div>
                  <h2 class="qt-heading-2">Present Your Credentials</h2>
                  <p class="qt-text-muted mt-1">
                    Every establishment requires proper identification. Enter your API keys and we shall verify them
                    forthwith.
                  </p>
                </div>

                <div class="qt-card p-5">
                  <div class="flex items-center gap-3 mb-4">
                    <qt-provider-tile [provider]="provider.id" />
                    <h3 class="font-semibold text-lg">{{ provider.displayName }}</h3>
                    @if (form().validated) {
                      <qt-icon name="check" class="w-5 h-5 qt-text-success ml-auto" />
                    }
                  </div>

                  <div class="space-y-4">
                    @if (provider.configRequirements.requiresApiKey) {
                      <div>
                        <label [attr.for]="id + '-key'" class="qt-text-label block mb-1.5">
                          {{ provider.configRequirements.apiKeyLabel || 'API Key' }}
                        </label>
                        <input
                          #keyField
                          [attr.id]="id + '-key'"
                          type="password"
                          class="qt-input w-full"
                          placeholder="Enter your API key"
                          [value]="form().key"
                          [disabled]="form().validating || saving()"
                          (input)="edit(provider, { key: keyField.value })"
                        />
                      </div>
                    }

                    @if (provider.configRequirements.requiresBaseUrl) {
                      <div>
                        <label [attr.for]="id + '-baseurl'" class="qt-text-label block mb-1.5">
                          {{ provider.configRequirements.baseUrlLabel || 'Base URL' }}
                        </label>
                        <input
                          #urlField
                          [attr.id]="id + '-baseurl'"
                          type="text"
                          class="qt-input w-full"
                          [placeholder]="provider.configRequirements.baseUrlPlaceholder || 'https://...'"
                          [value]="form().baseUrl"
                          [disabled]="form().validating || saving()"
                          (input)="edit(provider, { baseUrl: urlField.value })"
                        />
                        @if (provider.configRequirements.baseUrlDefault && !form().baseUrl) {
                          <p class="qt-text-xs qt-text-muted mt-1">
                            Default: {{ provider.configRequirements.baseUrlDefault }}
                          </p>
                        }
                      </div>
                    }

                    @if (form().error; as failure) {
                      <div class="qt-alert qt-alert-error" role="alert">{{ failure }}</div>
                    }

                    @if (form().validated) {
                      <div class="qt-alert qt-alert-info" role="status">Connection validated successfully.</div>
                    }

                    <button
                      type="button"
                      class="qt-button qt-button-primary"
                      [disabled]="
                        form().validating || saving() || (provider.configRequirements.requiresApiKey && !form().key.trim())
                      "
                      (click)="validate(provider)"
                    >
                      @if (form().validating) {
                        <span class="flex items-center gap-2">
                          <span class="qt-spinner qt-spinner-sm"></span>
                          Validating...
                        </span>
                      } @else {
                        {{ form().validated ? 'Re-validate' : 'Validate' }}
                      }
                    </button>
                  </div>
                </div>
              </section>

              @if (form().validated) {
                <section class="space-y-4">
                  <h2 class="font-semibold text-lg">Primary Chat Model</h2>
                  <p class="qt-text-muted qt-text-small">
                    This is the main model used for conversations with your characters.
                  </p>

                  <div class="qt-card p-4">
                    @if (modelsLoading()) {
                      <div class="flex items-center gap-2 py-2" role="status">
                        <span class="qt-spinner qt-spinner-sm"></span>
                        <span class="qt-text-muted qt-text-small">Fetching models...</span>
                      </div>
                    } @else if (modelsError(); as failure) {
                      <div class="space-y-2">
                        <div class="qt-alert qt-alert-error" role="alert">{{ failure }}</div>
                        <button
                          type="button"
                          class="qt-button qt-button-secondary qt-text-small"
                          (click)="loadModels(provider)"
                        >
                          Retry
                        </button>
                      </div>
                    } @else {
                      <qt-model-selector
                        [models]="models()"
                        [value]="model()"
                        placeholder="Select or search a model"
                        [label]="provider.displayName + ' chat model'"
                        [disabled]="saving() || models().length === 0"
                        (changed)="model.set($event)"
                      />
                      @if (models().length === 0) {
                        <p class="qt-text-muted qt-text-xs mt-1">No models available. Ensure your API key is valid.</p>
                      }
                    }
                  </div>
                </section>
              }
            }
          }
        </div>

        @if (saveError(); as failure) {
          <div class="qt-alert qt-alert-error" role="alert">{{ failure }}</div>
        }

        <div class="pt-4 border-t qt-border-default">
          <div class="flex items-center gap-3">
            <button type="button" class="qt-button-primary" [disabled]="!canSave()" (click)="save()">
              @if (saving()) {
                <span class="flex items-center gap-2">
                  <span class="qt-spinner-sm"></span>
                  Saving...
                </span>
              } @else {
                Save &amp; Complete
              }
            </button>
          </div>
        </div>
      </div>
    </div>
  `,
})
export class ProviderSetupPage {
  private readonly navigator = inject(PageNavigator);

  protected readonly id = `qt-provider-setup-${instances++}`;

  private readonly providers = signal<ProviderInfo[]>([]);
  protected readonly loading = signal(true);
  protected readonly loadError = signal<string | null>(null);

  /** The step makes one chat profile, so it offers the providers that can chat. */
  protected readonly chatProviders = computed(() => this.providers().filter((p) => p.capabilities.chat));

  protected readonly selectedId = signal('');
  protected readonly selected = computed(() => this.chatProviders().find((p) => p.id === this.selectedId()));

  /** One form per provider, so a provider picked again keeps what was typed and stored for it. */
  private readonly forms = signal<Record<string, ProviderForm>>({});
  protected readonly form = computed<ProviderForm>(
    () =>
      this.forms()[this.selectedId()] ?? {
        key: '',
        baseUrl: '',
        validating: false,
        validated: false,
        error: null,
        apiKeyId: null,
        storedByWizard: false,
      },
  );

  private readonly modelsByProvider = signal<Record<string, string[]>>({});
  protected readonly models = computed(() => this.modelsByProvider()[this.selectedId()] ?? []);
  protected readonly modelsLoading = signal(false);
  protected readonly modelsError = signal<string | null>(null);
  protected readonly model = signal('');

  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);

  protected readonly canSave = computed(
    () => !this.saving() && !!this.selected() && this.form().validated && this.models().includes(this.model()),
  );

  constructor() {
    void this.load();
  }

  protected capabilitiesOf(provider: ProviderInfo): string[] {
    return CAPABILITY_LABELS.filter(([key]) => provider.capabilities[key]).map(([, label]) => label);
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.loading.set(true);
    try {
      this.providers.set(await fetchProviders());
    } catch (err) {
      this.loadError.set(errorText(err, 'Failed to load providers'));
    } finally {
      this.loading.set(false);
    }
  }

  /** Choose the one provider. Its form starts with the provider's default address, as the wizard's does. */
  protected pick(provider: ProviderInfo): void {
    if (provider.id === this.selectedId()) return;
    this.selectedId.set(provider.id);
    this.model.set('');
    this.modelsError.set(null);
    if (!this.forms()[provider.id]) {
      this.patch(provider.id, {
        key: '',
        baseUrl: provider.configRequirements.baseUrlDefault || '',
        validating: false,
        validated: false,
        error: null,
        apiKeyId: null,
        storedByWizard: false,
      });
    }
  }

  private patch(providerId: string, updates: Partial<ProviderForm>): void {
    this.forms.update((prev) => ({ ...prev, [providerId]: { ...this.formOf(providerId, prev), ...updates } }));
  }

  private formOf(providerId: string, forms: Record<string, ProviderForm> = this.forms()): ProviderForm {
    return (
      forms[providerId] ?? {
        key: '',
        baseUrl: '',
        validating: false,
        validated: false,
        error: null,
        apiKeyId: null,
        storedByWizard: false,
      }
    );
  }

  /** A changed key or address is not the one that was validated: the models and the choice go with it (#332). */
  protected edit(provider: ProviderInfo, change: { key?: string; baseUrl?: string }): void {
    this.patch(provider.id, { ...change, validated: false, error: null });
    this.modelsByProvider.update(({ [provider.id]: _cleared, ...rest }) => rest);
    this.model.set('');
    this.modelsError.set(null);
  }

  protected async validate(provider: ProviderInfo): Promise<void> {
    const form = this.formOf(provider.id);
    const baseUrl = form.baseUrl || undefined;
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
      const testResult = await testConnection({
        provider: provider.id,
        apiKey: plan.kind === 'new' ? plan.key : undefined,
        apiKeyId: plan.kind === 'stored' ? plan.apiKeyId : undefined,
        baseUrl,
      });

      if (!testResult.valid) {
        this.patch(provider.id, {
          validating: false,
          validated: false,
          error: testResult.error || 'Connection test failed',
        });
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

      this.patch(provider.id, { validating: false, validated: true, error: null, apiKeyId, storedByWizard });
      void this.loadModels(provider);
    } catch (err) {
      this.patch(provider.id, { validating: false, validated: false, error: errorText(err, 'Validation failed') });
    }
  }

  protected async loadModels(provider: ProviderInfo): Promise<void> {
    const form = this.formOf(provider.id);
    this.modelsLoading.set(true);
    this.modelsError.set(null);
    try {
      const models = await fetchModels(provider.id, form.apiKeyId ?? undefined, form.baseUrl || undefined);
      this.modelsByProvider.update((prev) => ({ ...prev, [provider.id]: models }));
    } catch (err) {
      this.modelsError.set(errorText(err, 'Failed to fetch models'));
    } finally {
      this.modelsLoading.set(false);
    }
  }

  protected async save(): Promise<void> {
    const provider = this.selected();
    if (!provider || !this.canSave()) return;
    const form = this.formOf(provider.id);
    this.saving.set(true);
    this.saveError.set(null);

    try {
      // Whatever an earlier, interrupted attempt already created is kept or
      // updated rather than created again under a taken name (#268).
      const profiles = existingProfilesFrom(await loadExistingConfig());
      await saveStackConfiguration({
        providerDisplayName: (providerId) =>
          this.providers().find((p) => p.id === providerId)?.displayName || providerId,
        apiKeyIds: { [provider.id]: form.apiKeyId ?? undefined },
        baseUrls: form.baseUrl ? { [provider.id]: form.baseUrl } : {},
        chatConfig: { provider: provider.id, model: this.model() },
        cheapConfig: { strategy: 'PROVIDER_CHEAPEST' },
        embeddingConfig: null,
        imageConfig: null,
        existingProfiles: profiles.existingProfiles,
        takenProfileNames: profiles.takenProfileNames,
      });

      // A full page load, so the session and every cache start again after first run.
      this.navigator.go('/');
    } catch (err) {
      this.saveError.set(errorText(err, 'Failed to save configuration'));
      this.saving.set(false);
    }
  }
}
