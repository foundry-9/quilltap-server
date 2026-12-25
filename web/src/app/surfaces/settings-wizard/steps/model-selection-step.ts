import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type { CheapConfig, ProviderInfo } from '@/lib/ui/first-run/types';
import { fetchModels } from '@/lib/ui/first-run/wizard-api';
import { addressOf, providersWithCapability } from '@/lib/ui/first-run/wizard-state';

import { ProviderTile } from '../../../startup/first-run/provider-tile';
import { ModelSelector } from '../../../ui/model-selector';
import { ProviderWizardState } from '../provider-wizard-state';

/** Each instance's own ids for its labels. */
let instances = 0;

/**
 * Step 3: the primary chat model, and the background model, Auto or Manual.
 *
 * Each chat provider's list is asked for with the key and address just
 * validated and kept in the wizard's state, which drops it when another key or
 * address is validated.
 */
@Component({
  selector: 'qt-model-selection-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModelSelector, ProviderTile],
  host: { class: 'block' },
  template: `
    <div class="space-y-8">
      <div>
        <h2 class="qt-heading-2">Choose Your Models</h2>
        <p class="qt-text-muted mt-1">
          Select which models to use for chat. You can always change these later in settings.
        </p>
      </div>

      <!-- Primary chat model selection -->
      <section class="space-y-4">
        <h3 class="font-semibold text-lg">Primary Chat Model</h3>
        <p class="qt-text-muted qt-text-small">
          This is the main model used for conversations with your characters.
        </p>

        @for (provider of chatProviders(); track provider.id) {
          @let models = modelsOf(provider.id);
          @let selected = state().chatConfig.provider === provider.id;
          <div class="qt-card p-4">
            <div class="flex items-center gap-3 mb-3">
              <qt-provider-tile [provider]="provider.id" />
              <span class="font-medium">{{ provider.displayName }}</span>
              @if (selected && state().chatConfig.model) {
                <span class="ml-auto qt-text-xs qt-text-primary font-medium">Selected</span>
              }
            </div>

            @if (loading()[provider.id]) {
              <div class="flex items-center gap-2 py-2">
                <span class="qt-spinner qt-spinner-sm"></span>
                <span class="qt-text-muted qt-text-small">Fetching models...</span>
              </div>
            } @else if (errors()[provider.id]; as failure) {
              <div class="space-y-2">
                <div class="qt-alert qt-alert-error">{{ failure }}</div>
                <button type="button" class="qt-button qt-button-secondary qt-text-small" (click)="load(provider)">
                  Retry
                </button>
              </div>
            } @else {
              <qt-model-selector
                [models]="models"
                [value]="selected ? state().chatConfig.model : ''"
                placeholder="Select or search a model"
                [label]="provider.displayName + ' chat model'"
                [disabled]="models.length === 0"
                (changed)="pickChatModel(provider.id, $event)"
              />
              @if (models.length === 0) {
                <p class="qt-text-muted qt-text-xs mt-1">No models available. Ensure your API key is valid.</p>
              }
            }
          </div>
        } @empty {
          <div class="qt-alert qt-alert-warning">
            No chat-capable providers selected. Go back and select a provider with chat capability.
          </div>
        }
      </section>

      <!-- Cheap LLM configuration -->
      <section class="space-y-4">
        <h3 class="font-semibold text-lg">Background Model (Cheap LLM)</h3>
        <p class="qt-text-muted qt-text-small">
          A smaller, faster model used for background tasks like summaries, memory management, and classification. This
          keeps costs down while your primary model handles conversations.
        </p>

        <div class="space-y-3">
          <label class="flex items-start gap-3 qt-card p-4 cursor-pointer">
            <input
              type="radio"
              name="cheapStrategy"
              value="PROVIDER_CHEAPEST"
              class="mt-0.5"
              [checked]="state().cheapConfig.strategy === 'PROVIDER_CHEAPEST'"
              (change)="setCheap({ strategy: 'PROVIDER_CHEAPEST', provider: undefined, model: undefined })"
            />
            <div>
              <span class="font-medium">Auto (Recommended)</span>
              <p class="qt-text-muted qt-text-small mt-0.5">
                Automatically use the cheapest available model from your primary chat provider. This is the simplest
                option and works well for most users.
              </p>
            </div>
          </label>

          <label class="flex items-start gap-3 qt-card p-4 cursor-pointer">
            <input
              type="radio"
              name="cheapStrategy"
              value="USER_DEFINED"
              class="mt-0.5"
              [checked]="manual()"
              (change)="setCheap({ strategy: 'USER_DEFINED' })"
            />
            <div>
              <span class="font-medium">Manual</span>
              <p class="qt-text-muted qt-text-small mt-0.5">
                Choose a specific provider and model for background tasks.
              </p>
            </div>
          </label>

          <!-- Chosen on the Cheap LLM card, and offered here only to whoever has it. -->
          @if (state().foundCheapConfig?.strategy === 'LOCAL_FIRST') {
            <label class="flex items-start gap-3 qt-card p-4 cursor-pointer">
              <input
                type="radio"
                name="cheapStrategy"
                value="LOCAL_FIRST"
                class="mt-0.5"
                [checked]="state().cheapConfig.strategy === 'LOCAL_FIRST'"
                (change)="setCheap({ strategy: 'LOCAL_FIRST', provider: undefined, model: undefined })"
              />
              <div>
                <span class="font-medium">Local First</span>
                <p class="qt-text-muted qt-text-small mt-0.5">
                  Your present arrangement: a model on your own machine when there is one to be had.
                </p>
              </div>
            </label>
          }
        </div>

        @if (manual()) {
          <div class="ml-6 space-y-4 border-l-2 qt-border-primary/20 pl-4">
            <div>
              <label [attr.for]="id + '-cheap-provider'" class="qt-text-label block mb-1.5">Provider</label>
              <select
                #cheapField
                [attr.id]="id + '-cheap-provider'"
                class="qt-input w-full"
                (change)="setCheap({ provider: cheapField.value, model: '' })"
              >
                <option value="" [selected]="!cheapProvider()">Select a provider</option>
                @for (provider of chatProviders(); track provider.id) {
                  <option [value]="provider.id" [selected]="provider.id === cheapProvider()">{{ provider.displayName }}</option>
                }
              </select>
            </div>

            @if (cheapProvider(); as providerId) {
              @let models = modelsOf(providerId);
              <div>
                <span class="qt-text-label block mb-1.5">Model</span>
                @if (loading()[providerId]) {
                  <div class="flex items-center gap-2 py-2">
                    <span class="qt-spinner qt-spinner-sm"></span>
                    <span class="qt-text-muted qt-text-small">Fetching models...</span>
                  </div>
                } @else {
                  <qt-model-selector
                    [models]="models"
                    [value]="state().cheapConfig.model || ''"
                    placeholder="Select a background model"
                    label="Background (cheap) model"
                    [disabled]="models.length === 0"
                    (changed)="setCheap({ model: $event })"
                  />
                }
              </div>
            }
          </div>
        }
      </section>
    </div>
  `,
})
export class ModelSelectionStep {
  private readonly wizard = inject(ProviderWizardState);
  protected readonly state = this.wizard.state;

