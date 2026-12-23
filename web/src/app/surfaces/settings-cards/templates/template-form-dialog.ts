import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core';

import { EMPTY_DELIMITER, INITIAL_FORM_DATA, STYLE_OPTIONS, withDelimiterField, withFormattingHint, type DelimiterFormEntry, type TemplateFormData } from '@/lib/ui/roleplay-templates/template-form';
import { type DelimiterAddOns } from '@/lib/schemas/template.types';
import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';

import { MarkdownField } from '../../../ui/markdown-field';
import { Modal, ModalTitle } from '../../../ui/modal';
import { PromptFieldLabel } from '../../../ui/prompt-field-label';
import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';
import { AddOnsEditor } from './add-ons-editor';
import { DelimiterEditor } from './delimiter-editor';

/**
 * The roleplay template editor: its words for the model, how narration is
 * marked, how unmarked text looks, and the delimiters behind the composer's
 * buttons. The port of the Create/Edit modal in
 * `components/settings/roleplay-templates/index.tsx`. The card saves; this holds
 * the form, made afresh each time it opens.
 */
@Component({
  selector: 'qt-template-form-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddOnsEditor, CONTROLLED, DelimiterEditor, MarkdownField, Modal, ModalTitle, PromptFieldLabel],
  host: { class: 'block' },
  template: `
    <!-- React guards this form only against the backdrop: Escape closes it unasked, so nothing here is "dirty". -->
    <qt-modal
      maxWidth="2xl"
      dialogClass="w-full mx-4"
      bodyClass="flex-1 overflow-y-auto"
      [headerless]="true"
      [busy]="saving()"
      [dirty]="false"
      [closeOnClickOutside]="false"
      (closed)="closed.emit()"
    >
      <div class="p-6">
        <qt-modal-title titleClass="qt-heading-3 mb-4">{{ editing() ? 'Edit Template' : 'Create Template' }}</qt-modal-title>

        <div class="space-y-4">
          <div>
            <label class="qt-label mb-1" [attr.for]="id + '-name'">
              Name <span class="qt-text-destructive">*</span>
            </label>
            <input
              type="text"
              maxlength="100"
              class="qt-input w-full"
              placeholder="My Custom RP Style"
              [id]="id + '-name'"
              [qtValue]="form().name"
              (qtValueChange)="edit({ name: $event })"
            />
            <p class="qt-text-xs mt-1">{{ form().name.length }}/100 characters</p>
          </div>

          <div>
            <label class="qt-label mb-1" [attr.for]="id + '-description'">Description</label>
            <input
              type="text"
              maxlength="500"
              class="qt-input w-full"
              placeholder="A brief description of what this template does"
              [id]="id + '-description'"
              [qtValue]="form().description"
              (qtValueChange)="edit({ description: $event })"
            />
            <p class="qt-text-xs mt-1">{{ form().description.length }}/500 characters</p>
          </div>

          <div>
            <qt-prompt-field-label label="LLM Prompt" required [hint]="hint" [helper]="helper">
              <button
                type="button"
                class="qt-button-secondary qt-button-sm"
                title="Append a starter formatting guide drafted from the delimiters above"
                [disabled]="!hasMarks()"
                (click)="draftHint()"
              >
                Draft formatting instructions
              </button>
            </qt-prompt-field-label>
            <qt-markdown-field
              ariaLabel="Template LLM prompt"
              minHeight="14rem"
              [value]="form().systemPrompt"
              (changed)="edit({ systemPrompt: $event })"
            />
          </div>

          <div>
            <p class="qt-label mb-1" [id]="id + '-narration-heading'">
              Narration Delimiters <span class="qt-text-destructive">*</span>
            </p>
            <p class="qt-text-xs mb-2">
              How narration and action text is marked in this template&apos;s formatting &mdash; or, as in a proper novel, not marked at all.
            </p>
            <div class="flex items-center gap-3 mb-2" role="radiogroup" [attr.aria-labelledby]="id + '-narration-heading'">
              @for (mode of narrationModes; track mode.value) {
                <label class="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="narrationDelimiterMode"
                    class="qt-radio"
                    [qtChecked]="form().narrationDelimiterMode === mode.value"
                    (qtCheckedChange)="setNarrationMode(mode.value)"
                  />
                  <span class="text-sm">{{ mode.label }}</span>
                </label>
              }
            </div>
            <div class="flex items-center gap-2">
              @switch (form().narrationDelimiterMode) {
                @case ('none') {
                  <span class="qt-text-xs qt-text-secondary">
                    Narration carries no marks; style it under <em>Unmarked Text</em> below.
                  </span>
                }
                @case ('single') {
                  <div class="flex items-center gap-2">
            <label class="qt-text-xs whitespace-nowrap" [attr.for]="id + '-narration-delimiter'">Delimiter:</label>
            <input
              type="text"
              maxlength="10"
              class="qt-input w-20 font-mono text-center"
              placeholder="*"
              [id]="id + '-narration-delimiter'"
              [qtValue]="form().narrationOpen"
              (qtValueChange)="edit({ narrationOpen: $event, narrationClose: $event })"
            />
                    <span class="qt-text-xs qt-text-secondary">e.g. <code class="font-mono">*narration*</code></span>
                  </div>
                }
                @case ('pair') {
                  <div class="flex items-center gap-2">
            <label class="qt-text-xs whitespace-nowrap" [attr.for]="id + '-narration-open'">Open:</label>
            <input
              type="text"
              maxlength="10"
              class="qt-input w-20 font-mono text-center"
              placeholder="["
              [id]="id + '-narration-open'"
              [qtValue]="form().narrationOpen"
              (qtValueChange)="edit({ narrationOpen: $event })"
            />
            <label class="qt-text-xs whitespace-nowrap" [attr.for]="id + '-narration-close'">Close:</label>
            <input
              type="text"
              maxlength="10"
              class="qt-input w-20 font-mono text-center"
              placeholder="]"
              [id]="id + '-narration-close'"
              [qtValue]="form().narrationClose"
              (qtValueChange)="edit({ narrationClose: $event })"
            />
                    <span class="qt-text-xs qt-text-secondary">e.g. <code class="font-mono">[narration]</code></span>
                  </div>
                }
              }
            </div>
          </div>

          <div>
            <p class="qt-label mb-1">Unmarked Text</p>
            <p class="qt-text-xs mb-2">
              Whatever no delimiter lays claim to. Give it a style of its own and it is dressed accordingly &mdash; italic narration, say, for a template whose narration wears no marks.
            </p>
            <label class="flex items-center gap-2 cursor-pointer mb-2">
              <input
                type="checkbox"
                class="qt-checkbox"
                [qtChecked]="form().unmarkedEnabled"
                (qtCheckedChange)="edit({ unmarkedEnabled: $event })"
              />
              <span class="qt-text-xs">Style unmarked text</span>
            </label>
            @if (form().unmarkedEnabled) {
              <div class="border qt-border-default rounded-lg p-3 qt-bg-muted/20 space-y-2">
                <div>
                  <label class="qt-text-xs" [attr.for]="id + '-unmarked-style'">Style (CSS class)</label>
                  <input
                    type="text"
                    maxlength="50"
                    class="qt-input w-full text-sm font-mono"
                    placeholder="qt-roleplay-plain"
                    [id]="id + '-unmarked-style'"
                    [attr.list]="id + '-unmarked-styles'"
                    [qtValue]="form().unmarkedStyle"
                    (qtValueChange)="edit({ unmarkedStyle: $event })"
                  />
                  <datalist [id]="id + '-unmarked-styles'">
                    @for (style of styles; track style.value) {
                      <option [value]="style.value">{{ style.label }}</option>
                    }
                  </datalist>
                </div>
                <qt-add-ons-editor [addOns]="form().unmarkedAddOns" (changed)="editUnmarkedAddOns($event)" />
              </div>
            }
            <label class="flex items-start gap-2 cursor-pointer mt-3">
              <input
                type="checkbox"
                class="qt-checkbox mt-0.5"
                [qtChecked]="form().markdownAsterisks"
                (qtCheckedChange)="edit({ markdownAsterisks: $event })"
              />
              <span class="qt-text-xs">
                Markdown reads asterisks as bold and italic. Untick it to hand a single <code class="font-mono">*</code> to your own delimiters (an emphasis mark, perhaps); doubled <code class="font-mono">**</code> then mean nothing at all and are quietly dropped.
              </span>
            </label>
          </div>

          <div>
            <div class="flex items-center justify-between mb-2">
              <p class="qt-label">Formatting Delimiters</p>
              <button type="button" class="qt-button-secondary qt-button-sm" (click)="addDelimiter()">+ Add Delimiter</button>
            </div>
            <p class="qt-text-xs mb-3">
              Define formatting types with toolbar buttons and CSS styles. Each entry creates a button in the chat composer toolbar.
            </p>
            @if (form().delimiters.length === 0) {
              <div class="qt-text-xs border border-dashed qt-border-default rounded-lg p-3 text-center">
                No delimiters defined. Add one to create toolbar formatting buttons.
              </div>
            } @else {
              <div class="space-y-3">
                @for (delimiter of form().delimiters; track $index) {
                  <qt-delimiter-editor
                    [delimiter]="delimiter"
                    [number]="$index + 1"
                    (field)="setDelimiterField($index, $event.name, $event.value)"
                    (patched)="patchDelimiter($index, $event)"
                    (removed)="removeDelimiter($index)"
                  />
                }
              </div>
            }
          </div>
        </div>

        @if (error(); as message) {
          <div class="qt-alert-error mt-6" role="alert">{{ message }}</div>
        }

        <div class="flex justify-end gap-3 mt-6">
          <button type="button" class="qt-button-secondary" [disabled]="saving()" (click)="closed.emit()">Cancel</button>
          <button
            type="button"
            class="qt-button-primary"
            [disabled]="saving() || !complete()"
            (click)="submitted.emit(form())"
          >
            {{ saving() ? 'Saving...' : editing() ? 'Save Changes' : 'Create Template' }}
          </button>
        </div>
      </div>
    </qt-modal>
  `,
})
export class TemplateFormDialog {
  /** What the form opens with; a new template's blanks unless given. */
  readonly opening = input<TemplateFormData>(INITIAL_FORM_DATA);
  /** An existing template is being changed, not a new one made. */
  readonly editing = input(false);
  readonly saving = input(false);
  /** Why the last save was refused: said here, where it can be seen (#252). */
  readonly error = input<string | null>(null);
  readonly submitted = output<TemplateFormData>();
  readonly closed = output<void>();

