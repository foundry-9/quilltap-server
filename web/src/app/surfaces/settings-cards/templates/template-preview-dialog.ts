import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { type RoleplayTemplate } from '@/lib/ui/roleplay-templates/template-form';
import { type TemplateDelimiter } from '@/lib/schemas/template.types';

import { Modal, ModalTitle } from '../../../ui/modal';

/** What a delimiter puts round its text. */
function marksOf(delimiter: TemplateDelimiter): string {
  if (delimiter.kind === 'linePrefix') return `${delimiter.marker}…EOL`;
  if (delimiter.kind === 'tagPrefix') return `${delimiter.open}TOKEN${delimiter.close}`;
  const marks = delimiter.delimiters;
  return Array.isArray(marks) ? `${marks[0]}...${marks[1] || 'EOL'}` : `${marks}...${marks}`;
}

/**
 * A roleplay template, to read: its delimiters and its words for the model. The
 * port of the Preview modal in `components/settings/roleplay-templates/index.tsx`.
 */
@Component({
  selector: 'qt-template-preview-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle],
  host: { class: 'block' },
  template: `
    <qt-modal
      maxWidth="3xl"
      dialogClass="w-full mx-4"
      bodyClass="flex-1 overflow-y-auto"
      [headerless]="true"
      (closed)="closed.emit()"
    >
      <div class="p-6">
        <div class="flex items-start justify-between mb-4">
          <div>
            <qt-modal-title titleClass="qt-heading-3">{{ template().name }}</qt-modal-title>
            @if (template().description) {
              <p class="qt-text-small mt-1">{{ template().description }}</p>
            }
          </div>
          @if (template().isBuiltIn) {
            <span class="px-2 py-0.5 qt-text-label-xs qt-bg-primary/10 qt-text-brand rounded">Built-in</span>
          }
        </div>

        @if (delimiters().length > 0) {
          <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/30 mb-4">
            <h3 class="qt-text-small font-medium mb-2">Formatting Delimiters</h3>
            <div class="space-y-1">
              @for (delimiter of delimiters(); track $index) {
                <div class="flex items-center gap-2 text-sm">
                  <span class="font-medium">{{ delimiter.buttonName }}</span>
                  <span class="qt-text-secondary">{{ delimiter.name }}</span>
                  <code class="font-mono text-xs qt-bg-muted px-1 rounded">{{ delimiter.marks }}</code>
                </div>
              }
            </div>
          </div>
        }

        <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/30">
          <h3 class="qt-text-small font-medium mb-2">LLM Prompt</h3>
          <pre class="whitespace-pre-wrap text-sm qt-text font-mono">{{ template().systemPrompt }}</pre>
        </div>

        <div class="flex justify-end gap-3 mt-6">
          @if (template().isBuiltIn) {
            <button type="button" class="qt-button-secondary" (click)="copied.emit()">Copy as New</button>
          }
          <button type="button" class="qt-button-primary" (click)="closed.emit()">Close</button>
        </div>
      </div>
    </qt-modal>
  `,
})
export class TemplatePreviewDialog {
  readonly template = input.required<RoleplayTemplate>();
  /** Make a new template from this one. */
  readonly copied = output<void>();
  readonly closed = output<void>();

  protected readonly delimiters = computed(() =>
    (this.template().delimiters ?? []).map((one) => ({ name: one.name, buttonName: one.buttonName, marks: marksOf(one) })),
  );
}
