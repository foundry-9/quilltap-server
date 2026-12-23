import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { PromptTemplate } from '@/lib/ui/character/system-prompts';

import { Modal } from '../../../ui/modal';

/**
 * Picks a prompt template to start a system prompt from: the built-in samples,
 * then the operator's own. The port of `ImportModal`
 * (`components/characters/system-prompts-editor/ImportModal.tsx`).
 */
@Component({
  selector: 'qt-prompt-import-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <ng-template #choice let-template>
      <button type="button" class="qt-button-ghost w-full p-3 text-left justify-start" (click)="picked.emit(template)">
        <span class="block w-full">
          @if (template.isBuiltIn) {
            <span class="flex items-center justify-between">
              <span class="qt-text-primary">{{ template.name }}</span>
              <span class="flex gap-1">
                @if (template.category) {
                  <span class="qt-badge-secondary">{{ template.category }}</span>
                }
                @if (template.modelHint) {
                  <span class="qt-badge">{{ template.modelHint }}</span>
                }
              </span>
            </span>
          } @else {
            <span class="qt-text-primary">{{ template.name }}</span>
          }
          @if (template.description) {
            <span class="block qt-text-xs mt-1">{{ template.description }}</span>
          }
        </span>
      </button>
    </ng-template>

    <qt-modal title="Import from Template" maxWidth="2xl" [showCloseButton]="true" (closed)="closed.emit()">
      @if (loading()) {
        <div class="text-center py-8 qt-text-secondary">Loading templates...</div>
      } @else {
        <div class="space-y-6">
          @if (samples().length > 0) {
            <div>
              <h4 class="text-sm qt-text-primary mb-3">Sample Prompts</h4>
              <div class="space-y-2 max-h-60 overflow-y-auto">
                @for (template of samples(); track template.id) {
                  <ng-container [ngTemplateOutlet]="choice" [ngTemplateOutletContext]="{ $implicit: template }" />
                }
              </div>
            </div>
          }

          @if (own().length > 0) {
            <div>
              <h4 class="text-sm qt-text-primary mb-3">{{ samples().length > 0 ? 'My Templates' : 'Templates' }}</h4>
              <div class="space-y-2 max-h-60 overflow-y-auto">
                @for (template of own(); track template.id) {
                  <ng-container [ngTemplateOutlet]="choice" [ngTemplateOutletContext]="{ $implicit: template }" />
                }
              </div>
            </div>
          }

          @if (templates().length === 0) {
            <p class="text-center qt-text-secondary py-4">No templates available. Create templates in Settings &gt; Prompts.</p>
          }
        </div>
      }
    </qt-modal>
  `,
})
export class ImportModal {
  readonly loading = input(false);
  readonly templates = input.required<readonly PromptTemplate[]>();
  readonly closed = output<void>();
  readonly picked = output<PromptTemplate>();

  protected readonly samples = computed(() => this.templates().filter((one) => one.isBuiltIn));
  protected readonly own = computed(() => this.templates().filter((one) => !one.isBuiltIn));
}