  protected readonly id = fieldId();
  protected readonly styles = STYLE_OPTIONS;
  protected readonly hint = PROMPT_FIELD_HINTS.roleplayTemplatePrompt;
  protected readonly helper = `${PROMPT_FIELD_HINTS.roleplayTemplatePrompt.helper} You can use placeholders like {{char}} and {{user}}.`;
  protected readonly narrationModes = [
    { value: 'single', label: 'Same open & close' },
    { value: 'pair', label: 'Different open & close' },
    { value: 'none', label: 'None — plain prose' },
  ] as const;

  protected readonly form = linkedSignal(() => this.opening());
  /** There is something to draft formatting instructions from. */
  protected readonly hasMarks = computed(() => {
    const form = this.form();
    return form.delimiters.length > 0 || form.narrationDelimiterMode === 'none' || form.narrationOpen.trim() !== '';
  });
  protected readonly complete = computed(() => {
    const form = this.form();
    if (!form.name.trim() || !form.systemPrompt.trim()) return false;
    if (form.narrationDelimiterMode === 'none') return true;
    return form.narrationOpen.trim() !== '' && (form.narrationDelimiterMode !== 'pair' || form.narrationClose.trim() !== '');
  });

  protected edit(change: Partial<TemplateFormData>): void {
    this.form.update((form) => ({ ...form, ...change }));
  }

