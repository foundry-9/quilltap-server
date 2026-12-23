import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { FIELD_DESCRIPTIONS, FIELD_LABELS, type GeneratableField } from '@/lib/ui/character/ai-wizard';

import { Icon } from '../../../ui/icon';
import { AiWizardStore } from './ai-wizard-store';

/** Every field, ordered by vantage point (outside, acquaintance, self). */
const ALL_FIELDS: readonly GeneratableField[] = [
  'name',
  'title',
  'properties',
  'identity',
  'description',
  'manifesto',
  'personality',
  'scenarios',
  'exampleDialogues',
  'firstMessage',
  'systemPrompt',
  'physicalDescription',
  'wardrobeItems',
];

let nextStepId = 0;

/**
 * Step 3: the background, and which fields to write. The port of
 * `FieldSelectionStep`
 * (`components/characters/ai-wizard/steps/FieldSelectionStep.tsx`).
 */
@Component({
  selector: 'qt-ai-wizard-fields-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block space-y-6' },
  template: `
    <div>
      <h3 [id]="headingId" class="qt-heading-4 qt-text mb-2">Background Context</h3>
      <p class="text-sm qt-text-secondary mb-3">
        Provide context about the character&apos;s world, scenario, backstory, or any details that should inform the generation.
      </p>
      <textarea
        #background
        class="qt-textarea"
        rows="5"
        [attr.aria-labelledby]="headingId"
        [placeholder]="placeholder"
        [value]="wizard.background()"
        (input)="wizard.background.set(background.value)"
      ></textarea>
    </div>

    <div>
      <div class="flex items-center justify-between mb-3">
        <div>
          <h3 class="qt-heading-4 qt-text">Fields to Generate</h3>
          <p class="text-sm qt-text-secondary">Select which fields you want the AI to generate.</p>
        </div>
        <div class="flex gap-2">
          <button type="button" class="text-sm qt-text-brand hover:underline" (click)="wizard.selectAll()">Select all</button>
          <span class="qt-text-secondary">|</span>
          <button type="button" class="text-sm qt-text-brand hover:underline" (click)="wizard.clearAll()">Clear all</button>
        </div>
      </div>

      <div class="space-y-2">
        @for (row of rows(); track row.field) {
          <label class="flex items-start gap-3 p-3 rounded-lg border transition-colors" [class]="row.look">
            <input
              type="checkbox"
              class="mt-1 qt-checkbox"
              [checked]="row.selected"
              [disabled]="row.disabled"
              (change)="wizard.toggle(row.field)"
            />
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-2">
                <span class="font-medium qt-text">{{ row.label }}</span>
                @if (row.status) {
                  <span class="text-xs qt-text-secondary">{{ row.status }}</span>
                }
              </div>
              <p class="text-sm qt-text-secondary mt-0.5">{{ row.description }}</p>
            </div>
          </label>
        }
      </div>
    </div>

    <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/20">
      <h4 class="font-medium qt-text mb-2">Generation Summary</h4>
      @if (chosen().length === 0) {
        <p class="text-sm qt-text-secondary">No fields selected. Please select at least one field to generate.</p>
      } @else {
        <div class="text-sm qt-text-secondary">
          <p>Will generate <span class="font-medium qt-text">{{ chosen().length }}</span> field{{ chosen().length !== 1 ? 's' : '' }}:</p>
          <ul class="mt-2 space-y-1">
            @for (field of chosen(); track field) {
              <li class="flex items-center gap-2">
                <qt-icon name="check" class="w-4 h-4 qt-text-brand flex-shrink-0" />
                <span>{{ labels[field] }}</span>
              </li>
            }
          </ul>
        </div>
      }
    </div>
  `,
})
export class AiWizardFieldsStep {
  protected readonly wizard = inject(AiWizardStore);
  protected readonly headingId = `qt-ai-wizard-background-${++nextStepId}`;
  protected readonly labels = FIELD_LABELS;
  protected readonly placeholder =
    "Describe the world, scenario, backstory, or any context that should inform this character's creation. For example: 'A medieval fantasy world where magic is rare. This character is a blacksmith in a small village who secretly studies forbidden magic.'";
  protected readonly chosen = this.wizard.selectedFields;

  protected readonly rows = computed(() => {
    const available = this.wizard.availableFields();
    const selected = this.wizard.selected();
    return ALL_FIELDS.map((field) => {
      const disabled = !available.includes(field);
      const isSelected = selected.has(field);
      return {
        field,
        label: FIELD_LABELS[field],
        description: FIELD_DESCRIPTIONS[field],
        status: this.statusOf(field),
        selected: isSelected,
        disabled,
        look: disabled
          ? 'qt-border-default qt-bg-muted/30 opacity-60 cursor-not-allowed'
          : isSelected
            ? 'qt-border-primary qt-bg-primary/5 cursor-pointer'
            : 'qt-border-default hover:border-muted-foreground/50 cursor-pointer',
      };
    });
  });

  private statusOf(field: GeneratableField): string {
    if (field === 'physicalDescription') return this.wizard.source() === 'skip' ? '(skipped in previous step)' : '';
    const value = (this.wizard.currentData() as Record<string, unknown>)[field];
    if (Array.isArray(value)) {
      if (value.length === 0) return '';
      return field === 'scenarios' ? `(${value.length} existing — will add more)` : '(has content)';
    }
    return typeof value === 'string' && value.trim() ? '(has content)' : '';
  }
}
