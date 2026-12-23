import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type { ProviderInfo } from '@/lib/ui/first-run/types';
import { fetchProviders } from '@/lib/ui/first-run/wizard-api';
import { providersWithCapability } from '@/lib/ui/first-run/wizard-state';

import { ProviderTile } from '../../../startup/first-run/provider-tile';
import { Icon } from '../../../ui/icon';
import { ProviderWizardState } from '../provider-wizard-state';

const CAPABILITY_LABELS: ReadonlyArray<readonly [keyof ProviderInfo['capabilities'], string]> = [
  ['chat', 'Chat'],
  ['embeddings', 'Embeddings'],
  ['imageGeneration', 'Images'],
  ['webSearch', 'Web Search'],
];

/**
 * Step 1: one card per provider, any number of them ticked. The port of
 * `components/setup-wizard/steps/ProviderSelectionStep.tsx`.
 */
@Component({
  selector: 'qt-provider-selection-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ProviderTile],
  host: { class: 'block' },
  template: `
    @if (loading() || preloading()) {
      <div class="qt-loading-state py-12">
        <div class="qt-spinner qt-spinner-sm mr-3"></div>
        <span class="qt-text-muted">Loading available providers...</span>
      </div>
    } @else if (error(); as failure) {
      <div class="qt-alert qt-alert-error">
        <p>{{ failure }}</p>
        <button type="button" class="qt-button qt-button-secondary mt-2" (click)="load()">Retry</button>
      </div>
    } @else {
      <div class="space-y-6">
        <div>
          <h2 class="qt-heading-2">Select Your Providers</h2>
          <p class="qt-text-muted mt-1">
            Choose one or more AI providers to connect. You must select at least one provider with chat capability to
            continue.
          </p>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          @for (provider of state().availableProviders; track provider.id) {
            @let selected = state().selectedProviders.includes(provider.id);
            <button
              type="button"
              class="w-full p-4 text-left rounded-lg transition-all"
              [class]="selected ? 'qt-option-selected' : 'qt-option-unselected'"
              [attr.aria-pressed]="selected"
              (click)="wizard.dispatch({ type: 'TOGGLE_PROVIDER', providerId: provider.id })"
            >
              <div class="flex items-start gap-3">
                <qt-provider-tile [provider]="provider.id" size="large" />
                <div class="flex-1 min-w-0">
                  <div class="flex items-center gap-2">
                    <span class="font-semibold">{{ provider.displayName }}</span>
                    @if (selected) {
                      <qt-icon name="check" class="w-5 h-5 qt-text-brand" />
                    }
                  </div>
                  <p class="qt-text-muted qt-text-small mt-1">{{ provider.description }}</p>
                  <div class="flex flex-wrap gap-1.5 mt-2">
                    @for (capability of capabilitiesOf(provider); track capability) {
                      <span class="qt-text-xs px-2 py-0.5 rounded-full qt-bg-primary/10 qt-text-primary">{{ capability }}</span>
                    }
                  </div>
                </div>
              </div>
            </button>
          }
        </div>

        @if (state().selectedProviders.length === 0) {
          <p class="qt-text-muted qt-text-small text-center">Select at least one provider to get started.</p>
        } @else if (!canChat()) {
          <div class="qt-alert qt-alert-warning">
            None of your selected providers support chat. Please select at least one chat-capable provider to continue.
          </div>
        }
      </div>
    }
  `,
})
export class ProviderSelectionStep {
  protected readonly wizard = inject(ProviderWizardState);
  protected readonly state = this.wizard.state;

  /** The existing setup is still being read, and would replace what is chosen here. */
  readonly preloading = input(false);

  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly canChat = computed(() => providersWithCapability(this.state(), 'chat').length > 0);

  private gone = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
    if (this.state().availableProviders.length === 0) void this.load();
  }

  protected capabilitiesOf(provider: ProviderInfo): string[] {
    return CAPABILITY_LABELS.filter(([key]) => provider.capabilities[key]).map(([, label]) => label);
  }

  protected async load(): Promise<void> {
    this.error.set(null);
    this.loading.set(true);
    try {
      const providers = await fetchProviders();
      if (!this.gone) this.wizard.dispatch({ type: 'SET_AVAILABLE_PROVIDERS', providers });
    } catch (err) {
      this.error.set(getErrorMessage(err, 'Failed to load providers'));
    } finally {
      this.loading.set(false);
    }
  }
}
