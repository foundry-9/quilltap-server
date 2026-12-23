import { ChangeDetectionStrategy, Component, inject, input, model, output } from '@angular/core';

import type { GeneratedCharacterData, WizardCharacterData, WizardStep } from '@/lib/ui/character/ai-wizard';

import { Icon } from '../../../ui/icon';
import { Modal, ModalFooter, ModalTitle } from '../../../ui/modal';
import { AiWizardStore } from './ai-wizard-store';
import { AiWizardFieldsStep } from './fields-step';
import { AiWizardGenerationStep } from './generation-step';
import { AiWizardProfileStep } from './profile-step';
import { AiWizardSourceStep } from './source-step';

const STEP_TITLES: Record<WizardStep, string> = {
  1: 'Select AI Model',
  2: 'Physical Description Source',
  3: 'Select Fields',
  4: 'Generate',
};

const STEPS: readonly WizardStep[] = [1, 2, 3, 4];

/**
 * The character AI Wizard: choose a model, what the physical description is
 * drawn from and the fields to write, then review what came back. The port of
 * `AIWizardModal` (`components/characters/ai-wizard/AIWizardModal.tsx`).
 *
 * It writes nothing itself: `applied` carries what the operator accepted, and
 * its caller (the New Character form, the character page) puts it where it
 * belongs. The scenarios are the new ones only; React adds the character's own
 * to them, which its page then saves a second time.
 *
 * Mount it with `@if`: each opening is a wizard afresh. `dirty` work asks
 * before it is thrown away, which React's does not.
 *
 * @example
 * @if (wizardOpen()) {
 *   <qt-ai-wizard-modal [characterName]="name()" [currentData]="data()" (applied)="take($event)" (closed)="wizardOpen.set(false)" />
 * }
 */
@Component({
  selector: 'qt-ai-wizard-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AiWizardFieldsStep, AiWizardGenerationStep, AiWizardProfileStep, AiWizardSourceStep, Icon, Modal, ModalFooter, ModalTitle],
  providers: [AiWizardStore],
  host: { class: 'contents' },
  template: `
    <qt-modal
      #modal
      [headerless]="true"
      [busy]="wizard.generating()"
      [dirty]="wizard.dirty()"
      maxWidth="2xl"
      dialogClass="w-full m-4"
      bodyClass="flex-1 min-h-0 flex flex-col"
      footerClass="qt-dialog-footer-default flex justify-between flex-shrink-0"
      [hideFooter]="wizard.step() === 4"
      (closed)="closed.emit()"
    >
      <div class="qt-dialog-header flex justify-between items-center flex-shrink-0">
        <div>
          <qt-modal-title titleClass="qt-dialog-title flex items-center gap-2">
            <qt-icon name="wand" class="w-5 h-5 qt-text-brand" />
            AI Wizard
          </qt-modal-title>
          <p class="text-sm qt-text-secondary mt-1">{{ titles[wizard.step()] }}</p>
        </div>
        <button
          type="button"
          class="qt-button-icon qt-button-ghost disabled:opacity-50"
          aria-label="Close"
          [disabled]="wizard.generating()"
          (click)="modal.requestClose()"
        >
          <qt-icon name="close" class="w-5 h-5" />
        </button>
      </div>

      <div class="px-6 py-4 border-b qt-border-default flex-shrink-0">
        <div class="flex items-center justify-between">
          @for (step of steps; track step) {
            <div class="flex items-center">
              <div class="w-8 h-8 rounded-full flex items-center justify-center qt-label transition-colors" [class]="circleClass(step)">
                @if (step < wizard.step()) {
                  <qt-icon name="check" class="w-4 h-4" />
                } @else {
                  <ng-container>{{ step }}</ng-container>
                }
              </div>
              @if (step < 4) {
                <div class="w-16 sm:w-24 h-0.5 mx-2 transition-colors" [class]="step < wizard.step() ? 'qt-bg-primary' : 'qt-bg-muted'"></div>
              }
            </div>
          }
        </div>
      </div>

      <div class="flex-1 overflow-y-auto px-6 py-4">
        @switch (wizard.step()) {
          @case (1) {
            <qt-ai-wizard-profile-step />
          }
          @case (2) {
            <qt-ai-wizard-source-step />
          }
          @case (3) {
            <qt-ai-wizard-fields-step />
          }
          @case (4) {
            <qt-ai-wizard-generation-step (applied)="apply()" />
          }
        }
      </div>

      <ng-container qtModalFooter>
        <button type="button" class="qt-button-secondary disabled:opacity-50" [disabled]="wizard.step() === 1" (click)="wizard.move(-1)">Back</button>
        <button type="button" class="qt-button-primary disabled:opacity-50" [disabled]="!wizard.canProceed()" (click)="wizard.move(1)">
          {{ wizard.step() === 3 ? 'Review & Generate' : 'Next' }}
        </button>
      </ng-container>
    </qt-modal>
  `,
})
export class AiWizardModal {
  /** The character being written for; absent for one not made yet. */
  readonly characterId = input<string>();
  readonly characterName = input.required<string>();
  /** What the character holds now: what is empty may be asked for. */
  readonly currentData = input.required<WizardCharacterData>();

  /** The model picked by hand, kept by the caller from one opening to the next. */
  readonly profileId = model('');

  /** What was generated and accepted. The dialog closes with it. */
  readonly applied = output<GeneratedCharacterData>();
  readonly closed = output<void>();

  protected readonly wizard = inject(AiWizardStore);
  protected readonly titles = STEP_TITLES;
  protected readonly steps = STEPS;

  constructor() {
    this.wizard.connect({
      characterId: this.characterId,
      characterName: this.characterName,
      currentData: this.currentData,
      pickedProfileId: this.profileId,
    });
  }

  protected circleClass(step: WizardStep): string {
    if (step > this.wizard.step()) return 'qt-bg-muted qt-text-secondary';
    const reached = 'qt-bg-primary qt-text-on-primary';
    return step === this.wizard.step() ? `${reached} ring-2 qt-ring-brand ring-offset-2 ring-offset-background` : reached;
  }

  protected apply(): void {
    const generated = this.wizard.generated();
    if (!generated) return;
    this.applied.emit(generated);
    this.closed.emit();
  }
}