  protected draftHint(): void {
    this.form.update(withFormattingHint);
  }

  protected setNarrationMode(narrationDelimiterMode: TemplateFormData['narrationDelimiterMode']): void {
    this.form.update((form) => ({
      ...form,
      narrationDelimiterMode,
      ...(narrationDelimiterMode === 'single' ? { narrationClose: form.narrationOpen } : {}),
      // Unmarked narration wants a look of its own.
      ...(narrationDelimiterMode === 'none' ? { unmarkedEnabled: true } : {}),
    }));
  }

  protected editUnmarkedAddOns(change: Partial<DelimiterAddOns>): void {
    this.edit({ unmarkedAddOns: { ...this.form().unmarkedAddOns, ...change } });
  }

  protected addDelimiter(): void {
    this.edit({ delimiters: [...this.form().delimiters, { ...EMPTY_DELIMITER }] });
  }

  protected removeDelimiter(index: number): void {
    this.edit({ delimiters: this.form().delimiters.filter((_, at) => at !== index) });
  }

  protected setDelimiterField(index: number, name: keyof DelimiterFormEntry, value: string): void {
    this.changeDelimiter(index, (delimiter) => withDelimiterField(delimiter, name, value));
  }

  protected patchDelimiter(index: number, change: Partial<DelimiterFormEntry>): void {
    this.changeDelimiter(index, (delimiter) => ({ ...delimiter, ...change }));
  }

  private changeDelimiter(index: number, change: (delimiter: DelimiterFormEntry) => DelimiterFormEntry): void {
    this.edit({ delimiters: this.form().delimiters.map((one, at) => (at === index ? change(one) : one)) });
  }
}
