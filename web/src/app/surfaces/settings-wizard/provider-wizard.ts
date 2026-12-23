import { ChangeDetectionStrategy, Component, DestroyRef, type OnInit, computed, inject, input, output, signal } from '@angular/core';

import type { FirstRunStepNumber } from '@/lib/ui/first-run/first-run-step';
import { STEP_TITLES, preloadedWizardState } from '@/lib/ui/first-run/wizard-state';
import { loadExistingConfig } from '@/lib/ui/first-run/wizard-api';

import { ProviderWizardState } from './provider-wizard-state';
import { ApiKeyEntryStep } from './steps/api-key-entry-step';
import { EmbeddingProviderStep } from './steps/embedding-provider-step';
import { ImageProviderStep } from './steps/image-provider-step';
import { ModelSelectionStep } from './steps/model-selection-step';
import { ProviderSelectionStep } from './steps/provider-selection-step';
import { TestConfirmStep } from './steps/test-confirm-step';
import { WizardLayout, WizardNav } from './wizard-layout';

/**
 * The AI stack setup wizard: several providers, their keys, the chat and
 * background models, the optional embedding and image profiles, and a review
 * that tests and saves. The port of `ProviderWizard`
 * (`components/setup-wizard/ProviderWizard.tsx`).
 *
 * Drawn in two places, as React's is: first run's third step
 * (`/setup/providers`, `mode="setup"`), which starts from nothing, and the
 * Settings wizard tab (`mode="settings"`), which starts from the setup the
 * instance already has and offers Back on its first step (`cancelled`).
 */
@Component({
  selector: 'qt-provider-wizard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ApiKeyEntryStep,
    EmbeddingProviderStep,
    ImageProviderStep,
    ModelSelectionStep,
    ProviderSelectionStep,
    TestConfirmStep,
    WizardLayout,
    WizardNav,
  ],
  providers: [ProviderWizardState],
  host: { class: 'contents' },
  template: `
    <qt-wizard-layout
      [currentStep]="state().currentStep"
      [firstRunStep]="firstRunStep()"
      [title]="words().title"
      [subtitle]="words().subtitle"
    >
      @if (state().error; as failure) {
        <div class="qt-alert qt-alert-error text-sm mb-4">{{ failure }}</div>
      }
      @switch (state().currentStep) {
        @case ('providers') {
          <qt-provider-selection-step [preloading]="preloading()" />
        }
        @case ('api-keys') {
          <qt-api-key-entry-step />
        }
        @case ('models') {
          <qt-model-selection-step />
        }
        @case ('embedding') {
          <qt-embedding-provider-step />
        }
        @case ('image') {
          <qt-image-provider-step />
        }
        @case ('confirm') {
          <qt-test-confirm-step (completed)="completed.emit()" />
        }
      }
      <qt-wizard-nav
        wizardFooter
        [showBack]="wizard.canGoBack() || mode() === 'settings'"
        [showSkip]="skippable()"
        [showNext]="!wizard.isLastStep()"
        [nextDisabled]="!wizard.canProceed()"
        [loading]="state().saving"
        (back)="back()"
        (skipped)="skip()"
        (next)="wizard.goNext()"
      />
    </qt-wizard-layout>
  `,
})
export class ProviderWizard implements OnInit {
  protected readonly wizard = inject(ProviderWizardState);
  protected readonly state = this.wizard.state;

  readonly mode = input.required<'setup' | 'settings'>();
  /** First run's step line ("Step 3 of 3"); only the `/setup/providers` page passes it. */
  readonly firstRunStep = input<FirstRunStepNumber>();

  /** The setup is saved and the person has pressed Continue. */
  readonly completed = output<void>();
  /** Back was pressed on the first step (Settings only). */
  readonly cancelled = output<void>();

  protected readonly words = computed(() => STEP_TITLES[this.state().currentStep]);
  protected readonly skippable = computed(() => ['embedding', 'image'].includes(this.state().currentStep));

  /**
   * The existing setup replaces the wizard's choices when it lands, so in
   * Settings nothing is offered to choose until it has, or has failed.
   */
  protected readonly preloading = signal(false);
  private gone = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
  }

  ngOnInit(): void {
    if (this.mode() === 'settings') void this.preload();
  }

  /** Start from the keys, profiles and settings the instance already has. */
  private async preload(): Promise<void> {
    this.preloading.set(true);
    try {
      const config = await loadExistingConfig();
      if (this.gone) return;
      this.wizard.dispatch({ type: 'LOAD_EXISTING_CONFIG', state: preloadedWizardState(config) });
    } catch (err) {
      console.error('[ProviderWizard] Failed to load existing config', err);
    } finally {
      this.preloading.set(false);
    }
  }

  protected back(): void {
    if (this.wizard.canGoBack()) this.wizard.goBack();
    else this.cancelled.emit();
  }

  protected skip(): void {
    if (this.state().currentStep === 'embedding') {
      this.wizard.dispatch({ type: 'SET_EMBEDDING_CONFIG', config: null });
    } else {
      this.wizard.dispatch({ type: 'SET_IMAGE_CONFIG', config: null });
    }
    this.wizard.goNext();
  }
}
