import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { withoutLatestTag } from '@/lib/llm/model-entry';
import { fetchEmbeddingModels, testEmbedding, type EmbeddingModelChoice } from '@/lib/ui/first-run/wizard-api';
import { BUILTIN_MODEL, BUILTIN_PROVIDER } from '@/lib/ui/profiles/embedding-form';
import type { EmbeddingConfig } from '@/lib/ui/first-run/types';
import { addressOf, providersWithCapability } from '@/lib/ui/first-run/wizard-state';

import { ProviderTile } from '../../../startup/first-run/provider-tile';
import { ProviderWizardState } from '../provider-wizard-state';

/** One model under two names: Ollama lists `name` as `name:latest`. */
const sameModel = (a: string, b: string): boolean => withoutLatestTag(a) === withoutLatestTag(b);

/** Each instance's own ids for its labels. */
let instances = 0;

/**
 * Step 4, optional: what files the characters' memories.
 */
@Component({
  selector: 'qt-embedding-provider-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderTile],
  host: { class: 'block' },
  template: `
    <div class="space-y-6">
      <!-- Provider list -->
      <div class="space-y-3">
        <p [attr.id]="headingId" class="qt-text-label">Embedding Provider</p>

        <div class="space-y-2" role="group" [attr.aria-labelledby]="headingId">
          <!-- Built-in TF-IDF option -->
          <button
            type="button"
            class="w-full text-left p-3 rounded-lg transition-colors"
            [class]="selectedProvider() === builtin ? 'qt-option-selected' : 'qt-option-unselected'"
            [attr.aria-pressed]="selectedProvider() === builtin"
            (click)="pickProvider(builtin)"
          >
            <div class="flex items-center justify-between">
              <div>
                <span class="font-medium qt-text-primary">Built-in (TF-IDF)</span>
                <p class="qt-text-small qt-text-muted mt-0.5">
                  Free keyword-based search. No API key required. Good for basic memory retrieval.
                </p>
              </div>
              <span class="qt-text-xs px-2 py-0.5 rounded qt-bg-success/10 qt-text-success">Free</span>
            </div>
          </button>

          <!-- LLM providers with embedding capability -->
          @for (provider of embeddingProviders(); track provider.id) {
            <button
              type="button"
              class="w-full text-left p-3 rounded-lg transition-colors"
              [class]="selectedProvider() === provider.id ? 'qt-option-selected' : 'qt-option-unselected'"
              [attr.aria-pressed]="selectedProvider() === provider.id"
              (click)="pickProvider(provider.id)"
            >
              <div class="flex items-center gap-3">
                <qt-provider-tile [provider]="provider.id" />
                <div>
                  <span class="font-medium qt-text-primary">{{ provider.displayName }}</span>
                  <p class="qt-text-small qt-text-muted mt-0.5">Semantic embeddings for more accurate memory search</p>
                </div>
              </div>
            </button>
          } @empty {
            <p class="qt-text-small qt-text-muted">
              None of your selected providers support embeddings. You can use the built-in TF-IDF search or add a
              provider with embedding support.
            </p>
          }
        </div>
      </div>

      <!-- Model selector: shown when a provider other than the built-in one is selected -->
      @if (selectedProvider() && selectedProvider() !== builtin) {
        <div class="space-y-2">
          <span class="qt-text-label">Embedding Model</span>
          @if (loading()) {
            <div class="flex items-center gap-2 py-2">
              <span class="qt-spinner-sm"></span>
              <span class="qt-text-small qt-text-muted">Loading models...</span>
            </div>
          } @else if (error(); as failure) {
            <div class="qt-alert qt-alert-error">{{ failure }}</div>
          } @else {
            <select #modelField aria-label="Embedding model" class="qt-select" (change)="pickModel(modelField.value)">
              <option value="" [selected]="!selectedModel()">Select an embedding model</option>
              @for (model of offered(); track model.id) {
                <option [value]="model.id" [selected]="model.id === selectedModelInfo()?.id">
                  {{ model.name }}{{ model.dimensions ? ' (' + model.dimensions + 'd)' : '' }}
                </option>
              }
            </select>
          }

          <!-- Dimension info -->
          @if (measuring()) {
            <div class="flex items-center gap-2 py-2" role="status">
              <span class="qt-spinner-sm"></span>
              <span class="qt-text-small qt-text-muted">Taking the measure of its vectors...</span>
            </div>
          } @else if (measureError(); as failure) {
            <div role="alert" class="qt-alert qt-alert-error">
              This model would not embed a line of text for us: {{ failure }}
            </div>
          }
          @if (selectedModelInfo(); as model) {
            @if (selectedSize(); as size) {
              <div class="qt-alert qt-alert-info">
                <p class="qt-text-small">
                  <strong>{{ model.name }}</strong> produces <strong>{{ size }}-dimensional</strong> vectors.
                  @if (model.description) {
                    <span class="block mt-1 qt-text-muted">{{ model.description }}</span>
                  }
                </p>
              </div>
            }
          }
        </div>
      }

      <!-- Info note -->
      <div class="qt-alert qt-alert-info">
        <p class="qt-text-small">
          Embeddings power the Commonplace Book memory system. You can configure this later in The Foundry.
        </p>
      </div>
    </div>
  `,
})
export class EmbeddingProviderStep {
  private readonly wizard = inject(ProviderWizardState);
  private readonly preset = this.wizard.state().embeddingConfig;

  protected readonly builtin = BUILTIN_PROVIDER;
  protected readonly headingId = `qt-wizard-embedding-${instances++}-provider`;

