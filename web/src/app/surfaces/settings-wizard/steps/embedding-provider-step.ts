import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { fetchEmbeddingModels } from '@/lib/ui/first-run/wizard-api';
import { providersWithCapability } from '@/lib/ui/first-run/wizard-state';

import { ProviderTile } from '../../../startup/first-run/provider-tile';
import { ProviderWizardState } from '../provider-wizard-state';

type EmbeddingModel = Awaited<ReturnType<typeof fetchEmbeddingModels>>[number];

const BUILTIN_TFIDF_ID = '__builtin_tfidf__';

/** Each instance's own ids for its labels (React's `useId`). */
let instances = 0;

/**
 * Step 4, optional: what files the characters' memories. The port of
 * `components/setup-wizard/steps/EmbeddingProviderStep.tsx`.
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
              @for (model of models(); track model.id) {
                <option [value]="model.id" [selected]="model.id === selectedModel()">{{ model.name }} ({{ model.dimensions }}d)</option>
              }
            </select>
          }

          <!-- Dimension info -->
          @if (selectedModelInfo(); as model) {
            <div class="qt-alert qt-alert-info">
              <p class="qt-text-small">
                <strong>{{ model.name }}</strong> produces <strong>{{ model.dimensions }}-dimensional</strong> vectors.
                @if (model.description) {
                  <span class="block mt-1 qt-text-muted">{{ model.description }}</span>
                }
              </p>
            </div>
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

  protected readonly builtin = BUILTIN_TFIDF_ID;
  protected readonly headingId = `qt-wizard-embedding-${instances++}-provider`;

  /**
   * A preloaded Built-in profile carries provider `BUILTIN`; it is shown as
   * the Built-in option rather than as nothing selected (#268).
   */
  protected readonly selectedProvider = signal(
    this.preset?.provider === 'BUILTIN' ? BUILTIN_TFIDF_ID : this.preset?.provider || '',
  );
  protected readonly selectedModel = signal(this.preset?.model || '');
  protected readonly models = signal<EmbeddingModel[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly embeddingProviders = computed(() => providersWithCapability(this.wizard.state(), 'embeddings'));
  protected readonly selectedModelInfo = computed(() => this.models().find((m) => m.id === this.selectedModel()));

  constructor() {
    effect(() => {
      const provider = this.selectedProvider();
      untracked(() => {
        if (provider && provider !== BUILTIN_TFIDF_ID) void this.loadModels(provider);
        else this.models.set([]);
      });
    });
  }

  private async loadModels(provider: string): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.models.set(await fetchEmbeddingModels(provider));
    } catch (err) {
      this.error.set(getErrorMessage(err, 'Failed to fetch embedding models'));
      this.models.set([]);
    } finally {
      this.loading.set(false);
    }
  }

  protected pickProvider(providerId: string): void {
    this.selectedProvider.set(providerId);
    this.selectedModel.set('');
    // The Built-in search has no model to select, so it configures nothing.
    if (providerId === BUILTIN_TFIDF_ID) this.wizard.dispatch({ type: 'SET_EMBEDDING_CONFIG', config: null });
  }

  protected pickModel(modelId: string): void {
    this.selectedModel.set(modelId);
    this.wizard.dispatch({
      type: 'SET_EMBEDDING_CONFIG',
      config: modelId
        ? { provider: this.selectedProvider(), model: modelId, dimensions: this.selectedModelInfo()?.dimensions }
        : null,
    });
  }
}
