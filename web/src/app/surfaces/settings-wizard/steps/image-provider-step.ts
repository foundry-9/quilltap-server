import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { fetchImageModels } from '@/lib/ui/first-run/wizard-api';
import { providersWithCapability } from '@/lib/ui/first-run/wizard-state';

import { ProviderTile } from '../../../startup/first-run/provider-tile';
import { ProviderWizardState } from '../provider-wizard-state';

/** Each instance's own ids for its labels (React's `useId`). */
let instances = 0;

/**
 * Step 5, optional: what paints the Lantern's pictures. The port of
 * `components/setup-wizard/steps/ImageProviderStep.tsx`.
 */
@Component({
  selector: 'qt-image-provider-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderTile],
  host: { class: 'block' },
  template: `
    <div class="space-y-6">
      <!-- Provider list -->
      <div class="space-y-3">
        <p [attr.id]="headingId" class="qt-text-label">Image Provider</p>

        <div class="space-y-2" role="group" [attr.aria-labelledby]="headingId">
          @for (provider of imageProviders(); track provider.id) {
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
                  <p class="qt-text-small qt-text-muted mt-0.5">{{ provider.description }}</p>
                </div>
              </div>
            </button>
          } @empty {
            <p class="qt-text-small qt-text-muted">
              None of your selected providers support image generation. You can skip this step and configure image
              generation later in The Foundry.
            </p>
          }
        </div>
      </div>

      <!-- Model selector -->
      @if (selectedProvider()) {
        <div class="space-y-2">
          <span class="qt-text-label">Image Model</span>
          @if (loading()) {
            <div class="flex items-center gap-2 py-2">
              <span class="qt-spinner-sm"></span>
              <span class="qt-text-small qt-text-muted">Loading models...</span>
            </div>
          } @else if (error(); as failure) {
            <div class="qt-alert qt-alert-error">{{ failure }}</div>
          } @else {
            <select #modelField aria-label="Image model" class="qt-select" (change)="pickModel(modelField.value)">
              <option value="" [selected]="!selectedModel()">Select an image model</option>
              @for (model of models(); track model) {
                <option [value]="model" [selected]="model === selectedModel()">{{ model }}</option>
              }
            </select>
          }
        </div>
      }

      <!-- Info note -->
      <div class="qt-alert qt-alert-info">
        <p class="qt-text-small">
          Image generation powers The Lantern background system. You can configure this later in The Foundry.
        </p>
      </div>
    </div>
  `,
})
export class ImageProviderStep {
  private readonly wizard = inject(ProviderWizardState);
  private readonly preset = this.wizard.state().imageConfig;

  protected readonly headingId = `qt-wizard-image-${instances++}-provider`;

  protected readonly selectedProvider = signal(this.preset?.provider || '');
  protected readonly selectedModel = signal(this.preset?.model || '');
  protected readonly models = signal<string[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly imageProviders = computed(() => providersWithCapability(this.wizard.state(), 'imageGeneration'));

  constructor() {
    effect(() => {
      const provider = this.selectedProvider();
      if (provider) untracked(() => void this.loadModels(provider));
    });
  }

  private async loadModels(provider: string): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.models.set(await fetchImageModels(provider, this.wizard.state().apiKeys[provider]?.apiKeyId));
    } catch (err) {
      this.error.set(getErrorMessage(err, 'Failed to fetch image models'));
      this.models.set([]);
    } finally {
      this.loading.set(false);
    }
  }

  protected pickProvider(providerId: string): void {
    this.selectedProvider.set(providerId);
    this.selectedModel.set('');
  }

  protected pickModel(modelId: string): void {
    this.selectedModel.set(modelId);
    this.wizard.dispatch({
      type: 'SET_IMAGE_CONFIG',
      config: modelId ? { provider: this.selectedProvider(), model: modelId } : null,
    });
  }
}