  protected readonly id = `qt-wizard-models-${instances++}`;

  protected readonly loading = signal<Record<string, boolean>>({});
  protected readonly errors = signal<Record<string, string>>({});

  protected readonly chatProviders = computed(() => providersWithCapability(this.state(), 'chat'));
  protected readonly manual = computed(() => this.state().cheapConfig.strategy === 'USER_DEFINED');
  protected readonly cheapProvider = computed(() => this.state().cheapConfig.provider || '');

  constructor() {
    // Ask when the step opens, and again only if the list of providers changes.
    const chatProviderIds = computed(() => this.chatProviders().map((p) => p.id).join(','));
    effect(() => {
      chatProviderIds();
      untracked(() => {
        for (const provider of this.chatProviders()) {
          if (!this.state().availableModels[provider.id] && !this.loading()[provider.id]) void this.load(provider);
        }
      });
    });
  }

  protected modelsOf(providerId: string): string[] {
    return this.state().availableModels[providerId] ?? [];
  }

  protected async load(provider: ProviderInfo): Promise<void> {
    const apiKey = this.state().apiKeys[provider.id];
    const address = addressOf(this.state(), provider.id);
    this.loading.update((all) => ({ ...all, [provider.id]: true }));
    this.errors.update(({ [provider.id]: _cleared, ...rest }) => rest);
    try {
      const models = await fetchModels(provider.id, apiKey?.apiKeyId, address);
      // The list of a key or address since replaced (this step was left while it was read) is not this one's.
      if (this.state().apiKeys[provider.id] !== apiKey || addressOf(this.state(), provider.id) !== address) return;
      this.wizard.dispatch({ type: 'SET_AVAILABLE_MODELS', providerId: provider.id, models });
    } catch (err) {
      this.errors.update((all) => ({ ...all, [provider.id]: getErrorMessage(err, 'Failed to fetch models') }));
    } finally {
      this.loading.update((all) => ({ ...all, [provider.id]: false }));
    }
  }

  protected pickChatModel(provider: string, model: string): void {
    this.wizard.dispatch({ type: 'SET_CHAT_CONFIG', config: { provider, model } });
  }

  protected setCheap(config: Partial<CheapConfig>): void {
    this.wizard.dispatch({ type: 'SET_CHEAP_CONFIG', config });
  }
}
