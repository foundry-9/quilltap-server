import { ChangeDetectionStrategy, Component, computed, inject, input, signal, type OnInit } from '@angular/core';

import { PHYSICAL_KEY_PREFIX, mergePhysicalDescription } from '@/lib/ui/character/autosave-fields';
import { PHYSICAL_PROMPT_VARIANTS, type PromptVariant } from '@/lib/ui/character/prose-fields';
import { PROMPT_FIELD_HINTS, type PromptFieldHint } from '@/lib/ui/prompt-fields/field-hints';
import { charCountClass } from '@/lib/utils/char-count';

import { DeleteConfirmPopover } from '../../../ui/delete-confirm-popover';
import { PromptFieldLabel } from '../../../ui/prompt-field-label';
import { ToastService } from '../../../ui/toast.service';
import { elementId } from '../element-id';
import { markdownBinding, type MarkdownFieldBinding } from '../field-bindings';
import { CharacterMarkdownField } from '../fields/markdown-field';
import { CharacterPageContext } from '../page-context';
import { SECTION_CARD } from '../section-card';

/** One of the physical description's texts, with its count under its own editor (#650). */
@Component({
  selector: 'qt-physical-variant-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharacterMarkdownField],
  host: { class: 'block' },
  template: `
    <qt-character-markdown-field
      [binding]="binding"
      [hint]="hint()"
      [placeholder]="hint().helper"
      [minHeight]="variant().minHeight"
      [disabled]="page.readOnly()"
    />
    @if (variant().max; as max) {
      <div class="flex justify-end mt-1">
        <span class="qt-text-xs" [class]="countClass()">{{ binding.value().length }}/{{ max }}</span>
      </div>
    }
  `,
})
export class PhysicalVariantField implements OnInit {
  readonly variant = input.required<PromptVariant>();
  readonly humanoid = input.required<boolean>();

  protected readonly page = inject(CharacterPageContext);
  protected binding!: MarkdownFieldBinding;
  protected readonly hint = computed<PromptFieldHint>(() => {
    const { field, label, helper } = this.variant();
    return {
      label,
      helper:
        field === 'headAndShouldersPrompt' && !this.humanoid()
          ? 'Not used for a non-humanoid character — its avatar is drawn from the Medium prompt, whole form in frame.'
          : helper,
    };
  });

  // The binding is for one field of the record, which is known once the
  // inputs are: a variant never becomes another.
  ngOnInit(): void {
    const { field } = this.variant();
    this.binding = markdownBinding(
      this.page.autosave,
      `${PHYSICAL_KEY_PREFIX}${field}`,
      () => this.page.character().physicalDescription?.[field],
      this.page.externalToken,
    );
  }

  protected countClass(): string {
    return charCountClass(this.binding.value().length, this.variant().max ?? 0);
  }
}

/**
 * The physical description: the Humanoid flag, the head-and-shoulders avatar
 * prompt, four lengths of prompt and a full description. The port of
 * `PhysicalDescriptionCard` (`app/aurora/[id]/cards/PhysicalDescriptionCard.tsx`).
 *
 * Each text saves itself like the Dossier's. The record is sent whole, laid
 * over the stored one, because the write replaces the vault's two files
 * together. *Clear* removes it, behind a confirmation.
 */
@Component({
  selector: 'qt-physical-description-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeleteConfirmPopover, PhysicalVariantField, PromptFieldLabel, SECTION_CARD],
  host: { class: 'block' },
  template: `
    <qt-section-card title="Physical description" anchor="physical-description">
      <ng-template qtCardDescription>
        How they look, for the image pipelines: a head-and-shoulders avatar prompt, four lengths of prompt and a full description. Kept in the vault as <code>physical-description.md</code> and <code>physical-prompts.json</code>.
      </ng-template>
      <ng-template qtCardActions>
        @if (page.character().physicalDescription) {
          <span class="relative inline-block">
            <button
              type="button"
              class="qt-button-secondary qt-button-sm"
              [disabled]="page.readOnly()"
              [attr.aria-expanded]="confirmingClear()"
              [attr.aria-controls]="id + '-clear'"
              (click)="confirmingClear.set(!confirmingClear())"
            >
              Clear
            </button>
            <qt-delete-confirm-popover
              [popoverId]="id + '-clear'"
              align="end"
              [open]="confirmingClear()"
              message="Remove the physical description entirely? The prompts go with it, and it cannot be undone."
              confirmLabel="Delete description"
              (cancelled)="confirmingClear.set(false)"
              (confirmed)="clear()"
            />
          </span>
        }
      </ng-template>

      <div class="flex items-start justify-between gap-4">
        <div class="flex-1">
          <label [attr.for]="id + '-humanoid'" class="block qt-text-label">Humanoid</label>
          <p class="text-xs qt-text-secondary mt-1">
            Untick for a character with no head, shoulders or body to speak of — a cluster of interlocking spheres, a drifting lattice of light. The Lantern and Aurora will then paint the whole of its form and never so much as hint at a face, a neck or a pair of shoulders, and the character is reminded it has none.
          </p>
        </div>
        <input
          #box
          [id]="id + '-humanoid'"
          type="checkbox"
          class="qt-checkbox h-5 w-5"
          [checked]="humanoid()"
          [disabled]="page.readOnly()"
          (change)="setHumanoid(box.checked)"
        />
      </div>

      <!-- Said once for every prompt below: a note, not a label (#650). -->
      <qt-prompt-field-label [hint]="note" [note]="true" />

      <div class="space-y-5">
        @for (variant of variants; track variant.field) {
          <qt-physical-variant-field [variant]="variant" [humanoid]="humanoid()" />
        }
      </div>
    </qt-section-card>
  `,
})
export class PhysicalDescriptionCard {
  protected readonly page = inject(CharacterPageContext);
  private readonly toasts = inject(ToastService);

  protected readonly id = elementId('physical');
  protected readonly variants = PHYSICAL_PROMPT_VARIANTS;
  protected readonly note = PROMPT_FIELD_HINTS.physicalDescription;
  protected readonly humanoid = computed(() => this.page.character().physicalDescription?.humanoid !== false);
  protected readonly confirmingClear = signal(false);

  protected async setHumanoid(humanoid: boolean): Promise<void> {
    // Send what is typed first, so the whole-record write below carries it.
    await this.page.autosave.flush();
    await this.page.autosave.saveNow(
      { physicalDescription: mergePhysicalDescription(this.page.latest().physicalDescription ?? null, { humanoid }) },
      'The Humanoid setting could not be saved.',
    );
  }

  protected async clear(): Promise<void> {
    this.confirmingClear.set(false);
    await this.page.autosave.flush();
    const cleared = await this.page.autosave.saveNow({ physicalDescription: null }, 'The physical description could not be cleared.');
    if (!cleared) return;
    this.toasts.success('Physical description cleared');
    await this.page.reload();
  }
}
