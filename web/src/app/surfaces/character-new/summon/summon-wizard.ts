import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { DialogService } from '../../../ui/dialog.service';
import { SummonMaterialStep } from './material-step';
import { SummonProgressStep } from './progress-step';
import { SummonReviewStep } from './review-step';
import { SummonSettingsStep } from './settings-step';
import { SummonStore } from './summon-store';

const STEP_LABELS = ['Source Material', 'Configuration', 'Generation', 'Review'] as const;

/**
 * Summon From Lore: a character drawn by a model from whatever text there is
 * about them. The port of `AIImportWizard`
 * (`components/settings/ai-import/AIImportWizard.tsx`): source material,
 * settings, the run, then a review. Nothing is made before the operator
 * presses Import Character.
 *
 * It draws the wizard only; the dialog around it is its caller's, which binds
 * the shell's `dirty` and `busy` to this component's. Start Over asks before
 * it sweeps away what has not been imported, which React's does not.
 *
 * @example
 * <qt-modal [dirty]="wizard.dirty()" [busy]="wizard.busy()" …>
 *   <qt-summon-wizard #wizard (summoned)="refresh()" (closed)="closed.emit()" />
 * </qt-modal>
 */
@Component({
  selector: 'qt-summon-wizard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SummonMaterialStep, SummonProgressStep, SummonReviewStep, SummonSettingsStep],
  providers: [SummonStore],
  host: { class: 'block space-y-4' },
  template: `
    @let step = summon.step();
    @let run = summon.generation();
    <div class="flex items-center gap-2 mb-6">
      @for (label of labels; track label) {
        @let number = $index + 1;
        <div class="flex items-center gap-2">
          <div class="w-8 h-8 rounded-full flex items-center justify-center qt-label" [class]="circleClass(number)">{{ number < step ? '✓' : number }}</div>
          @if (!$last) {
            <div class="w-8 h-0.5" [class]="number < step ? 'qt-bg-success' : 'qt-bg-muted'"></div>
          }
        </div>
      }
    </div>

    <div class="mb-2">
      <h3 class="qt-heading-2">{{ labels[step - 1] }}</h3>
    </div>

    @switch (step) {
      @case (1) {
        <qt-summon-material-step />
      }
      @case (2) {
        <qt-summon-settings-step />
      }
      @case (3) {
        <qt-summon-progress-step />
      }
      @case (4) {
        <qt-summon-review-step [closable]="closable()" (importAsked)="import()" (startOver)="startOver()" (done)="closed.emit()" />
      }
    }

    @if (step < 3) {
      <div class="flex justify-between pt-4 qt-border-default border-t">
        <button type="button" class="qt-button-secondary" [disabled]="step === 1" (click)="summon.move(-1)">Back</button>
        @if (step === 2) {
          <button type="button" class="qt-button-primary" [disabled]="!summon.canProceed() || run.generating" (click)="summon.generate()">
            Generate Character
          </button>
        } @else {
          <button type="button" class="qt-button-primary" [disabled]="!summon.canProceed()" (click)="summon.move(1)">Next</button>
        }
      </div>
    }
    @if (step === 3 && !run.generating) {
      @if (run.result) {
        <div class="flex justify-end pt-4 qt-border-default border-t">
          <button type="button" class="qt-button-primary" (click)="summon.move(1)">Review Results</button>
        </div>
      } @else {
        <!-- A failed run keeps the material and settings: go back or try again (#253). -->
        <div class="flex justify-between pt-4 qt-border-default border-t">
          <button type="button" class="qt-button-secondary" (click)="summon.move(-1)">Back</button>
          <button type="button" class="qt-button-primary" [disabled]="!summon.canProceed()" (click)="summon.generate()">Retry</button>
        </div>
      }
    }
  `,
})
export class SummonWizard {
  /** There is a dialog for Done to close. */
  readonly closable = input(true);
  readonly closed = output<void>();
  /** An import has settled: the ids of the characters it made, none when it failed. */
  readonly summoned = output<string[]>();

  protected readonly summon = inject(SummonStore);
  private readonly dialogs = inject(DialogService);
  protected readonly labels = STEP_LABELS;

  /** Closing now would lose material, or a character not yet imported. */
  readonly dirty = computed(() => this.summon.dirty());
  /** The import is being written: it cannot be called back, so the dialog stays. */
  readonly busy = computed(() => this.summon.importing());

  protected circleClass(number: number): string {
    const step = this.summon.step();
    if (number === step) return 'qt-bg-accent qt-text-on-accent';
    return number < step ? 'qt-bg-success qt-text-on-accent' : 'qt-bg-muted qt-text-muted';
  }

  protected async import(): Promise<void> {
    const result = await this.summon.import();
    this.summoned.emit(result?.success ? result.importedCharacterIds : []);
  }

  protected async startOver(): Promise<void> {
    if (this.summon.dirty()) {
      const sweep = await this.dialogs.confirm({
        body: 'Start over, and the source material and the character drawn from it are both swept off the table. Neither has been kept anywhere.',
        confirmLabel: 'Start over',
        cancelLabel: 'Keep them',
        tone: 'danger',
      });
      if (!sweep) return;
    }
    this.summon.reset();
  }
}