  protected readonly selectedProvider = signal(this.preset?.provider || '');
  protected readonly selectedModel = signal(this.preset?.model || '');
  protected readonly models = signal<EmbeddingModelChoice[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  /** A chosen model of unknown size is being asked for one vector, to learn it. */
  protected readonly measuring = signal(false);
  protected readonly measureError = signal<string | null>(null);

  /** The Built-in embedder is a provider like another to the server; here it has its own option. */
  protected readonly embeddingProviders = computed(() =>
    providersWithCapability(this.wizard.state(), 'embeddings').filter((provider) => provider.id !== BUILTIN_PROVIDER),
  );
  /**
   * The list, and with it the saved profile's model and the chosen one when it
   * lacks them (the server may be down, or the model removed), so a look at
   * another choice does not lose the way back.
   */
  protected readonly offered = computed<EmbeddingModelChoice[]>(() => {
    const { existingProfiles, embeddingConfig } = this.wizard.state();
    const saved = existingProfiles.embedding;
    const provider = this.selectedProvider();
    const offered = [...this.models()];
    for (const id of [saved?.provider === provider ? saved.model : '', this.selectedModel()]) {
      if (!id || offered.some((model) => sameModel(model.id, id))) continue;
      const known = [embeddingConfig, this.preset].find((config) => config?.provider === provider && config.model === id);
      offered.push({ id, name: id, dimensions: known?.dimensions });
    }
    return offered;
  });
  protected readonly selectedModelInfo = computed(() => {
    const chosen = this.selectedModel();
    if (!chosen) return undefined;
    return this.offered().find((model) => model.id === chosen) ?? this.offered().find((model) => sameModel(model.id, chosen));
  });
  /** The size of the chosen model's vectors: what the list says, else what was measured or saved. */
  protected readonly selectedSize = computed(
    () => this.selectedModelInfo()?.dimensions ?? this.wizard.state().embeddingConfig?.dimensions,
  );

  constructor() {
    effect(() => {
      const provider = this.selectedProvider();
      untracked(() => {
        if (provider && provider !== BUILTIN_PROVIDER) void this.loadModels(provider);
      });
    });
  }

  private async loadModels(provider: string): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    this.models.set([]);
    // An answer that lands after another provider was picked is not that one's.
    const current = () => this.selectedProvider() === provider;
    try {
      const models = await fetchEmbeddingModels(provider, this.serverOf(provider));
      if (current()) this.models.set(models);
    } catch (err) {
      if (!current()) return;
      this.error.set(getErrorMessage(err, 'Failed to fetch embedding models'));
    } finally {
      if (current()) this.loading.set(false);
    }
  }

  protected pickProvider(providerId: string): void {
    if (providerId === this.selectedProvider()) return;
    this.selectedProvider.set(providerId);
    this.selectedModel.set('');
    this.forgetMeasure();
    // The Built-in search is complete as it stands; any other provider is no
    // choice until a model is, and the earlier choice is no longer wanted.
    this.wizard.dispatch({
      type: 'SET_EMBEDDING_CONFIG',
      config: providerId === BUILTIN_PROVIDER ? { provider: BUILTIN_PROVIDER, model: BUILTIN_MODEL } : null,
    });
  }

  protected pickModel(listed: string): void {
    this.forgetMeasure();
    if (!listed) {
      this.selectedModel.set('');
      this.wizard.dispatch({ type: 'SET_EMBEDDING_CONFIG', config: null });
      return;
    }
    const provider = this.selectedProvider();
    // The saved profile's model keeps the name it was saved under: `x` written
    // as `x:latest` would count as a new model, and everything be embedded again.
    const saved = this.wizard.state().existingProfiles.embedding;
    const model = saved?.provider === provider && sameModel(saved.model, listed) ? saved.model : listed;
    this.selectedModel.set(model);
    const config: EmbeddingConfig = { provider, model, dimensions: this.offered().find((m) => m.id === listed)?.dimensions };
    this.wizard.dispatch({ type: 'SET_EMBEDDING_CONFIG', config });
    if (!config.dimensions) void this.measure(config);
  }

  /** Learn the size of a model's vectors from the one it makes of a short text. */
  private async measure(config: EmbeddingConfig): Promise<void> {
    const connection = this.connectionOf(config.provider);
    // Another choice, or another address, may have been made since; the step may even have been left.
    const current = () =>
      this.wizard.state().embeddingConfig === config && this.connectionOf(config.provider).baseUrl === connection.baseUrl;
    this.measuring.set(true);
    try {
      const { dimensions, error } = await testEmbedding({ provider: config.provider, modelName: config.model, ...connection });
      if (!current()) return;
      this.measuring.set(false);
      if (dimensions) this.wizard.dispatch({ type: 'SET_EMBEDDING_CONFIG', config: { ...config, dimensions } });
      else this.measureError.set(error || 'no reason was given');
    } catch (err) {
      if (!current()) return;
      this.measuring.set(false);
      this.measureError.set(getErrorMessage(err, 'no reason was given'));
    }
  }

  private forgetMeasure(): void {
    this.measuring.set(false);
    this.measureError.set(null);
  }

  private connectionOf(provider: string): { apiKeyId?: string; baseUrl?: string } {
    const state = this.wizard.state();
    return { apiKeyId: state.apiKeys[provider]?.apiKeyId, baseUrl: addressOf(state, provider) };
  }

  /** The server to ask what is installed, for a provider reached at an address (#992); the rest have a list of their own. */
  private serverOf(provider: string): { apiKeyId?: string; baseUrl?: string } | undefined {
    const row = this.wizard.state().availableProviders.find((p) => p.id === provider);
    return row?.configRequirements.requiresBaseUrl ? this.connectionOf(provider) : undefined;
  }
}
