import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { applyParameterOverrides } from '@/lib/image-gen/parameter-overrides';
import type { ImageProfileRow } from '@/lib/query/entity-lists';
import { apiErrorMessage } from '@/lib/query/fetcher';

import { ErrorAlert } from '../../ui/error-alert';
import { ProviderOptionsPanel, type ProviderOptionChange } from '../../ui/provider-options-panel';
import { injectImageOptionsSchema } from './image-options-schema';

/**
 * The options for one picture (#592): every option the selected profile's
 * provider declares for its model, drawn by the renderer the image profile
 * editor uses and filled from the profile's saved values. The port of
 * `GenerationOptionsPanel` (`components/images/generator/GenerationOptionsPanel.tsx`).
 *
 * A change applies to the next generation only; the profile is never written.
 * The caller holds the overrides, and drops them when the profile changes.
 */
@Component({
  selector: 'qt-generation-options-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, ProviderOptionsPanel],
  host: { class: 'block' },
  template: `
    <details class="qt-card p-3" open>
      <summary class="cursor-pointer qt-label flex items-center justify-between gap-2">
        <span>Options for this picture</span>
        @if (changedCount() > 0) {
          <span class="qt-text-xs qt-text-secondary">{{ changedCount() }} changed from the profile</span>
        }
      </summary>
      <fieldset class="mt-3 space-y-3" [disabled]="disabled()">
        @if (optionsSchema.isError()) {
          <div><qt-error-alert [message]="failure()" retryable (retried)="retry()" /></div>
        } @else if (optionsSchema.isLoading()) {
          <p class="qt-text-small qt-text-secondary">Consulting the provider&apos;s bill of options…</p>
        } @else if (optionsSchema.data()?.optionsSchema) {
          <qt-provider-options-panel
            [schema]="optionsSchema.data()?.optionsSchema"
            [parameters]="parameters()"
            [modelName]="profile().modelName"
            (parameterSet)="setParameter($event)"
          />
        } @else {
          <p class="qt-text-small qt-text-secondary">This provider offers no options beyond the prompt.</p>
        }
        @if (changedCount() > 0) {
          <button type="button" class="qt-button qt-button-ghost qt-text-small" (click)="overridesChanged.emit({})">
            Restore the profile&apos;s settings
          </button>
        }
        <p class="qt-text-xs qt-text-secondary">
          Changes here apply to the next picture only; the profile itself is left as it was saved.
        </p>
      </fieldset>
    </details>
  `,
})
export class GenerationOptionsPanel {
  readonly profile = input.required<ImageProfileRow>();
  /** The values changed from the profile's for this picture; `null` clears one. */
  readonly overrides = input.required<Record<string, unknown>>();
  readonly disabled = input(false);
  readonly overridesChanged = output<Record<string, unknown>>();

  protected readonly optionsSchema = injectImageOptionsSchema(() => ({
    provider: this.profile().provider,
    modelName: this.profile().modelName,
  }));
  /** What will be sent: the profile's saved values with this picture's changes over them. */
  protected readonly parameters = computed(() => applyParameterOverrides(this.profile().parameters, this.overrides()));
  protected readonly changedCount = computed(() => Object.keys(this.overrides()).length);
  protected readonly failure = computed(
    () =>
      `The provider's bill of image options could not be fetched (${apiErrorMessage(this.optionsSchema.error(), 'the server did not answer')}).`,
  );

  protected setParameter({ key, value }: ProviderOptionChange): void {
    // An emptied field means "not this time": cleared for this call only.
    this.overridesChanged.emit({ ...this.overrides(), [key]: value === undefined || value === '' ? null : value });
  }

  protected retry(): void {
    void this.optionsSchema.refetch();
  }
}
