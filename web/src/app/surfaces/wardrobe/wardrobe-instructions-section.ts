import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';
import { encodeWardrobeContainer, type WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { Icon } from '../../ui/icon';
import { MarkdownField } from '../../ui/markdown-field';
import { PromptFieldLabel } from '../../ui/prompt-field-label';
import { ToastService } from '../../ui/toast.service';
import { injectWardrobeInstructions } from './wardrobe-data';

/**
 * The browsed wardrobe's optional dressing instructions, folded away under the
 * container select: the guidance consulted when a character chooses their own
 * opening outfit. Each wardrobe has its own; at outfit time the nearest one
 * wins.
 */
@Component({
  selector: 'qt-wardrobe-instructions-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, MarkdownField, PromptFieldLabel],
  host: { class: 'contents' },
  template: `
    @if (container()) {
      <div class="border qt-border-default rounded-lg mb-3">
        <button
          type="button"
          class="w-full flex items-center gap-2 px-3 py-2 text-sm qt-text-secondary hover:qt-text"
          (click)="expanded.set(!expanded())"
          [attr.aria-expanded]="expanded()"
        >
          <qt-icon
            name="chevron-down"
            class="w-4 h-4 flex-shrink-0 transition-transform duration-200"
            [class.-rotate-90]="!expanded()"
          />
          <span class="font-medium">Dressing Instructions</span>
          <span class="ml-auto text-xs">{{ status() }}</span>
        </button>
        @if (expanded()) {
          <div class="px-3 pb-3">
            <qt-prompt-field-label [hint]="hint" optional />
            <!-- Afresh for each wardrobe: one's text is not another's to undo to. -->
            @for (key of [containerKey()]; track key) {
              <qt-markdown-field
                ariaLabel="Dressing instructions"
                minHeight="8rem"
                [value]="draft()"
                [disabled]="file.loading() || file.saving()"
                (changed)="draft.set($event)"
              />
            }
            <div class="flex justify-end mt-2">
              <button
                type="button"
                class="qt-button qt-button-primary qt-button-sm"
                (click)="save()"
                [disabled]="!dirty() || file.saving() || file.loading()"
              >{{ file.saving() ? 'Saving…' : 'Save Instructions' }}</button>
            </div>
          </div>
        }
      </div>
    }
  `,
})
export class WardrobeInstructionsSection {
  readonly container = input.required<WardrobeContainer | null>();

  private readonly toasts = inject(ToastService);
  protected readonly hint = PROMPT_FIELD_HINTS.wardrobeInstructions;
  protected readonly file = injectWardrobeInstructions(() => this.container());
  protected readonly expanded = signal(false);

  protected readonly containerKey = computed(() => {
    const container = this.container();
    return container ? encodeWardrobeContainer(container) : '';
  });
  private readonly stored = computed(() => (this.file.fetched() ? (this.file.instructions() ?? '') : ''));
  // What the file says, until it is typed over; a new answer (another
  // wardrobe, a save) takes its place.
  protected readonly draft = linkedSignal<{ key: string; stored: string }, string>({
    source: () => ({ key: this.containerKey(), stored: this.stored() }),
    computation: ({ stored }) => stored,
  });
  protected readonly dirty = computed(() => this.file.fetched() && this.draft().trim() !== this.stored());
  protected readonly status = computed(() => {
    if (this.file.loading()) return 'Consulting…';
    return this.file.fetched() && this.file.instructions() !== null ? 'On file' : 'None on file';
  });

  protected async save(): Promise<void> {
    const text = this.draft().trim() ? this.draft() : null;
    try {
      await this.file.save(text);
      this.toasts.success(text ? 'Dressing instructions saved' : 'Dressing instructions cleared');
    } catch (error) {
      // The server's own words when it has any: a refusal names the file in the way.
      this.toasts.error(apiErrorMessage(error, 'Failed to save dressing instructions'));
    }
  }
}
